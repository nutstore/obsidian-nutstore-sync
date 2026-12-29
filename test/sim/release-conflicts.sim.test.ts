// @vitest-environment jsdom
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { createMemoryClock, MemoryVault } from '../harness/memory-vault'
import { MemoryWebDAV } from '../harness/memory-webdav'
import { migrationHost } from '../harness/migration-host'
import { obsidianRuntime } from '../obsidian-runtime'
import type NutstorePlugin from '~/index'
import i18n from '~/i18n'
import SettingsService from '~/services/settings.service'
import { DEFAULT_SETTINGS, SyncPolicy } from '~/settings'
import { NutstoreSync, SyncStartMode } from '~/sync'
import { SyncRecord } from '~/sync/record'
import { apiLimiter } from '~/utils/api-limiter'

const base = '/SyncVault/'
const configDir = '.config-测试'
const ext = configDir + '/plugins/demo'
const theme = configDir + '/themes/example'
beforeAll(() => apiLimiter.updateSettings({ minTime: 0, maxConcurrent: 16 }))
afterEach(() => {
	obsidianRuntime.reset()
	document.body.empty()
})

function world() {
	const clock = createMemoryClock(1_730_000_000_000)
	const vault = new MemoryVault({ clock, configDir })
	const remote = new MemoryWebDAV({ clock })
	remote.seedDir(base)
	obsidianRuntime.requestUrlHandler = (req) => remote.handleRequestUrl(req)
	const plugin = Object.assign(migrationHost(vault), {
		settings: {
			...DEFAULT_SETTINGS,
			configDirSyncMode: 'all',
			filterRules: { rules: [] },
		},
		applySettings: async () => {},
		sync: { progress: { showProgressModal() {}, closeProgressModal() {} } },
	}) as unknown as NutstorePlugin
	Object.assign(plugin, { settingsService: new SettingsService(plugin) })
	function run(mode = SyncStartMode.MANUAL_SYNC) {
		const sync = new NutstoreSync(plugin, {
			mode,
			vault: vault.vault,
			stateVault: vault.vault,
			webdav: remote.client,
			signal: new AbortController().signal,
			token: 'sim-token',
			remoteAccountId: 'sim-account',
			remoteBaseDir: base,
			syncPolicy: SyncPolicy.TwoWay,
		})
		return { done: sync.start(), records: new SyncRecord(sync.localState) }
	}
	function seed(dir: string, localVersion = '1.0', remoteVersion = '2.0') {
		const entry = dir === theme ? 'theme.css' : 'main.js'
		vault.seedFile(dir + '/' + entry, 'local')
		remote.seedFile(base + dir + '/' + entry, 'cloud')
		vault.seedFile(
			dir + '/manifest.json',
			JSON.stringify({ version: localVersion }),
		)
		remote.seedFile(
			base + dir + '/manifest.json',
			JSON.stringify({ version: remoteVersion }),
		)
	}
	function cloud(path: string) {
		const bytes = remote.readBytesDirect(base + path)
		return bytes && new TextDecoder().decode(bytes)
	}
	return { run, plugin, vault, remote, seed, cloud, clock }
}

function click(parent: ParentNode, text: string) {
	const button = Array.from(parent.querySelectorAll('button')).find(
		(b) => b.textContent === text,
	)
	expect(button?.disabled, text).toBe(false)
	button!.click()
}

async function rows() {
	await vi.waitFor(() =>
		expect(document.querySelector('.ns-release-row')).toBeTruthy(),
	)
	return Array.from(document.querySelectorAll('.ns-release-row'))
}

it('resolves a plugin and theme in opposite directions in one confirmation before ordinary transfers', async () => {
	const w = world()
	w.plugin.settings.confirmBeforeSync = true
	w.seed(ext)
	w.seed(theme, '1.0', '1.0')
	w.remote.seedFile(base + ext + '/styles.css', 'cloud styles')
	w.vault.seedFile(ext + '/data.json', '{"local":1}')
	w.remote.seedFile(base + ext + '/data.json', '{"remote":2}')
	w.vault.seedFile('note.md', 'note')
	const { done, records } = w.run()
	const list = await rows()
	expect(list).toHaveLength(2)
	expect(document.querySelectorAll('.modal')).toHaveLength(1)
	expect(w.cloud('note.md')).toBeUndefined()
	const plugin = list.find((row) => row.textContent?.includes('demo'))!
	expect(plugin.textContent).toContain('1.0')
	expect(plugin.textContent).toContain('2.0')
	click(plugin, i18n.t('release.keepLocal'))
	click(
		list.find((row) => row !== plugin)!,
		i18n.t('release.keepRemote'),
	)
	click(document, i18n.t('release.apply'))
	expect(await done).toMatchObject({
		completed: true,
		failedCount: 0,
		pendingCount: 0,
	})
	expect(w.cloud(ext + '/main.js')).toBe('local')
	expect(w.cloud(ext + '/styles.css')).toBeUndefined()
	expect(w.cloud(ext + '/manifest.json')).toContain('1.0')
	expect(w.vault.readTextDirect(theme + '/theme.css')).toBe('cloud')
	expect(JSON.parse(w.cloud(ext + '/data.json')!)).toEqual({
		local: 1,
		remote: 2,
	})
	expect(w.cloud('note.md')).toBe('note')
	expect(await records.getRecord(ext + '/main.js')).toBeDefined()
	expect(await records.getRecord(theme + '/theme.css')).toBeDefined()
	expect((await w.run(SyncStartMode.AUTO_SYNC).done).pendingCount).toBe(0)
})

it('skips the whole release automatically, including changes in opposite directions, while continuing notes', async () => {
	const w = world()
	w.vault.seedFile(ext + '/main.js', 'v1')
	w.vault.seedFile(ext + '/manifest.json', '{"version":"1"}')
	expect((await w.run(SyncStartMode.AUTO_SYNC).done).failedCount).toBe(0)
	w.clock.advance(3000)
	w.vault.seedFile(ext + '/main.js', 'local change')
	w.remote.seedFile(base + ext + '/manifest.json', '{"version":"2"}')
	w.vault.seedFile('note.md', 'updated')
	const { done, records } = w.run(SyncStartMode.AUTO_SYNC)
	expect(await done).toMatchObject({
		completed: true,
		pendingCount: 1,
		failedCount: 0,
	})
	expect(document.querySelector('.modal')).toBeNull()
	expect(w.cloud('note.md')).toBe('updated')
	expect(w.cloud(ext + '/main.js')).toBe('v1')
	expect(w.vault.readTextDirect(ext + '/manifest.json')).toContain('"1"')
	expect((await records.getRecord(ext + '/main.js'))?.local).toMatchObject({
		isDir: false,
		size: 2,
	})
	const next = w.run()
	click((await rows())[0], i18n.t('release.keepRemote'))
	click(document, i18n.t('release.apply'))
	expect(await next.done).toMatchObject({
		completed: true,
		failedCount: 0,
		pendingCount: 0,
	})
	expect(w.vault.readTextDirect(ext + '/main.js')).toBe('v1')
	expect(w.vault.readTextDirect(ext + '/manifest.json')).toContain('"2"')
})

it('persists a device-local exclusion for the selected plugin directory', async () => {
	const w = world()
	await w.plugin.settingsService.onload()
	w.plugin.settings.configDirSyncMode = 'all'
	await w.plugin.settingsService.saveSyncSettings()
	w.seed(ext)
	w.vault.seedFile(ext + '/data.json', '{"foo":true}')
	const { done, records } = w.run()
	const list = await rows()
	click(list[0], i18n.t('release.exclude'))
	click(document, i18n.t('release.apply'))
	expect(await done).toMatchObject({
		completed: true,
		pendingCount: 0,
		failedCount: 0,
	})
	await w.plugin.settingsService.onload()
	expect(w.plugin.settings.filterRules.rules).toContainEqual(
		expect.objectContaining({ expr: '/' + ext, type: 'exclude' }),
	)
	expect(await w.plugin.loadData()).toBeNull()
	expect(w.cloud(ext + '/data.json')).toBeUndefined()
	expect(await records.getRecord(ext + '/main.js')).toBeUndefined()
	expect((await w.run(SyncStartMode.AUTO_SYNC).done).pendingCount).toBe(0)
	expect(w.cloud(ext + '/data.json')).toBeUndefined()
})

it('skips once without changing baselines and rejects stale versions before the first write', async () => {
	const w = world()
	w.seed(ext)
	const { done, records } = w.run()
	click((await rows())[0], i18n.t('release.keepLocal'))
	click(document, i18n.t('release.skipAll'))
	click(document, i18n.t('release.apply'))
	expect((await done).pendingCount).toBe(1)
	expect(await records.getRecord(ext + '/main.js')).toBeUndefined()
	const next = w.run()
	click((await rows())[0], i18n.t('release.keepLocal'))
	w.remote.seedFile(base + ext + '/manifest.json', '{"version":"3.0"}')
	click(document, i18n.t('release.apply'))
	expect((await next.done).failedCount).toBeGreaterThan(0)
	expect(w.cloud(ext + '/main.js')).toBe('cloud')
	expect(w.cloud(ext + '/manifest.json')).toContain('3.0')
	expect(await records.getRecord(ext + '/main.js')).toBeUndefined()
})

it('does not prompt or transfer identical first-time installs', async () => {
	const w = world()
	w.seed(ext, '1', '1')
	w.remote.seedFile(base + ext + '/main.js', 'local')
	const { done, records } = w.run()
	expect(await done).toMatchObject({
		completed: true,
		pendingCount: 0,
		failedCount: 0,
	})
	expect(await records.getRecord(ext + '/main.js')).toBeDefined()
	expect(document.querySelector('.modal')).toBeNull()
})

it('cancels without transferring notes or committing pending choices', async () => {
	const w = world()
	w.seed(theme)
	w.vault.seedFile('note.md', 'draft')
	const { done } = w.run()
	click((await rows())[0], i18n.t('release.exclude'))
	click(document, i18n.t('taskList.cancel'))
	expect((await done).completed).toBe(false)
	expect(w.cloud('note.md')).toBeUndefined()
	expect(w.plugin.settings.filterRules.rules).toEqual([])
})

it('protects inactive Obsidian folders and leaves normal hidden note folders in scope', async () => {
	const w = world()
	w.vault.seedFile('.obsidian/app.json', '{}')
	w.vault.seedFile('.other/plugins/demo/manifest.json', '{"version":"2"}')
	w.vault.seedFile('.other/app.json', '{}')
	w.remote.seedFile(base + '.mobile/community-plugins.json', '[]')
	w.remote.seedFile(base + '.mobile/app.json', '{}')
	w.vault.seedFile('.archive/notes.md', 'note')
	expect((await w.run(SyncStartMode.AUTO_SYNC).done).failedCount).toBe(0)
	expect(w.cloud('.obsidian/app.json')).toBeUndefined()
	expect(w.cloud('.other/app.json')).toBeUndefined()
	expect(w.vault.readTextDirect('.mobile/app.json')).toBeUndefined()
	expect(w.cloud('.archive/notes.md')).toBe('note')
})

it('does not advance a manifest after a failed upload and still syncs other files', async () => {
	const w = world()
	w.seed(ext)
	w.vault.seedFile('note.md', 'content')
	w.remote.addFault({
		op: 'put',
		pathPattern: /main\.js$/,
		error: { status: 500 },
	})
	const { done, records } = w.run()
	click((await rows())[0], i18n.t('release.keepLocal'))
	click(document, i18n.t('release.apply'))
	expect((await done).failedCount).toBeGreaterThan(0)
	expect(w.cloud(ext + '/main.js')).toBe('cloud')
	expect(w.cloud(ext + '/manifest.json')).toContain('2.0')
	expect(await records.getRecord(ext + '/manifest.json')).toBeUndefined()
	expect(w.cloud('note.md')).toBe('content')
})
