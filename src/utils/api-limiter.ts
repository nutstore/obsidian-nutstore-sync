import { Mutex, Semaphore } from 'es-toolkit'
import sleep from './sleep'

export interface RateLimiterSettings {
	maxConcurrent?: number
	minTime?: number
}

function monotonicNow(): number {
	return typeof performance !== 'undefined' &&
		typeof performance.now === 'function'
		? performance.now()
		: Date.now()
}

function normalizeMaxConcurrent(value: number): number {
	if (!Number.isFinite(value)) return 1
	return Math.max(1, Math.floor(value))
}

function normalizeMinTime(value: number): number {
	if (!Number.isFinite(value)) return 0
	return Math.max(0, value)
}

/**
 * Lightweight concurrency + minimum start-interval limiter built on `es-toolkit`'s
 * `Semaphore` and `Mutex`. Replaces `bottleneck` (~59 KB) for Nutstore API pacing.
 */
export class RateLimiter {
	private maxConcurrent: number
	private minTime: number
	private semaphore: Semaphore
	private readonly pacingLock = new Mutex()
	private nextStartAt = 0

	constructor(options: { maxConcurrent: number; minTime: number }) {
		this.maxConcurrent = normalizeMaxConcurrent(options.maxConcurrent)
		this.minTime = normalizeMinTime(options.minTime)
		this.semaphore = new Semaphore(this.maxConcurrent)
	}

	updateSettings(settings: RateLimiterSettings): void {
		if (settings.maxConcurrent !== undefined) {
			const nextMax = normalizeMaxConcurrent(settings.maxConcurrent)
			if (nextMax !== this.maxConcurrent) {
				this.maxConcurrent = nextMax
				this.semaphore = new Semaphore(nextMax)
			}
		}
		if (settings.minTime !== undefined) {
			this.minTime = normalizeMinTime(settings.minTime)
			if (this.minTime === 0) {
				this.nextStartAt = 0
			} else {
				const maxAllowedNext = monotonicNow() + this.minTime
				if (this.nextStartAt > maxAllowedNext) {
					this.nextStartAt = maxAllowedNext
				}
			}
		}
	}

	private async waitForPacingSlot(): Promise<void> {
		if (this.minTime <= 0) return
		await this.pacingLock.acquire()
		try {
			const now = monotonicNow()
			const waitMs = Math.min(this.minTime, Math.max(0, this.nextStartAt - now))
			if (waitMs > 0) {
				await sleep(waitMs)
			}
			this.nextStartAt = monotonicNow() + this.minTime
		} finally {
			this.pacingLock.release()
		}
	}

	async schedule<T>(work: () => Promise<T> | T): Promise<T> {
		const sem = this.semaphore
		await sem.acquire()
		try {
			await this.waitForPacingSlot()
			return await work()
		} finally {
			sem.release()
		}
	}

	wrap<TArgs extends unknown[], TResult>(
		fn: (...args: TArgs) => Promise<TResult> | TResult,
	): (...args: TArgs) => Promise<TResult> {
		return (...args: TArgs) => this.schedule(() => fn(...args))
	}
}

export const apiLimiter = new RateLimiter({
	maxConcurrent: 1,
	minTime: 200,
})
