import { hasKnownFileSize } from '~/model/stat.model'
import type { StatModel, SyncRecordModel } from '~/migrations/versioned-types'

/**
 * An equal size is a reason to compare bytes, never proof of equality.
 */
export function requiresFirstComparison(
	record: SyncRecordModel | undefined,
	local: StatModel | undefined,
	remote: StatModel | undefined,
): boolean {
	return (
		record === undefined &&
		local !== undefined &&
		remote !== undefined &&
		!local.isDir &&
		!remote.isDir &&
		!local.isDeleted &&
		!remote.isDeleted &&
		hasKnownFileSize(local) &&
		hasKnownFileSize(remote) &&
		local.size === remote.size
	)
}
