import PullTask from '../tasks/pull.task'
import PushTask from '../tasks/push.task'

import { remotePathToLocalPath } from '~/utils/remote-path-to-local-path'
import {
	AddedLocalFileCandidate,
	RemovedRemoteFileCandidate,
	resolveAndAppendMoveTasks,
} from '../core/detect-local-moves'
import { hasFolderContentChanged } from '../core/has-folder-content-changed'
import {
	getFileChanges,
	hasFileMetadataChanged,
	hasRemoteFileChanged,
} from '../core/file-changes'
import { releasePath } from '../core/release-path'
import { getPathCollisionKey } from '../core/path-collisions'
import { BaseTask } from '../tasks/task.interface'
import { prepareDecision } from './prepare-decision'
import BaseSyncDecider from './base.decider'
import { SyncDecisionInput } from './sync-decision.interface'

export default class TwoWaySyncDecider extends BaseSyncDecider {
	async decide(): Promise<BaseTask[]> {
		const input = await this.buildDecisionInput()
		return twoWayDecider(input)
	}
}

export async function twoWayDecider(
	input: SyncDecisionInput,
): Promise<BaseTask[]> {
	const { logger, settings, syncRecords, remoteBaseDir, taskFactory } = input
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
		rejectInvalidName,
		pull,
	} = prepareDecision(input)

	// Exact transfers are consumed once both copies have been verified.
	// Moves, removals and alternative spellings always reserve their paths.
	let reserved: Map<string, string | null> | undefined
	const allowsCopyPath = (path: string) => {
		if (!reserved) {
			reserved = new Map()
			for (const { stat } of input.remoteStats) {
				const key = getPathCollisionKey(stat.path)
				reserved.set(key, reserved.has(key) ? null : stat.path)
			}
			for (const task of tasks) {
				for (const target of task.scopeTargets) {
					const key = getPathCollisionKey(target.path)
					const previous = reserved.get(key)
					const transferable =
						task instanceof PullTask || task instanceof PushTask
					reserved.set(
						key,
						transferable && (previous === undefined || previous === target.path)
							? target.path
							: null,
					)
				}
			}
		}
		const existing = reserved.get(getPathCollisionKey(path))
		return existing === undefined || existing === path
	}
	const removeRemoteFolderTasks: BaseTask[] = []
	const removeLocalFolderTasks: BaseTask[] = []
	const mkdirLocalTasks: BaseTask[] = []
	const mkdirRemoteTasks: BaseTask[] = []
	const noopFolderTasks: BaseTask[] = []
	const removedMoveCandidates: RemovedRemoteFileCandidate[] = []
	const addedMoveCandidates: AddedLocalFileCandidate[] = []

	for (const { path: p, local, remote, options, record } of files()) {
		if (skipOversized(options, local, remote)) continue

		if (local && remote) {
			if (rejectInvalidName(options)) continue
			if (record) {
				const { localChanged, remoteChanged } = await getFileChanges(
					input,
					local,
					remote,
					record,
				)
				if (!localChanged && !remoteChanged) continue
				if (!localChanged) {
					pull(options, remote)
					continue
				}
				if (!remoteChanged) {
					tasks.push(taskFactory.createPushTask(options))
					continue
				}
			}
			// First comparison and divergent edits both need the two file contents.
			tasks.push(
				taskFactory.createConflictResolveTask({
					...options,
					record,
					strategy: settings.conflictStrategy,
					allowsCopyPath,
					localStat: local,
					remoteStat: remote,
					mobileAppDownloadFileChunkSize:
						settings.mobileAppDownloadFileChunkSize,
				}),
			)
			continue
		}

		if (remote) {
			if (record && !hasRemoteFileChanged(remote, record.remote)) {
				if (releasePath(p, settings.configDir))
					tasks.push(taskFactory.createRemoveRemoteTask(options))
				else removedMoveCandidates.push({ path: p, remote, record })
			} else {
				pull(options, remote)
			}
			continue
		}

		if (local) {
			if (record && !hasFileMetadataChanged(local, record.local)) {
				tasks.push(taskFactory.createRemoveLocalTask(options))
			} else if (!rejectInvalidName(options)) {
				if (record || releasePath(p, settings.configDir))
					tasks.push(taskFactory.createPushTask(options))
				else addedMoveCandidates.push({ path: p, local })
			}
		}
	}

	await resolveAndAppendMoveTasks(
		input,
		removedMoveCandidates,
		addedMoveCandidates,
		tasks,
	)

	appendOrphanCleanup()

	// Handle directories present on both sides just once.
	for (const remote of remoteStats) {
		if (!remote.isDir) continue
		const localPath = remotePathToLocalPath(remoteBaseDir, remote.path)
		if (isBlocked(localPath)) continue
		const options = { localPath, remotePath: remote.path, remoteBaseDir }
		const recorded = syncRecords.has(localPath)
		if (localByPath.has(localPath)) {
			if (!recorded)
				noopFolderTasks.push(
					taskFactory.createNoopTask({ ...options, isDir: true }),
				)
		} else if (
			!recorded ||
			hasFolderContentChanged(remote.path, remoteStats, syncRecords, 'remote')
		) {
			mkdirLocalTasks.push(taskFactory.createMkdirLocalTask(options))
		} else if (canRemoveFolder('remote', localPath)) {
			logger.debug({
				reason: 'remote folder unchanged after local deletion',
				localPath,
			})
			removeRemoteFolderTasks.push(
				taskFactory.createRemoveRemoteTask({ ...options, isDir: true }),
			)
		}
	}

	for (const local of localStats) {
		if (!local.isDir || isBlocked(local.path) || remoteByPath.has(local.path))
			continue
		const options = {
			localPath: local.path,
			remotePath: local.path,
			remoteBaseDir,
		}
		const recorded = syncRecords.has(local.path)
		if (
			!recorded ||
			hasFolderContentChanged(local.path, localStats, syncRecords, 'local')
		) {
			if (!rejectInvalidName(options))
				mkdirRemoteTasks.push(taskFactory.createMkdirRemoteTask(options))
		} else if (canRemoveFolder('local', local.path)) {
			logger.debug({
				reason: 'local folder unchanged after remote deletion',
				localPath: local.path,
			})
			removeLocalFolderTasks.push(
				taskFactory.createRemoveLocalTask({
					...options,
					recursive: true,
					isDir: true,
				}),
			)
		}
	}

	removeRemoteFolderTasks.sort(
		(a, b) => b.remotePath.length - a.remotePath.length,
	)
	removeLocalFolderTasks.sort((a, b) => b.localPath.length - a.localPath.length)
	const allFolderTasks = [
		...removeRemoteFolderTasks,
		...removeLocalFolderTasks,
		...mkdirLocalTasks,
		...mkdirRemoteTasks,
		...noopFolderTasks,
	]

	tasks.splice(0, 0, ...allFolderTasks)

	return tasks
}
