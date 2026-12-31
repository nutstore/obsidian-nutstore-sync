import { describe, expect, it } from 'vitest'
import type { StatModel } from '~/migrations/versioned-types'
import {
	buildLocalStabilityDiagnostic,
	classifyLocalStabilityMismatches,
	toLocalStabilityActual,
} from './local-stability'

const expected = { mtime: 1_700_000_000_000, size: 12 }

function fileStat(overrides?: Partial<Extract<StatModel, { isDir: false }>>) {
	return {
		path: '笔记.md',
		basename: '笔记.md',
		isDir: false,
		isDeleted: false,
		mtime: expected.mtime,
		size: expected.size,
		...overrides,
	} satisfies Extract<StatModel, { isDir: false }>
}

describe('local file stability diagnostics', () => {
	it('accepts a matching post-read stat and byte length', () => {
		expect(
			classifyLocalStabilityMismatches(expected, fileStat(), expected.size),
		).toEqual([])
	})

	it('reports every stat mismatch that can invalidate a read', () => {
		expect(
			classifyLocalStabilityMismatches(
				expected,
				fileStat({ mtime: expected.mtime + 1, size: expected.size + 1 }),
				7,
			),
		).toEqual(['mtime', 'size', 'byte-length'])
	})

	it('distinguishes missing files and directories', () => {
		expect(classifyLocalStabilityMismatches(expected, undefined, 12)).toEqual([
			'missing',
		])
		const directory: StatModel = {
			path: '笔记.md',
			basename: '笔记.md',
			isDir: true,
			isDeleted: false,
			mtime: expected.mtime,
		}
		expect(classifyLocalStabilityMismatches(expected, directory, 12)).toEqual([
			'became-directory',
		])
	})

	it('builds structured expected and actual values for log export', () => {
		const actual = toLocalStabilityActual(
			fileStat({ mtime: expected.mtime + 1 }),
		)
		const diagnostic = buildLocalStabilityDiagnostic({
			phase: 'plan-pull',
			expectedSource: 'vault',
			before: { path: '笔记.md', ...expected },
			actual,
			bytesRead: expected.size,
			mismatches: ['mtime'],
		})
		expect(diagnostic).toEqual({
			reason: 'local file stability check failed',
			phase: 'plan-pull',
			localPath: '笔记.md',
			expected: {
				source: 'vault',
				mtime: expected.mtime,
				size: expected.size,
			},
			actual: {
				source: 'adapter',
				kind: 'file',
				mtime: expected.mtime + 1,
				size: expected.size,
			},
			bytesRead: expected.size,
			mismatches: ['mtime'],
		})
	})

	it('preserves read errors in the diagnostic', () => {
		const error = new Error('read failed')
		const diagnostic = buildLocalStabilityDiagnostic({
			phase: 'conflict-resolve',
			expectedSource: 'adapter',
			before: { path: '笔记.md', ...expected },
			actual: { source: 'adapter', kind: 'unknown' },
			bytesRead: null,
			mismatches: ['read-failed'],
			error,
		})
		expect(diagnostic.error).toBe(error)
		expect(diagnostic.bytesRead).toBeNull()
	})
})
