/**
 * Nutstore WebDAV server contract (verified live; this plugin targets Nutstore
 * only and does not carry generic WebDAV compatibility fallbacks):
 *
 * - ETags: unquoted and content-addressed. An overwrite with different bytes
 *   changes the ETag, while repeating identical bytes may preserve it. `MOVE`
 *   preserves ETag verbatim (`src === dst`).
 * - Conditional `PUT`: `If-Match: <exact-etag>` returns `412` on mismatch and
 *   `409` when the target does not exist; `If-Match: *` is compared literally
 *   (`412`); `If-None-Match: *` is silently ignored (`204`, overwrites).
 * - Conditional `GET`: `If-None-Match: <etag>` returns `304`; `If-Range: <etag>`
 *   with `Range` returns `206` on match and `200` (full body) on mismatch.
 * - `MOVE` / `DELETE` / `COPY`: silently ignore `If-Match` and `If-Unmodified-Since`.
 * - `MOVE`: natively supported; `Overwrite: F` rejects existing destinations
 *   with `409` (not RFC 4918 `412`).
 * - Metadata quirks: `PROPFIND` emits `<d:getetag>` only when `<resourcetype/>`
 *   or `<getcontenttype/>` is requested; `HEAD 200` omits `ETag` and reports
 *   `Content-Length: 0`; `PUT` returns `x-file-version` without `ETag`, whereas
 *   `PROPFIND` returns `ETag` without `x-file-version`; single `GET` without
 *   `Range` avoids server-side `DELTA_OBJECT` reconstruction overhead.
 */
import { isNil } from 'es-toolkit/compat'
import { XMLParser } from 'fast-xml-parser'
import { decode as decodeHtmlEntities } from 'html-entities'
import { basename, dirname, normalize } from 'path-browserify'
import { FileStat } from 'webdav'
import type { StatModel } from '~/migrations/versioned-types'
import { isAbortError } from '~/utils/abort'
import { apiLimiter } from '~/utils/api-limiter'
import { fileStatToStatModel } from '~/utils/file-stat-to-stat-model'
import {
	getNutstoreDavEndpoint,
	type NutstoreEndpointSettings,
} from '~/utils/nutstore-endpoints'
import requestUrl from '~/utils/request-url'
import { RequestUrlError } from '~/utils/request-url-error'
import {
	retryWith503Backoff,
	type Retry503DelaySource,
} from '~/utils/retry-503'
import { xmlTextValue } from '~/utils/xml-text-value'

interface PropfindProp {
	displayname?: unknown
	resourcetype?: unknown
	getlastmodified?: unknown
	getcontentlength?: unknown
	getcontenttype?: unknown
	getetag?: unknown
}

interface PropfindPropstat {
	prop?: PropfindProp
	status?: unknown
}

interface PropfindResponseItem {
	href?: unknown
	status?: unknown
	propstat?: PropfindPropstat | PropfindPropstat[]
}

interface PropfindMultistatus {
	multistatus?: {
		response?: PropfindResponseItem | PropfindResponseItem[]
	}
}

export interface UnreadablePropfindItem {
	path: string
	status?: string
}

export interface PropfindParseResult {
	items: FileStat[]
	unreadable: UnreadablePropfindItem[]
}

export type RemoteStatResult =
	| { status: 'ok'; stat: StatModel }
	| { status: 'not-found' }
	| { status: 'unreadable'; statusText?: string }

/**
 * Nutstore only emits `<d:getetag>` when `<resourcetype/>` or `<getcontenttype/>`
 * is requested in `<d:prop>`. Both are included here.
 */
export const PROPFIND_REQUEST_BODY = `<?xml version="1.0" encoding="utf-8"?>
<propfind xmlns="DAV:">
  <prop>
    <displayname/>
    <resourcetype/>
    <getlastmodified/>
    <getcontentlength/>
    <getcontenttype/>
    <getetag/>
  </prop>
</propfind>`

const propfindParser = new XMLParser({
	attributeNamePrefix: '',
	removeNSPrefix: true,
	parseTagValue: false,
	numberParseOptions: {
		eNotation: false,
		hex: true,
		leadingZeros: true,
	},
	processEntities: false,
})

function normalizeCanonicalPath(inputPath: string): string {
	const raw = inputPath.startsWith('/') ? inputPath : `/${inputPath}`
	const normalized = normalize(raw)
	return normalized.length > 1 && normalized.endsWith('/')
		? normalized.slice(0, -1)
		: normalized || '/'
}

function encodeDavPath(path: string): string {
	const canonical = normalizeCanonicalPath(path)
	if (canonical === '/') return '/'
	const encoded = canonical
		.split('/')
		.filter(Boolean)
		.map(encodeURIComponent)
		.join('/')
	const keepTrailingSlash = path.endsWith('/')
	return `/${encoded}${keepTrailingSlash ? '/' : ''}`
}

function getHeaderCaseInsensitive(
	headers: Record<string, string> | undefined,
	name: string,
): string | undefined {
	if (!headers) return undefined
	const lower = name.toLowerCase()
	for (const [key, value] of Object.entries(headers)) {
		if (key.toLowerCase() === lower) {
			return value
		}
	}
	return undefined
}

function extractNextLink(linkHeader: string): string | null {
	const matches = linkHeader.match(
		/<([^>]+)>;\s*[^,]*\brel=(?:"[^"]*\bnext\b[^"]*"|next(?=\s*(?:;|,|$)))/i,
	)
	return matches ? matches[1] : null
}

export function resolveDavNextPage(link: string, currentUrl: string): string {
	const current = new URL(currentUrl)
	const next = new URL(link, current)
	if (next.origin !== current.origin) {
		throw new Error('Untrusted pagination Link origin')
	}

	// Nutstore escapes the already encoded DAV path again in rel="next".
	// Verified live: a space becomes %2520 and a literal "%20" becomes %252520.
	// Decode the pathname once, as in 1.6.2, or page two can return 404.
	// A query-only link inherits the request path. Never decode it or the mk cursor.
	if (!link.startsWith('?')) next.pathname = decodeURI(next.pathname)
	return next.href
}

function pickOkPropstat(
	propstat: PropfindPropstat | PropfindPropstat[] | undefined,
): PropfindProp | null {
	if (!propstat) return null
	const list = Array.isArray(propstat) ? propstat : [propstat]
	const merged: PropfindProp = {}
	let matchedOk = false
	for (const entry of list) {
		if (!entry || typeof entry !== 'object') continue
		const status = entry.status
		const isOk =
			status === undefined ||
			(typeof status === 'string' && /\b200\b/.test(status))
		if (!isOk) continue
		matchedOk = true
		if (entry.prop && typeof entry.prop === 'object') {
			Object.assign(merged, entry.prop)
		}
	}
	return matchedOk ? merged : null
}

function isCollectionResource(resourcetype: unknown): boolean {
	if (resourcetype === null || resourcetype === undefined) return false
	if (typeof resourcetype === 'object') {
		return !isNil((resourcetype as { collection?: unknown }).collection)
	}
	return false
}

function decodeHrefToSandboxPath(rawHref: string, serverBase: string): string {
	const entityDecoded = decodeHtmlEntities(rawHref, { level: 'xml' })
	let pathname = entityDecoded
	if (/^https?:\/\//i.test(entityDecoded)) {
		pathname = new URL(entityDecoded).pathname
	}
	const decodedPath = decodeURIComponent(pathname)
	let decodedBase = serverBase
	try {
		decodedBase = decodeURIComponent(serverBase)
	} catch {
		// Fall back to literal serverBase when it contains non-URI percent sequences.
	}
	const cleanBase = decodedBase === '/' ? '' : decodedBase.replace(/\/+$/, '')
	let rel = decodedPath
	if (cleanBase) {
		if (decodedPath === cleanBase || decodedPath === `${cleanBase}/`) {
			rel = '/'
		} else if (decodedPath.startsWith(`${cleanBase}/`)) {
			rel = decodedPath.slice(cleanBase.length)
		}
	}
	return normalizeCanonicalPath(rel)
}

function convertPropfindItemToFileStat(
	serverBase: string,
	item: PropfindResponseItem,
	overrideFilename?: string,
): FileStat | null {
	const props = pickOkPropstat(item.propstat)
	if (!props) {
		return null
	}
	const isDir = isCollectionResource(props.resourcetype)
	const filename = overrideFilename
		? normalizeCanonicalPath(overrideFilename)
		: decodeHrefToSandboxPath(xmlTextValue(item.href, '/'), serverBase)
	// `displayname` is plain XML text (not URI-encoded), so only decode XML entities.
	const displayname =
		typeof props.displayname === 'string'
			? decodeHtmlEntities(props.displayname, { level: 'xml' })
			: ''
	const sizeStr =
		typeof props.getcontentlength === 'string'
			? props.getcontentlength.trim()
			: ''
	const parsedSize = /^\d+$/.test(sizeStr) ? Number.parseInt(sizeStr, 10) : NaN
	const size = isDir
		? 0
		: Number.isSafeInteger(parsedSize)
			? parsedSize
			: Number.NaN
	const lastmod =
		typeof props.getlastmodified === 'string' ? props.getlastmodified : ''
	const mime =
		typeof props.getcontenttype === 'string' ? props.getcontenttype : undefined
	// Preserve ETag verbatim without stripping quotes; directories have no ETag.
	const rawEtag =
		!isDir && typeof props.getetag === 'string' && props.getetag.length > 0
			? decodeHtmlEntities(props.getetag, { level: 'xml' })
			: null

	return {
		filename,
		basename: basename(filename) || displayname,
		lastmod,
		size,
		type: isDir ? 'directory' : 'file',
		etag: rawEtag,
		mime,
	}
}

function extractErrorStatus(
	propstat: PropfindPropstat | PropfindPropstat[] | undefined,
	responseStatus?: unknown,
): string | undefined {
	if (propstat) {
		const list = Array.isArray(propstat) ? propstat : [propstat]
		for (const entry of list) {
			if (!entry || typeof entry !== 'object') continue
			if (typeof entry.status === 'string' && !/\b200\b/.test(entry.status)) {
				const trimmed = entry.status.trim()
				if (trimmed) return trimmed
			}
		}
	}
	if (typeof responseStatus === 'string' && !/\b200\b/.test(responseStatus)) {
		const trimmed = responseStatus.trim()
		if (trimmed) return trimmed
	}
	return undefined
}

/**
 * Parses WebDAV `PROPFIND` `207 Multi-Status` XML into readable `FileStat`
 * records plus any entries whose `<response>` lacked a `200` `<propstat>`.
 */
export function parsePropfindXmlDetailed(
	xmlText: string,
	serverBase: string,
	overrideSingleFilename?: string,
): PropfindParseResult {
	const parsed = propfindParser.parse(xmlText) as PropfindMultistatus
	if (parsed?.multistatus === undefined) {
		throw new Error('Invalid PROPFIND multistatus XML response')
	}
	const rawResponses = parsed.multistatus?.response
	if (!rawResponses) return { items: [], unreadable: [] }
	const rawItems = Array.isArray(rawResponses) ? rawResponses : [rawResponses]
	const stats: FileStat[] = []
	const unreadable: UnreadablePropfindItem[] = []
	rawItems.forEach((item, idx) => {
		if (!item || typeof item !== 'object') return
		const override =
			rawItems.length === 1 && idx === 0 ? overrideSingleFilename : undefined
		const stat = convertPropfindItemToFileStat(serverBase, item, override)
		if (stat) {
			stats.push(stat)
		} else {
			const path = override
				? normalizeCanonicalPath(override)
				: decodeHrefToSandboxPath(xmlTextValue(item.href, '/'), serverBase)
			unreadable.push({
				path,
				status: extractErrorStatus(item.propstat, item.status),
			})
		}
	})
	return { items: stats, unreadable }
}

/** Parses WebDAV `PROPFIND` `207 Multi-Status` XML into `FileStat` records. */
export function parsePropfindXml(
	xmlText: string,
	serverBase: string,
	overrideSingleFilename?: string,
): FileStat[] {
	return parsePropfindXmlDetailed(xmlText, serverBase, overrideSingleFilename)
		.items
}

type OnRetry = (
	attempt: number,
	delayMs: number,
	source: Retry503DelaySource,
) => void

function requestPropfind(
	url: string,
	token: string,
	depth: '0' | '1',
	throwIfCancelled?: () => void,
	onRetry?: OnRetry,
	maxAttempts?: number,
	signal?: AbortSignal,
) {
	return retryWith503Backoff(
		() =>
			apiLimiter.schedule(() => {
				throwIfCancelled?.()
				return requestUrl({
					url,
					method: 'PROPFIND',
					headers: {
						Authorization: `Basic ${token}`,
						'Content-Type': 'application/xml',
						Depth: depth,
					},
					body: PROPFIND_REQUEST_BODY,
				})
			}),
		{ throwIfCancelled, onRetry, maxAttempts, signal },
	)
}

async function getDirectoryPage(
	url: string,
	serverBase: string,
	token: string,
	throwIfCancelled?: () => void,
	onRetry?: OnRetry,
	maxAttempts?: number,
	signal?: AbortSignal,
) {
	throwIfCancelled?.()
	const response = await requestPropfind(
		url,
		token,
		'1',
		throwIfCancelled,
		onRetry,
		maxAttempts,
		signal,
	)
	throwIfCancelled?.()
	const link = getHeaderCaseInsensitive(response.headers, 'link')
	return {
		...parsePropfindXmlDetailed(response.text, serverBase),
		nextLink: link ? extractNextLink(link) : null,
	}
}

export async function getDirectoryContents(
	settings: NutstoreEndpointSettings,
	token: string,
	path: string,
	throwIfCancelled?: () => void,
	onRetry?: OnRetry,
	onUnreadableItem?: (item: UnreadablePropfindItem) => void,
	signal?: AbortSignal,
): Promise<FileStat[]> {
	const contents: FileStat[] = []
	const seenPaths = new Set<string>()
	const seenUnreadablePaths = new Set<string>()
	const davEndpoint = getNutstoreDavEndpoint(settings)
	const davUrl = new URL(davEndpoint)
	const serverBase = davUrl.pathname
	const requestedCanonical = normalizeCanonicalPath(path)
	let currentUrl = `${davEndpoint}${encodeDavPath(path)}`
	const seenPageUrls = new Set<string>([currentUrl])

	while (true) {
		const {
			items: pageItems,
			unreadable,
			nextLink,
		} = await getDirectoryPage(
			currentUrl,
			serverBase,
			token,
			throwIfCancelled,
			onRetry,
			undefined,
			signal,
		)
		for (const stat of pageItems) {
			const canonical = normalizeCanonicalPath(stat.filename)
			if (canonical === requestedCanonical || seenPaths.has(canonical)) {
				continue
			}
			seenPaths.add(canonical)
			contents.push(stat)
		}
		for (const entry of unreadable) {
			const canonical = normalizeCanonicalPath(entry.path)
			if (seenPaths.has(canonical) || seenUnreadablePaths.has(canonical)) {
				continue
			}
			seenUnreadablePaths.add(canonical)
			onUnreadableItem?.({ ...entry, path: canonical })
		}

		if (!nextLink) {
			break
		}
		currentUrl = resolveDavNextPage(nextLink, currentUrl)
		if (seenPageUrls.has(currentUrl)) {
			throw new Error('Pagination Link cycle detected')
		}
		seenPageUrls.add(currentUrl)
	}

	return contents
}

export async function tryGetDirectoryFileStats(
	settings: NutstoreEndpointSettings,
	token: string,
	path: string,
	throwIfCancelled?: () => void,
	onRetry?: OnRetry,
	signal?: AbortSignal,
) {
	try {
		const davEndpoint = getNutstoreDavEndpoint(settings)
		const parent = normalizeCanonicalPath(path)
		const { items, unreadable, nextLink } = await getDirectoryPage(
			`${davEndpoint}${encodeDavPath(path)}`,
			new URL(davEndpoint).pathname,
			token,
			throwIfCancelled,
			onRetry,
			1,
			signal,
		)
		if (nextLink) return

		const seen = new Set(unreadable.map((item) => item.path))
		const parentItems = items.filter((item) => item.filename === parent)
		if (
			seen.has(parent) ||
			parentItems.length !== 1 ||
			parentItems[0]?.type !== 'directory'
		) {
			return
		}

		const stats = new Map<string, Extract<StatModel, { isDir: false }>>()
		for (const item of items) {
			const key = item.filename
			if (key === parent || dirname(key) !== parent) continue
			if (seen.has(key)) {
				stats.delete(key)
				continue
			}
			seen.add(key)
			const stat = fileStatToStatModel(item)
			if (!stat.isDir && stat.etag && !stat.sizeUnknown && stat.mtime !== 0) {
				stats.set(key, stat)
			}
		}
		return stats
	} catch (error) {
		if (isAbortError(error)) throw error
		throwIfCancelled?.()
	}
}

/**
 * Fetches an atomic `{ etag, size, mtime }` snapshot for a single remote path
 * using `PROPFIND Depth: 0`. Preferred over `HEAD`, whose `200` response on
 * Nutstore omits `ETag` and reports `Content-Length: 0`.
 */
export async function statRemotePath(
	settings: NutstoreEndpointSettings,
	token: string,
	path: string,
	throwIfCancelled?: () => void,
	onRetry?: OnRetry,
	signal?: AbortSignal,
): Promise<RemoteStatResult> {
	const davEndpoint = getNutstoreDavEndpoint(settings)
	const serverBase = new URL(davEndpoint).pathname
	const canonicalTarget = normalizeCanonicalPath(path)
	const url = `${davEndpoint}${encodeDavPath(canonicalTarget)}`

	try {
		const response = await requestPropfind(
			url,
			token,
			'0',
			throwIfCancelled,
			onRetry,
			undefined,
			signal,
		)
		throwIfCancelled?.()
		const { items: entries, unreadable } = parsePropfindXmlDetailed(
			response.text,
			serverBase,
		)
		const matched = entries.find(
			(entry) => normalizeCanonicalPath(entry.filename) === canonicalTarget,
		)
		if (!matched) {
			const failed = unreadable.find(
				(entry) => normalizeCanonicalPath(entry.path) === canonicalTarget,
			)
			if (entries.length > 0) {
				throw new Error(
					`PROPFIND response path mismatch: expected ${canonicalTarget}, got ${entries
						.map((entry) => entry.filename)
						.join(', ')}`,
				)
			}
			if (failed) {
				if (!failed.status || !/\b404\b/.test(failed.status)) {
					return { status: 'unreadable', statusText: failed.status }
				}
				return { status: 'not-found' }
			}
			if (unreadable.length > 0) {
				throw new Error(
					`PROPFIND response path mismatch: expected ${canonicalTarget}, got ${unreadable
						.map((entry) => entry.path)
						.join(', ')}`,
				)
			}
			return { status: 'not-found' }
		}
		return {
			status: 'ok',
			stat: fileStatToStatModel({
				...matched,
				filename: canonicalTarget,
				basename: basename(canonicalTarget) || matched.basename,
			}),
		}
	} catch (error) {
		if (error instanceof RequestUrlError && error.res.status === 404) {
			return { status: 'not-found' }
		}
		throw error
	}
}
