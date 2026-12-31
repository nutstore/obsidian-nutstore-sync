import type { Vault } from 'obsidian'
import type { StatModel } from '~/migrations/versioned-types'
import { readLocalBinary } from './local-vault-io'
import {
	buildLocalStabilityDiagnostic,
	classifyLocalStabilityMismatches,
	type LocalStabilityContext,
	toLocalStabilityActual,
} from './local-stability'
import { getLocalStatSource } from './get-local-stat-source'
import { statVaultItem } from './stat-vault-item'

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
				expectedSource: getLocalStatSource(vault, before.path),
				before,
				actual: {
					source: getLocalStatSource(vault, before.path),
					kind: 'unknown',
				},
				bytesRead: null,
				mismatches: ['read-failed'],
				error,
			}),
		)
		throw error
	}
	const after = await statVaultItem(vault, before.path)
	const mismatches = classifyLocalStabilityMismatches(
		before,
		after,
		bytes.byteLength,
	)
	if (!mismatches.length) return bytes
	const source = getLocalStatSource(vault, before.path)
	context.logger.warn(
		buildLocalStabilityDiagnostic({
			phase: context.phase,
			expectedSource: source,
			before,
			actual: toLocalStabilityActual(after, source),
			bytesRead: bytes.byteLength,
			mismatches,
		}),
	)
}
