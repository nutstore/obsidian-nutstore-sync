import { throwIfAborted } from './abort'
import { raceWithAbort } from './abortable'
import { is503Error } from './is-503-error'
import logger from './logger'
import { extractRetryAfterMs } from './retry-after'
import sleep from './sleep'
import type { MaybePromise } from './types'

/** 1 second: first fallback wait when no Retry-After header is provided. */
const DEFAULT_INITIAL_DELAY_MS = 1_000
/** 5 minutes: cap for local exponential backoff. */
const DEFAULT_MAX_DELAY_MS = 5 * 60_000
const DEFAULT_MAX_ATTEMPTS = 5
/** ~24.8 days (2^31 - 1 ms): browser setTimeout max; longer waits are chunked. */
const MAX_TIMER_DELAY_MS = 2_147_483_647

export type Retry503DelaySource = 'retry-after' | 'backoff'

export interface Retry503Options<T> {
	is503Result?: (result: T) => boolean
	/** Extracts the failure carried by a 503 result so its Retry-After can be read. */
	getResultError?: (result: T) => unknown
	signal?: AbortSignal
	throwIfCancelled?: () => void
	onRetry?: (
		attempt: number,
		delayMs: number,
		source: Retry503DelaySource,
	) => void
	initialDelayMs?: number
	maxDelayMs?: number
	maxAttempts?: number
}

async function waitForRetryDelay(delayMs: number, signal?: AbortSignal) {
	let remainingMs = Math.max(0, delayMs)
	do {
		const chunkMs = Math.min(remainingMs, MAX_TIMER_DELAY_MS)
		if (!signal) {
			await sleep(chunkMs)
		} else {
			let timer: number | undefined
			try {
				await raceWithAbort(
					new Promise<void>((resolve) => {
						timer = window.setTimeout(resolve, chunkMs)
					}),
					signal,
				)
			} finally {
				if (timer !== undefined) window.clearTimeout(timer)
			}
		}
		remainingMs -= chunkMs
	} while (remainingMs > 0)
}

/**
 * Retries transient 503 / `ServiceUnAvailable` errors with cancellable exponential
 * backoff. Callers must wrap `apiLimiter.schedule(...)` from the outside so
 * rate-limit slots are released while waiting.
 */
export async function retryWith503Backoff<T>(
	fn: () => MaybePromise<T>,
	options: Retry503Options<T> = {},
): Promise<T> {
	const initialDelayMs = Math.max(
		1,
		options.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS,
	)
	const maxDelayMs = Math.max(
		initialDelayMs,
		options.maxDelayMs ?? DEFAULT_MAX_DELAY_MS,
	)
	const maxAttempts = Math.max(
		0,
		Math.trunc(options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS),
	)
	let attempt = 0
	let delayMs = initialDelayMs

	while (true) {
		throwIfAborted(options.signal)
		options.throwIfCancelled?.()
		let failure: unknown
		try {
			const result = await fn()
			if (attempt >= maxAttempts || !options.is503Result?.(result)) {
				return result
			}
			failure = options.getResultError?.(result)
		} catch (error) {
			if (attempt >= maxAttempts || !is503Error(error)) throw error
			failure = error
		}
		attempt += 1
		const retryAfterMs = extractRetryAfterMs(failure)
		const waitMs = retryAfterMs ?? delayMs
		options.onRetry?.(
			attempt,
			waitMs,
			retryAfterMs === undefined ? 'backoff' : 'retry-after',
		)
		logger.warn(
			`Nutstore 503 Service Unavailable, retry #${attempt} in ${waitMs}ms`,
		)
		await waitForRetryDelay(waitMs, options.signal)
		if (retryAfterMs === undefined) {
			delayMs = Math.min(delayMs * 2, maxDelayMs)
		}
	}
}
