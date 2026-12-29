import type { App } from 'obsidian'
import { dirname } from 'path-browserify'
import { mkdirsVault } from '~/utils/mkdirs-vault'
import { readLocalText } from '~/utils/local-vault-io'
import {
	APP_LOG_FILE,
	APP_MANIFEST_FILE,
	appDirectoryPath,
	appIdSchema,
} from './paths'
import type { AppLifecycleQueue } from './lifecycle'
import type {
	AppBreadcrumb,
	AppDiagnosticContext,
	AppDiagnosticFrame,
	AppDiagnosticPhase,
	AppLogEvent,
	AppLogLevel,
	AppLogSource,
} from './diagnostics'
import {
	APP_DIAGNOSTIC_PHASES,
	APP_LOG_LEVELS,
	APP_LOG_SOURCES,
} from './diagnostics'

export type {
	AppBreadcrumb,
	AppBreadcrumbCategory,
	AppCSPContext,
	AppDiagnosticContext,
	AppDiagnosticFrame,
	AppDiagnosticPhase,
	AppDiagnosticSourceContext,
	AppErrorCause,
	AppLogEvent,
	AppLogLevel,
	AppLogSource,
	AppResourceContext,
	AppRPCContext,
} from './diagnostics'

export const APP_LOG_FLUSH_DELAY_MS = 250
/** Trigger single-file compaction once `logs.jsonl` exceeds this UTF-8 byte size. */
export const APP_LOG_HIGH_WATERMARK_BYTES = 2 * 1024 * 1024
/** Target maximum UTF-8 byte size after compacting `logs.jsonl`. */
export const APP_LOG_LOW_WATERMARK_BYTES = 512 * 1024
/** Maximum UTF-8 byte size for a single large text field (`message`, `stack`, `filename`). */
export const APP_LOG_MAX_FIELD_BYTES = 64 * 1024
const MAX_SHORT_META_BYTES = 512
const MAX_CONTEXT_DETAIL_BYTES = 2048
const MAX_FRAMES = 25
const MAX_CAUSES = 5
const MAX_BREADCRUMBS = 20
const MAX_BREADCRUMB_DATA_BYTES = 2048
const MAX_PENDING_LINES_PER_APP = 500

export interface AppLogRetentionLimits {
	readonly highWatermarkBytes: number
	readonly lowWatermarkBytes: number
	readonly maxFieldBytes: number
}

export const DEFAULT_APP_LOG_LIMITS: AppLogRetentionLimits = {
	highWatermarkBytes: APP_LOG_HIGH_WATERMARK_BYTES,
	lowWatermarkBytes: APP_LOG_LOW_WATERMARK_BYTES,
	maxFieldBytes: APP_LOG_MAX_FIELD_BYTES,
}

interface StoredAppLog extends AppLogEvent {
	schemaVersion: 1
	timestamp: number
	appId: string
}

function assertValidRetentionLimits(limits: AppLogRetentionLimits): void {
	if (
		!Number.isSafeInteger(limits.highWatermarkBytes) ||
		limits.highWatermarkBytes <= 0
	) {
		throw new RangeError('highWatermarkBytes must be a positive safe integer')
	}
	if (
		!Number.isSafeInteger(limits.lowWatermarkBytes) ||
		limits.lowWatermarkBytes <= 0 ||
		limits.lowWatermarkBytes > limits.highWatermarkBytes
	) {
		throw new RangeError(
			'lowWatermarkBytes must be a positive safe integer not exceeding highWatermarkBytes',
		)
	}
	if (
		!Number.isSafeInteger(limits.maxFieldBytes) ||
		limits.maxFieldBytes <= 0
	) {
		throw new RangeError('maxFieldBytes must be a positive safe integer')
	}
}

/** Exact UTF-8 byte length matching `TextEncoder`, without allocating a buffer. */
export function utf8ByteLength(value: string): number {
	let bytes = 0
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i)
		if (code <= 0x7f) {
			bytes += 1
		} else if (code <= 0x7ff) {
			bytes += 2
		} else if (code >= 0xd800 && code <= 0xdbff) {
			const next = value.charCodeAt(i + 1)
			if (next >= 0xdc00 && next <= 0xdfff) {
				bytes += 4
				i++
			} else {
				bytes += 3
			}
		} else {
			bytes += 3
		}
	}
	return bytes
}

function sliceHeadByBytes(value: string, maxBytes: number): number {
	let bytes = 0
	let i = 0
	while (i < value.length) {
		const code = value.charCodeAt(i)
		let charBytes: number
		let step = 1
		if (code <= 0x7f) {
			charBytes = 1
		} else if (code <= 0x7ff) {
			charBytes = 2
		} else if (code >= 0xd800 && code <= 0xdbff) {
			const next = value.charCodeAt(i + 1)
			if (next >= 0xdc00 && next <= 0xdfff) {
				charBytes = 4
				step = 2
			} else {
				charBytes = 3
			}
		} else {
			charBytes = 3
		}
		if (bytes + charBytes > maxBytes) break
		bytes += charBytes
		i += step
	}
	return i
}

function sliceTailByBytes(
	value: string,
	maxBytes: number,
	minIndex: number,
): number {
	let bytes = 0
	let i = value.length
	while (i > minIndex) {
		const code = value.charCodeAt(i - 1)
		let charBytes: number
		let step = 1
		if (code <= 0x7f) {
			charBytes = 1
		} else if (code <= 0x7ff) {
			charBytes = 2
		} else if (code >= 0xdc00 && code <= 0xdfff && i - 2 >= minIndex) {
			const prev = value.charCodeAt(i - 2)
			if (prev >= 0xd800 && prev <= 0xdbff) {
				charBytes = 4
				step = 2
			} else {
				charBytes = 3
			}
		} else {
			charBytes = 3
		}
		if (bytes + charBytes > maxBytes) break
		bytes += charBytes
		i -= step
	}
	return i
}

/**
 * Keeps strings within `maxBytes` UTF-8 bytes by preserving both head and tail
 * on complete Unicode code-point boundaries (never splitting surrogate pairs).
 */
export function truncateFieldByBytes(value: string, maxBytes: number): string {
	if (value.length * 3 <= maxBytes) return value
	if (utf8ByteLength(value) <= maxBytes) return value

	const maxMarker = `\n… [truncated ${value.length} chars] …\n`
	const maxMarkerBytes = utf8ByteLength(maxMarker)
	if (maxBytes <= maxMarkerBytes) {
		return value.slice(0, sliceHeadByBytes(value, maxBytes))
	}

	const contentBudget = maxBytes - maxMarkerBytes
	const headBudget = Math.floor(contentBudget / 2)
	const tailBudget = contentBudget - headBudget
	const headEnd = sliceHeadByBytes(value, headBudget)
	const tailStart = sliceTailByBytes(value, tailBudget, headEnd)
	const omittedChars = tailStart - headEnd
	if (omittedChars <= 0) return value
	return `${value.slice(0, headEnd)}\n… [truncated ${omittedChars} chars] …\n${value.slice(tailStart)}`
}

function positiveInteger(value: unknown) {
	return typeof value === 'number' && Number.isInteger(value) && value >= 0
		? value
		: undefined
}

function validLevel(value: unknown): value is AppLogLevel {
	return (APP_LOG_LEVELS as readonly string[]).includes(value as string)
}

function validSource(value: unknown): value is AppLogSource {
	return (APP_LOG_SOURCES as readonly string[]).includes(value as string)
}

function validPhase(value: unknown): value is AppDiagnosticPhase {
	return (APP_DIAGNOSTIC_PHASES as readonly string[]).includes(value as string)
}

function normalizeFrames(
	frames: readonly AppDiagnosticFrame[] | undefined,
	maxFieldBytes: number,
): AppDiagnosticFrame[] | undefined {
	if (!frames?.length) return undefined
	const lineBudget = Math.min(maxFieldBytes, 1024)
	return frames.slice(0, MAX_FRAMES).map((frame) => ({
		...(frame.function
			? {
					function: truncateFieldByBytes(
						String(frame.function),
						MAX_SHORT_META_BYTES,
					),
				}
			: {}),
		filename: truncateFieldByBytes(String(frame.filename), maxFieldBytes),
		...(positiveInteger(frame.line) !== undefined
			? { line: positiveInteger(frame.line) }
			: {}),
		...(positiveInteger(frame.column) !== undefined
			? { column: positiveInteger(frame.column) }
			: {}),
		...(frame.inApp ? { inApp: true } : {}),
		...(frame.raw
			? { raw: truncateFieldByBytes(String(frame.raw), lineBudget) }
			: {}),
		...(frame.context
			? {
					context: {
						startLine: frame.context.startLine,
						highlightLine: frame.context.highlightLine,
						lines: frame.context.lines
							.slice(0, 11)
							.map((line) => truncateFieldByBytes(String(line), lineBudget)),
					},
				}
			: {}),
	}))
}

function normalizeBreadcrumbData(
	data: Record<string, unknown> | undefined,
	maxBytes: number,
): Record<string, unknown> | undefined {
	if (!data) return undefined
	try {
		const raw = JSON.stringify(data)
		if (raw === undefined) return undefined
		const bytes = utf8ByteLength(raw)
		if (bytes <= maxBytes) return data
		return { truncated: true, originalBytes: bytes }
	} catch {
		return { truncated: true }
	}
}

function normalizeBreadcrumbs(
	breadcrumbs: readonly AppBreadcrumb[] | undefined,
	maxFieldBytes: number,
): AppBreadcrumb[] | undefined {
	if (!breadcrumbs?.length) return undefined
	const msgBudget = Math.min(maxFieldBytes, MAX_CONTEXT_DETAIL_BYTES)
	const dataBudget = Math.min(maxFieldBytes, MAX_BREADCRUMB_DATA_BYTES)
	return breadcrumbs.slice(-MAX_BREADCRUMBS).map((crumb) => ({
		timestamp: Number.isFinite(crumb.timestamp) ? crumb.timestamp : 0,
		category: crumb.category,
		...(crumb.level && validLevel(crumb.level) ? { level: crumb.level } : {}),
		message: truncateFieldByBytes(
			String(crumb.message || '(empty breadcrumb)'),
			msgBudget,
		),
		...(normalizeBreadcrumbData(crumb.data, dataBudget)
			? { data: normalizeBreadcrumbData(crumb.data, dataBudget) }
			: {}),
	}))
}

function normalizeContext(
	context: AppDiagnosticContext | undefined,
	maxFieldBytes: number,
): AppDiagnosticContext | undefined {
	if (!context) return undefined
	const detailBudget = Math.min(maxFieldBytes, MAX_CONTEXT_DETAIL_BYTES)
	const shortBudget = Math.min(maxFieldBytes, MAX_SHORT_META_BYTES)
	const out: AppDiagnosticContext = {}
	if (context.viewport) out.viewport = context.viewport
	if (context.colorScheme) out.colorScheme = context.colorScheme
	if (context.webview) {
		out.webview = truncateFieldByBytes(String(context.webview), shortBudget)
	}
	if (context.csp) {
		out.csp = {
			...(context.csp.violatedDirective
				? {
						violatedDirective: truncateFieldByBytes(
							String(context.csp.violatedDirective),
							shortBudget,
						),
					}
				: {}),
			...(context.csp.effectiveDirective
				? {
						effectiveDirective: truncateFieldByBytes(
							String(context.csp.effectiveDirective),
							shortBudget,
						),
					}
				: {}),
			...(context.csp.blockedURI
				? {
						blockedURI: truncateFieldByBytes(
							String(context.csp.blockedURI),
							detailBudget,
						),
					}
				: {}),
			...(context.csp.disposition
				? {
						disposition: truncateFieldByBytes(
							String(context.csp.disposition),
							shortBudget,
						),
					}
				: {}),
			...(context.csp.sourceFile
				? {
						sourceFile: truncateFieldByBytes(
							String(context.csp.sourceFile),
							detailBudget,
						),
					}
				: {}),
			...(context.csp.line !== undefined ? { line: context.csp.line } : {}),
			...(context.csp.column !== undefined
				? { column: context.csp.column }
				: {}),
			...(context.csp.sample
				? {
						sample: truncateFieldByBytes(
							String(context.csp.sample),
							detailBudget,
						),
					}
				: {}),
		}
	}
	if (context.rpc) {
		out.rpc = {
			method: truncateFieldByBytes(String(context.rpc.method), shortBudget),
			...(context.rpc.argsSummary
				? {
						argsSummary: truncateFieldByBytes(
							String(context.rpc.argsSummary),
							detailBudget,
						),
					}
				: {}),
			...(context.rpc.durationMs !== undefined
				? { durationMs: context.rpc.durationMs }
				: {}),
			...(context.rpc.code
				? {
						code: truncateFieldByBytes(String(context.rpc.code), shortBudget),
					}
				: {}),
			...(context.rpc.detail
				? {
						detail: truncateFieldByBytes(
							String(context.rpc.detail),
							detailBudget,
						),
					}
				: {}),
			...(context.rpc.toolName
				? {
						toolName: truncateFieldByBytes(
							String(context.rpc.toolName),
							shortBudget,
						),
					}
				: {}),
		}
	}
	if (context.resource) {
		out.resource = {
			tagName: truncateFieldByBytes(
				String(context.resource.tagName),
				shortBudget,
			),
			...(context.resource.selector
				? {
						selector: truncateFieldByBytes(
							String(context.resource.selector),
							detailBudget,
						),
					}
				: {}),
			...(context.resource.url
				? {
						url: truncateFieldByBytes(
							String(context.resource.url),
							detailBudget,
						),
					}
				: {}),
		}
	}
	return out
}

function normalizeEvent(
	event: AppLogEvent,
	maxFieldBytes: number,
): AppLogEvent {
	const shortBudget = Math.min(maxFieldBytes, MAX_SHORT_META_BYTES)
	const line =
		event.line !== undefined ? positiveInteger(event.line) : undefined
	const column =
		event.column !== undefined ? positiveInteger(event.column) : undefined
	const occurrences =
		event.occurrences !== undefined &&
		Number.isInteger(event.occurrences) &&
		event.occurrences >= 1
			? event.occurrences
			: undefined
	const causes = event.causes?.length
		? event.causes.slice(0, MAX_CAUSES).map((cause) => {
				const causeFrames = normalizeFrames(cause.frames, maxFieldBytes)
				return {
					...(cause.name
						? { name: truncateFieldByBytes(String(cause.name), shortBudget) }
						: {}),
					...(cause.code
						? { code: truncateFieldByBytes(String(cause.code), shortBudget) }
						: {}),
					message: truncateFieldByBytes(
						cause.message || '(empty cause)',
						maxFieldBytes,
					),
					...(cause.stack
						? {
								stack: truncateFieldByBytes(String(cause.stack), maxFieldBytes),
							}
						: {}),
					...(causeFrames ? { frames: causeFrames } : {}),
				}
			})
		: undefined
	const frames = normalizeFrames(event.frames, maxFieldBytes)
	const breadcrumbs = normalizeBreadcrumbs(event.breadcrumbs, maxFieldBytes)
	const context = normalizeContext(event.context, maxFieldBytes)
	return {
		level: validLevel(event.level) ? event.level : 'log',
		source: validSource(event.source) ? event.source : 'runtime',
		message: truncateFieldByBytes(
			event.message || '(empty log entry)',
			maxFieldBytes,
		),
		...(event.name
			? { name: truncateFieldByBytes(String(event.name), shortBudget) }
			: {}),
		...(event.code
			? { code: truncateFieldByBytes(String(event.code), shortBudget) }
			: {}),
		...(event.stack
			? { stack: truncateFieldByBytes(String(event.stack), maxFieldBytes) }
			: {}),
		...(event.filename
			? {
					filename: truncateFieldByBytes(String(event.filename), maxFieldBytes),
				}
			: {}),
		...(line !== undefined ? { line } : {}),
		...(column !== undefined ? { column } : {}),
		...(frames ? { frames } : {}),
		...(causes ? { causes } : {}),
		...(breadcrumbs ? { breadcrumbs } : {}),
		...(context ? { context } : {}),
		...(event.fingerprint
			? {
					fingerprint: truncateFieldByBytes(
						String(event.fingerprint),
						shortBudget,
					),
				}
			: {}),
		...(occurrences !== undefined ? { occurrences } : {}),
		...(event.sessionId
			? {
					sessionId: truncateFieldByBytes(String(event.sessionId), shortBudget),
				}
			: {}),
		...(validPhase(event.phase) ? { phase: event.phase } : {}),
		...(event.sourceHash
			? {
					sourceHash: truncateFieldByBytes(
						String(event.sourceHash),
						shortBudget,
					),
				}
			: {}),
	}
}

function clampSerializedEntry(entry: StoredAppLog, maxBytes: number): string {
	let line = JSON.stringify(entry)
	if (utf8ByteLength(line) <= maxBytes) return line
	const trimmed: StoredAppLog = { ...entry }
	if (trimmed.breadcrumbs) {
		delete trimmed.breadcrumbs
		line = JSON.stringify(trimmed)
		if (utf8ByteLength(line) <= maxBytes) return line
	}
	if (trimmed.frames) {
		delete trimmed.frames
		line = JSON.stringify(trimmed)
		if (utf8ByteLength(line) <= maxBytes) return line
	}
	if (trimmed.causes) {
		delete trimmed.causes
		line = JSON.stringify(trimmed)
		if (utf8ByteLength(line) <= maxBytes) return line
	}
	if (trimmed.context) {
		delete trimmed.context
		line = JSON.stringify(trimmed)
		if (utf8ByteLength(line) <= maxBytes) return line
	}
	if (trimmed.stack) {
		delete trimmed.stack
		line = JSON.stringify(trimmed)
		if (utf8ByteLength(line) <= maxBytes) return line
	}
	const baseBytes = utf8ByteLength(JSON.stringify({ ...trimmed, message: '' }))
	const msgBudget = Math.max(64, maxBytes - baseBytes)
	trimmed.message = truncateFieldByBytes(trimmed.message, msgBudget)
	return JSON.stringify(trimmed)
}

function serializeLines(lines: string[]) {
	if (!lines.length) return ''
	return `${lines.join('\n')}\n`
}

function splitNonEmptyLines(content: string): string[] {
	if (!content) return []
	const lines: string[] = []
	for (const line of content.split(/\r?\n/)) {
		if (line.length > 0) lines.push(line)
	}
	return lines
}

function parseLineMeta(raw: string): {
	level?: AppLogLevel
	sessionId?: string
} {
	try {
		const parsed = JSON.parse(raw) as Record<string, unknown> | null
		if (!parsed || typeof parsed !== 'object') return {}
		const level = validLevel(parsed.level) ? parsed.level : undefined
		const sessionId =
			typeof parsed.sessionId === 'string' && parsed.sessionId.length > 0
				? parsed.sessionId
				: undefined
		return { level, sessionId }
	} catch {
		return {}
	}
}

function severityRank(level: AppLogLevel | undefined): number {
	if (level === 'error') return 2
	if (level === 'warn') return 1
	return 0
}

/**
 * Dual-watermark byte compaction for a single JSONL diagnostic file.
 *
 * Returns all lines untouched while total UTF-8 size stays at or below
 * `highWatermarkBytes`. Once exceeded, drops whole lines down to
 * `lowWatermarkBytes` in priority order: older sessions before the latest
 * session, and verbose (`debug`/`info`/`log`/malformed) before `warn` before
 * `error`, oldest first within each tier. Chronological order and the newest
 * entry are always preserved.
 */
export function compactAppLogLines(
	existingLines: readonly string[],
	incomingLines: readonly string[],
	limits: AppLogRetentionLimits = DEFAULT_APP_LOG_LIMITS,
): string {
	assertValidRetentionLimits(limits)
	const totalCount = existingLines.length + incomingLines.length
	if (totalCount === 0) return ''

	let totalBytes = 0
	const entries: Array<{
		raw: string
		bytes: number
		isIncoming: boolean
	}> = new Array(totalCount)

	for (let i = 0; i < existingLines.length; i++) {
		const raw = existingLines[i]
		const bytes = utf8ByteLength(raw) + 1
		totalBytes += bytes
		entries[i] = { raw, bytes, isIncoming: false }
	}
	for (let i = 0; i < incomingLines.length; i++) {
		const raw = incomingLines[i]
		const bytes = utf8ByteLength(raw) + 1
		totalBytes += bytes
		entries[existingLines.length + i] = { raw, bytes, isIncoming: true }
	}

	if (totalBytes <= limits.highWatermarkBytes) {
		return serializeLines(entries.map((entry) => entry.raw))
	}

	const metas = entries.map((entry) => parseLineMeta(entry.raw))
	let latestSessionId: string | undefined
	for (let i = metas.length - 1; i >= 0; i--) {
		if (metas[i].sessionId) {
			latestSessionId = metas[i].sessionId
			break
		}
	}

	// Six chronological tiers (evict 0 -> 5, oldest first within each tier):
	// 0: older verbose/malformed, 1: older warn, 2: older error,
	// 3: latest-session verbose/malformed, 4: latest-session warn, 5: latest-session error.
	const buckets: number[][] = [[], [], [], [], [], []]
	const lastIndex = entries.length - 1
	for (let i = 0; i < lastIndex; i++) {
		const meta = metas[i]
		const inLatest =
			entries[i].isIncoming ||
			(latestSessionId !== undefined && meta.sessionId === latestSessionId)
		const tier = (inLatest ? 3 : 0) + severityRank(meta.level)
		buckets[tier].push(i)
	}

	const dropped = new Uint8Array(entries.length)
	let remainingBytes = totalBytes
	for (
		let tier = 0;
		tier < buckets.length && remainingBytes > limits.lowWatermarkBytes;
		tier++
	) {
		for (const index of buckets[tier]) {
			if (remainingBytes <= limits.lowWatermarkBytes) break
			dropped[index] = 1
			remainingBytes -= entries[index].bytes
		}
	}

	const kept: string[] = []
	for (let i = 0; i < entries.length; i++) {
		if (!dropped[i]) kept.push(entries[i].raw)
	}
	return serializeLines(kept)
}

/**
 * App diagnostics are host-owned JSONL in a single file (`logs.jsonl`).
 * Normal flushes append incrementally without reading the file; once size
 * exceeds `highWatermarkBytes`, the file compacts in place to
 * `lowWatermarkBytes` while prioritizing errors and the latest session.
 * Hidden paths are written directly to avoid App hot-reload feedback.
 */
export class AppLogStore {
	private readonly pending = new Map<
		string,
		Array<{ line: string; isError: boolean }>
	>()
	private readonly timers = new Map<string, number>()
	private readonly limits: AppLogRetentionLimits

	constructor(
		private readonly app: Pick<App, 'vault'>,
		private readonly lifecycle: AppLifecycleQueue,
		limits?: Partial<AppLogRetentionLimits>,
	) {
		this.limits = { ...DEFAULT_APP_LOG_LIMITS, ...limits }
		assertValidRetentionLimits(this.limits)
	}

	private path(id: string) {
		return `${appDirectoryPath(id)}/${APP_LOG_FILE}`
	}

	private schedule(id: string) {
		if (this.timers.has(id)) return
		const timer = window.setTimeout(() => {
			this.timers.delete(id)
			void this.flush(id).catch(() => {})
		}, APP_LOG_FLUSH_DELAY_MS)
		this.timers.set(id, timer)
	}

	append(id: string, input: AppLogEvent) {
		appIdSchema.parse(id)
		const event = normalizeEvent(input, this.limits.maxFieldBytes)
		const entry: StoredAppLog = {
			schemaVersion: 1,
			timestamp: Date.now(),
			appId: id,
			...event,
		}
		const line = clampSerializedEntry(entry, this.limits.lowWatermarkBytes)
		const queue = this.pending.get(id) ?? []
		if (queue.length >= MAX_PENDING_LINES_PER_APP) {
			const dropIndex = queue.findIndex((item) => !item.isError)
			queue.splice(dropIndex >= 0 ? dropIndex : 0, 1)
		}
		queue.push({ line, isError: event.level === 'error' })
		this.pending.set(id, queue)
		this.schedule(id)
	}

	private async appendLines(id: string, lines: string[]) {
		// A buffered diagnostic must not resurrect an uninstalled App.
		if (
			!(await this.app.vault.adapter.exists(
				`${appDirectoryPath(id)}/${APP_MANIFEST_FILE}`,
			))
		)
			return
		const path = this.path(id)
		await mkdirsVault(this.app.vault, dirname(path))
		const serialized = serializeLines(lines)
		const incomingBytes = utf8ByteLength(serialized)
		const stat = await this.app.vault.adapter.stat(path)
		const existingBytes = stat?.type === 'file' ? stat.size : 0

		if (existingBytes + incomingBytes <= this.limits.highWatermarkBytes) {
			if (!stat) {
				await this.app.vault.adapter.write(path, serialized)
			} else {
				await this.app.vault.adapter.append(path, serialized)
			}
			return
		}

		if (!stat) {
			await this.app.vault.adapter.write(
				path,
				compactAppLogLines([], lines, this.limits),
			)
			return
		}

		await this.app.vault.adapter.process(path, (content) =>
			compactAppLogLines(splitNonEmptyLines(content), lines, this.limits),
		)
	}

	async flush(id: string) {
		const timer = this.timers.get(id)
		if (timer !== undefined) {
			window.clearTimeout(timer)
			this.timers.delete(id)
		}
		const items = this.pending.get(id)?.splice(0) ?? []
		if (!items.length) return
		const lines = items.map((item) => item.line)
		await this.lifecycle.run(id, async () => {
			try {
				await this.appendLines(id, lines)
			} catch {
				// Diagnostics are best-effort and must not break the App lifecycle.
			}
		})
		if (this.pending.get(id)?.length) this.schedule(id)
	}

	async read(id: string) {
		await this.flush(id)
		return this.lifecycle.run(id, async () => {
			const path = this.path(id)
			try {
				return await readLocalText(this.app.vault, path)
			} catch {
				return ''
			}
		})
	}

	async settle() {
		for (const [id, timer] of this.timers) {
			window.clearTimeout(timer)
			this.timers.delete(id)
		}
		const ids = new Set(this.pending.keys())
		await Promise.allSettled([...ids].map((id) => this.flush(id)))
		await this.lifecycle.settle()
	}
}
