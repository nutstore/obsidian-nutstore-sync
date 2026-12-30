import { MemoryVault } from '@test/harness/memory-vault'
import { migrationHost } from '@test/harness/migration-host'
import { expect, it } from 'vitest'
import { guardVault } from '~/modules/guard-io'
import MigrationService from '~/services/migration.service'
import { isRecord } from '~/settings/normalize-local'
import { LocalObjectStorage } from '~/storage'
import { localJson } from '~/utils/local-json'
import {
	getLocalObjectStorageDir,
	getLocalStateDir,
} from '~/utils/local-vault-io'

const appId = '0123456789abcdef'
const digest =
	'9f9f5111f7b27a781f1f1ddde5ebc2dd2b796bfc7365c9c28b548e564176929f'
const settings = 'aead/data/settings.json'

function fixture(id = appId) {
	const memory = new MemoryVault({ configDir: '.配置' })
	memory.app.appId = id
	const host = migrationHost(memory)
	const root = getLocalStateDir(memory.configDir)
	const start = () => new MigrationService(host).onload()
	const device = () =>
		localJson(
			new LocalObjectStorage(memory.app).aead,
			'settings.json',
			isRecord,
		)
	return { memory, host, root, start, device }
}

it('moves the entire raw-ID directory once, keeping encrypted settings, keys and baseline bytes intact', async () => {
	const { memory, start, root, device } = fixture()
	const source = `${root}/${appId}`
	const target = `${root}/${digest}`
	const data = { remoteDir: '旧目录', syncPolicy: 'receive-only' }
	await device().write(data)
	const encrypted = memory.readBytesDirect(`${target}/${settings}`)
	expect(memory.secrets.listSecrets()).toEqual([
		'ns-sync-local-aead-9f9f5111f7b27a781f1f1ddde5ebc2dd',
	])
	memory.moveDirect(target, source)
	const baseline = 'plain/data/bindings/v1/example/baseline/0.json'
	memory.seedFile(`${source}/${baseline}`, 'baseline')
	memory.mutations.length = 0
	await start()
	await start()
	expect(memory.mutations).toEqual([
		{ op: 'rename', path: source, dest: target },
	])
	expect(await device().read()).toEqual({ value: data, damaged: false })
	expect(memory.readBytesDirect(`${target}/${settings}`)).toEqual(encrypted)
	expect(await memory.adapter.read(`${target}/${baseline}`)).toBe('baseline')
	expect(memory.nodes.has(source)).toBe(false)
})

it.each([
	'documents/笔记📗',
	'icloud/工作 笔记',
	'/storage/emulated/0/Notes',
	'../outside',
	'folder\\subdir',
])(
	'imports device settings directly under a single digest for %s',
	async (id) => {
		const { memory, host, start, root, device } = fixture(id)
		const source = `${host.manifest.dir}/data.local.json`
		memory.seedFile(source, JSON.stringify({ syncPolicy: 'receive-only' }))
		const dir = getLocalObjectStorageDir(memory.configDir, id)
		expect(dir.slice(root.length + 1)).toMatch(/^[a-f0-9]{64}$/)
		await start()
		await start()
		expect(memory.nodes.has(`${dir}/${settings}`)).toBe(true)
		expect(memory.nodes.has(source)).toBe(false)
		expect((await device().read()).value?.syncPolicy).toBe('receive-only')
		expect(memory.mutations.some((entry) => entry.op === 'rename')).toBe(false)
	},
)

it('preserves the source and blocks competing writes through guarded vaults until a retry succeeds', async () => {
	const { memory, start, root } = fixture()
	const source = `${root}/${appId}`
	const target = `${root}/${digest}`
	memory.seedFile(`${source}/plain/data/state`, new Uint8Array([0, 5]))
	memory.faults.onWrite = (path) =>
		path === target ? new Error('move interrupted') : undefined
	await start()
	memory.faults.onWrite = undefined
	const storage = new LocalObjectStorage({
		...memory.app,
		vault: guardVault(memory.vault, () => {}),
	})
	for (const namespace of [storage.plain, storage.aead])
		expect(await namespace.put('other', new Uint8Array([1]))).toMatchObject({
			ok: false,
			error: { code: 'io' },
		})
	expect(memory.nodes.has(source)).toBe(true)
	expect(memory.nodes.has(target)).toBe(false)
	await start()
	expect(await storage.plain.get('state')).toEqual({
		ok: true,
		value: new Uint8Array([5]),
	})
})

it('leaves an empty install untouched and never overwrites an existing hashed directory', async () => {
	const { memory, start, root, device } = fixture()
	await start()
	expect(memory.mutations).toEqual([])
	await device().write({ remoteDir: 'current' })
	const previous = `${root}/${appId}/${settings}`
	memory.seedFile(previous, 'previous')
	memory.mutations.length = 0
	await start()
	expect((await device().read()).value?.remoteDir).toBe('current')
	expect(await memory.adapter.read(previous)).toBe('previous')
	expect(memory.mutations).toEqual([])
})
