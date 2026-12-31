import { normalizePath, TFile, TFolder, Vault } from 'obsidian'
import { basename } from 'path-browserify'
import type { StatModel } from '~/migrations/versioned-types'
import { arrayBufferEquals } from './array-buffer-equals'
import { isAdapterPath, readLocalBinary } from './local-vault-io'
import {
	buildLocalStabilityDiagnostic,
	classifyLocalStabilityMismatches,
	type LocalStabilityContext,
	type LocalStabilityMismatch,
	toLocalStabilityActual,
} from './local-stability'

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
	mtime: number | undefined,
	context: LocalStabilityContext,
) {
	const before = await statVaultItem(vault, path, { adapterOnly: true })
	const logMismatch = (mismatches: LocalStabilityMismatch[]) =>
		context.logger.warn({
			reason: 'local file match check failed',
			phase: context.phase,
			localPath: normalizePath(path),
			expected: {
				source: context.expectedSource,
				...(mtime !== undefined ? { mtime } : {}),
				byteLength: bytes.byteLength,
			},
			actual: toLocalStabilityActual(before),
			mismatches,
		})
	if (!before) {
		logMismatch(['missing'])
		return
	}
	if (before.isDir) {
		logMismatch(['became-directory'])
		return
	}
	const mismatches: LocalStabilityMismatch[] = []
	if (before.size !== bytes.byteLength) mismatches.push('size')
	if (mtime !== undefined && before.mtime !== mtime) mismatches.push('mtime')
	if (mismatches.length) {
		logMismatch(mismatches)
		return
	}
	const current = await readStableLocalBytes(vault, before, {
		...context,
		expectedSource: 'adapter',
	})
	if (current && arrayBufferEquals(current, bytes)) return before
}

/** Accept bytes only if the file still matches the stat taken before the read. */
export async function readStableLocalBytes(
	vault: Vault,
	before: Extract<StatModel, { isDir: false }>,
	context: LocalStabilityContext,
) {
	let bytes: ArrayBuffer
	try {
		bytes = await readLocalBinary(vault, before.path)
	} catch (error) {
		context.logger.warn(
			buildLocalStabilityDiagnostic({
				phase: context.phase,
				expectedSource: context.expectedSource,
				before,
				actual: { source: 'adapter', kind: 'unknown' },
				bytesRead: null,
				mismatches: ['read-failed'],
				error,
			}),
		)
		throw error
	}
	const after = await statVaultItem(vault, before.path, { adapterOnly: true })
	const mismatches = classifyLocalStabilityMismatches(
		before,
		after,
		bytes.byteLength,
	)
	if (!mismatches.length) return bytes
	context.logger.warn(
		buildLocalStabilityDiagnostic({
			phase: context.phase,
			expectedSource: context.expectedSource,
			before,
			actual: toLocalStabilityActual(after),
			bytesRead: bytes.byteLength,
			mismatches,
		}),
	)
}
