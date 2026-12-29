import { normalizePath, TFile, TFolder, Vault } from 'obsidian'
import { basename } from 'path-browserify'
import type { StatModel } from '~/migrations/versioned-types'
import { arrayBufferEquals } from './array-buffer-equals'
import { isAdapterPath, readLocalBinary } from './local-vault-io'

export async function statVaultItem(
	vault: Vault,
	path: string,
	options?: { adapterOnly: true },
): Promise<StatModel | undefined> {
	path = normalizePath(path)
	if (!options?.adapterOnly && !isAdapterPath(vault, path)) {
		const file = vault.getAbstractFileByPath(path)
		if (file instanceof TFolder) {
			return {
				path,
				basename: basename(path),
				isDir: true,
				isDeleted: false,
			}
		}
		if (file instanceof TFile) {
			return {
				path,
				basename: basename(path),
				isDir: false,
				isDeleted: false,
				mtime: file.stat.mtime,
				size: file.stat.size,
			}
		}
	}

	const adapterStat = await vault.adapter.stat(path)
	if (!adapterStat) {
		return undefined
	}
	if (adapterStat.type === 'folder') {
		return {
			path,
			basename: basename(path),
			isDir: true,
			isDeleted: false,
			mtime: adapterStat.mtime,
		}
	}
	if (adapterStat.type === 'file') {
		return {
			path,
			basename: basename(path),
			isDir: false,
			isDeleted: false,
			mtime: adapterStat.mtime,
			size: adapterStat.size,
		}
	}
}

export async function statMatchingLocalFile(
	vault: Vault,
	path: string,
	bytes: ArrayBuffer,
	mtime?: number,
) {
	const before = await statVaultItem(vault, path, { adapterOnly: true })
	if (
		!before ||
		before.isDir ||
		before.size !== bytes.byteLength ||
		(mtime !== undefined && before.mtime !== mtime)
	)
		return
	const current = await readStableLocalBytes(vault, before)
	if (current && arrayBufferEquals(current, bytes)) return before
}

/** Accept bytes only if the file still matches the stat taken before the read. */
export async function readStableLocalBytes(
	vault: Vault,
	before: Extract<StatModel, { isDir: false }>,
) {
	const bytes = await readLocalBinary(vault, before.path)
	const after = await statVaultItem(vault, before.path, { adapterOnly: true })
	if (
		after &&
		!after.isDir &&
		after.mtime === before.mtime &&
		after.size === before.size &&
		bytes.byteLength === before.size
	)
		return bytes
}
