import { deflateSync, inflateSync } from 'fflate'
import type { App, Vault } from 'obsidian'
import { dirname, join } from 'path-browserify'
import { getIOIdentity } from '~/modules/guard-io'
import { mkdirsVault } from '~/utils/mkdirs-vault'
import { getLocalVaultCipher, LocalCryptoError } from './aead'
import {
	verifyAdapterBytes,
	getAdapterPathMutex,
	getLocalObjectStorageDir,
	getObsidianAppId,
	type LocalStorageHost,
} from '~/utils/local-vault-io'

export type LocalStorageErrorCode =
	'invalid-key' | 'io' | 'corrupted' | 'key-unavailable'

export interface LocalStorageError {
	readonly code: LocalStorageErrorCode
	readonly message: string
	readonly cause?: unknown
}

export type LocalKVResult<T> =
	{ ok: true; value: T } | { ok: false; error: LocalStorageError }

export interface LocalBinaryKV {
	get(key: string): Promise<LocalKVResult<Uint8Array<ArrayBuffer> | null>>
	has(key: string): Promise<LocalKVResult<boolean>>
	put(key: string, bytes: Uint8Array): Promise<LocalKVResult<void>>
	delete(key: string): Promise<LocalKVResult<void>>
	deletePrefix(prefix: string): Promise<LocalKVResult<void>>
	list(prefix?: string): Promise<LocalKVResult<string[]>>
}

// A failed directory move must not let a first write strand the old data.
const unavailable = new WeakSet<object>()

export function setLocalStorageAvailable(vault: Vault, available: boolean) {
	const identity = getIOIdentity(vault.adapter)
	if (available) unavailable.delete(identity)
	else unavailable.add(identity)
}

export function isLocalStorageAvailable(vault: Vault) {
	return !unavailable.has(getIOIdentity(vault.adapter))
}

const KEY_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i
const MAX_KEY_LENGTH = 512

// One byte selects the stored representation. Keep values stable when adding codecs.
const CODEC_RAW = 0
const CODEC_DEFLATE = 1
const MAX_DEFLATE_BYTES = 8 * 1024 * 1024

function pack(bytes: Uint8Array) {
	let codec = CODEC_RAW
	let payload = bytes
	if (bytes.length >= 256 && bytes.length <= MAX_DEFLATE_BYTES) {
		try {
			const compressed = deflateSync(bytes, { level: 1 })
			if (compressed.length < bytes.length) {
				codec = CODEC_DEFLATE
				payload = compressed
			}
		} catch {
			// Keep raw bytes when compression fails.
		}
	}
	const frame = new Uint8Array(payload.length + 1)
	frame[0] = codec
	frame.set(payload, 1)
	return frame
}

function unpack(frame: Uint8Array<ArrayBuffer>) {
	if (frame.length < 1)
		return failure('corrupted', 'Missing local object codec')
	const payload = frame.subarray(1)
	if (frame[0] === CODEC_RAW) return success(payload)
	if (frame[0] !== CODEC_DEFLATE)
		return failure('corrupted', 'Unknown local object codec')
	try {
		return success(inflateSync(payload))
	} catch (cause) {
		return failure('corrupted', 'Invalid local DEFLATE data', cause)
	}
}

function success<T>(value: T) {
	return { ok: true as const, value }
}

function failure(
	code: LocalStorageErrorCode,
	message: string,
	cause?: unknown,
) {
	return { ok: false as const, error: { code, message, cause } }
}

function validKey(key: string) {
	return (
		key.length <= MAX_KEY_LENGTH &&
		key
			.split('/')
			.every(
				(segment) =>
					KEY_SEGMENT.test(segment) &&
					!segment.endsWith('.') &&
					!WINDOWS_RESERVED.test(segment),
			)
	)
}

function createKV(
	host: LocalStorageHost,
	directory: string,
	kind: 'plain' | 'aead',
): LocalBinaryKV {
	const { vault } = host
	const { adapter } = vault
	const root = join(directory, kind, 'data')
	const cipher = kind === 'aead' ? getLocalVaultCipher(host) : undefined

	async function run<T>(
		key: string,
		operation: (path: string) => Promise<LocalKVResult<T>>,
		directory = false,
	): Promise<LocalKVResult<T>> {
		if (!isLocalStorageAvailable(vault))
			return failure('io', 'Local storage is unavailable')
		const relative = directory && key.endsWith('/') ? key.slice(0, -1) : key
		if (!(directory && key === '') && !validKey(relative)) {
			return failure('invalid-key', `Invalid local storage key: ${key}`)
		}
		const path = join(root, relative)
		try {
			return await getAdapterPathMutex(adapter, path).runExclusive(() =>
				operation(path),
			)
		} catch (cause) {
			return failure(
				cause instanceof LocalCryptoError ? cause.code : 'io',
				cause instanceof Error ? cause.message : String(cause),
				cause,
			)
		}
	}

	function remove(key: string, directory: boolean) {
		return run(
			key,
			async (path) => {
				if (!(await adapter.exists(path))) return success(undefined)
				if (directory) await adapter.rmdir(path, true)
				else await adapter.remove(path)
				if (await adapter.exists(path))
					return failure('io', `Local storage removal did not verify: ${key}`)
				return success(undefined)
			},
			directory,
		)
	}

	return {
		get: (key) =>
			run(key, async (path) => {
				if (!(await adapter.exists(path))) return success(null)
				const bytes = new Uint8Array(await adapter.readBinary(path))
				return unpack(cipher ? await cipher.decryptBytes(key, bytes) : bytes)
			}),
		has: (key) => run(key, async (path) => success(await adapter.exists(path))),
		put(key, bytes) {
			const copy = new Uint8Array(bytes)
			return run(key, async (path) => {
				const frame = pack(copy)
				const data = cipher
					? (await cipher.encryptBytes(key, frame)).buffer
					: frame.buffer
				await mkdirsVault(vault, dirname(path))
				await adapter.writeBinary(path, data)
				await verifyAdapterBytes(vault, path, data)
				return success(undefined)
			})
		},
		delete: (key) => remove(key, false),
		deletePrefix: (prefix) => remove(prefix, true),
		list: (prefix = '') =>
			run(
				prefix,
				async (path) => {
					const keys: string[] = []
					if (!(await adapter.exists(path))) return success(keys)
					async function visit(directory: string) {
						const { files, folders } = await adapter.list(directory)
						for (const file of files) keys.push(file.slice(root.length + 1))
						for (const folder of folders) await visit(folder)
					}
					await visit(path)
					return success(keys.sort())
				},
				true,
			),
	}
}

export class LocalObjectStorage {
	readonly plain: LocalBinaryKV
	readonly aead: LocalBinaryKV

	constructor(
		host: Pick<App, 'vault' | 'secretStorage'> & { appId?: unknown },
	) {
		const { vault, secretStorage } = host
		const appId = getObsidianAppId(host)
		const directory = getLocalObjectStorageDir(vault.configDir, appId)
		const localHost = { vault, secretStorage, appId }
		this.plain = createKV(localHost, directory, 'plain')
		this.aead = createKV(localHost, directory, 'aead')
	}
}
