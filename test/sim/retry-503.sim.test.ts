import { expect, it } from 'vitest'
import { is503Error } from '~/utils/is-503-error'
import { retryWith503Backoff } from '~/utils/retry-503'

const options = {
	initialDelayMs: 1,
	maxAttempts: 1,
	is503Result: (result: { status: number }) => is503Error(result),
}

it('returns the final throttled result with its record policy intact', async () => {
	const final = { status: 503, skipRecord: true }
	let calls = 0
	const result = await retryWith503Backoff(
		() => (++calls === 1 ? { status: 503 } : final),
		options,
	)
	expect(calls).toBe(2)
	expect(result).toBe(final)
})

it('propagates a final exception after a returned 503 failure', async () => {
	const error = Object.assign(new Error('Unavailable'), { status: 503 })
	let calls = 0
	await expect(
		retryWith503Backoff(() => {
			if (++calls === 1) return { status: 503 }
			throw error
		}, options),
	).rejects.toBe(error)
})
