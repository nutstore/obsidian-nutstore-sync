import type { StatModel } from '~/migrations/versioned-types'
import { isSameTime } from '~/utils/is-same-time'
import type {
	SyncDecisionInput,
	SyncRecordItem,
} from '../decision/sync-decision.interface'

/**
 * Whether a local file's stat metadata diverged from its recorded baseline.
 */
export function hasFileMetadataChanged(
	current: Extract<StatModel, { isDir: false }>,
	recorded: StatModel,
): boolean {
	if (recorded.isDir) {
		return true
	}
	return (
		!isSameTime(current.mtime, recorded.mtime) || current.size !== recorded.size
	)
}

/**
 * Remote files are versioned by the ETag returned by the server.
 * We trust the server ETag and compare it verbatim against the record.
 */
export function hasRemoteFileChanged(
	current: Extract<StatModel, { isDir: false }>,
	recorded: StatModel,
): boolean {
	if (recorded.isDir) {
		return true
	}
	if (current.etag && recorded.etag) return current.etag !== recorded.etag
	// 1.6.2 kept only size and timestamp. Missing evidence never proves equality.
	return (
		!current.mtime ||
		!recorded.mtime ||
		!!current.sizeUnknown ||
		!!recorded.sizeUnknown ||
		current.size !== recorded.size ||
		current.mtime !== recorded.mtime ||
		(current.revision !== undefined &&
			recorded.revision !== undefined &&
			current.revision !== recorded.revision)
	)
}

/**
 * All policies use the same evidence: local snapshots can disprove mtime changes;
 * remote changes use the server ETag.
 */
export async function getFileChanges(
	input: SyncDecisionInput,
	local: Extract<StatModel, { isDir: false }>,
	remote: Extract<StatModel, { isDir: false }>,
	record: SyncRecordItem,
): Promise<{ localChanged: boolean; remoteChanged: boolean }> {
	const localMtimeChanged = !isSameTime(local.mtime, record.local.mtime)
	const localSizeChanged =
		!record.local.isDir && local.size !== record.local.size
	const remoteChanged = hasRemoteFileChanged(remote, record.remote)
	// A failed pull can prove an edit even when both size and mtime are unchanged.
	if (remoteChanged && input.changedPullTargets?.has(local.path))
		return { localChanged: true, remoteChanged }
	let localChanged = localMtimeChanged || localSizeChanged
	let contentCheck = localSizeChanged ? 'size-differs' : 'mtime-unchanged'
	if (localMtimeChanged && !localSizeChanged) {
		contentCheck = 'no-base'
		if (record.base?.key && !record.local.isDir) {
			const base = await input.getBaseContent(record.base.key)
			contentCheck = 'base-unavailable'
			if (base) {
				localChanged = !(await input.compareFileContent(local.path, base))
				contentCheck = localChanged ? 'content-differs' : 'content-equal'
			}
		}
	}
	if (localMtimeChanged || localSizeChanged || remoteChanged) {
		input.logger.debug({
			reason: 'recorded file change evaluation',
			localPath: local.path,
			local: { mtime: local.mtime, size: local.size },
			remote: { mtime: remote.mtime, size: remote.size, etag: remote.etag },
			recordedLocal: {
				mtime: record.local.mtime,
				size: record.local.isDir ? undefined : record.local.size,
			},
			recordedRemote: {
				mtime: record.remote.mtime,
				size: record.remote.isDir ? undefined : record.remote.size,
				etag: record.remote.isDir ? undefined : record.remote.etag,
			},
			localMtimeChanged,
			contentCheck,
			localChanged,
			remoteChanged,
		})
	}
	return { localChanged, remoteChanged }
}
