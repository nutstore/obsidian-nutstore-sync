import { describe, expect, it } from 'vitest'
import { extractRetryAfterMs, parseRetryAfter } from './retry-after'

describe('parseRetryAfter', () => {
	it('parses delay-seconds as milliseconds', () => {
		expect(parseRetryAfter('120')).toBe(120_000)
		expect(parseRetryAfter(' 0 ')).toBe(0)
	})

	it('parses an HTTP-date relative to now', () => {
		const now = Date.UTC(2026, 0, 1, 0, 0, 0)
		expect(parseRetryAfter('Thu, 01 Jan 2026 00:02:00 GMT', now)).toBe(120_000)
	})

	it('treats HTTP-dates in the past as ready now', () => {
		const now = Date.UTC(2026, 0, 1, 0, 10, 0)
		expect(parseRetryAfter('Thu, 01 Jan 2026 00:00:00 GMT', now)).toBe(0)
	})

	it('rejects absent or invalid values', () => {
		expect(parseRetryAfter(undefined)).toBeUndefined()
		expect(parseRetryAfter('')).toBeUndefined()
		expect(parseRetryAfter('not-a-date')).toBeUndefined()
		expect(parseRetryAfter('-10')).toBeUndefined()
		expect(parseRetryAfter('10.5')).toBeUndefined()
	})
})

describe('extractRetryAfterMs', () => {
	it('reads a case-insensitive header from a requestUrl error', () => {
		const error = {
			res: { headers: { 'Retry-After': '90' } },
		}
		expect(extractRetryAfterMs(error)).toBe(90_000)
	})

	it('reads a Headers-like response through the cause chain', () => {
		const response = {
			headers: {
				get: (name: string) =>
					name.toLowerCase() === 'retry-after' ? '45' : null,
			},
		}
		const inner = { status: 503, response }
		const error = { cause: inner }
		expect(extractRetryAfterMs(error)).toBe(45_000)
	})

	it('reads array header values and supports direct error headers', () => {
		expect(
			extractRetryAfterMs({
				headers: { 'retry-after': ['60'] },
			}),
		).toBe(60_000)
	})

	it('returns undefined when no valid header is present', () => {
		expect(extractRetryAfterMs(new Error('503 Service Unavailable'))).toBe(
			undefined,
		)
		expect(
			extractRetryAfterMs({ response: { headers: { 'retry-after': 'bad' } } }),
		).toBe(undefined)
	})
})
