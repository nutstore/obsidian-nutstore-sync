import { throwIfAborted } from './abort'
import { raceWithAbort } from './abortable'
import { is503Error } from './is-503-error'
import logger from './logger'
import sleep from './sleep'
import type { MaybePromise } from './types'

const DEFAULT_INITIAL_DELAY_MS = 1_000
const DEFAULT_MAX_DELAY_MS = 300_000
const DEFAULT_MAX_ATTEMPTS = 5

export interface Retry503Options<T> {
	is503Result?: (result: T) => boolean
	signal?: AbortSignal
	throwIfCancelled?: () => void
	onRetry?: (attempt: number, delayMs: number) => void
	initialDelayMs?: number
	maxDelayMs?: number
	maxAttempts?: number
}

async function waitForRetryDelay(delayMs: number, signal?: AbortSignal) {
	if (!signal) {
		await sleep(delayMs)
		return
	}
	let timer: number | undefined
	try {
		await raceWithAbort(
			new Promise<void>((resolve) => {
				timer = window.setTimeout(resolve, delayMs)
			}),
			signal,
		)
	} finally {
		if (timer !== undefined) window.clearTimeout(timer)
	}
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
		try {
			const result = await fn()
			if (attempt >= maxAttempts || !options.is503Result?.(result)) {
				return result
			}
		} catch (error) {
			if (attempt >= maxAttempts || !is503Error(error)) throw error
		}
		attempt += 1
		options.onRetry?.(attempt, delayMs)
		logger.warn(
			`Nutstore 503 Service Unavailable, retry #${attempt} in ${delayMs}ms`,
		)
		await waitForRetryDelay(delayMs, options.signal)
		delayMs = Math.min(delayMs * 2, maxDelayMs)
	}
}
