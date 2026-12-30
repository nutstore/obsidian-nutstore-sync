import { fromUint8Array, toUint8Array } from 'js-base64'
import { sha256Text } from '~/utils/sha256'
import { join } from 'path-browserify'
import {
	getLocalObjectStorageDir,
	type LocalStorageHost,
} from '~/utils/local-vault-io'

const SECRET_PREFIX = 'ns-sync-local-aead-'
const KEY_BYTES = 32
const IV_BYTES = 12
const TAG_BYTES = 16
const encoder = new TextEncoder()

export type LocalCryptoErrorCode = 'corrupted' | 'key-unavailable' | 'io'

export class LocalCryptoError extends Error {
	constructor(
		readonly code: LocalCryptoErrorCode,
		message: string,
		options?: { cause?: unknown },
	) {
		super(message, options)
		this.name = 'LocalCryptoError'
	}
}

const ciphers = new WeakMap<
	object,
	WeakMap<object, Map<string, LocalVaultCipher>>
>()

function randomBytes(length: number) {
	return crypto.getRandomValues(new Uint8Array(length))
}

function secretIdForApp(appId: string) {
	return `${SECRET_PREFIX}${sha256Text(appId).slice(0, 32)}`
}

function decodeKey(secret: string) {
	let bytes: Uint8Array
	try {
		bytes = toUint8Array(secret)
	} catch (error) {
		throw new LocalCryptoError('corrupted', 'Invalid local encryption key', {
			cause: error,
		})
	}
	if (bytes.byteLength !== KEY_BYTES) {
		throw new LocalCryptoError('corrupted', 'Invalid local encryption key')
	}
	return bytes
}

function additionalData(scope: string, appId: string) {
	return encoder.encode(`nutstore-sync-aead\n${appId}\n${scope}`)
}

export class LocalVaultCipher {
	private keyPromise?: Promise<CryptoKey>
	private cachedSecret?: string
	private cachedKey?: CryptoKey

	constructor(private readonly host: LocalStorageHost) {}

	async encryptBytes(
		scope: string,
		plaintext: Uint8Array,
	): Promise<Uint8Array<ArrayBuffer>> {
		const key = await this.getKey()
		const iv = randomBytes(IV_BYTES)
		let ciphertext: Uint8Array
		try {
			ciphertext = new Uint8Array(
				await crypto.subtle.encrypt(
					{
						name: 'AES-GCM',
						iv: iv,
						additionalData: additionalData(scope, this.host.appId),
						tagLength: 128,
					},
					key,
					new Uint8Array(plaintext),
				),
			)
		} catch (error) {
			throw new LocalCryptoError('io', 'Could not encrypt local state', {
				cause: error,
			})
		}
		const output = new Uint8Array(IV_BYTES + ciphertext.byteLength)
		output.set(iv, 0)
		output.set(ciphertext, IV_BYTES)
		return output
	}

	async decryptBytes(
		scope: string,
		stored: Uint8Array,
	): Promise<Uint8Array<ArrayBuffer>> {
		const bytes = new Uint8Array(stored)
		if (bytes.byteLength < IV_BYTES + TAG_BYTES) {
			throw new LocalCryptoError('corrupted', 'Invalid encrypted local state')
		}
		const iv = bytes.slice(0, IV_BYTES)
		const ciphertext = bytes.slice(IV_BYTES)
		if (iv.byteLength !== IV_BYTES || ciphertext.byteLength < TAG_BYTES) {
			throw new LocalCryptoError('corrupted', 'Invalid encrypted local state')
		}
		const key = await this.getKey()
		try {
			return new Uint8Array(
				await crypto.subtle.decrypt(
					{
						name: 'AES-GCM',
						iv: iv,
						additionalData: additionalData(scope, this.host.appId),
						tagLength: 128,
					},
					key,
					ciphertext,
				),
			)
		} catch (error) {
			throw new LocalCryptoError('corrupted', 'Invalid encrypted local state', {
				cause: error,
			})
		}
	}

	private async getKey(): Promise<CryptoKey> {
		const stored = this.host.secretStorage.getSecret(
			secretIdForApp(this.host.appId),
		)
		if (stored !== null) {
			if (stored === this.cachedSecret && this.cachedKey) return this.cachedKey
			const key = await this.importKey(decodeKey(stored))
			this.cachedSecret = stored
			this.cachedKey = key
			return key
		}
		if (this.cachedSecret !== undefined)
			throw new LocalCryptoError(
				'key-unavailable',
				'Local encryption key is unavailable',
			)
		this.keyPromise ??= this.loadOrCreateKey().catch((error) => {
			this.keyPromise = undefined
			throw error
		})
		return this.keyPromise
	}

	private async loadOrCreateKey(): Promise<CryptoKey> {
		const secretId = secretIdForApp(this.host.appId)
		const stored = this.host.secretStorage.getSecret(secretId)
		if (stored !== null) return this.importKey(decodeKey(stored))
		const dataRoot = join(
			getLocalObjectStorageDir(this.host.vault.configDir, this.host.appId),
			'aead',
			'data',
		)
		if (await this.host.vault.adapter.exists(dataRoot)) {
			throw new LocalCryptoError(
				'key-unavailable',
				'Local encryption key is unavailable',
			)
		}
		const rawKey = randomBytes(KEY_BYTES)
		const secret = fromUint8Array(rawKey, true)
		this.host.secretStorage.setSecret(secretId, secret)
		if (this.host.secretStorage.getSecret(secretId) !== secret) {
			throw new LocalCryptoError(
				'key-unavailable',
				'Local encryption key did not persist',
			)
		}
		const key = await this.importKey(rawKey)
		this.cachedSecret = secret
		this.cachedKey = key
		return key
	}

	private async importKey(rawKey: Uint8Array) {
		try {
			return await crypto.subtle.importKey(
				'raw',
				new Uint8Array(rawKey),
				{ name: 'AES-GCM' },
				false,
				['encrypt', 'decrypt'],
			)
		} catch (error) {
			throw new LocalCryptoError('corrupted', 'Invalid local encryption key', {
				cause: error,
			})
		}
	}
}

export function getLocalVaultCipher(host: LocalStorageHost) {
	let bySecretStorage = ciphers.get(host.vault)
	if (!bySecretStorage) {
		bySecretStorage = new WeakMap()
		ciphers.set(host.vault, bySecretStorage)
	}
	let byAppId = bySecretStorage.get(host.secretStorage)
	if (!byAppId) {
		byAppId = new Map()
		bySecretStorage.set(host.secretStorage, byAppId)
	}
	let cipher = byAppId.get(host.appId)
	if (!cipher) {
		cipher = new LocalVaultCipher(host)
		byAppId.set(host.appId, cipher)
	}
	return cipher
}
