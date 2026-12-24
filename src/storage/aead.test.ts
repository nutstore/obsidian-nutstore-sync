import { MemoryVault } from '@test/harness/memory-vault'
import { describe, expect, it } from 'vitest'
import { LocalCryptoError, getLocalVaultCipher } from './aead'
import { getLocalObjectStorageDir } from '~/utils/local-vault-io'

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const digest = 'a'.repeat(64)

describe('local vault cipher', () => {
	it('round-trips binary data through one app- and path-bound envelope format', async () => {
		const memory = new MemoryVault({ configDir: '.配置 ⚙️' })
		const cipher = getLocalVaultCipher(memory.app)
		const text = '{"title":"示例标题 🌿","emoji":"📘"}'
		const encrypted = await cipher.encryptBytes(
			'settings.json',
			encoder.encode(text),
		)
		expect(encrypted.byteLength).toBeGreaterThan(16 + 12)
		expect(decoder.decode(encrypted)).not.toContain('示例标题')
		expect(
			decoder.decode(await cipher.decryptBytes('settings.json', encrypted)),
		).toBe(text)
		await expect(
			cipher.decryptBytes('models.dev.json', encrypted),
		).rejects.toMatchObject({ code: 'corrupted' })

		expect(
			await memory.adapter.exists(
				`${getLocalObjectStorageDir(memory.vault.configDir, memory.app.appId)}/aead/state.json`,
			),
		).toBe(false)

		const binary = encoder.encode('二进制示例 🧩🌱')
		const encryptedBytes = await cipher.encryptBytes(
			`bindings/abcd/bases/ab/${digest}`,
			binary,
		)
		expect(
			await cipher.decryptBytes(
				`bindings/abcd/bases/ab/${digest}`,
				encryptedBytes,
			),
		).toEqual(binary)
		await expect(
			cipher.decryptBytes('bindings/abcd/bases/ac/other', encryptedBytes),
		).rejects.toMatchObject({ code: 'corrupted' })

		const tampered = encryptedBytes.slice()
		tampered[tampered.byteLength - 1] ^= 0xff
		await expect(
			cipher.decryptBytes(`bindings/abcd/bases/ab/${digest}`, tampered),
		).rejects.toMatchObject({ code: 'corrupted' })
	})

	it('keeps vault keys independent when multiple vaults share SecretStorage semantics', async () => {
		const vaultA = new MemoryVault({ configDir: '.obsidian' })
		const vaultB = new MemoryVault({ configDir: '.obsidian' })
		const cipherA = getLocalVaultCipher(vaultA.app)
		const cipherB = getLocalVaultCipher(vaultB.app)
		const plaintext = encoder.encode('共享存储下的隔离内容 🌱📘')
		const encryptedA = await cipherA.encryptBytes('settings.json', plaintext)
		const encryptedB = await cipherB.encryptBytes('settings.json', plaintext)

		expect(vaultA.secrets.values.size).toBe(1)
		expect(vaultB.secrets.values.size).toBe(1)
		expect(await cipherA.decryptBytes('settings.json', encryptedA)).toEqual(
			plaintext,
		)
		expect(await cipherB.decryptBytes('settings.json', encryptedB)).toEqual(
			plaintext,
		)
		await expect(
			cipherA.decryptBytes('settings.json', encryptedB),
		).rejects.toBeInstanceOf(LocalCryptoError)
	})

	it('fails closed when the key is lost', async () => {
		const memory = new MemoryVault({ configDir: '.obsidian' })
		const cipher = getLocalVaultCipher(memory.app)
		const encrypted = await cipher.encryptBytes(
			'settings.json',
			encoder.encode('待加密内容 🌱'),
		)
		memory.secrets.values.clear()
		await expect(
			cipher.decryptBytes('settings.json', encrypted),
		).rejects.toMatchObject({ code: 'key-unavailable' })
		await expect(
			cipher.encryptBytes('settings.json', encoder.encode('不应覆盖的内容 📘')),
		).rejects.toMatchObject({ code: 'key-unavailable' })
	})
})
