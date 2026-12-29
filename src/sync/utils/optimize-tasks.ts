import type { SyncRecord } from '~/sync/record'
import { isSub } from '~/utils/is-sub'
import CleanRecordTask from '../tasks/clean-record.task'
import MkdirRemoteTask from '../tasks/mkdir-remote.task'
import MoveRemoteTask from '../tasks/move-remote.task'
import PullTask from '../tasks/pull.task'
import PushTask from '../tasks/push.task'
import RemoveLocalTask from '../tasks/remove-local.task'
import RemoveRemoteTask from '../tasks/remove-remote.task'
import { BaseTask } from '../tasks/task.interface'
import { getPathCollisionKey } from '../core/path-collisions'
import { mergeMkdirTasks } from './merge-mkdir-tasks'
import { mergeRemoveRemoteTasks } from './merge-remove-remote-tasks'

function mergeCleanRecordTasks(tasks: CleanRecordTask[]): CleanRecordTask[] {
	if (tasks.length <= 1) return tasks
	const byRecord = new Map<SyncRecord, CleanRecordTask[]>()
	for (const task of tasks) {
		const group = byRecord.get(task.syncRecord)
		if (group) group.push(task)
		else byRecord.set(task.syncRecord, [task])
	}
	const merged: CleanRecordTask[] = []
	for (const group of byRecord.values()) {
		if (group.length === 1) {
			merged.push(group[0])
			continue
		}
		const uniqueTargets = new Map<string, boolean>()
		for (const task of group) {
			for (const target of task.scopeTargets) {
				uniqueTargets.set(
					target.path,
					uniqueTargets.get(target.path) || target.isDir,
				)
			}
		}
		const entries = [...uniqueTargets.entries()]
		const [firstPath, firstIsDir] = entries[0]
		const additionalTargets = entries
			.slice(1)
			.map(([path, isDir]) => ({ path, isDir }))
		merged.push(
			new CleanRecordTask({
				...group[0].options,
				localPath: firstPath,
				remotePath: firstPath,
				isDir: firstIsDir,
				additionalPaths: additionalTargets.map((target) => target.path),
				additionalTargets,
			}),
		)
	}
	return merged
}

function coversPath(container: string, target: string): boolean {
	return target === container || isSub(container, target)
}

function overlapsPath(a: string, b: string): boolean {
	return a === b || isSub(a, b) || isSub(b, a)
}

/**
 * Reorders and compacts confirmed sync tasks into a dependency-safe execution order:
 * 1. Pre-write remote deletions (file/folder type replacements that do not cover any move source)
 * 2. Merged remote directory creations (ensuring move/push parents exist)
 * 3. Remote file moves (before old parent folders are deleted)
 * 4. Post-move / pre-write remote deletions (write targets that covered a move source)
 * 5. Remaining tasks (push, pull, conflict, local mkdir, local delete, merged clean-record, etc.)
 * 6. Merged post-move remote deletions (empty old directories and deleted files)
 */
export function optimizeTasksForExecution(
	tasks: readonly BaseTask[],
	options?: {
		cancelledMoveSources?: ReadonlySet<string>
		cancelledLocalDeletes?: ReadonlySet<string>
	},
): BaseTask[] {
	const cancelledMoveSources = options?.cancelledMoveSources
	const cancelledLocalDeleteKeys = new Set(
		[...(options?.cancelledLocalDeletes ?? [])].map((p) =>
			getPathCollisionKey(p),
		),
	)
	const cleanRecordTasks: CleanRecordTask[] = []
	const mkdirTasks: MkdirRemoteTask[] = []
	const moveRemoteTasks: MoveRemoteTask[] = []
	const removeRemoteTasks: RemoveRemoteTask[] = []
	const otherTasks: BaseTask[] = []

	for (const task of tasks) {
		if (task instanceof CleanRecordTask) {
			cleanRecordTasks.push(task)
		} else if (task instanceof MkdirRemoteTask) {
			mkdirTasks.push(task)
		} else if (task instanceof MoveRemoteTask) {
			moveRemoteTasks.push(task)
		} else if (task instanceof RemoveRemoteTask) {
			removeRemoteTasks.push(task)
		} else {
			otherTasks.push(task)
		}
	}

	const safeOtherTasks =
		cancelledLocalDeleteKeys.size > 0
			? otherTasks.filter(
					(task) =>
						!(
							task instanceof PullTask &&
							cancelledLocalDeleteKeys.has(getPathCollisionKey(task.localPath))
						),
				)
			: otherTasks

	const safeRemoveRemoteTasks =
		cancelledMoveSources && cancelledMoveSources.size > 0
			? removeRemoteTasks.filter(
					(removeTask) =>
						![...cancelledMoveSources].some((src) =>
							coversPath(removeTask.localPath, src),
						),
				)
			: removeRemoteTasks

	const writeTargetPaths: string[] = [
		...mkdirTasks.map((t) => t.localPath),
		...moveRemoteTasks.map((t) => t.localPath),
		...safeOtherTasks
			.filter((t) => t instanceof PushTask)
			.map((t) => t.localPath),
	]
	const activeMoveSources = moveRemoteTasks.map((t) => t.fromLocalPath)

	const preRemoveRemoteTasks: RemoveRemoteTask[] = []
	const midRemoveRemoteTasks: RemoveRemoteTask[] = []
	const postRemoveRemoteTasks: RemoveRemoteTask[] = []
	for (const removeTask of safeRemoveRemoteTasks) {
		const touchesWriteTarget = writeTargetPaths.some((target) =>
			overlapsPath(removeTask.localPath, target),
		)
		const coversMoveSource = activeMoveSources.some((src) =>
			coversPath(removeTask.localPath, src),
		)
		if (touchesWriteTarget && !coversMoveSource) {
			preRemoveRemoteTasks.push(removeTask)
		} else if (touchesWriteTarget && coversMoveSource) {
			midRemoveRemoteTasks.push(removeTask)
		} else {
			postRemoveRemoteTasks.push(removeTask)
		}
	}

	const mergedPreRemoveRemoteTasks =
		mergeRemoveRemoteTasks(preRemoveRemoteTasks)
	const mergedMkdirTasks = mergeMkdirTasks(mkdirTasks)
	const mergedMidRemoveRemoteTasks =
		mergeRemoveRemoteTasks(midRemoveRemoteTasks)
	const mergedCleanRecordTasks = mergeCleanRecordTasks(cleanRecordTasks)
	const mergedPostRemoveRemoteTasks = mergeRemoveRemoteTasks(
		postRemoveRemoteTasks,
	)

	const pullCollisionKeys = new Set(
		safeOtherTasks
			.filter((task): task is PullTask => task instanceof PullTask)
			.map((task) => getPathCollisionKey(task.localPath)),
	)
	const prePullRemoveLocalTasks: RemoveLocalTask[] = []
	const remainingOtherTasks: BaseTask[] = []
	for (const task of safeOtherTasks) {
		if (
			task instanceof RemoveLocalTask &&
			pullCollisionKeys.has(getPathCollisionKey(task.localPath))
		) {
			prePullRemoveLocalTasks.push(task)
		} else {
			remainingOtherTasks.push(task)
		}
	}

	return [
		...mergedPreRemoveRemoteTasks,
		...mergedMkdirTasks,
		...moveRemoteTasks,
		...mergedMidRemoveRemoteTasks,
		...prePullRemoveLocalTasks,
		...remainingOtherTasks,
		...mergedCleanRecordTasks,
		...mergedPostRemoveRemoteTasks,
	]
}
