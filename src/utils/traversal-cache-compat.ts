import { isAbsolute } from 'path-browserify'
import { isStatModel } from '~/model/stat.model'
import type {
	StatModel,
	RemoteUnreadableEntry,
	TraverseWebDAVCache,
} from '~/migrations/versioned-types'
import { stdRemotePath } from './std-remote-path'

function isStringArray(value: unknown): value is string[] {
	return Array.isArray(value) && value.every((item) => typeof item === 'string')
}

function isUnreadableEntry(value: unknown): value is RemoteUnreadableEntry {
	if (!value || typeof value !== 'object') return false
	const entry = value as Partial<RemoteUnreadableEntry>
	return (
		typeof entry.path === 'string' &&
		(entry.operation === 'list' || entry.operation === 'stat') &&
		(entry.status === undefined || typeof entry.status === 'string')
	)
}

function isNodeIndex(value: unknown): value is Record<string, StatModel[]> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return false
	return Object.values(value).every(
		(stats) => Array.isArray(stats) && stats.every(isStatModel),
	)
}

function normalizeAbsolutePrefix(path: string): string {
	return stdRemotePath(path).slice(0, -1)
}

function belongsToRemoteBaseDir(path: string, remoteBaseDir: string): boolean {
	if (!isAbsolute(path)) {
		return true
	}

	const normalizedPath = normalizeAbsolutePrefix(path)
	const normalizedBaseDir = normalizeAbsolutePrefix(remoteBaseDir)
	return (
		normalizedPath === normalizedBaseDir ||
		normalizedPath.startsWith(`${normalizedBaseDir}/`)
	)
}

/**
 * Validates a persisted traversal cache without a format version: the shape
 * itself decides whether it can be resumed. `pendingVerification` is required
 * because an empty queue alone does not prove the traversal completed; a
 * cache that cannot show that field must be rescanned, not trusted.
 */
export function isTraversalCacheCompatible(
	value: unknown,
	remoteBaseDir: string,
): value is TraverseWebDAVCache {
	if (!value || typeof value !== 'object') return false
	const cache = value as Partial<TraverseWebDAVCache>
	if (
		typeof cache.rootCursor !== 'string' ||
		!isStringArray(cache.queue) ||
		!isStringArray(cache.pendingVerification) ||
		!isNodeIndex(cache.nodes) ||
		(cache.unreadablePaths !== undefined &&
			(!Array.isArray(cache.unreadablePaths) ||
				!cache.unreadablePaths.every(isUnreadableEntry))) ||
		(cache.lastFullScanAt !== undefined &&
			!Number.isFinite(cache.lastFullScanAt))
	) {
		return false
	}

	for (const path of [
		...cache.queue,
		...cache.pendingVerification,
		...(cache.unreadablePaths ?? []).map((entry) => entry.path),
	]) {
		if (!belongsToRemoteBaseDir(path, remoteBaseDir)) {
			return false
		}
	}

	for (const [dirPath, stats] of Object.entries(cache.nodes)) {
		if (!belongsToRemoteBaseDir(dirPath, remoteBaseDir)) {
			return false
		}

		for (const stat of stats) {
			if (!belongsToRemoteBaseDir(stat.path, remoteBaseDir)) {
				return false
			}
		}
	}

	return true
}
