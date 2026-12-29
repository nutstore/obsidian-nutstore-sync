import { ConflictStrategy } from '../tasks/conflict-resolve.task'
import { isSub } from '~/utils/is-sub'
import remotePathToAbsolute from '~/utils/remote-path-to-absolute'
import { remotePathToLocalPath } from '~/utils/remote-path-to-local-path'
import {
	AddedLocalFileCandidate,
	RemovedRemoteFileCandidate,
	resolveAndAppendMoveTasks,
} from '../core/detect-local-moves'
import { hasFolderContentChanged } from '../core/has-folder-content-changed'
import { requiresFirstComparison } from '../core/same-size-match'
import { getFileChanges, hasRemoteFileChanged } from '../core/file-changes'
import MoveRemoteTask from '../tasks/move-remote.task'
import PushTask from '../tasks/push.task'
import { SkipReason } from '../tasks/skipped.task'
import { BaseTask } from '../tasks/task.interface'
import { prepareDecision } from './prepare-decision'
import BaseSyncDecider from './base.decider'
import { SyncDecisionInput } from './sync-decision.interface'

export default class SendOnlySyncDecider extends BaseSyncDecider {
	async decide(): Promise<BaseTask[]> {
		const input = await this.buildDecisionInput()
		return sendOnlyDecider(input, { overrideChanges: false })
	}
}

export class SendOnlyOverrideChangesSyncDecider extends BaseSyncDecider {
	async decide(): Promise<BaseTask[]> {
		const input = await this.buildDecisionInput()
		return sendOnlyDecider(input, { overrideChanges: true })
	}
}

/**
 * Local is the source of truth for paths that exist locally.
 * - local exists, remote missing → Push
 * - both exist, local differs → Push
 * - recorded remote-only paths are removed when remote is unchanged; otherwise preserved
 * - unrecorded remote-only paths are preserved unless overrideChanges is enabled
 * Forbidden: Pull, RemoveLocal, MkdirLocal
 */
export async function sendOnlyDecider(
	input: SyncDecisionInput,
	mode: { overrideChanges: boolean },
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
		rejectInvalidName,
	} = prepareDecision(input, mode.overrideChanges)

	const removeRemoteFolderTasks: BaseTask[] = []
	const mkdirRemoteTasks: BaseTask[] = []
	const removedMoveCandidates: RemovedRemoteFileCandidate[] = []
	const addedMoveCandidates: AddedLocalFileCandidate[] = []

	for (const { path: p, local, remote, options, record } of files()) {
		if (local && remote) {
			if (skipOversized(options, local, remote)) continue
			if (rejectInvalidName(options)) continue
			if (requiresFirstComparison(record, local, remote)) {
				tasks.push(
					taskFactory.createConflictResolveTask({
						...options,
						localStat: local,
						remoteStat: remote,
						strategy: mode.overrideChanges
							? ConflictStrategy.LocalPriority
							: SkipReason.ConflictInSendOnlyMode,
					}),
				)
				continue
			}
			if (!record) {
				if (mode.overrideChanges)
					tasks.push(taskFactory.createPushTask(options))
				else
					tasks.push(
						taskFactory.createSkippedTask({
							...options,
							reason: SkipReason.ConflictInSendOnlyMode,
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
			const shouldPush = mode.overrideChanges
				? localChanged || remoteChanged
				: localChanged && !remoteChanged
			if (shouldPush) {
				logger.debug({
					reason: 'both exist, source state changed',
					localPath: p,
					remotePath: remotePathToAbsolute(remoteBaseDir, p),
				})
				tasks.push(taskFactory.createPushTask(options))
			} else if (localChanged && remoteChanged && !mode.overrideChanges) {
				logger.debug({
					reason: 'both local and remote changed — skip',
					localPath: p,
					remotePath: remotePathToAbsolute(remoteBaseDir, p),
				})
				tasks.push(
					taskFactory.createSkippedTask({
						...options,
						reason: SkipReason.ConflictInSendOnlyMode,
					}),
				)
			} else if (remoteChanged && !mode.overrideChanges) {
				logger.debug({
					reason: 'preserve remote-side change until override',
					localPath: p,
					remotePath: remotePathToAbsolute(remoteBaseDir, p),
				})
			}
			continue
		}

		if (local && !remote) {
			if (record && !mode.overrideChanges) {
				logger.debug({
					reason: 'preserve remote deletion until override',
					localPath: p,
					remotePath: remotePathToAbsolute(remoteBaseDir, p),
				})
				continue
			}
			// Local exists, remote missing → push to restore/create remote
			logger.debug({
				reason: 'local exists, remote missing — push',
				localPath: p,
				remotePath: remotePathToAbsolute(remoteBaseDir, p),
			})
			if (skipOversized(options, local, remote) || rejectInvalidName(options))
				continue
			addedMoveCandidates.push({ path: p, local })
			continue
		}

		if (remote) {
			if (record && !hasRemoteFileChanged(remote, record.remote)) {
				if (!skipOversized(options, local, remote)) {
					removedMoveCandidates.push({ path: p, remote, record })
				}
			} else if (mode.overrideChanges) {
				if (!skipOversized(options, local, remote)) {
					tasks.push(taskFactory.createRemoveRemoteTask(options))
				}
			} else if (record) {
				tasks.push(
					taskFactory.createSkippedTask({
						...options,
						reason: SkipReason.DeletedLocallyButChangedRemotely,
					}),
				)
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

	// A remote directory may be absent locally or be replaced by a local file.
	for (const remote of remoteStats) {
		if (!remote.isDir) continue
		const localPath = remotePathToLocalPath(remoteBaseDir, remote.path)
		if (isBlocked(localPath)) continue
		const local = localByPath.get(localPath)
		if (local?.isDir) continue
		const options = { localPath, remotePath: remote.path, remoteBaseDir }

		if (!mode.overrideChanges) {
			if (local || !syncRecords.has(localPath)) continue
			if (
				hasFolderContentChanged(remote.path, remoteStats, syncRecords, 'remote')
			) {
				tasks.push(
					taskFactory.createSkippedTask({
						...options,
						isDir: true,
						reason: SkipReason.DeletedLocallyButChangedRemotely,
					}),
				)
				continue
			}
		}

		if (!canRemoveFolder('remote', localPath)) continue
		if (local) {
			if (rejectInvalidName(options)) continue
			tasks.push(taskFactory.createPushTask(options))
		}
		removeRemoteFolderTasks.push(
			taskFactory.createRemoveRemoteTask({ ...options, isDir: true }),
		)
	}

	for (const local of localStats) {
		if (!local.isDir || isBlocked(local.path)) continue
		const remote = remoteByPath.get(local.path)
		if (remote?.isDir || (remote && !mode.overrideChanges)) continue
		if (!mode.overrideChanges && syncRecords.has(local.path)) {
			const hasPendingDescendantWrite = tasks.some(
				(task) =>
					(task instanceof PushTask || task instanceof MoveRemoteTask) &&
					isSub(local.path, task.localPath),
			)
			if (!hasPendingDescendantWrite) continue
		}
		const options = {
			localPath: local.path,
			remotePath: local.path,
			remoteBaseDir,
		}
		if (rejectInvalidName(options)) continue
		if (remote)
			removeRemoteFolderTasks.push(taskFactory.createRemoveRemoteTask(options))
		mkdirRemoteTasks.push(taskFactory.createMkdirRemoteTask(options))
	}

	removeRemoteFolderTasks.sort(
		(a, b) => b.remotePath.length - a.remotePath.length,
	)
	const allFolderTasks = [...removeRemoteFolderTasks, ...mkdirRemoteTasks]

	tasks.splice(0, 0, ...allFolderTasks)

	return tasks
}
