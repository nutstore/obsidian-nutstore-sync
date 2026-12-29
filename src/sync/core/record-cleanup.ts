import type { FsWalkResult } from '~/fs/fs.interface'

/** Collects every observed path (including ignored entries) for O(1) lookup. */
export function collectWalkPaths(
	entries: readonly FsWalkResult[],
): Set<string> {
	const paths = new Set<string>()
	for (const item of entries) {
		paths.add(item.stat.path)
	}
	return paths
}

/**
 * A record is orphaned only when neither complete walk contains its path.
 * Ignored entries still prove existence: filtering controls synchronization,
 * not deletion of the history needed if the path becomes included again.
 */
export function shouldCreateCleanRecordTask(
	recordPath: string,
	localStats: ReadonlySet<string>,
	remoteStats: ReadonlySet<string>,
): boolean {
	return !localStats.has(recordPath) && !remoteStats.has(recordPath)
}
