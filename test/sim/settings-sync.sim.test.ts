import { afterEach, beforeAll, expect, it } from 'vitest'
import type NutstorePlugin from '~/index'
import { ModuleLifecycle } from '~/modules/lifecycle'
import SettingsService from '~/services/settings.service'
import SyncExecutorService from '~/services/sync-executor.service'
import { SyncStartMode } from '~/sync'
import { apiLimiter } from '~/utils/api-limiter'
import { createMemoryClock, MemoryVault } from '../harness/memory-vault'
import { MemoryWebDAV } from '../harness/memory-webdav'
import { migrationHost } from '../harness/migration-host'
import { obsidianRuntime } from '../obsidian-runtime'

beforeAll(() => apiLimiter.updateSettings({ minTime: 0 }))
afterEach(() => obsidianRuntime.reset())

it.each(['pull', 'merge'])('applies AI settings after %s', async (action) => {
	const clock = createMemoryClock(1_730_000_000_000)
	const vault = new MemoryVault({ clock, configDir: '.配置' })
	const remote = new MemoryWebDAV({ clock })
	const remoteBaseDir = '/SyncVault/'
	const host = migrationHost(vault, {
		ai: {
			yolo: false,
			chatboxLocation: 'sidebar',
			sessionAppOpenMode: 'automatic',
		},
	})
	const path = `${host.manifest.dir}/data.json`
	const absolute = remoteBaseDir + path
	remote.seedDir(remoteBaseDir)
	obsidianRuntime.requestUrlHandler = (req) => remote.handleRequestUrl(req)
	Object.assign(host.app, { workspace: { layoutReady: true } })
	const applied: boolean[] = []
	const plugin = Object.assign(host, {
		remoteBaseDir,
		isAccountConfigured: () => true,
		getConnectionSnapshot: () => ({ loginMode: 'sso' }),
		getToken: async () => 'sim-token',
		getRemoteAccountId: async () => 'sim-account',
		applySettings: async () => {
			applied.push(plugin.settings.ai.yolo === true)
		},
		ai: {
			lifecycle: new ModuleLifecycle(
				() => {},
				() => {},
			),
		},
		sync: {
			lifecycle: new ModuleLifecycle(
				() => {},
				() => {},
			),
			ribbon: { update() {} },
			gc: { isRunningNow: () => false, runBlobGc: async () => {} },
			webdav: { createWebDAVClient: async () => remote.client },
		},
	}) as unknown as NutstorePlugin
	const settingsService = new SettingsService(plugin)
	Object.assign(plugin, { settingsService })
	await settingsService.onload()
	plugin.settings.configDirSyncMode = 'all'
	await settingsService.saveSyncSettings()
	await plugin.sync.lifecycle.update(true)
	const executor = new SyncExecutorService(plugin)
	const sync = () => executor.executeSync({ mode: SyncStartMode.AUTO_SYNC })

	expect(await sync()).toBe(true)
	expect(plugin.settings.ai.yolo).toBe(false)
	clock.advance(3000)
	if (action === 'merge') {
		plugin.settings.ai.sessionAppOpenMode = 'manual'
		await settingsService.saveAiSettings()
	}
	const received =
		'{"ai":{"yolo":true,"chatboxLocation":"editor","sessionAppOpenMode":"automatic"}}'
	remote.seedFile(absolute, received)

	expect(await sync()).toBe(true)
	expect(applied.at(-1)).toBe(true)
	expect(plugin.settings.ai.chatboxLocation).toBe('editor')
	expect(plugin.settings.configDirSyncMode).toBe('all')
	expect(plugin.settings.ai.sessionAppOpenMode).toBe(
		action === 'merge' ? 'manual' : 'automatic',
	)
	if (action === 'pull') expect(vault.readTextDirect(path)).toBe(received)
})

it('preserves invalid provider entries when saving another AI preference', async () => {
	const vault = new MemoryVault()
	const providers = { 'demo-provider': '损坏的配置 🌱' }
	const host = migrationHost(vault, { ai: { providers } })
	const plugin = Object.assign(host, {
		applySettings: async () => {},
	}) as unknown as NutstorePlugin
	const service = new SettingsService(plugin)
	await service.onload()
	plugin.settings.ai.yolo = true
	await service.saveAiSettings()
	expect(await host.loadData()).toMatchObject({ ai: { providers, yolo: true } })
})

it('persists concurrent exclusions and rolls back a failed settings write', async () => {
	const vault = new MemoryVault()
	const plugin = Object.assign(migrationHost(vault), {
		applySettings: async () => {},
	}) as unknown as NutstorePlugin
	const service = new SettingsService(plugin)
	await service.onload()
	await Promise.all([
		service.addExcludedFilterPaths([{ path: '并发 甲.md', isDir: false }]),
		service.addExcludedFilterPaths([{ path: '并发 乙.md', isDir: false }]),
	])
	const saved = plugin.settings.filterRules.rules
	expect(saved).toEqual(
		expect.arrayContaining([
			expect.objectContaining({ expr: '/并发 甲.md', type: 'exclude' }),
			expect.objectContaining({ expr: '/并发 乙.md', type: 'exclude' }),
		]),
	)

	vault.faults.onWrite = () => new Error('disk full')
	await expect(
		service.addExcludedFilterPaths([{ path: '写入失败.md', isDir: false }]),
	).rejects.toThrow('disk full')
	expect(plugin.settings.filterRules.rules).toEqual(saved)
	await new SettingsService(plugin).onload()
	expect(plugin.settings.filterRules.rules).toEqual(saved)
})
