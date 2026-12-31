import { XMLParser } from 'fast-xml-parser'
import { decode as decodeHtmlEntities } from 'html-entities'
import { apiLimiter } from '~/utils/api-limiter'
import { escapeXmlText } from '~/utils/escape-xml-text'
import { NSAPI } from '~/utils/ns-api'
import type { NutstoreEndpointSettings } from '~/utils/nutstore-endpoints'
import requestUrl from '~/utils/request-url'
import { xmlTextValue } from '~/utils/xml-text-value'

export interface DeltaEntry {
	path: string
	size: number
	isDeleted: boolean
	isDir: boolean
	modified: string
	revision?: number
}

export interface DeltaResponse {
	reset: boolean
	cursor: string
	hasMore: boolean
	delta: {
		entry: DeltaEntry[]
	}
}

interface GetDeltaInput {
	folderName: string
	cursor?: string
	settings: NutstoreEndpointSettings
	token: string
	throwIfCancelled?: () => void
}

interface RawDeltaEntry {
	path?: unknown
	size?: unknown
	isDeleted?: unknown
	isDir?: unknown
	modified?: unknown
	revision?: unknown
}

interface RawDeltaResponse {
	reset?: unknown
	cursor?: unknown
	hasMore?: unknown
	delta?:
		| ''
		| {
				entry?: RawDeltaEntry | RawDeltaEntry[] | ''
		  }
}

function parseBoolean(value: unknown, field: 'reset' | 'hasMore'): boolean {
	if (value === undefined || value === null || value === '') return false
	if (typeof value === 'boolean') return value
	if (typeof value === 'string') {
		const normalized = value.trim()
		if (normalized === 'true') return true
		if (normalized === 'false') return false
	}
	throw new Error(`Invalid delta response: invalid ${field}`)
}

function parseRequiredBoolean(
	value: unknown,
	field: 'isDeleted' | 'isDir',
	index: number,
): boolean {
	if (typeof value === 'boolean') return value
	if (typeof value === 'string') {
		const normalized = value.trim()
		if (normalized === 'true') return true
		if (normalized === 'false') return false
	}
	throw new Error(`Invalid delta entry ${index}: invalid ${field}`)
}

function parseRequiredSize(value: unknown, index: number): number {
	const normalized = typeof value === 'string' ? value.trim() : value
	if (
		(typeof normalized === 'number' ||
			(typeof normalized === 'string' && normalized !== '')) &&
		Number.isSafeInteger(Number(normalized)) &&
		Number(normalized) >= 0
	) {
		return Number(normalized)
	}
	throw new Error(`Invalid delta entry ${index}: invalid size`)
}

function toPositiveInt(value: unknown): number | undefined {
	const normalized = typeof value === 'string' ? value.trim() : value
	if (normalized === undefined || normalized === null || normalized === '') {
		return undefined
	}
	const num = Number(normalized)
	return Number.isSafeInteger(num) && num > 0 ? num : undefined
}

function parseRawEntries(rawDelta: unknown): RawDeltaEntry[] {
	if (rawDelta === undefined || rawDelta === null || rawDelta === '') return []
	if (typeof rawDelta !== 'object' || Array.isArray(rawDelta)) {
		throw new Error('Invalid delta XML response: invalid <delta>')
	}
	const rawEntry = (rawDelta as { entry?: unknown }).entry
	if (rawEntry === undefined) {
		throw new Error('Invalid delta XML response: missing <entry>')
	}
	const entries = Array.isArray(rawEntry) ? rawEntry : [rawEntry]
	return entries.map((entry, index) => {
		if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
			throw new Error(`Invalid delta entry ${index}: missing fields`)
		}
		return entry as RawDeltaEntry
	})
}

/** Parses `/nsdav/delta` XML without coercing hex cursors to numbers or URI-decoding raw paths. */
export function parseDeltaXml(xmlText: string): { response: DeltaResponse } {
	const parseXml = new XMLParser({
		attributeNamePrefix: '',
		removeNSPrefix: true,
		parseTagValue: false,
		trimValues: false,
		numberParseOptions: {
			eNotation: false,
			hex: true,
			leadingZeros: true,
		},
		processEntities: false,
	})
	const parsed = parseXml.parse(xmlText) as {
		response?: RawDeltaResponse
	}
	if (!parsed?.response || typeof parsed.response !== 'object') {
		throw new Error('Invalid delta XML response: missing <response> root')
	}
	const raw = parsed.response

	const rawEntries = parseRawEntries(raw.delta)

	const entries: DeltaEntry[] = rawEntries.map((entry, index) => {
		const rawPath = xmlTextValue(entry.path)
		if (rawPath.trim() === '') {
			throw new Error(`Invalid delta entry ${index}: missing path`)
		}
		const modified = xmlTextValue(entry.modified).trim()
		if (modified === '') {
			throw new Error(`Invalid delta entry ${index}: missing modified`)
		}
		return {
			path: decodeHtmlEntities(rawPath, { level: 'xml' }),
			size: parseRequiredSize(entry.size, index),
			isDeleted: parseRequiredBoolean(entry.isDeleted, 'isDeleted', index),
			isDir: parseRequiredBoolean(entry.isDir, 'isDir', index),
			modified,
			revision: toPositiveInt(entry.revision),
		}
	})

	return {
		response: {
			reset: parseBoolean(raw.reset, 'reset'),
			cursor: xmlTextValue(raw.cursor).trim(),
			hasMore: parseBoolean(raw.hasMore, 'hasMore'),
			delta: {
				entry: entries,
			},
		},
	}
}

export const getDelta = apiLimiter.wrap(
	async ({
		folderName,
		cursor,
		settings,
		token,
		throwIfCancelled,
	}: GetDeltaInput) => {
		throwIfCancelled?.()
		const cursorTag = cursor
			? `\n  <s:cursor>${escapeXmlText(cursor)}</s:cursor>`
			: ''
		const body = `<?xml version="1.0" encoding="utf-8"?>
<s:delta xmlns:s="http://ns.jianguoyun.com">
  <s:folderName>${escapeXmlText(folderName)}</s:folderName>${cursorTag}
</s:delta>`
		const response = await requestUrl({
			url: NSAPI(settings, 'delta'),
			method: 'POST',
			headers: {
				Authorization: `Basic ${token}`,
				'Content-Type': 'application/xml',
			},
			body,
		})

		throwIfCancelled?.()
		return parseDeltaXml(response.text)
	},
)
