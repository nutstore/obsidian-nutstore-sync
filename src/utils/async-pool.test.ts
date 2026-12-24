import { createDeferred, flushMicrotasks } from '@test/harness/async-scheduler'
import { describe, expect, it, vi } from 'vitest'
import { runAsyncPool } from './async-pool'

describe('runAsyncPool', () => {
	it('drains work enqueued by results even at concurrency one', async () => {
		const order: string[] = []
		await runAsyncPool(
			['归档📁'],
			async (job) => job,
			(job, enqueue) => {
				order.push(job)
				if (job === '归档📁') enqueue('归档📁/笔记📘.md')
			},
			{ concurrency: 1 },
		)
		expect(order).toEqual(['归档📁', '归档📁/笔记📘.md'])
	})

	it('bounds in-flight work when some jobs block', async () => {
		const gate = createDeferred<void>()
		const first = '归档📁'
		const second = '草稿🌱'
		const third = '已完成📘'
		const run = vi.fn(async (job: string) => {
			await gate.promise
			return job
		})
		const accept = vi.fn()
		const done = runAsyncPool([first, second, third], run, accept, {
			concurrency: 2,
		})
		expect(run.mock.calls).toEqual([[first], [second]])
		expect(accept).not.toHaveBeenCalled()
		gate.resolve()
		await done
		expect(run.mock.calls).toEqual([[first], [second], [third]])
		expect(accept).toHaveBeenCalledTimes(3)
	})

	it('gives a pending timer a turn before starting the next batch', async () => {
		let timerRan = false
		const run = vi.fn(async (job: string) => {
			if (job === '第一批🌿') window.setTimeout(() => (timerRan = true), 0)
			if (job === '第二批🌱') expect(timerRan).toBe(true)
			return job
		})
		await runAsyncPool(['第一批🌿', '第二批🌱'], run, () => {}, {
			concurrency: 1,
			yieldEvery: 1,
		})
		expect(run).toHaveBeenCalledTimes(2)
	})

	it('rejects a fatal job without waiting for another job or consuming its result', async () => {
		const slow = createDeferred<string>()
		const error = new Error('目录不可用📁')
		const run = vi.fn(async (job: string) => {
			if (job === '慢读取📘') return slow.promise
			throw error
		})
		const accept = vi.fn()
		const done = runAsyncPool(['慢读取📘', '故障📁', '仍排队🌱'], run, accept, {
			concurrency: 2,
		})
		try {
			await expect(done).rejects.toBe(error)
			expect(slow.settled).toBe(false)
		} finally {
			slow.resolve('迟到结果📘')
		}
		await flushMicrotasks()
		expect(run).toHaveBeenCalledTimes(2)
		expect(accept).not.toHaveBeenCalled()
	})

	it('does not start work with an already aborted signal', async () => {
		const controller = new AbortController()
		controller.abort()
		const run = vi.fn(async (job: string) => job)
		await expect(
			runAsyncPool(['笔记📘.md'], run, () => {}, { signal: controller.signal }),
		).rejects.toMatchObject({ name: 'AbortError' })
		expect(run).not.toHaveBeenCalled()
	})
})
