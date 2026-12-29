import { parse as bytesParse } from 'bytes-iec'
import {
	analyzePathCollisions,
	appendCollisionSkipTasks,
} from '../core/path-collisions'
import {
	collectWalkPaths,
	shouldCreateCleanRecordTask,
} from '../core/record-cleanup'
import { createFolderRemovalGuard } from './folder-removal'
import { exceedsMaxFileSize, hasKnownFileSize } from '~/model/stat.model'
import type { FileStatModel } from '~/migrations/versioned-types'
import { hasInvalidChar } from '~/utils/has-invalid-char'
import { SkipReason } from '../tasks/skipped.task'
import type { BaseTask } from '../tasks/task.interface'
import type { SyncDecisionInput, TaskOptions } from './sync-decision.interface'

/** Build one plan from the two walks. Only active paths participate in decisions. */
export function prepareDecision(
	input: SyncDecisionInput,
	allowTypeReplacement = false,
) {
	const { taskFactory, settings, syncRecords, remoteBaseDir } = input
	const limit = settings.skipLargeFiles.maxSize.trim()
	const maxFileSize = limit
		? (bytesParse(limit, { mode: 'jedec' }) ?? Infinity)
		: Infinity
	const localStats = input.localStats
		.filter((item) => !item.ignored)
		.map((item) => item.stat)
	const remoteStats = input.remoteStats
		.filter((item) => !item.ignored)
		.map((item) => item.stat)
	const localByPath = new Map(localStats.map((stat) => [stat.path, stat]))
	const remoteByPath = new Map(remoteStats.map((stat) => [stat.path, stat]))
	const collisions = analyzePathCollisions({
		localStats,
		remoteStats,
		canReplaceType: (file) =>
			allowTypeReplacement && !exceedsMaxFileSize(file, maxFileSize),
	})
	const tasks: BaseTask[] = []
	appendCollisionSkipTasks(collisions, input, tasks)
	const canRemoveFolder = createFolderRemovalGuard(
		input,
		collisions,
		maxFileSize,
		tasks,
	)

	function* files() {
		const paths = new Set([...localByPath.keys(), ...remoteByPath.keys()])
		for (const path of paths) {
			if (collisions.isBlocked(path)) continue
			const local = localByPath.get(path)
			const remote = remoteByPath.get(path)
			if (local?.isDir || remote?.isDir) continue
			const options = { localPath: path, remotePath: path, remoteBaseDir }
			const record = syncRecords.get(path)
			if (local) yield { path, local, remote, options, record }
			else if (remote) yield { path, local, remote, options, record }
		}
	}

	function appendOrphanCleanup() {
		if (!syncRecords.size) return
		// Ignored paths still prove existence, so use both unfiltered walks.
		const localPaths = collectWalkPaths(input.localStats)
		const remotePaths = collectWalkPaths(input.remoteStats)
		for (const [path, record] of syncRecords) {
			if (
				!shouldCreateCleanRecordTask(path, localPaths, remotePaths) ||
				collisions.isBlocked(path)
			)
				continue
			tasks.push(
				taskFactory.createCleanRecordTask({
					localPath: path,
					remotePath: path,
					remoteBaseDir,
					isDir: record.local.isDir,
				}),
			)
		}
	}

	function skipOversized(
		options: TaskOptions,
		local: FileStatModel | undefined,
		remote: FileStatModel | undefined,
	) {
		if (
			!(local && exceedsMaxFileSize(local, maxFileSize)) &&
			!(remote && exceedsMaxFileSize(remote, maxFileSize))
		)
			return false
		tasks.push(
			taskFactory.createSkippedTask({
				...options,
				reason: SkipReason.FileTooLarge,
				maxSize: maxFileSize,
				...(local ? { localSize: local.size } : {}),
				...(remote && hasKnownFileSize(remote)
					? { remoteSize: remote.size }
					: {}),
			}),
		)
		return true
	}

	function rejectInvalidName(options: TaskOptions) {
		if (!hasInvalidChar(options.localPath)) return false
		tasks.push(taskFactory.createFilenameErrorTask(options))
		return true
	}

	async function pull(
		options: TaskOptions,
		remote: FileStatModel,
		baseHash?: string,
	) {
		const local = localByPath.get(options.localPath)
		tasks.push(
			await taskFactory.createPullTask({
				local: local?.isDir ? undefined : local,
				baseHash,
				...options,
				remoteSize: hasKnownFileSize(remote) ? remote.size : undefined,
				mobileAppDownloadFileChunkSize: settings.mobileAppDownloadFileChunkSize,
			}),
		)
	}

	return {
		tasks,
		files,
		localStats,
		remoteStats,
		localByPath,
		remoteByPath,
		isBlocked: collisions.isBlocked,
		canRemoveFolder,
		appendOrphanCleanup,
		skipOversized,
		rejectInvalidName,
		pull,
	}
}
