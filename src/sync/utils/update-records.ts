import { chunk, debounce } from 'es-toolkit/compat'
import { Platform, Vault } from 'obsidian'
import { emitSyncUpdateMtimeProgress } from '~/events'
import type { NutstoreFileSystem } from '~/fs/nutstore'
import type { StatModel } from '~/migrations/versioned-types'
import { getMaxHashBytes, LARGE_HASH_SERIALIZE_BYTES } from '~/model/stat.model'
import { type SyncRecordModel } from '~/migrations/versioned-types'
import type { SyncRecord } from '~/sync/record'
import { shouldStoreBase } from '~/sync/core/path-classifier'
import type { SyncLogger } from '~/sync/log'
import MkdirsRemoteTask from '~/sync/tasks/mkdirs-remote.task'
import NoopTask from '../tasks/noop.task'
import PullTask from '../tasks/pull.task'
import RemoveLocalTask from '../tasks/remove-local.task'
import RemoveRemoteTask from '../tasks/remove-remote.task'
import MkdirLocalTask from '../tasks/mkdir-local.task'
import MoveRemoteTask from '~/sync/tasks/move-remote.task'
import type { BaseTask, TaskResult } from '~/sync/tasks/task.interface'
import { AsyncMutex } from '~/utils/async-lock'
import { isSameTime } from '~/utils/is-same-time'
import { isSub } from '~/utils/is-sub'
import { readLocalBinary } from '~/utils/local-vault-io'
import { sha256Hex } from '~/utils/sha256'
import { statVaultItem } from '~/utils/stat-vault-item'
import type { SyncScope } from '../scope'
import RemoveRemoteRecursivelyTask from '../tasks/remove-remote-recursively.task'

type PreparedRecordUpdate =
	| {
			kind: 'move'
			fromLocalPath: string
			localPath: string
			nextRecord?: SyncRecordModel
	  }
	| {
			kind: 'removeRecursive'
			localPath: string
			nextRecord?: SyncRecordModel
	  }
	| {
			kind: 'delete'
			localPath: string
	  }
	| {
			kind: 'set'
			localPath: string
			nextRecord: SyncRecordModel
	  }

async function computeFileBase(
	vault: Vault,
	syncRecord: SyncRecord,
	localPath: string,
	fileSize: number,
	storeBase: boolean,
	largeFileHashMutex: AsyncMutex,
): Promise<{ base?: { key: string } }> {
	const shouldHash = storeBase || fileSize <= getMaxHashBytes(Platform.isMobile)
	if (!shouldHash) {
		return {}
	}
	const run = async () => {
		const buffer = await readLocalBinary(vault, localPath)
		const key = storeBase
			? await syncRecord.storage.storeBase(buffer)
			: await sha256Hex(buffer)
		return { base: { key } }
	}
	return fileSize >= LARGE_HASH_SERIALIZE_BYTES
		? await largeFileHashMutex.runExclusive(run)
		: await run()
}

function buildRecord(
	local: StatModel,
	remote: StatModel,
	digest: { base?: { key: string } } = {},
): SyncRecordModel {
	if (local.isDir && remote.isDir) {
		return { local, remote }
	}
	if (!local.isDir && !remote.isDir) {
		return { local, remote, ...digest }
	}
	throw new Error('Local and remote path types differ')
}

export interface UpdateMtimeProgress {
	total: number
	completed: number
}

export function countRecordUpdateOperations(tasks: BaseTask[]): number {
	return tasks.reduce(
		(total, task) =>
			total +
			(task instanceof MkdirsRemoteTask ? task.getAllPaths().length : 1),
		0,
	)
}

/**
 * Refreshes sync records after tasks complete. Only writes requiring new remote metadata trigger a delta refresh.
 */
export async function updateMtimeInRecord(options: {
	vault: Vault
	syncRecord: SyncRecord
	remoteFs: Pick<NutstoreFileSystem, 'walk' | 'scanned'>
	tasks: BaseTask[]
	results: TaskResult[]
	batch_size: number
	logger: SyncLogger
	progress: UpdateMtimeProgress
	scope?: SyncScope
}): Promise<void> {
	const {
		vault,
		syncRecord,
		remoteFs,
		tasks,
		results,
		batch_size,
		logger,
		progress,
		scope,
	} = options
	if (tasks.length === 0) {
		return
	}
	const operationCount = countRecordUpdateOperations(tasks)
	const tasksNeedingUpdate = tasks.filter((task, idx) => {
		return (
			results[idx]?.success &&
			!results[idx]?.skipRecord &&
			(!scope || scope.allowsTask(task))
		)
	})

	if (tasksNeedingUpdate.length === 0) {
		progress.completed += operationCount
		emitSyncUpdateMtimeProgress(progress.total, progress.completed)
		return
	}

	const expandedTasks: Array<{ task: BaseTask; localPath: string }> = []
	for (const task of tasksNeedingUpdate) {
		if (task instanceof MkdirsRemoteTask) {
			for (const pathInfo of task.getAllPaths()) {
				expandedTasks.push({ task, localPath: pathInfo.localPath })
			}
		} else {
			expandedTasks.push({ task, localPath: task.localPath })
			for (const extraPath of task.getAdditionalRecordPaths()) {
				expandedTasks.push({ task, localPath: extraPath })
			}
		}
	}

	// Read-only tasks already have the authoritative entry from the planning scan.
	const needsRefresh = (task: BaseTask) =>
		!(
			task instanceof PullTask ||
			task instanceof NoopTask ||
			task instanceof MkdirLocalTask ||
			task instanceof RemoveLocalTask ||
			task instanceof RemoveRemoteTask ||
			task instanceof RemoveRemoteRecursivelyTask ||
			task.snapshots.get(task.localPath)?.remote
		)
	const initial = remoteFs.scanned
	const refreshed = tasksNeedingUpdate.some(needsRefresh)
		? new Map((await remoteFs.walk()).map(({ stat }) => [stat.path, stat]))
		: initial
	const records = await syncRecord.getRecords()
	const startAt = Date.now()

	const debouncedSetRecords = debounce(
		(next: Map<string, SyncRecordModel>) => syncRecord.setRecords(next),
		3000,
		{
			trailing: true,
			leading: false,
		},
	)
	const largeFileHashMutex = new AsyncMutex()
	const taskChunks = chunk(expandedTasks, batch_size)
	progress.completed += operationCount - expandedTasks.length
	emitSyncUpdateMtimeProgress(progress.total, progress.completed)

	for (const taskChunk of taskChunks) {
		const batch = taskChunk.map(
			async ({ task, localPath }): Promise<PreparedRecordUpdate | null> => {
				try {
					if (scope && !scope.allowsTask(task)) {
						return null
					}
					const snapshot = task.snapshots.get(localPath)
					const remote =
						snapshot?.remote ??
						(needsRefresh(task) ? refreshed : initial).get(localPath)
					if (task instanceof RemoveRemoteRecursivelyTask)
						return { kind: 'removeRecursive', localPath }
					if (
						task instanceof RemoveLocalTask ||
						task instanceof RemoveRemoteTask
					)
						return { kind: 'delete', localPath }
					if (snapshot && remote && !remote.isDir) {
						return {
							kind: 'set',
							localPath,
							nextRecord: { ...snapshot, remote },
						}
					}
					const local = await statVaultItem(vault, localPath)

					if (task instanceof MoveRemoteTask) {
						const previousRecord = records.get(task.fromLocalPath)
						// Nutstore ignores If-Match on MOVE but preserves the source ETag.
						// Without a match, leave the destination for a fresh comparison.
						if (
							!local ||
							!remote ||
							local.isDir ||
							remote.isDir ||
							(!task.usedFallbackUpload &&
								(!remote.etag ||
									remote.etag !== task.options.expectedRemoteEtag))
						) {
							return {
								kind: 'move',
								fromLocalPath: task.fromLocalPath,
								localPath,
							}
						}
						if (task.usedFallbackUpload) {
							const digest = await computeFileBase(
								vault,
								syncRecord,
								localPath,
								local.size,
								shouldStoreBase(localPath, vault.configDir),
								largeFileHashMutex,
							)
							return {
								kind: 'move',
								fromLocalPath: task.fromLocalPath,
								localPath,
								nextRecord: buildRecord(local, remote, digest),
							}
						}

						const expected = task.expectedLocalStat
						const editedDuringMove =
							!local.isDir &&
							expected !== undefined &&
							(!isSameTime(local.mtime, expected.mtime) ||
								local.size !== expected.size)
						const recordedLocal = editedDuringMove ? expected : local
						let base = previousRecord?.base
						if (!recordedLocal.isDir && !editedDuringMove) {
							const storeBase = shouldStoreBase(localPath, vault.configDir)
							const needsBlob =
								storeBase &&
								base !== undefined &&
								!(await syncRecord.storage.hasBase(base.key))
							if (!base || needsBlob) {
								const digest = await computeFileBase(
									vault,
									syncRecord,
									localPath,
									recordedLocal.size,
									storeBase,
									largeFileHashMutex,
								)
								base = digest.base
							}
						}
						return {
							kind: 'move',
							fromLocalPath: task.fromLocalPath,
							localPath,
							nextRecord: buildRecord(recordedLocal, remote, {
								...(base ? { base } : {}),
							}),
						}
					}

					if (!local && !remote) {
						return { kind: 'delete', localPath }
					}
					if (!local || !remote) {
						return null
					}
					const digest = !local.isDir
						? await computeFileBase(
								vault,
								syncRecord,
								localPath,
								local.size,
								shouldStoreBase(localPath, vault.configDir),
								largeFileHashMutex,
							)
						: {}
					return {
						kind: 'set',
						localPath,
						nextRecord: buildRecord(local, remote, digest),
					}
				} catch (e) {
					const normalizedError = e instanceof Error ? e : new Error(String(e))
					logger.error(
						'updateMtimeInRecord',
						{
							errorName: normalizedError.name,
							errorMsg: normalizedError.message,
						},
						task.toJSON(),
					)
					return null
				}
			},
		)

		const preparedUpdates = await Promise.all(batch)
		for (const update of preparedUpdates) {
			if (!update) continue
			switch (update.kind) {
				case 'move':
					records.delete(update.fromLocalPath)
					if (update.nextRecord)
						records.set(update.localPath, update.nextRecord)
					else records.delete(update.localPath)
					break
				case 'removeRecursive':
					for (const [k, record] of records) {
						if (
							isSub(update.localPath, k) &&
							(!scope || scope.allowsRecord(k, record))
						) {
							records.delete(k)
						}
					}
					if (update.nextRecord)
						records.set(update.localPath, update.nextRecord)
					else records.delete(update.localPath)
					break
				case 'delete':
					records.delete(update.localPath)
					break
				case 'set':
					records.set(update.localPath, update.nextRecord)
					break
			}
		}

		progress.completed += taskChunk.length
		emitSyncUpdateMtimeProgress(progress.total, progress.completed)
		void debouncedSetRecords(records)
	}

	await debouncedSetRecords.flush()
	logger.debug(`Records saving completed`, {
		recordsSize: records.size,
		elapsedMs: Date.now() - startAt,
	})
}
