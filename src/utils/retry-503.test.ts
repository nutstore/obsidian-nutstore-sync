import { afterEach, describe, expect, it, vi } from 'vitest'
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
})
