import { normalizeVaultPath } from '~/utils/normalize-vault-path'
import type { FsWalkResult } from '~/fs/fs.interface'
import { exceedsMaxFileSize } from '~/model/stat.model'
import {
	properAncestors,
	type PathCollisionAnalysis,
} from '../core/path-collisions'
import { SkipReason } from '../tasks/skipped.task'
import type { BaseTask } from '../tasks/task.interface'
import type { SyncDecisionInput } from './sync-decision.interface'

/** A recursive delete or replacement must respect every skipped descendant. */
export function createFolderRemovalGuard(
	input: SyncDecisionInput,
	collisions: PathCollisionAnalysis,
	maxFileSize: number,
	tasks: BaseTask[],
) {
	function index(entries: readonly FsWalkResult[]) {
		const oversized = new Set<string>()
		const ignored = new Map<string, string[]>()
		for (const { stat, ignored: excluded } of entries) {
			if (!excluded && (stat.isDir || !exceedsMaxFileSize(stat, maxFileSize)))
				continue
			for (const parent of properAncestors(normalizeVaultPath(stat.path))) {
				if (excluded) {
					const paths = ignored.get(parent)
					if (paths) paths.push(stat.path)
					else ignored.set(parent, [stat.path])
				} else oversized.add(parent)
			}
		}
		return { oversized, ignored }
	}

	type Side = 'local' | 'remote'
	const sides: Partial<Record<Side, ReturnType<typeof index>>> = {}
	return (side: Side, path: string): boolean => {
		if (collisions.coversBlocked(path)) return false
		const { oversized, ignored } = (sides[side] ??= index(
			side === 'local' ? input.localStats : input.remoteStats,
		))
		if (oversized.has(path)) return false
		const ignoredPaths = ignored.get(path)
		if (!ignoredPaths) return true
		tasks.push(
			input.taskFactory.createSkippedTask({
				localPath: path,
				remotePath: path,
				remoteBaseDir: input.remoteBaseDir,
				isDir: true,
				reason: SkipReason.FolderContainsIgnoredItems,
				ignoredPaths,
			}),
		)
		return false
	}
}
