import { normalizePath, type Vault } from 'obsidian'
import { arrayBufferEquals } from './array-buffer-equals'
import { getLocalStatSource } from './get-local-stat-source'
import {
	type LocalStabilityContext,
	type LocalStabilityMismatch,
	toLocalStabilityActual,
} from './local-stability'
import { readStableLocalBytes } from './read-stable-local-bytes'
import { statVaultItem } from './stat-vault-item'

export async function statMatchingLocalFile(
	vault: Vault,
	path: string,
	bytes: ArrayBuffer,
	mtime: number | undefined,
	context: LocalStabilityContext,
) {
	const before = await statVaultItem(vault, path)
	const statSource = getLocalStatSource(vault, path)
	const logMismatch = (mismatches: LocalStabilityMismatch[]) =>
		context.logger.warn({
			reason: 'local file match check failed',
			phase: context.phase,
			localPath: normalizePath(path),
			expected: {
				source: statSource,
				...(mtime !== undefined ? { mtime } : {}),
				byteLength: bytes.byteLength,
			},
			actual: toLocalStabilityActual(before, statSource),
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
	const current = await readStableLocalBytes(vault, before, context)
	if (current && arrayBufferEquals(current, bytes)) return before
}
