import {
	type App,
	normalizePath,
	type SecretStorage,
	TFile,
	Vault,
} from 'obsidian'
import { join } from 'path-browserify'
import { getIOIdentity } from '~/modules/guard-io'
import { AsyncMutex } from '~/utils/async-lock'
import { normalizeVaultPath } from '~/utils/normalize-vault-path'
import { sha256Text } from '~/utils/sha256'

import { arrayBufferEquals } from './array-buffer-equals'

type LocalPathListener = (path: string, source?: symbol) => void

const localPathListeners = new Set<LocalPathListener>()

/**
 * Subscribe to normalized vault-relative paths written, moved, or removed
 * through the local vault I/O boundary (including hidden `.agents/...` files
 * that Obsidian's indexed Vault events do not emit).
 */
export function onLocalPathChanged(listener: LocalPathListener) {
	localPathListeners.add(listener)
	return () => {
		localPathListeners.delete(listener)
	}
}

export function emitLocalPathChanged(path: string, source?: symbol) {
	const normalizedPath = normalizePath(path).replace(/^\/+/, '')
	for (const listener of localPathListeners) {
		listener(normalizedPath, source)
	}
}

function isAdapterPathNormalized(vault: Vault, normalizedPath: string) {
	const pathForCheck = normalizedPath.replace(/^\/+/, '').replace(/\/+$/, '')
	// Hidden paths are outside the indexed Vault regardless of which directory
	// the host uses for settings. Only ordinary paths need that host fact.
	if (
		pathForCheck
			.split('/')
			.some(
				(segment) =>
					segment !== '.' && segment !== '..' && segment.startsWith('.'),
			)
	)
		return true
	const configDir = normalizePath(vault.configDir)
		.replace(/^\/+/, '')
		.replace(/\/+$/, '')
	return (
		!!configDir &&
		(pathForCheck === configDir || pathForCheck.startsWith(`${configDir}/`))
	)
}

export function isAdapterPath(vault: Vault, path: string) {
	return isAdapterPathNormalized(vault, normalizePath(path))
}

export async function existsLocalPath(vault: Vault, path: string) {
	const normalizedPath = normalizePath(path)
	return await vault.adapter.exists(normalizedPath)
}

// Indexed files use Vault. Hidden and not-yet-indexed files use the adapter.
async function resolveLocalRead(
	vault: Vault,
	path: string,
): Promise<TFile | string> {
	const normalizedPath = normalizePath(path)
	if (isAdapterPathNormalized(vault, normalizedPath)) return normalizedPath

	const file = vault.getAbstractFileByPath(normalizedPath)
	if (file instanceof TFile) return file
	if (!file) {
		const stat = await vault.adapter.stat(normalizedPath)
		if (!stat)
			throw new Error('cannot find file in local fs: ' + normalizedPath)
		if (stat.type === 'file') return normalizedPath
	}
	throw new Error('local path is not a file: ' + normalizedPath)
}

export async function readLocalBinary(vault: Vault, path: string) {
	const file = await resolveLocalRead(vault, path)
	return typeof file === 'string'
		? vault.adapter.readBinary(file)
		: vault.readBinary(file)
}

export async function readLocalText(vault: Vault, path: string) {
	const file = await resolveLocalRead(vault, path)
	return typeof file === 'string' ? vault.adapter.read(file) : vault.read(file)
}

export class LocalWriteVerificationError extends Error {
	constructor(path: string, cause?: unknown) {
		super(`Local file write did not verify: ${path}`, { cause })
	}
}

export async function verifyAdapterBytes(
	vault: Vault,
	path: string,
	expected: ArrayBuffer,
) {
	const actual = await vault.adapter
		.readBinary(path)
		.catch((error: unknown) => {
			throw new LocalWriteVerificationError(path, error)
		})
	if (!arrayBufferEquals(actual, expected))
		throw new LocalWriteVerificationError(path)
}

export type LocalBinaryWriteVerification = 'write' | 'bytes'

export async function writeLocalBinary(
	vault: Vault,
	path: string,
	data: ArrayBuffer,
	options?: { verify: LocalBinaryWriteVerification },
) {
	const normalizedPath = normalizePath(path)
	try {
		if (isAdapterPathNormalized(vault, normalizedPath)) {
			await vault.adapter.writeBinary(normalizedPath, data)
		} else {
			const file = vault.getAbstractFileByPath(normalizedPath)
			if (file instanceof TFile) {
				await vault.modifyBinary(file, data)
			} else if (await vault.adapter.exists(normalizedPath)) {
				await vault.adapter.writeBinary(normalizedPath, data)
			} else {
				await vault.createBinary(normalizedPath, data)
			}
		}
	} catch (error) {
		if (options?.verify)
			throw new LocalWriteVerificationError(normalizedPath, error)
		throw error
	}
	if (options?.verify === 'bytes')
		await verifyAdapterBytes(vault, normalizedPath, data)
	emitLocalPathChanged(normalizedPath)
}

export async function writeLocalText(
	vault: Vault,
	path: string,
	data: string,
	source?: symbol,
) {
	const normalizedPath = normalizePath(path)
	if (isAdapterPathNormalized(vault, normalizedPath)) {
		await vault.adapter.write(normalizedPath, data)
	} else {
		const file = vault.getAbstractFileByPath(normalizedPath)
		if (file instanceof TFile) {
			await vault.modify(file, data)
		} else if (await vault.adapter.exists(normalizedPath)) {
			await vault.adapter.write(normalizedPath, data)
		} else {
			await vault.create(normalizedPath, data)
		}
	}
	emitLocalPathChanged(normalizedPath, source)
}

async function removeAdapterPath(
	vault: Vault,
	normalizedPath: string,
	recursive: boolean,
) {
	const stat = await vault.adapter.stat(normalizedPath)
	if (!stat) {
		return
	}
	if (stat.type === 'folder') {
		await vault.adapter.rmdir(normalizedPath, recursive)
		emitLocalPathChanged(normalizedPath)
		return
	}
	await vault.adapter.remove(normalizedPath)
	emitLocalPathChanged(normalizedPath)
}

/**
 * Atomic write for whole-file JSON payloads (e.g. chat sessions).
 *
 * Obsidian's DataAdapter.rename refuses to overwrite an existing destination
 * ("Destination file already exists!"), so a tmp-file + rename dance is NOT a
 * valid strategy here. Instead we rely on `adapter.write`, which on
 * FileSystemAdapter (desktop) is already atomic internally (writes a temp
 * sibling then renames over the target) and auto-creates parent folders.
 * Visible vault files fall through to the standard vault write path.
 */
export async function writeLocalTextAtomic(
	vault: Vault,
	path: string,
	data: string,
	source?: symbol,
) {
	await writeLocalText(vault, normalizePath(path), data, source)
}

// Visible files follow the host's deletion preference; hidden internal paths
// are not indexed by FileManager and must be removed through the adapter.
export async function removeLocalPath(
	app: Pick<App, 'vault' | 'fileManager'>,
	path: string,
	recursive = false,
) {
	const { vault, fileManager } = app
	const normalizedPath = normalizePath(path)
	if (isAdapterPathNormalized(vault, normalizedPath)) {
		await removeAdapterPath(vault, normalizedPath, recursive)
		return
	}
	const file = vault.getAbstractFileByPath(normalizedPath)
	if (!file) {
		await removeAdapterPath(vault, normalizedPath, recursive)
		return
	}
	await fileManager.trashFile(file)
	emitLocalPathChanged(normalizedPath)
}

export const PLUGIN_LOCAL_STATE_SUFFIX = 'plugins/nutstore-sync/.local'
const locks = new WeakMap<object, Map<string, AsyncMutex>>()

export interface LocalStorageHost {
	readonly vault: Vault
	readonly secretStorage: SecretStorage
	/** Raw Obsidian identifier, also bound to encrypted local data. */
	readonly appId: string
}

export function getLocalStateDir(configDir: string) {
	return normalizeVaultPath(
		join(normalizeVaultPath(configDir), PLUGIN_LOCAL_STATE_SUFFIX),
	)
}

function requireAppId(appId: unknown): string {
	if (typeof appId !== 'string' || !appId)
		throw new Error('Obsidian appId is unavailable or invalid')
	return appId
}

/** Mobile identifiers may be vault paths. Keep the exact value for key lookup and AEAD. */
export function getObsidianAppId(
	app: Pick<App, 'vault'> & { appId?: unknown },
) {
	return requireAppId(app.appId)
}

export function getLocalObjectStorageDir(configDir: string, appId: string) {
	return join(getLocalStateDir(configDir), sha256Text(requireAppId(appId)))
}

export function getAdapterPathMutex(
	adapter: Vault['adapter'],
	path: string,
): AsyncMutex {
	const identity = getIOIdentity(adapter)
	let paths = locks.get(identity)
	if (!paths) {
		paths = new Map()
		locks.set(identity, paths)
	}
	let mutex = paths.get(path)
	if (!mutex) {
		mutex = new AsyncMutex()
		paths.set(path, mutex)
	}
	return mutex
}

export function isLocalStatePath(path: string, configDir: string) {
	const normalized = normalizeVaultPath(path).toLowerCase()
	const localDir = getLocalStateDir(configDir).toLowerCase()
	return normalized === localDir || normalized.startsWith(`${localDir}/`)
}
