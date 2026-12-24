import { MemoryVault } from '@test/harness/memory-vault'
import {
	asSecretStorage,
	MemorySecretStorage,
} from '@test/harness/memory-secret-storage'
import { describe, expect, it } from 'vitest'
import {
	getLocalObjectStorageDir,
	getLocalStateDir,
} from '~/utils/local-vault-io'
import { LocalObjectStorage } from './index'

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const digest = 'a'.repeat(64)

describe('local object storage', () => {
	it('isolates object namespaces by the Obsidian app id', async () => {
		const memory = new MemoryVault()
		const secretsA = new MemorySecretStorage()
		const secretsB = new MemorySecretStorage()
		const deviceA = new LocalObjectStorage({
			vault: memory.vault,
			secretStorage: asSecretStorage(secretsA),
			appId: 'device-a',
		})
		const deviceB = new LocalObjectStorage({
			vault: memory.vault,
			secretStorage: asSecretStorage(secretsB),
			appId: 'device-b',
		})
		await deviceA.plain.put('baseline', encoder.encode('A'))
		await deviceB.plain.put('baseline', encoder.encode('B'))
		await deviceA.aead.put('settings', encoder.encode('A-secret'))
		await deviceB.aead.put('settings', encoder.encode('B-secret'))
		expect(await deviceA.plain.get('baseline')).toEqual({
			ok: true,
			value: encoder.encode('A'),
		})
		expect(await deviceB.plain.get('baseline')).toEqual({
			ok: true,
			value: encoder.encode('B'),
		})
		expect(await deviceB.aead.get('settings')).toEqual({
			ok: true,
			value: encoder.encode('B-secret'),
		})
		const reopenedB = new LocalObjectStorage({
			vault: memory.vault,
			secretStorage: asSecretStorage(secretsB),
			appId: 'device-b',
		})
		expect(await reopenedB.aead.get('settings')).toEqual({
			ok: true,
			value: encoder.encode('B-secret'),
		})
	})

	it('keeps plain and AEAD namespaces independent with binary RPC results', async () => {
		const memory = new MemoryVault({ configDir: '.配置 ⚙️' })
		const storage = new LocalObjectStorage(memory.app)
		const statePath = `${getLocalObjectStorageDir(memory.vault.configDir, memory.app.appId)}/aead/state.json`
		const plainBytes = encoder.encode('{"models":[]}')
		const secretBytes = encoder.encode(
			'{"ssoCredentials":{"access_token":"🔑"}}',
		)

		expect(await storage.plain.get('models.dev.json')).toEqual({
			ok: true,
			value: null,
		})
		expect(await storage.plain.put('models.dev.json', plainBytes)).toEqual({
			ok: true,
			value: undefined,
		})
		expect(await memory.adapter.exists(statePath)).toBe(false)
		expect(
			memory
				.readBytesDirect(
					`${getLocalObjectStorageDir(memory.vault.configDir, memory.app.appId)}/plain/data/models.dev.json`,
				)
				?.subarray(1),
		).toEqual(plainBytes)
		expect(await storage.plain.get('models.dev.json')).toEqual({
			ok: true,
			value: plainBytes,
		})

		expect(await storage.aead.put('settings.json', secretBytes)).toEqual({
			ok: true,
			value: undefined,
		})
		expect(await memory.adapter.exists(statePath)).toBe(false)
		expect(
			await memory.adapter.exists(
				`${getLocalStateDir(memory.vault.configDir)}/key-id.json`,
			),
		).toBe(false)
		const raw = memory.readBytesDirect(
			`${getLocalObjectStorageDir(memory.vault.configDir, memory.app.appId)}/aead/data/settings.json`,
		)!
		expect(decoder.decode(raw)).not.toContain('access_token')
		expect(await storage.aead.get('settings.json')).toEqual({
			ok: true,
			value: secretBytes,
		})
		expect(await storage.plain.has('settings.json')).toEqual({
			ok: true,
			value: false,
		})
	})

	it('supports nested safe keys, prefix listing, deletion, and rejects unsafe keys', async () => {
		const memory = new MemoryVault()
		const storage = new LocalObjectStorage(memory.app)
		const keys = [
			`bindings/0123/baseline/a.json`,
			`bindings/0123/baseline/b.json`,
			`bindings/0123/bases/ab/${digest}`,
			`bindings/4567/traversal.json`,
		]
		for (const [index, key] of keys.entries()) {
			expect(
				await storage.plain.put(key, encoder.encode(`value-${index}`)),
			).toEqual({ ok: true, value: undefined })
		}
		expect(await storage.plain.list()).toEqual({ ok: true, value: [...keys] })
		expect(await storage.plain.list('bindings/0123')).toEqual({
			ok: true,
			value: [keys[0], keys[1], keys[2]],
		})
		expect(await storage.plain.deletePrefix('bindings/0123/bases')).toEqual({
			ok: true,
			value: undefined,
		})
		expect(await storage.plain.get(keys[2])).toEqual({ ok: true, value: null })
		expect(await storage.plain.delete(keys[1])).toEqual({
			ok: true,
			value: undefined,
		})
		expect(await storage.plain.get(keys[1])).toEqual({ ok: true, value: null })

		for (const invalid of [
			'',
			'/absolute',
			'trailing/',
			'a//b.json',
			'../escape.json',
			'a/../escape.json',
			'a\\b.json',
			'a/.hidden',
			'a/CON',
			'a/file.',
			'a file.json',
		]) {
			expect(await storage.plain.get(invalid)).toMatchObject({
				ok: false,
				error: { code: 'invalid-key' },
			})
			expect(
				await storage.plain.put(invalid, new Uint8Array([1])),
			).toMatchObject({
				ok: false,
				error: { code: 'invalid-key' },
			})
		}
	})

	it('reports AEAD tampering and key loss through RPC errors', async () => {
		const memory = new MemoryVault({ configDir: '.obsidian' })
		const storage = new LocalObjectStorage(memory.app)
		await storage.aead.put('settings.json', encoder.encode('secret'))
		const path = `${getLocalObjectStorageDir(memory.vault.configDir, memory.app.appId)}/aead/data/settings.json`
		const raw = memory.readBytesDirect(path)!.slice()
		raw[raw.byteLength - 1] ^= 0xff
		await memory.adapter.writeBinary(path, raw.buffer)
		expect(await storage.aead.get('settings.json')).toMatchObject({
			ok: false,
			error: { code: 'corrupted' },
		})

		const fresh = new LocalObjectStorage(memory.app)
		memory.secrets.values.clear()
		expect(await fresh.aead.get('settings.json')).toMatchObject({
			ok: false,
			error: { code: 'key-unavailable' },
		})
		expect(
			await fresh.aead.put('other.json', encoder.encode('x')),
		).toMatchObject({ ok: false, error: { code: 'key-unavailable' } })
	})

	it('fails writes instead of reporting success when the adapter drops bytes', async () => {
		const memory = new MemoryVault()
		const storage = new LocalObjectStorage(memory.app)
		const original = memory.adapter.writeBinary.bind(memory.adapter)
		memory.adapter.writeBinary = async () => {}
		try {
			expect(
				await storage.plain.put('models.dev.json', encoder.encode('data')),
			).toMatchObject({ ok: false, error: { code: 'io' } })
			expect(await storage.plain.get('models.dev.json')).toEqual({
				ok: true,
				value: null,
			})
		} finally {
			memory.adapter.writeBinary = original
		}
	})
})
