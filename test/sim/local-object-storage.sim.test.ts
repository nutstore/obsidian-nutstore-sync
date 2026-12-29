import { getLocalObjectStorageDir } from '~/utils/local-vault-io'
import { MemoryVault } from '@test/harness/memory-vault'
import { expect, it } from 'vitest'
import { LocalObjectStorage } from '~/storage'

it('shares one vault key across concurrent first writes and preserves empty objects and byte ranges', async () => {
	const memory = new MemoryVault()
	const open = () =>
		new LocalObjectStorage({
			vault: memory.vault,
			secretStorage: memory.app.secretStorage,
			appId: memory.app.appId,
		})
	const source = new Uint8Array([1, 2, 3, 4])
	const writes = Promise.all([
		open().aead.put('a', source.subarray(1, 3)),
		open().aead.put('b', new Uint8Array()),
		open().plain.put('a', source.subarray(0, 1)),
	])
	source.fill(0)
	for (const result of await writes) expect(result.ok).toBe(true)
	expect(memory.secrets.values.size).toBe(1)
	const storage = open()
	expect(await storage.aead.get('a')).toEqual({
		ok: true,
		value: new Uint8Array([2, 3]),
	})
	expect(await storage.aead.get('b')).toEqual({
		ok: true,
		value: new Uint8Array(),
	})
	expect(await storage.plain.get('a')).toEqual({
		ok: true,
		value: new Uint8Array([1]),
	})
	expect(await storage.plain.get('b')).toEqual({ ok: true, value: null })
})

it('compresses before encryption and reopens both namespaces with the original bytes', async () => {
	const memory = new MemoryVault()
	const storage = new LocalObjectStorage(memory.app)
	const data = new TextEncoder().encode('笔记📘'.repeat(1000))
	for (const kind of ['plain', 'aead'] as const) {
		const key = 'folder/note'
		expect((await storage[kind].put(key, data)).ok).toBe(true)
		const raw = memory.readBytesDirect(
			`${getLocalObjectStorageDir(memory.configDir, memory.app.appId)}/${kind}/data/${key}`,
		)!
		expect(raw.length).toBeLessThan(data.length)
		if (kind === 'plain') expect(raw[0]).toBe(1)
		expect(await new LocalObjectStorage(memory.app)[kind].get(key)).toEqual({
			ok: true,
			value: data,
		})
	}
})

it('stores incompressible data verbatim inside the frame', async () => {
	const memory = new MemoryVault()
	const kv = new LocalObjectStorage(memory.app).plain
	const bytes = Uint8Array.from({ length: 256 }, (_, i) => i)
	expect((await kv.put('data', bytes)).ok).toBe(true)
	const frame = memory.readBytesDirect(
		`${getLocalObjectStorageDir(memory.configDir, memory.app.appId)}/plain/data/data`,
	)!
	expect(frame[0]).toBe(0)
	expect(frame.subarray(1)).toEqual(bytes)
	expect(await kv.get('data')).toEqual({ ok: true, value: bytes })
})

it('rejects invalid codec frames and malformed DEFLATE', async () => {
	const memory = new MemoryVault()
	const kv = new LocalObjectStorage(memory.app).plain
	const path = `${getLocalObjectStorageDir(memory.configDir, memory.app.appId)}/plain/data/note`
	expect((await kv.put('note', new Uint8Array(4096))).ok).toBe(true)
	const frame = memory.readBytesDirect(path)!
	expect(frame[0]).toBe(1)
	const damaged = [new Uint8Array([2, 1, 2, 3])]
	for (const index of [0]) {
		const copy = frame.slice()
		copy[index] = 255
		damaged.push(copy)
	}

	for (const bad of damaged) {
		await memory.adapter.writeBinary(path, bad.buffer)
		expect(await kv.get('note')).toMatchObject({
			ok: false,
			error: { code: 'corrupted' },
		})
	}
})
