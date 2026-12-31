import { afterEach, describe, expect, it, vi } from 'vitest'
import { is503Error } from './is-503-error'
import { retryWith503Backoff } from './retry-503'

afterEach(() => {
	vi.useRealTimers()
	vi.restoreAllMocks()
})

describe('retryWith503Backoff', () => {
	it('stops retrying 503 errors once maxAttempts is exhausted', async () => {
		vi.useFakeTimers()
		let calls = 0
		const retries: number[] = []
		const error503 = Object.assign(new Error('503 Service Unavailable 🌱'), {
			status: 503,
		})

		const run = retryWith503Backoff(
			async () => {
				calls += 1
				throw error503
			},
			{
				initialDelayMs: 10,
				maxDelayMs: 20,
				maxAttempts: 2,
				onRetry: (attempt) => {
					retries.push(attempt)
				},
			},
		)

		const assertion = expect(run).rejects.toThrow('503 Service Unavailable 🌱')
		await vi.advanceTimersByTimeAsync(100)
		await assertion
		expect(calls).toBe(3)
		expect(retries).toEqual([1, 2])
	})

	it('aborts the backoff wait immediately when the signal aborts', async () => {
		vi.useFakeTimers()
		const controller = new AbortController()
		let calls = 0
		const error503 = Object.assign(new Error('503 Service Unavailable 🌱'), {
			status: 503,
		})

		const run = retryWith503Backoff(
			async () => {
				calls += 1
				throw error503
			},
			{
				signal: controller.signal,
				initialDelayMs: 60_000,
				maxAttempts: 3,
			},
		)

		const assertion = expect(run).rejects.toMatchObject({ name: 'AbortError' })
		await vi.advanceTimersByTimeAsync(0)
		expect(calls).toBe(1)
		expect(vi.getTimerCount()).toBe(1)
		controller.abort()
		await assertion
		expect(calls).toBe(1)
		expect(vi.getTimerCount()).toBe(0)
	})

	it('uses Retry-After instead of the local backoff without capping it', async () => {
		vi.useFakeTimers()
		let calls = 0
		const retries: Array<[number, number, string]> = []
		const error503 = Object.assign(new Error('503 Service Unavailable 🌱'), {
			status: 503,
			response: {
				headers: {
					get: (name: string) =>
						name.toLowerCase() === 'retry-after' ? '120' : null,
				},
			},
		})

		const run = retryWith503Backoff(
			async () => {
				calls += 1
				if (calls === 1) throw error503
				return 'ok'
			},
			{
				initialDelayMs: 10,
				maxDelayMs: 20,
				maxAttempts: 1,
				onRetry: (attempt, delayMs, source) => {
					retries.push([attempt, delayMs, source])
				},
			},
		)

		const assertion = expect(run).resolves.toBe('ok')
		await vi.advanceTimersByTimeAsync(119_999)
		expect(calls).toBe(1)
		await vi.advanceTimersByTimeAsync(1)
		await assertion
		expect(calls).toBe(2)
		expect(retries).toEqual([[1, 120_000, 'retry-after']])
	})

	it('reads Retry-After from a returned 503 task failure', async () => {
		vi.useFakeTimers()
		type Result = { success: true } | { success: false; error: Error }
		const error503 = Object.assign(new Error('503 Service Unavailable 🌱'), {
			status: 503,
			res: { headers: { 'retry-after': '300' } },
		})
		const failure: Result = { success: false, error: error503 }
		const final: Result = { success: true }
		let calls = 0
		const retries: Array<[number, number, string]> = []

		const run = retryWith503Backoff<Result>(
			async () => {
				calls += 1
				return calls === 1 ? failure : final
			},
			{
				is503Result: (result) => !result.success && is503Error(result.error),
				getResultError: (result) => (result.success ? undefined : result.error),
				initialDelayMs: 1_000,
				maxDelayMs: 1_000,
				maxAttempts: 1,
				onRetry: (attempt, delayMs, source) => {
					retries.push([attempt, delayMs, source])
				},
			},
		)

		const assertion = expect(run).resolves.toBe(final)
		await vi.advanceTimersByTimeAsync(299_999)
		expect(calls).toBe(1)
		await vi.advanceTimersByTimeAsync(1)
		await assertion
		expect(calls).toBe(2)
		expect(retries).toEqual([[1, 300_000, 'retry-after']])
	})
})
