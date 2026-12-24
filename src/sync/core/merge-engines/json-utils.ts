import type { JsonValue } from '~/migrations/versioned-types'

export function isPlainObject(
	value: unknown,
): value is Record<string, JsonValue> {
	return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function detectJsonIndent(text: string): string | number | undefined {
	if (!text.includes('\n')) return undefined
	const match = text.match(/\n([\t ]+)\S/)
	if (!match) return 2
	return match[1].startsWith('\t') ? '\t' : match[1].length
}
