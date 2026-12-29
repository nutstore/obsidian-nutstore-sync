import { ConflictStrategy } from '../tasks/conflict-resolve.task'
import remotePathToAbsolute from '~/utils/remote-path-to-absolute'
import { remotePathToLocalPath } from '~/utils/remote-path-to-local-path'
import { hasFolderContentChanged } from '../core/has-folder-content-changed'
import { requiresFirstComparison } from '../core/same-size-match'
import { getFileChanges, hasFileMetadataChanged } from '../core/file-changes'
import { SkipReason } from '../tasks/skipped.task'
import { BaseTask } from '../tasks/task.interface'
import { prepareDecision } from './prepare-decision'
import BaseSyncDecider from './base.decider'
import { SyncDecisionInput } from './sync-decision.interface'

export default class ReceiveOnlySyncDecider extends BaseSyncDecider {
	async decide(): Promise<BaseTask[]> {
		const input = await this.buildDecisionInput()
		return receiveOnlyDecider(input, { revertLocalChanges: false })
	}
}

export class ReceiveOnlyRevertLocalChangesSyncDecider extends BaseSyncDecider {
	async decide(): Promise<BaseTask[]> {
		const input = await this.buildDecisionInput()
		return receiveOnlyDecider(input, { revertLocalChanges: true })
	}
}

/**
 * Remote is the source of truth for paths that exist remotely.
 * - remote exists, local missing → Pull
 * - both exist, remote differs → Pull
 * - recorded local-only paths are removed when local is unchanged; otherwise preserved
 * - unrecorded local-only paths are preserved unless revertLocalChanges is enabled
 * Forbidden: Push, RemoveRemote, MkdirRemote
 */
export async function receiveOnlyDecider(
	input: SyncDecisionInput,
	mode: { revertLocalChanges: boolean },
): Promise<BaseTask[]> {
	const { logger, syncRecords, remoteBaseDir, taskFactory } = input
	const {
		tasks,
		files,
		localStats,
		remoteStats,
		localByPath,
		remoteByPath,
		isBlocked,
		canRemoveFolder,
		appendOrphanCleanup,
		skipOversized,
		pull,
	} = prepareDecision(input, mode.revertLocalChanges)

	const removeLocalFolderTasks: BaseTask[] = []
	const mkdirLocalTasks: BaseTask[] = []

	for (const { path: p, local, remote, options, record } of files()) {
		if (local && remote) {
			if (skipOversized(options, local, remote)) continue
			if (requiresFirstComparison(record, local, remote)) {
				tasks.push(
					taskFactory.createConflictResolveTask({
						...options,
						localStat: local,
						remoteStat: remote,
						strategy: mode.revertLocalChanges
							? ConflictStrategy.ServerPriority
							: SkipReason.ConflictInReceiveOnlyMode,
					}),
				)
				continue
			}
			if (!record) {
				if (mode.revertLocalChanges) await pull(options, remote)
				else
					tasks.push(
						taskFactory.createSkippedTask({
							...options,
							reason: SkipReason.ConflictInReceiveOnlyMode,
						}),
					)
				continue
			}
			const { localChanged, remoteChanged } = await getFileChanges(
				input,
				local,
				remote,
				record,
			)
			const shouldPull = mode.revertLocalChanges
				? remoteChanged || localChanged
				: remoteChanged && !localChanged
			if (shouldPull) {
				logger.debug({
					reason: 'both exist, source state changed',
					localPath: p,
					remotePath: remotePathToAbsolute(remoteBaseDir, p),
				})
				await pull(
					options,
					remote,
					mode.revertLocalChanges ? undefined : record.base?.key,
				)
			} else if (localChanged && remoteChanged && !mode.revertLocalChanges) {
				logger.debug({
					reason: 'both local and remote changed — skip',
					localPath: p,
					remotePath: remotePathToAbsolute(remoteBaseDir, p),
				})
				tasks.push(
					taskFactory.createSkippedTask({
						...options,
						reason: SkipReason.ConflictInReceiveOnlyMode,
					}),
				)
			} else if (localChanged && !mode.revertLocalChanges) {
				logger.debug({
					reason: 'preserve local change until revert',
					localPath: p,
					remotePath: remotePathToAbsolute(remoteBaseDir, p),
				})
			}
			continue
		}

		if (!local && remote) {
			if (record && !mode.revertLocalChanges) {
				logger.debug({
					reason: 'preserve local deletion until revert',
					localPath: p,
					remotePath: remotePathToAbsolute(remoteBaseDir, p),
				})
				continue
			}
			// Remote exists, local missing → pull to restore/create local
			logger.debug({
				reason: 'remote exists, local missing — pull',
				localPath: p,
				remotePath: remotePathToAbsolute(remoteBaseDir, p),
			})
			if (!skipOversized(options, local, remote)) await pull(options, remote)
			continue
		}

		if (local && !remote) {
			if (
				mode.revertLocalChanges ||
				(record && !hasFileMetadataChanged(local, record.local))
			) {
				if (!skipOversized(options, local, remote)) {
					tasks.push(taskFactory.createRemoveLocalTask(options))
				}
			} else if (record) {
				tasks.push(
					taskFactory.createSkippedTask({
						...options,
						reason: SkipReason.DeletedRemotelyButChangedLocally,
					}),
				)
			}
		}
	}

	appendOrphanCleanup()

	for (const remote of remoteStats) {
		if (!remote.isDir) continue
		const localPath = remotePathToLocalPath(remoteBaseDir, remote.path)
		if (isBlocked(localPath)) continue
		const local = localByPath.get(localPath)
		if (local?.isDir) continue
		if (!mode.revertLocalChanges && (local || syncRecords.has(localPath)))
			continue
		const options = { localPath, remotePath: remote.path, remoteBaseDir }
		if (local)
			removeLocalFolderTasks.push(taskFactory.createRemoveLocalTask(options))
		mkdirLocalTasks.push(taskFactory.createMkdirLocalTask(options))
	}

	for (const local of localStats) {
		if (!local.isDir || isBlocked(local.path)) continue
		const remote = remoteByPath.get(local.path)
		if (remote?.isDir) continue
		const options = {
			localPath: local.path,
			remotePath: local.path,
			remoteBaseDir,
		}

		if (!mode.revertLocalChanges) {
			if (remote || !syncRecords.has(local.path)) continue
			if (
				hasFolderContentChanged(local.path, localStats, syncRecords, 'local')
			) {
				tasks.push(
					taskFactory.createSkippedTask({
						...options,
						isDir: true,
						reason: SkipReason.DeletedRemotelyButChangedLocally,
					}),
				)
				continue
			}
		}

		if (!canRemoveFolder('local', local.path)) continue
		if (remote) await pull(options, remote)
		removeLocalFolderTasks.push(
			taskFactory.createRemoveLocalTask({
				...options,
				recursive: true,
				isDir: true,
			}),
		)
	}

	removeLocalFolderTasks.sort((a, b) => b.localPath.length - a.localPath.length)
	const allFolderTasks = [...removeLocalFolderTasks, ...mkdirLocalTasks]

	tasks.splice(0, 0, ...allFolderTasks)

	return tasks
}
