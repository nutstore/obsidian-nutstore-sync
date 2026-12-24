import { describe, expect, it } from 'vitest'
import { applyHunks, parsePatch } from './apply-patch'

describe('apply-patch pure patch application', () => {
	it('preserves exact overlapping ambiguity counts and handles repeated lines in linear time', () => {
		const overlapping =
			['重复行 🌱', '重复行 🌱', '重复行 🌱'].join('\n') + '\n'
		const overlappingPatch = parsePatch(
			[
				'*** Begin Patch',
				'*** Update File: notes/overlap.md',
				'@@',
				' 重复行 🌱',
				'-重复行 🌱',
				'+替换行 🌿',
				'*** End Patch',
			].join('\n'),
		)
		const overlappingOp = overlappingPatch[0]
		expect(overlappingOp.kind).toBe('update')
		if (overlappingOp.kind === 'update') {
			expect(() =>
				applyHunks(overlapping, overlappingOp.hunks, overlappingOp.path),
			).toThrow(/matched 2 locations/)
		}

		// Pathological repeated prefix that would degrade naive nested matching to O(n*m).
		const repeatedLines = [
			...Array.from({ length: 20_000 }, () => ''),
			'终点标记 🧭',
		]
		const repeatedPatch = parsePatch(
			[
				'*** Begin Patch',
				'*** Update File: notes/repeated.md',
				'@@',
				...Array.from({ length: 250 }, () => ' '),
				'-终点标记 🧭',
				'+完成标记 ✅',
				'*** End Patch',
			].join('\n'),
		)
		const repeatedOp = repeatedPatch[0]
		expect(repeatedOp.kind).toBe('update')
		if (repeatedOp.kind === 'update') {
			const updated = applyHunks(
				`${repeatedLines.join('\n')}\n`,
				repeatedOp.hunks,
				repeatedOp.path,
			)
			expect(updated.endsWith('\n完成标记 ✅\n')).toBe(true)
		}
	})

	it('applies large insertions beyond JS argument-spread limits without stack overflow', () => {
		const inserted = Array.from(
			{ length: 75_000 },
			(_, index) => `行 ${index} neutral line 🌱`,
		)
		const hunks = [
			{
				header: '',
				endOfFile: false,
				lines: [
					{ kind: 'context' as const, text: '头部 header' },
					...inserted.map((text) => ({ kind: 'add' as const, text })),
					{ kind: 'context' as const, text: '尾部 footer' },
				],
			},
		]
		const result = applyHunks('头部 header\n尾部 footer\n', hunks, 'large.md')
		expect(result.startsWith('头部 header\n行 0 neutral line 🌱\n')).toBe(true)
		expect(result.endsWith('行 74999 neutral line 🌱\n尾部 footer\n')).toBe(
			true,
		)
	})
})
