import {
	digestSchema,
	statSchema,
} from '~/migrations/versioned-types/sync-baseline'
import type { StatModel } from '~/migrations/versioned-types'

/** Maximum file size hashed in mobile WebViews where `readBinary` buffers whole files. */
export const MAX_MOBILE_HASH_BYTES = 20 * 1024 * 1024

/** Maximum file size hashed on desktop to avoid buffering gigabyte attachments in memory. */
export const MAX_DESKTOP_HASH_BYTES = 100 * 1024 * 1024

/** Files at or above this size are hashed one at a time so batch updates do not spike memory. */
export const LARGE_HASH_SERIALIZE_BYTES = 2 * 1024 * 1024

export function getMaxHashBytes(isMobile: boolean): number {
	return isMobile ? MAX_MOBILE_HASH_BYTES : MAX_DESKTOP_HASH_BYTES
}

export function isDigest(value: unknown): value is string {
	return digestSchema.safeParse(value).success
}
export function isStatModel(value: unknown): value is StatModel {
	return statSchema.safeParse(value).success
}
export function hasKnownFileSize(
	stat: Extract<StatModel, { isDir: false }>,
): boolean {
	return !stat.sizeUnknown && Number.isSafeInteger(stat.size) && stat.size >= 0
}

export function exceedsMaxFileSize(
	stat: Extract<StatModel, { isDir: false }>,
	maxFileSize: number,
): boolean {
	if (!Number.isFinite(maxFileSize)) {
		return false
	}
	return !hasKnownFileSize(stat) || stat.size > maxFileSize
}
