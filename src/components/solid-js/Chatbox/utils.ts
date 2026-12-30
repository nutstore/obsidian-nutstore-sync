import type { SystemNotificationData } from '~/migrations/versioned-types'
import type { ChatDisplayToolCallBlock, ChatRunState } from '~/ai/chat/types'
export { formatDuration } from '~/utils/format-duration'
import { describeMemoryEdit } from '~/ai/memory/memory-note'
import { t } from '../i18n'

function formatTimeFallback(timestamp: number) {
	const date = new Date(timestamp)
	const pad = (value: number) => String(value).padStart(2, '0')
	return `${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function formatTime(timestamp: number | null | undefined) {
	if (timestamp == null) return ''
	try {
		if (
			typeof Intl !== 'undefined' &&
			typeof Intl.DateTimeFormat === 'function'
		) {
			return new Intl.DateTimeFormat(undefined, {
				month: '2-digit',
				day: '2-digit',
				hour: '2-digit',
				minute: '2-digit',
			}).format(timestamp)
		}
	} catch {
		// Fall back for old or partial WebView Intl implementations.
	}
	return formatTimeFallback(timestamp)
}

interface ChatInputKeyEvent {
	key: string
	shiftKey: boolean
	isComposing: boolean
	/** V162 WebKit/IME composition sentinel. */
	keyCode: number
}

export function shouldSubmitChatInput(
	event: ChatInputKeyEvent,
	compositionActive: boolean,
) {
	return (
		event.key === 'Enter' &&
		!event.shiftKey &&
		!compositionActive &&
		!event.isComposing &&
		event.keyCode !== 229
	)
}

export function formatUsage(input?: number, output?: number, total?: number) {
	if (
		typeof input !== 'number' &&
		typeof output !== 'number' &&
		typeof total !== 'number'
	) {
		return ''
	}
	const parts = []
	if (typeof total === 'number') {
		parts.push(`Tokens: ${total}`)
	}
	if (typeof input === 'number') {
		parts.push(`↑${input}`)
	}
	if (typeof output === 'number') {
		parts.push(`↓${output}`)
	}
	return parts.join(' ')
}

export function formatToolResult(
	toolCall: ChatDisplayToolCallBlock['toolCall'],
) {
	if (toolCall.state === 'output-error') return toolCall.errorText
	if (toolCall.state !== 'output-available') return ''
	return typeof toolCall.output === 'string'
		? toolCall.output
		: (JSON.stringify(toolCall.output, null, 2) ?? String(toolCall.output))
}

export function toolCallPurpose(
	toolCall: ChatDisplayToolCallBlock['toolCall'],
) {
	const input = toolCall.input
	if (input && typeof input === 'object' && !Array.isArray(input)) {
		const purpose = (input as Record<string, unknown>).purpose
		if (typeof purpose === 'string' && purpose.trim() !== '') {
			return purpose.trim()
		}
	}
	return undefined
}

function memoryToolTitle(input: unknown, output?: unknown) {
	if (!input || typeof input !== 'object' || Array.isArray(input)) return
	const strings = (value: unknown) =>
		Array.isArray(value)
			? value.filter((item): item is string => typeof item === 'string')
			: []
	const { remember, forget } = input as Record<string, unknown>
	const result =
		output && typeof output === 'object' && !Array.isArray(output)
			? (output as Record<string, unknown>)
			: undefined
	const title = describeMemoryEdit(
		{
			remember: strings(remember),
			forget: strings(result?.forgotten ?? forget),
		},
		(action) =>
			action === 'remember'
				? t('chatbox.memory.remember')
				: t('chatbox.memory.forget'),
	)
	return title || undefined
}

export function toolCallDisplayTitle(
	toolCall: ChatDisplayToolCallBlock['toolCall'],
) {
	return (
		toolCallPurpose(toolCall) ??
		(toolCall.toolName === 'memory'
			? memoryToolTitle(
					toolCall.input,
					toolCall.state === 'output-available' ? toolCall.output : undefined,
				)
			: undefined) ??
		toolCall.toolName
	)
}

export function fencedCode(language: string, value: string) {
	let longestBacktickRun = 0
	for (const match of value.matchAll(/`+/g)) {
		if (match[0].length > longestBacktickRun) {
			longestBacktickRun = match[0].length
		}
	}
	const fence = '`'.repeat(Math.max(3, longestBacktickRun + 1))
	return `${fence}${language}\n${value}\n${fence}`
}

export function stringifyJsonValue(value: unknown) {
	try {
		return JSON.stringify(value ?? {}, null, 2)
	} catch {
		return value instanceof Error ? value.message : '[Unserializable value]'
	}
}

export function formatToolDetailsMarkdown(params?: unknown, result?: string) {
	const sections: string[] = []
	if (params !== undefined) {
		sections.push(
			`${t('chatbox.ui.labels.params')}:\n\n${formatToolParamsMarkdown(params)}`,
		)
	}
	const resultText = result?.trim()

	if (resultText) {
		sections.push(
			`${t('chatbox.ui.labels.result')}:\n\n${formatToolResultMarkdown(resultText)}`,
		)
	}

	return sections.join('\n\n')
}

export function formatToolParamsMarkdown(params: unknown) {
	return fencedCode('json', stringifyJsonValue(params))
}

export function formatToolResultMarkdown(result: string) {
	return fencedCode('text', result.trim())
}

export function formatSystemNotificationMarkdown(
	notification: SystemNotificationData,
) {
	if (
		notification.kind === 'agent-message' ||
		notification.kind === 'followup-task'
	) {
		return [
			t(
				notification.kind === 'agent-message'
					? 'chatbox.ui.labels.agentMessage'
					: 'chatbox.ui.labels.followupTask',
			),
			`${t('chatbox.ui.labels.sender')}: ${notification.sender} → ${t('chatbox.ui.labels.recipient')}: ${notification.recipient}`,
			fencedCode('text', notification.message),
		].join('\n\n')
	}
	return fencedCode('json', stringifyJsonValue(notification))
}

/** Characters kept in a collapsed reasoning header; the rest stays in the body. */
const REASONING_PREVIEW_LIMIT = 200

/**
 * Code points that modify the character before them, so they cannot start a
 * preview: combining diacritics and the emoji joiner/variation selectors.
 */
function isTrailingMark(code: number) {
	return (
		(code >= 0x0300 && code <= 0x036f) ||
		code === 0x200d ||
		code === 0xfe0e ||
		code === 0xfe0f
	)
}

/**
 * Tail window of streamed reasoning, for its single-line collapsed header.
 *
 * The header renders one nowrap line, so handing it the whole text makes every
 * streamed frame lay out and bidi-resolve tens of kilobytes on the main thread.
 * A fixed window bounds that cost; CSS (`direction: rtl` on
 * `.chatbox-collapsible-preview`) still trims the window to the available width
 * on narrow screens.
 *
 * The window starts on a code point boundary: a cut inside a surrogate pair or
 * inside a joiner/variation-selector sequence renders a replacement glyph and a
 * stray modifier where the preview begins. Whitespace exposed by the cut is
 * skipped for the same reason - it would only shift the visible tail rightwards.
 */
export function reasoningPreview(
	text: string | undefined,
	limit = REASONING_PREVIEW_LIMIT,
) {
	if (!text) return ''
	if (text.length <= limit) return text
	let start = text.length - limit
	while (start < text.length) {
		const code = text.charCodeAt(start)
		// A low surrogate means the cut split a pair: drop the orphaned half.
		const orphanedHalf = code >= 0xdc00 && code <= 0xdfff
		if (!orphanedHalf && !isTrailingMark(code) && text[start].trim()) break
		start += 1
	}
	return text.slice(start)
}

export function runStateLabel(runState: ChatRunState) {
	switch (runState) {
		case 'thinking':
			return t('chatbox.ui.states.thinking')
		case 'compressing':
			return t('chatbox.ui.states.compressing')
		case 'waiting_for_agents':
			return t('chatbox.ui.states.agentWaiting')
		case 'waiting_for_tools':
			return t('chatbox.ui.states.processingTools')
		default:
			return ''
	}
}
