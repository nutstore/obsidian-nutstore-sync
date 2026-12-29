import { MemoryVault } from '@test/harness/memory-vault'
import { migrationHost } from '@test/harness/migration-host'
import { isRecord } from '~/settings/normalize-local'
import { LocalObjectStorage } from '~/storage'
import { localJson } from '~/utils/local-json'
import MigrationService from '~/services/migration.service'
import { expect, it } from 'vitest'
import { getLocalObjectStorageDir } from '~/utils/local-vault-io'

it('retains the source on a failed verification and resumes cleanup without rewriting the copy', async () => {
	const mem = new MemoryVault({ name: 'settings-import-restart' })
	const dir = '.obsidian/plugins/nutstore-sync'
	const host = migrationHost(mem, {
		loginMode: 'manual',
		account: 'alice',
		credential: 'password',
		remoteDir: '/',
		syncMode: 'loose',
		syncModule: 'enabled',
		aiModule: 'enabled',
		ai: { yolo: true },
	})
	const start = () => new MigrationService(host).onload()
	const device = localJson(
		new LocalObjectStorage(mem.app).aead,
		'settings.json',
		isRecord,
	)
	const source = `${dir}/data.local.json`
	const target = `${getLocalObjectStorageDir(mem.vault.configDir, mem.app.appId)}/aead/data/settings.json`
	mem.seedFile(
		source,
		JSON.stringify({
			syncPolicy: 'receive-only',
			modules: { sync: 'disabled', ai: 'disabled' },
			ai: {
				chatboxLocation: 'editor',
				sessionAppOpenMode: 'manual',
				presetModelsUpdatedAt: '2026-01-01',
			},
		}),
	)

	mem.faults.onRead = (path) => {
		if (path === target && mem.nodes.has(target))
			return new Error('read interrupted')
	}
	await expect(start()).resolves.toBeUndefined()
	expect(mem.nodes.has(source)).toBe(true)
	expect(mem.nodes.has(target)).toBe(true)
	expect(await host.loadData()).toMatchObject({
		remoteDir: '/',
		account: 'alice',
	})

	mem.faults.onRead = undefined
	mem.faults.onWrite = (path) => {
		if (path === target) return new Error('unexpected rewrite')
	}
	await start()
	expect((await device.read()).value).toMatchObject({
		syncPolicy: 'receive-only',
		modules: { sync: 'disabled' },
		remoteDir: 'settings-import-restart',
		manualWebDavCredentials: { account: 'alice', password: 'password' },
	})
	expect(await host.loadData()).toEqual({
		ai: {
			yolo: true,
			moduleState: 'disabled',
			chatboxLocation: 'editor',
			sessionAppOpenMode: 'manual',
		},
	})
	expect(mem.nodes.has(source)).toBe(false)
	await start()
	expect((await device.read()).value?.syncPolicy).toBe('receive-only')
})

it('resumes final cleanup after migrating a legacy device file with no data.json', async () => {
	const mem = new MemoryVault({ name: 'device-file-only', configDir: '.配置' })
	const host = migrationHost(mem)
	const start = () => new MigrationService(host).onload()
	const source = `${host.manifest.dir}/data.local.json`
	const synced = `${host.manifest.dir}/data.json`
	const target = `${getLocalObjectStorageDir(mem.vault.configDir, mem.app.appId)}/aead/data/settings.json`
	mem.seedFile(source, JSON.stringify({ ai: { chatboxLocation: 'editor' } }))
	mem.faults.onWrite = (path) =>
		path === synced ? new Error('synced write interrupted') : undefined
	await start()
	expect(mem.nodes.has(source)).toBe(true)
	expect(await host.loadData()).toBeNull()
	mem.faults.onWrite = undefined

	mem.faults.onRemove = (path) =>
		path === source ? new Error('cleanup interrupted') : undefined
	await start()
	expect(mem.nodes.has(source)).toBe(true)
	expect(await host.loadData()).toEqual({ ai: { chatboxLocation: 'editor' } })
	const writes: string[] = []
	mem.faults.onRemove = undefined
	mem.faults.onWrite = (path) => {
		if (path === synced || path === target) writes.push(path)
	}
	await start()
	expect(writes).toEqual([])
	expect(mem.nodes.has(source)).toBe(false)
	expect(await host.loadData()).toEqual({ ai: { chatboxLocation: 'editor' } })
})

it('keeps both settings sources when existing device storage is unreadable', async () => {
	const mem = new MemoryVault({ name: 'unreadable-device-settings' })
	const previous = { remoteDir: '同步目录 🌱', ai: { yolo: true } }
	const host = migrationHost(mem, previous)
	const configDir = getLocalObjectStorageDir(mem.vault.configDir, mem.app.appId)
	const target = `${configDir}/aead/data/settings.json`
	const damaged = '断写的设置 🌱'
	mem.seedFile(target, damaged)

	await new MigrationService(host).onload()

	expect(mem.readTextDirect(target)).toBe(damaged)
	expect(await host.loadData()).toEqual(previous)
})
