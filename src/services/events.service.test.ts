import { describe, expect, it, vi } from 'vitest'
import { emitEndSync } from '~/events'
import type { ScanIssue } from '~/sync/scope'
import EventsService from './events.service'
import { StatusService } from './status.service'

const issue = (path: string): ScanIssue => ({
	path,
	operation: 'list',
	cause: new Error('Unavailable 暂不可用🌿'),
})

describe('EventsService sync end', () => {
	it('counts failed tasks and unreadable paths together in the status bar', () => {
		const plugin = {
			sync: {
				status: { setLastSyncTime: vi.fn(), updateSyncStatus: vi.fn() },
			},
		}
		const service = new EventsService(plugin as never)
		service.onload()
		emitEndSync({
			failedCount: 1,
			showNotice: false,
			scanIssues: [issue('Notes 笔记🌱/Section'), issue('Archive/資料📘')],
		})
		expect(plugin.sync.status.setLastSyncTime).toHaveBeenCalledWith(
			expect.any(Number),
			3,
		)
		service.onunload()
	})
})

it('retires the previous completion clock when another status takes its place', () => {
	vi.useFakeTimers()
	const setText = vi.fn()
	const service = new StatusService({
		addStatusBarItem: () => ({
			createEl: () => ({ setText, addEventListener: vi.fn() }),
			remove: vi.fn(),
		}),
	} as never)
	try {
		service.onload()
		service.setLastSyncTime(Date.now())
		vi.advanceTimersByTime(60_000)
		expect(setText).toHaveBeenCalledTimes(2)
		service.updateSyncStatus({ text: '正在同步 笔记 🌱' })
		vi.advanceTimersByTime(120_000)
		expect(setText).toHaveBeenLastCalledWith('正在同步 笔记 🌱')
		expect(vi.getTimerCount()).toBe(0)
	} finally {
		service.onunload()
		vi.useRealTimers()
	}
})
