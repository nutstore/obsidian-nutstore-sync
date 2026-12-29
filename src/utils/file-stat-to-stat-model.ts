import { FileStat } from 'webdav'
import type { StatModel } from '~/migrations/versioned-types'

function parseLastModified(lastmod: string | null | undefined): number {
	if (!lastmod) return 0
	const parsed = new Date(lastmod).valueOf()
	return Number.isFinite(parsed) ? parsed : 0
}

export function fileStatToStatModel(from: FileStat): StatModel {
	if (from.type === 'directory') {
		return {
			path: from.filename,
			basename: from.basename,
			isDir: true,
			isDeleted: false,
			mtime: parseLastModified(from.lastmod),
		}
	}
	const hasKnownSize =
		typeof from.size === 'number' &&
		Number.isSafeInteger(from.size) &&
		from.size >= 0
	return {
		path: from.filename,
		basename: from.basename,
		isDir: false,
		isDeleted: false,
		mtime: parseLastModified(from.lastmod),
		size: hasKnownSize ? from.size : 0,
		...(hasKnownSize ? {} : { sizeUnknown: true as const }),
		etag:
			typeof from.etag === 'string' && from.etag.length > 0 ? from.etag : null,
	}
}
