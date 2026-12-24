import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { flushUntil } from '@test/harness/async-scheduler'
import { obsidianRuntime } from '@test/obsidian-runtime'
import type NutstorePlugin from '~/index'
import { DEFAULT_LOCAL_SETTINGS, DEFAULT_SETTINGS } from '~/settings'
import type { SyncSelection } from '~/settings/types'
import { ModuleLifecycle } from '~/modules/lifecycle'
import { emitCancelSync } from '~/events'
import { SyncStartMode, type SyncStartResult } from '~/sync'
import SyncExecutorService from './sync-executor.service'
import GcService from './gc.service'

const { start, construct, notice } = vi.hoisted(() => ({
	start: vi.fn(),
	construct: vi.fn(),
	notice: vi.fn(),
}))
vi.mock('~/sync', () => ({
	SyncStartMode: { AUTO_SYNC: 'auto', MANUAL_SYNC: 'manual' },
	NutstoreSync: class {
		constructor(...args: unknown[]) {
			construct(...args)
		}
		start = start
	},
}))
vi.mock('~/sync/log', () => ({
	getSyncPolicyLabel: () => 'two-way',
	getSyncTriggerLabel: () => 'auto',
}))

beforeEach(() => {
	vi.clearAllMocks()
	obsidianRuntime.reset()
	obsidianRuntime.onNotice = ({ message }) => notice(message)
	start.mockResolvedValue({
		completed: true,
		failedCount: 0,
		ranTasks: true,
	})
})

afterEach(() => {
	obsidianRuntime.reset()
})

function fixture(configDir = '.settings-设置-🌿') {
	const runBlobGc = vi.fn(async () => ({ ok: true, deletedCount: 0 }))
	const getToken = vi.fn(async () => 'test-only-token')
	const getRemoteAccountId = vi.fn(async () => 'neutral-account')
	const createWebDAVClient = vi.fn(async () => ({}))
	const connection = {
		account: 'neutral-account',
		loginMode: 'manual' as const,
		nutstoreEnterpriseBaseUrl: '',
		credential: 'neutral-credential',
		ssoCredentials: undefined,
	}
	const plugin = {
		settings: structuredClone(DEFAULT_SETTINGS),
		localSettings: structuredClone(DEFAULT_LOCAL_SETTINGS),
		remoteBaseDir: 'Notes 中性🌱',
		app: {
			workspace: { layoutReady: true },
			vault: { adapter: {}, configDir },
		},
		isAccountConfigured: () => true,
		getConnectionSnapshot: () => connection,
		getToken,
		getRemoteAccountId,
		sync: {
			ribbon: { update: vi.fn() },
			gc: { isRunningNow: () => false, runBlobGc },
			webdav: { createWebDAVClient },
		},
	} as unknown as NutstorePlugin
	const executor = new SyncExecutorService(plugin)
	Object.assign(plugin.sync, {
		lifecycle: new ModuleLifecycle(
			() => {},
			() => executor.stop(),
		),
	})
	return {
		plugin,
		executor,
		connection,
		getToken,
		getRemoteAccountId,
		createWebDAVClient,
		runBlobGc,
	}
}

describe('synchronization execution gate', () => {
	it('honors cancellation in the same tick and releases the ribbon and the executor together', async () => {
		const f = fixture()
		await f.plugin.sync.lifecycle.update(true)
		const observed: boolean[] = []
		vi.mocked(f.plugin.sync.ribbon.update).mockImplementation(() => {
			observed.push(f.executor.isRunning())
		})
		const work = f.executor.executeSync({ mode: SyncStartMode.MANUAL_SYNC })
		emitCancelSync()
		expect(await work).toBe(false)
		expect(f.getToken).not.toHaveBeenCalled()
		expect(observed).toEqual([true, false])
	})

	it('lets a new sync take precedence even while GC is acquiring its lock', async () => {
		const f = fixture()
		const gc = new GcService(f.plugin)
		Object.assign(f.plugin.sync, { executor: f.executor, gc })
		await f.plugin.sync.lifecycle.update(true)
		start.mockResolvedValueOnce({
			completed: true,
			failedCount: 0,
			ranTasks: false,
		})
		const collecting = gc.runBlobGc()
		const syncing = f.executor.executeSync({ mode: SyncStartMode.MANUAL_SYNC })
		expect(await collecting).toEqual({ ok: false, reason: 'cancelled' })
		expect(await syncing).toBe(true)
		expect(gc.isRunningNow()).toBe(false)
	})

	it('stops preparation cancelled by the user before constructing a sync', async () => {
		const f = fixture()
		let finish!: (value: string) => void
		f.getToken.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finish = resolve
				}),
		)
		await f.plugin.sync.lifecycle.update(true)
		const work = f.executor.executeSync({ mode: SyncStartMode.MANUAL_SYNC })
		await flushUntil(() => expect(f.getToken).toHaveBeenCalledOnce())
		emitCancelSync()
		finish('neutral-token')
		expect(await work).toBe(false)
		expect(construct).not.toHaveBeenCalled()
		expect(f.executor.isRunning()).toBe(false)
		expect(
			await f.executor.executeSync({ mode: SyncStartMode.MANUAL_SYNC }),
		).toBe(true)
	})

	it('blocks further I/O after cancellation and releases the run only when current work settles', async () => {
		const f = fixture()
		let finish!: (value: SyncStartResult) => void
		start.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finish = resolve
				}),
		)
		await f.plugin.sync.lifecycle.update(true)
		const work = f.executor.executeSync({ mode: SyncStartMode.MANUAL_SYNC })
		await flushUntil(() => expect(start).toHaveBeenCalledOnce())
		const options = construct.mock.calls[0][1] as { signal: AbortSignal }
		emitCancelSync()
		expect(options.signal.aborted).toBe(true)
		expect(f.executor.isRunning()).toBe(true)
		expect(
			await f.executor.executeSync({ mode: SyncStartMode.MANUAL_SYNC }),
		).toBe(false)
		expect(start).toHaveBeenCalledOnce()
		finish({
			completed: false,
			failedCount: 0,
			ranTasks: false,
		})
		expect(await work).toBe(false)
		expect(f.executor.isRunning()).toBe(false)
		expect(f.runBlobGc).not.toHaveBeenCalled()
		expect(
			await f.executor.executeSync({ mode: SyncStartMode.MANUAL_SYNC }),
		).toBe(true)
		expect(start).toHaveBeenCalledTimes(2)
	})

	it('uses a manual selection without changing defaults or leaking into the next sync', async () => {
		const f = fixture()
		await f.plugin.sync.lifecycle.update(true)
		const selection = {
			syncPolicy: 'two-way',
			conflictStrategy: 'server-priority',
		} as SyncSelection
		const defaults = structuredClone(f.plugin.settings)
		expect(
			await f.executor.executeSync({
				mode: SyncStartMode.MANUAL_SYNC,
				...selection,
			}),
		).toBe(true)
		expect(construct).toHaveBeenLastCalledWith(
			f.plugin,
			expect.objectContaining({
				mode: SyncStartMode.MANUAL_SYNC,
				syncPolicy: selection.syncPolicy,
				conflictStrategy: selection.conflictStrategy,
				remoteBaseDir: 'Notes 中性🌱',
			}),
		)
		expect(start).toHaveBeenCalledOnce()
		expect(f.plugin.settings).toEqual(defaults)
		await f.executor.executeSync({ mode: SyncStartMode.AUTO_SYNC })
		expect(construct).toHaveBeenLastCalledWith(
			f.plugin,
			expect.objectContaining({ conflictStrategy: defaults.conflictStrategy }),
		)
	})

	it('uses one credential snapshot for the token, account, and WebDAV client', async () => {
		const f = fixture()
		await f.plugin.sync.lifecycle.update(true)
		expect(
			await f.executor.executeSync({ mode: SyncStartMode.MANUAL_SYNC }),
		).toBe(true)
		expect(f.getToken).toHaveBeenCalledWith(f.connection)
		expect(f.getRemoteAccountId).toHaveBeenCalledWith(f.connection)
		expect(f.createWebDAVClient).toHaveBeenCalledWith(
			expect.any(Function),
			f.connection,
		)
	})

	it.each([SyncStartMode.AUTO_SYNC, SyncStartMode.MANUAL_SYNC])(
		'rejects %s before host readiness and allows a later request',
		async (mode) => {
			const f = fixture()
			f.plugin.app.workspace.layoutReady = false
			await f.plugin.sync.lifecycle.update(true)
			expect(await f.executor.executeSync({ mode })).toBe(false)
			expect(f.getToken).not.toHaveBeenCalled()
			expect(construct).not.toHaveBeenCalled()
			f.plugin.app.workspace.layoutReady = true
			expect(await f.executor.executeSync({ mode })).toBe(true)
			expect(start).toHaveBeenCalledOnce()
		},
	)

	it.each(['.settings-设置-🌿', '.preferences-偏好-🌱'])(
		'uses the actual vault directory for pruning notices and synchronization (%s)',
		async (configDir) => {
			const f = fixture(configDir)
			f.plugin.settings.configDirSyncMode = 'all'
			f.plugin.settings.filterRules.rules = [
				{ expr: configDir, options: { caseSensitive: true }, type: 'exclude' },
			]
			await f.plugin.sync.lifecycle.update(true)
			expect(
				await f.executor.executeSync({ mode: SyncStartMode.MANUAL_SYNC }),
			).toBe(true)
			expect(notice).toHaveBeenCalledOnce()
			expect(notice).toHaveBeenCalledWith(expect.stringContaining(configDir))
			expect(construct).toHaveBeenLastCalledWith(
				f.plugin,
				expect.objectContaining({
					vault: expect.objectContaining({ configDir }),
				}),
			)

			// A later include cancels pruning; the earlier exclusion alone
			// must not keep producing a warning on subsequent syncs.
			f.plugin.settings.filterRules.rules.push({
				expr: configDir,
				options: { caseSensitive: true },
				type: 'include',
			})
			notice.mockClear()
			expect(
				await f.executor.executeSync({ mode: SyncStartMode.MANUAL_SYNC }),
			).toBe(true)
			expect(notice).not.toHaveBeenCalled()
		},
	)

	it('reads the current directory again after the host configuration changes', async () => {
		const f = fixture('.settings-旧-🌿')
		f.plugin.settings.configDirSyncMode = 'all'
		f.plugin.settings.filterRules.rules = [
			{
				expr: '.settings-旧-🌿',
				options: { caseSensitive: true },
				type: 'exclude',
			},
		]
		await f.plugin.sync.lifecycle.update(true)
		await f.executor.executeSync({ mode: SyncStartMode.MANUAL_SYNC })
		expect(notice).toHaveBeenCalledOnce()
		f.plugin.app.vault.configDir = '.settings-新-🌱'
		notice.mockClear()
		await f.executor.executeSync({ mode: SyncStartMode.MANUAL_SYNC })
		expect(notice).not.toHaveBeenCalled()
		expect(construct).toHaveBeenLastCalledWith(
			f.plugin,
			expect.objectContaining({
				vault: expect.objectContaining({ configDir: '.settings-新-🌱' }),
			}),
		)
	})

	it('does not immediately restart an unsuccessful round from a queued request', async () => {
		const f = fixture()
		let finish!: (result: SyncStartResult) => void
		start.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finish = resolve
				}),
		)
		await f.plugin.sync.lifecycle.update(true)
		const running = f.executor.executeSync({ mode: SyncStartMode.AUTO_SYNC })
		await flushUntil(() => expect(start).toHaveBeenCalledOnce())
		await f.executor.executeSync({ mode: SyncStartMode.AUTO_SYNC })
		finish({
			completed: false,
			failedCount: 0,
			ranTasks: false,
		})
		expect(await running).toBe(false)
		expect(f.executor.isRunning()).toBe(false)
		expect(f.runBlobGc).not.toHaveBeenCalled()
		expect(start).toHaveBeenCalledOnce()
		expect(
			await f.executor.executeSync({ mode: SyncStartMode.AUTO_SYNC }),
		).toBe(true)
		expect(start).toHaveBeenCalledTimes(2)
	})

	it('suppresses automatic and manual runs until a remote rate limit expires', async () => {
		const f = fixture()
		const now = Date.now()
		const clock = vi.spyOn(Date, 'now').mockReturnValue(now)
		try {
			await f.plugin.sync.lifecycle.update(true)
			start.mockResolvedValueOnce({
				completed: false,
				failedCount: 0,
				ranTasks: false,
				rateLimitedUntil: now + 60_000,
			})

			expect(
				await f.executor.executeSync({ mode: SyncStartMode.AUTO_SYNC }),
			).toBe(false)
			expect(start).toHaveBeenCalledOnce()

			notice.mockClear()
			expect(
				await f.executor.executeSync({ mode: SyncStartMode.AUTO_SYNC }),
			).toBe(false)
			expect(start).toHaveBeenCalledOnce()
			expect(notice).not.toHaveBeenCalled()

			expect(
				await f.executor.executeSync({ mode: SyncStartMode.MANUAL_SYNC }),
			).toBe(false)
			expect(start).toHaveBeenCalledOnce()
			expect(notice).toHaveBeenCalledOnce()

			clock.mockReturnValue(now + 60_000)
			expect(
				await f.executor.executeSync({ mode: SyncStartMode.AUTO_SYNC }),
			).toBe(true)
			expect(start).toHaveBeenCalledTimes(2)
		} finally {
			clock.mockRestore()
		}
	})

	it('accepts a completed empty round without running post-sync GC', async () => {
		const f = fixture()
		let finish!: (result: SyncStartResult) => void
		start.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finish = resolve
				}),
		)
		await f.plugin.sync.lifecycle.update(true)
		const running = f.executor.executeSync({ mode: SyncStartMode.AUTO_SYNC })
		await flushUntil(() => expect(start).toHaveBeenCalledOnce())

		finish({
			completed: true,
			failedCount: 0,
			ranTasks: false,
		})

		expect(await running).toBe(true)
		expect(f.executor.isRunning()).toBe(false)
		expect(f.runBlobGc).not.toHaveBeenCalled()
	})

	it('does not report success when a run left failed tasks', async () => {
		const f = fixture()
		await f.plugin.sync.lifecycle.update(true)
		start.mockResolvedValueOnce({
			completed: true,
			failedCount: 2,
			ranTasks: true,
		})
		expect(
			await f.executor.executeSync({ mode: SyncStartMode.MANUAL_SYNC }),
		).toBe(false)
	})

	it('drains a queued auto-sync after a completed empty round', async () => {
		const f = fixture()
		const finishes: ((result: SyncStartResult) => void)[] = []
		start.mockImplementation(
			() =>
				new Promise((resolve) => {
					finishes.push(resolve)
				}),
		)
		await f.plugin.sync.lifecycle.update(true)
		const running = f.executor.executeSync({ mode: SyncStartMode.AUTO_SYNC })
		await flushUntil(() => expect(start).toHaveBeenCalledOnce())
		await f.executor.executeSync({ mode: SyncStartMode.AUTO_SYNC })
		await f.executor.executeSync({ mode: SyncStartMode.AUTO_SYNC })
		await f.executor.executeSync({ mode: SyncStartMode.AUTO_SYNC })

		finishes[0]({
			completed: true,
			failedCount: 0,
			ranTasks: false,
		})
		await flushUntil(() => expect(start).toHaveBeenCalledTimes(2))
		expect(await running).toBe(true)

		finishes[1]({
			completed: true,
			failedCount: 0,
			ranTasks: false,
		})
		await flushUntil(() => expect(f.executor.isRunning()).toBe(false))
		expect(f.runBlobGc).not.toHaveBeenCalled()
	})

	it('refuses cold disabled requests before accessing credentials or showing notices', async () => {
		const f = fixture()
		expect(
			await f.executor.executeSync({ mode: SyncStartMode.MANUAL_SYNC }),
		).toBe(false)
		expect(f.getToken).not.toHaveBeenCalled()
		expect(construct).not.toHaveBeenCalled()
		expect(notice).not.toHaveBeenCalled()
	})

	it('cancels preparation even before a synchronization object subscribes to cancellation', async () => {
		const f = fixture()
		let token!: (value: string) => void
		f.getToken.mockImplementation(
			() =>
				new Promise((resolve) => {
					token = resolve
				}),
		)
		await f.plugin.sync.lifecycle.update(true)
		const work = f.executor.executeSync({ mode: SyncStartMode.AUTO_SYNC })
		await flushUntil(() => expect(f.getToken).toHaveBeenCalledOnce())
		await f.plugin.sync.lifecycle.update(false)
		token('test-only-late-token')
		expect(await work).toBe(false)
		expect(construct).not.toHaveBeenCalled()
		expect(f.runBlobGc).not.toHaveBeenCalled()
	})

	it('discards queued auto-sync and post-sync GC when a running sync is disabled', async () => {
		const f = fixture()
		let finish!: (result: SyncStartResult) => void
		start.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					finish = resolve
				}),
		)
		await f.plugin.sync.lifecycle.update(true)
		const running = f.executor.executeSync({ mode: SyncStartMode.AUTO_SYNC })
		await flushUntil(() => expect(start).toHaveBeenCalledOnce())
		await f.executor.executeSync({ mode: SyncStartMode.AUTO_SYNC })
		const stopping = f.plugin.sync.lifecycle.update(false)
		finish({
			completed: true,
			failedCount: 0,
			ranTasks: true,
		})
		await Promise.all([running, stopping])
		expect(start).toHaveBeenCalledTimes(1)
		expect(f.runBlobGc).not.toHaveBeenCalled()
		await f.plugin.sync.lifecycle.update(true)
		expect(
			await f.executor.executeSync({ mode: SyncStartMode.MANUAL_SYNC }),
		).toBe(true)
		expect(start).toHaveBeenCalledTimes(2)
	})
})
