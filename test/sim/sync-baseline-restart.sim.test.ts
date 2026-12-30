import { SessionsFileBackend } from '~/ai/chat/session/session-files'
import { getNutstoreDavEndpoint } from '~/utils/nutstore-endpoints'
import { isRecord } from '~/settings/normalize-local'
import { localJson } from '~/utils/local-json'
import { migrationHost } from '@test/harness/migration-host'
import { migrateSync } from '~/migrations/lsm/sync/migration'
import { MemoryVault } from '@test/harness/memory-vault'
import MigrationService from '~/services/migration.service'
import { objectHash } from 'ohash'
import { expect, it } from 'vitest'
import { syncRecordKV } from '~/migrations/lsm/sync/baseline'
import { LocalObjectStorage } from '~/storage'
import { SyncLocalState } from '~/sync/local-state'
import { SyncRecord } from '~/sync/record'
import { stdRemotePath } from '~/utils/std-remote-path'

it('resumes an interrupted 1.6.2 import before exposing any partial baseline', async () => {
	const mem = new MemoryVault({ name: 'interrupted-import' })
	const remoteBaseDir = '/restart/'
	const namespace = objectHash({
		vaultName: mem.vault.getName(),
		remoteBaseDir: stdRemotePath(remoteBaseDir),
	})
	const open = () =>
		new SyncLocalState(
			mem.app,
			'account',
			'https://dav.example.test/dav',
			remoteBaseDir,
		)
	const { baseline } = open()
	const paths = ['a.md', 'b.md', 'c.md']
	const records = new Map(
		paths.map((path) => {
			const stat = {
				path,
				basename: path,
				isDir: false as const,
				isDeleted: false,
				mtime: 100,
				size: 8,
			}
			return [path, { local: stat, remote: stat }] as const
		}),
	)
	const first = baseline.bucketKeyFor(paths[0])
	const partial = new Map(
		[...records].filter(([path]) => baseline.bucketKeyFor(path) === first),
	)
	expect(partial.size).toBeLessThan(records.size)
	// Disk image at process exit, before any catch/finally could run.
	const kv = new LocalObjectStorage(mem.app).plain
	const marker = `${baseline.prefix}/import-pending`
	expect((await kv.put(marker, new Uint8Array())).ok).toBe(true)
	const bytes = new TextEncoder().encode(
		JSON.stringify({ records: [...partial] }),
	)
	expect((await kv.put(first, bytes)).ok).toBe(true)
	expect(await baseline.read()).toEqual({ records: new Map(), damaged: true })
	expect(await baseline.readRecord(paths[0])).toBeUndefined()

	await syncRecordKV.set(namespace, records)
	await migrateSync(
		migrationHost(mem, {
			account: 'account',
			credential: 'password',
			loginMode: 'manual',
			nutstoreEnterpriseBaseUrl: 'https://dav.example.test',
			remoteDir: remoteBaseDir,
		}),
	)
	const results = await Promise.all([
		new SyncRecord(open()).getRecords(),
		new SyncRecord(open()).getRecords(),
	])
	expect(results).toEqual([records, records])
	expect(await kv.has(marker)).toEqual({ ok: true, value: false })
	expect(await syncRecordKV.get(namespace)).toBeNull()
})

it('leaves a baseline from another directory untouched during startup migration', async () => {
	const mem = new MemoryVault({ name: 'deferred-import' })
	const service = new MigrationService(migrationHost(mem))
	const remoteBaseDir = '/after-login/'
	const namespace = objectHash({
		vaultName: mem.vault.getName(),
		remoteBaseDir,
	})
	const stat = {
		path: 'notes',
		basename: 'notes',
		isDir: true as const,
		isDeleted: false,
	}
	const records = new Map([[stat.path, { local: stat, remote: stat }]])
	await syncRecordKV.set(namespace, records)

	await service.onload()
	expect(await syncRecordKV.get(namespace)).toEqual(records)
})

const ciphertext =
	'AAECAwQFBgcICQoL1b7KeEALvsGVK/+9RmqTipaYvuoTVY0SxERA5wtYxF2iqaFhKMPO74FZI9LTsl8PycQInTI3V8Ib5co8WFqX6/4olr5vu7TsaUWJam3dTqC84ecpcpdEDX+BT486uRcvsPv9VAmO7HhYfsQx3Z8ZKA=='
const migratedCredentials = {
	account: '中性账号 🌱',
	password: 'plain-neutral-value-42',
}

it('migrates SSO to manual credentials with the same baseline and does not reimport after clear', async () => {
	const mem = new MemoryVault({ name: 'SSO升级' })
	const remoteBaseDir = '/SSO升级/'
	const namespace = objectHash({
		vaultName: mem.vault.getName(),
		remoteBaseDir,
	})
	const host = migrationHost(mem, {
		loginMode: 'sso',
		oauthResponseText: ciphertext,
		syncMode: 'loose',
		remoteDir: '/',
	})
	const endpoint = getNutstoreDavEndpoint({
		loginMode: 'sso',
		nutstoreEnterpriseBaseUrl: '',
	})
	const target = new SyncLocalState(
		mem.app,
		'中性账号 🌱',
		endpoint,
		remoteBaseDir,
	)
	const stat = { path: 'docs', basename: 'docs', isDir: true, isDeleted: false }
	const records = new Map([['docs', { local: stat, remote: stat }]])
	await syncRecordKV.set(namespace, records)
	await migrateSync(host)
	expect((await target.baseline.read()).records).toEqual(records)
	expect(await host.loadData()).toEqual({})
	expect(await syncRecordKV.get(namespace)).toBeNull()
	const device = localJson(
		new LocalObjectStorage(mem.app).aead,
		'settings.json',
		isRecord,
	)
	const migrated = (await device.read()).value
	expect(migrated).toMatchObject({
		loginMode: 'manual',
		remoteDir: 'SSO升级',
		manualWebDavCredentials: migratedCredentials,
	})
	expect(migrated).not.toHaveProperty('ssoCredentials')

	// Simulate a leftover namespace after a failed IndexedDB delete.
	await syncRecordKV.set(namespace, records)
	try {
		await target.baseline.clear()
		await device.write({
			ssoCredentials: {
				username: '中性账号 🌱',
				userid: 'fresh',
				access_token: 'new',
			},
		})
		await host.saveData({ loginMode: 'sso', remoteDir: remoteBaseDir })
		await new MigrationService(migrationHost(mem)).onload()
		expect((await target.baseline.read()).records.size).toBe(0)
		expect(await syncRecordKV.get(namespace)).toEqual(records)
	} finally {
		await syncRecordKV.unset(namespace)
	}
})

it.each([
	{
		name: 'legacy manual account',
		legacy: { account: 'manual-account' },
		local: {},
		expected: {
			manualWebDavCredentials: { account: 'manual-account', password: '' },
		},
	},
	{
		name: 'device manual password',
		legacy: {},
		local: {
			manualWebDavCredentials: { account: '', password: 'device-password' },
		},
		expected: {
			manualWebDavCredentials: { account: '', password: 'device-password' },
		},
	},
	{
		name: 'new device SSO credentials',
		legacy: {},
		local: {
			ssoCredentials: {
				username: 'device-user',
				userid: 'device-id',
				access_token: 'device-token',
			},
		},
		expected: {
			ssoCredentials: { username: 'device-user', access_token: 'device-token' },
		},
	},
	{
		name: 'manual enterprise server',
		legacy: { nutstoreEnterpriseBaseUrl: 'https://dav.example.test' },
		local: {},
		expected: { nutstoreEnterpriseBaseUrl: 'https://dav.example.test' },
	},
])(
	'preserves $name when migrating legacy SSO settings',
	async ({ name, legacy, local, expected }) => {
		const mem = new MemoryVault({ name })
		const host = migrationHost(mem, {
			loginMode: 'sso',
			oauthResponseText: ciphertext,
			...legacy,
		})
		const device = localJson(
			new LocalObjectStorage(mem.app).aead,
			'settings.json',
			isRecord,
		)
		await device.write(local)
		await migrateSync(host)
		expect((await device.read()).value).toMatchObject({
			loginMode: 'sso',
			...expected,
		})
		expect(await host.loadData()).toEqual({})
	},
)

it('recovers the SSO import when saving the cleaned settings fails', async () => {
	const mem = new MemoryVault({ name: 'sso-cleanup-retry' })
	const legacy = {
		loginMode: 'sso',
		oauthResponseText: ciphertext,
		remoteDir: '/notes/',
	}
	const host = migrationHost(mem, legacy)
	const device = localJson(
		new LocalObjectStorage(mem.app).aead,
		'settings.json',
		isRecord,
	)
	await device.write({ manualWebDavCredentials: { account: '', password: '' } })
	mem.faults.onWrite = (path) =>
		path === `${host.manifest.dir}/data.json`
			? new Error('Could not save data.json')
			: undefined
	await expect(migrateSync(host)).rejects.toThrow('Could not save data.json')
	expect(await host.loadData()).toEqual(legacy)
	const migrated = (await device.read()).value
	expect(migrated).toMatchObject({
		loginMode: 'manual',
		remoteDir: '/notes/',
		manualWebDavCredentials: migratedCredentials,
	})
	mem.faults.onWrite = undefined
	await migrateSync(host)
	expect(await host.loadData()).toEqual({})
	expect((await device.read()).value).toEqual(migrated)
})

it.each(['broken', '{"syncPolicy":"unknown"}'])(
	'preserves invalid device settings (%s) and migrates readable settings',
	async (invalid) => {
		const mem = new MemoryVault({ name: 'invalid-device-settings' })
		const host = migrationHost(mem, {
			loginMode: 'sso',
			oauthResponseText: ciphertext,
			accountId: 'old',
			syncModule: 'disabled',
			remoteDir: 'docs',
			ai: { yolo: true },
		})
		const path = `${host.manifest.dir}/data.local.json`
		mem.seedFile(path, invalid)
		mem.seedFile(
			'.agents/nutstore-sync/sessions/ok.json',
			JSON.stringify({
				session: {
					id: 'ok',
					createdAt: 1,
					updatedAt: 2,
					activeFragmentId: 'part',
					fragments: [{ id: 'part', createdAt: 1, updatedAt: 2, messages: [] }],
				},
			}),
		)
		await new MigrationService(host).onload()
		expect(mem.readTextDirect(path)).toBe(invalid)
		expect(
			(await new SessionsFileBackend(mem.app).readSessionFile('ok')).session.id,
		).toBe('ok')
		const device = localJson(
			new LocalObjectStorage(mem.app).aead,
			'settings.json',
			isRecord,
		)
		expect((await device.read()).value).toMatchObject({
			loginMode: 'manual',
			modules: { sync: 'disabled' },
			remoteDir: 'docs',
			syncPolicy: 'two-way',
			manualWebDavCredentials: migratedCredentials,
		})
		expect(await host.loadData()).toEqual({ ai: { yolo: true } })
	},
)
