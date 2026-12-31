function parseRetryAfterValue(
	value: string | null | undefined,
	now: number,
): number | undefined {
	const trimmed = value?.trim()
	if (!trimmed) return undefined
	if (/^\d+$/.test(trimmed)) {
		const seconds = Number(trimmed)
		if (!Number.isSafeInteger(seconds)) return undefined
		const delayMs = seconds * 1000
		return Number.isSafeInteger(delayMs) ? delayMs : undefined
	}
	// HTTP-date forms always contain month/day names, unlike numeric Date.parse inputs.
	if (!/[a-z]/i.test(trimmed)) return undefined
	const timestamp = Date.parse(trimmed)
	if (!Number.isFinite(timestamp)) return undefined
	return Math.max(0, timestamp - now)
}

/** Parses an RFC 9110 `Retry-After` value into milliseconds from `now`. */
export function parseRetryAfter(
	value: string | null | undefined,
	now = Date.now(),
): number | undefined {
	return parseRetryAfterValue(value, now)
}

function readHeader(headers: unknown, name: string): string | undefined {
	if (typeof headers !== 'object' || headers === null) return undefined
	const getHeader = Reflect.get(headers, 'get')
	if (typeof getHeader === 'function') {
		const value = Reflect.apply(getHeader, headers, [name])
		if (typeof value === 'string') return value
	}
	for (const key of Object.keys(headers)) {
		if (key.toLowerCase() !== name) continue
		const value = Reflect.get(headers, key)
		if (typeof value === 'string') return value
		if (Array.isArray(value) && typeof value[0] === 'string') return value[0]
	}
	return undefined
}

function readResponseRetryAfter(
	response: unknown,
	now: number,
): number | undefined {
	if (typeof response !== 'object' || response === null) return undefined
	return parseRetryAfterValue(
		readHeader(Reflect.get(response, 'headers'), 'retry-after'),
		now,
	)
}

/**
 * Reads `Retry-After` from an error, its response wrappers, or any `cause`
 * chain. Returns a delay in milliseconds, or undefined when absent/invalid.
 */
export function extractRetryAfterMs(
	error: unknown,
	now = Date.now(),
): number | undefined {
	let current: unknown = error
	const seen = new Set<unknown>()
	while (current !== undefined && current !== null && !seen.has(current)) {
		seen.add(current)
		if (typeof current !== 'object') break
		for (const candidate of [
			current,
			Reflect.get(current, 'res'),
			Reflect.get(current, 'response'),
		]) {
			const delayMs = readResponseRetryAfter(candidate, now)
			if (delayMs !== undefined) return delayMs
		}
		current = Reflect.get(current, 'cause')
	}
	return undefined
}
