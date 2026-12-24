import type { StatModel, SyncRecordModel } from '~/migrations/versioned-types'
import { isSub } from '~/utils/is-sub'
import { hasFileMetadataChanged, hasRemoteFileChanged } from './file-changes'

/**
 * Check if folder content has changed (based on sub-items check, not folder mtime).
 */
export function hasFolderContentChanged(
	folderPath: string,
	stats: readonly StatModel[],
	syncRecords: Map<string, SyncRecordModel>,
	side: 'local' | 'remote',
): boolean {
	for (const sub of stats) {
		if (!isSub(folderPath, sub.path)) {
			continue
		}

		const subRecord = syncRecords.get(sub.path)
		if (!subRecord) {
			return true
		}

		if (sub.isDir) {
			const recorded = side === 'remote' ? subRecord.remote : subRecord.local
			if (!recorded.isDir) {
				return true
			}
		} else if (side === 'remote') {
			if (
				subRecord.remote.isDir ||
				hasRemoteFileChanged(sub, subRecord.remote)
			) {
				return true
			}
		} else if (
			subRecord.local.isDir ||
			hasFileMetadataChanged(sub, subRecord.local)
		) {
			return true
		}
	}

	return false
}
