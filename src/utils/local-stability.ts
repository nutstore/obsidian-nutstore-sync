import type { StatModel } from '~/migrations/versioned-types'
import type { SyncLogger } from '~/sync/log'

export type LocalStabilityPhase =
	| 'plan-pull'
	| 'pull-check'
	| 'pull-before-write'
	| 'push'
	| 'conflict-resolve'
	| 'conflict-resolve-before-write'
	| 'conflict-copy'
	| 'release-conflict'

export type LocalStabilityExpectedSource = 'vault' | 'adapter'

export interface LocalStabilityContext {
	logger: Pick<SyncLogger, 'warn'>
	phase: LocalStabilityPhase
	expectedSource: LocalStabilityExpectedSource
}

export type LocalStabilityMismatch =
	| 'missing'
	| 'became-directory'
	| 'mtime'
	| 'size'
	| 'byte-length'
	| 'read-failed'

export type LocalStabilityActual =
	| { source: 'adapter'; kind: 'missing' }
	| { source: 'adapter'; kind: 'unknown' }
	| { source: 'adapter'; kind: 'directory'; mtime?: number }
	| { source: 'adapter'; kind: 'file'; mtime: number; size: number }

export interface LocalStabilityDiagnostic {
	reason: 'local file stability check failed'
	phase: LocalStabilityPhase
	localPath: string
	expected: {
		source: LocalStabilityExpectedSource
		mtime: number
		size: number
	}
	actual: LocalStabilityActual
	bytesRead: number | null
	mismatches: LocalStabilityMismatch[]
	error?: unknown
}

export function toLocalStabilityActual(
	stat: StatModel | undefined,
): LocalStabilityActual {
	if (!stat) return { source: 'adapter', kind: 'missing' }
	if (stat.isDir) {
		return {
			source: 'adapter',
			kind: 'directory',
			...(stat.mtime !== undefined ? { mtime: stat.mtime } : {}),
		}
	}
	return {
		source: 'adapter',
		kind: 'file',
		mtime: stat.mtime,
		size: stat.size,
	}
}

export function classifyLocalStabilityMismatches(
	expected: { mtime: number; size: number },
	actual: StatModel | undefined,
	bytesRead: number,
): LocalStabilityMismatch[] {
	if (!actual) return ['missing']
	if (actual.isDir) return ['became-directory']
	const mismatches: LocalStabilityMismatch[] = []
	if (actual.mtime !== expected.mtime) mismatches.push('mtime')
	if (actual.size !== expected.size) mismatches.push('size')
	if (bytesRead !== expected.size) mismatches.push('byte-length')
	return mismatches
}

export function buildLocalStabilityDiagnostic(input: {
	phase: LocalStabilityPhase
	expectedSource: LocalStabilityExpectedSource
	before: { path: string; mtime: number; size: number }
	actual: LocalStabilityActual
	bytesRead: number | null
	mismatches: LocalStabilityMismatch[]
	error?: unknown
}): LocalStabilityDiagnostic {
	return {
		reason: 'local file stability check failed',
		phase: input.phase,
		localPath: input.before.path,
		expected: {
			source: input.expectedSource,
			mtime: input.before.mtime,
			size: input.before.size,
		},
		actual: input.actual,
		bytesRead: input.bytesRead,
		mismatches: input.mismatches,
		...(input.error !== undefined ? { error: input.error } : {}),
	}
}
