import { throwIfAborted } from './abort'

export interface AsyncPoolOptions {
	/** Maximum in-flight work. Defaults to 32. */
	concurrency?: number
	/** Allow a macrotask after this many completions while work is queued. Defaults to 256. */
	yieldEvery?: number
	signal?: AbortSignal
}

function positiveInt(value: number | undefined, fallback: number): number {
	return value === undefined || !Number.isFinite(value)
		? fallback
		: Math.max(1, Math.floor(value))
}

/**
 * Compute results concurrently and accept them synchronously. Only the result
 * handler can commit effects or enqueue more work; never await a child from
 * inside its parent. Aborting or failing closes the pool immediately: work
 * already in flight is observed but its late results cannot be accepted.
 */
export async function runAsyncPool<Job, Result>(
	initial: readonly Job[],
	run: (job: Job) => Promise<Result>,
	accept: (result: Result, enqueue: (job: Job) => void) => void,
	options: AsyncPoolOptions = {},
): Promise<void> {
	const { signal } = options
	throwIfAborted(signal)
	const concurrency = positiveInt(options.concurrency, 32)
	const yieldEvery = positiveInt(options.yieldEvery, 256)

	return new Promise<void>((resolve, reject) => {
		const queue = [...initial]
		let head = 0
		let active = 0
		let completedSinceYield = 0
		let yieldTimer: number | undefined
		let closed = false

		function close() {
			closed = true
			queue.length = 0
			if (yieldTimer !== undefined) window.clearTimeout(yieldTimer)
			signal?.removeEventListener('abort', onAbort)
		}

		function fail(error: unknown) {
			if (closed) return
			close()
			reject(
				error instanceof Error
					? error
					: new Error('Async job failed', { cause: error }),
			)
		}

		function onAbort() {
			try {
				throwIfAborted(signal)
			} catch (error) {
				fail(error)
			}
		}

		function drain() {
			if (closed) return
			if (head === queue.length && active === 0) {
				close()
				resolve()
				return
			}
			if (yieldTimer !== undefined) return
			while (!closed && head < queue.length && active < concurrency) {
				const job = queue[head++]
				if (head >= 1024 && head * 2 >= queue.length) {
					queue.splice(0, head)
					head = 0
				}
				active++
				void execute(job)
			}
		}

		async function execute(job: Job) {
			try {
				const result = await run(job)
				if (closed) return
				let accepting = true
				try {
					accept(result, (child) => {
						if (accepting && !closed) queue.push(child)
					})
				} finally {
					accepting = false
				}
				if (closed || yieldTimer !== undefined) return
				if (++completedSinceYield >= yieldEvery && head < queue.length) {
					yieldTimer = window.setTimeout(() => {
						yieldTimer = undefined
						completedSinceYield = 0
						drain()
					}, 0)
				}
			} catch (error) {
				fail(error)
			} finally {
				active--
				drain()
			}
		}

		signal?.addEventListener('abort', onAbort, { once: true })
		drain()
	})
}
