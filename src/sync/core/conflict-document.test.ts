import { describe, expect, it } from 'vitest'
import {
	assembleConflictDocument,
	buildConflictCopyDocument,
	buildMarkerConflictDocument,
	diffInlineRuns,
	resolveHunkLines,
	type HunkChoice,
} from './conflict-document'

describe('conflict-document', () => {
	it('builds a copy conflict document preserving CRLF and trailing newline round-trip', () => {
		const original = '第一行 🌱\r\n共享内容\r\n旧的结尾 📘\r\n'
		const copy = '第一行 🌱\r\n共享内容\r\n新的结尾 🚀\r\n'

		const doc = buildConflictCopyDocument(original, copy)
		expect(doc.eol).toBe('\r\n')
		expect(doc.hunkCount).toBe(1)

		const keepLeft = assembleConflictDocument(doc, {
			'hunk-0': { kind: 'left' },
		})
		const keepRight = assembleConflictDocument(doc, {
			'hunk-0': { kind: 'right' },
		})
		expect(keepLeft).toBe(original)
		expect(keepRight).toBe(copy)
	})

	it('returns null from assembleConflictDocument if any hunk is undecided', () => {
		const doc = buildMarkerConflictDocument(
			[
				'intro',
				'<<<<<<< a',
				'one',
				'=======',
				'two',
				'>>>>>>> b',
				'middle',
				'<<<<<<< a',
				'three',
				'=======',
				'four',
				'>>>>>>> b',
			].join('\n'),
		)

		expect(doc.hunkCount).toBe(2)
		expect(
			assembleConflictDocument(doc, { 'hunk-0': { kind: 'left' } }),
		).toBeNull()

		const choices = new Map<string, HunkChoice>([
			['hunk-0', { kind: 'both', order: 'right-first' }],
			['hunk-1', { kind: 'custom', text: 'merged 🌿' }],
		])
		expect(assembleConflictDocument(doc, choices)).toBe(
			['intro', 'two', 'one', 'middle', 'merged 🌿'].join('\n'),
		)
	})

	it('resolves empty custom edits to zero lines and preserves both orders', () => {
		const hunk = {
			kind: 'hunk' as const,
			id: 'hunk-0',
			leftLines: ['甲'],
			rightLines: ['乙'],
		}

		expect(
			resolveHunkLines(hunk, { kind: 'both', order: 'left-first' }),
		).toEqual(['甲', '乙'])
		expect(
			resolveHunkLines(hunk, { kind: 'both', order: 'right-first' }),
		).toEqual(['乙', '甲'])
		expect(resolveHunkLines(hunk, { kind: 'custom', text: '' })).toEqual([])
		expect(
			resolveHunkLines(hunk, { kind: 'custom', text: '行1\r\n行2' }),
		).toEqual(['行1', '行2'])
	})

	it('computes inline diffs cleanly for English, CJK, and multi-codepoint Emoji', () => {
		const result = diffInlineRuns(
			'Status 状态: 🚀 ready 准备好了',
			'Status 状态: 👨‍👩‍👧‍👦 complete 已完成',
		)

		expect(result.left.map((r) => r.text).join('')).toBe(
			'Status 状态: 🚀 ready 准备好了',
		)
		expect(result.right.map((r) => r.text).join('')).toBe(
			'Status 状态: 👨‍👩‍👧‍👦 complete 已完成',
		)

		expect(result.left[0]).toEqual({ text: 'Status 状态: ', changed: false })
		expect(result.right[0]).toEqual({ text: 'Status 状态: ', changed: false })
		expect(result.left.some((r) => r.changed && r.text.includes('🚀'))).toBe(
			true,
		)
		expect(result.right.some((r) => r.changed && r.text.includes('👨‍👩‍👧‍👦'))).toBe(
			true,
		)
	})

	it('skips inline diffing and returns unhighlighted runs for huge hunks (>4000 tokens)', () => {
		const bigLeft = Array.from({ length: 2200 }, (_, i) => `word${i}`).join(' ')
		const bigRight = Array.from({ length: 2200 }, (_, i) => `item${i}`).join(
			' ',
		)

		const result = diffInlineRuns(bigLeft, bigRight)
		expect(result.left).toEqual([{ text: bigLeft, changed: false }])
		expect(result.right).toEqual([{ text: bigRight, changed: false }])
	})

	it('coalesces tiny coincidental bridges and keeps surrogate-pair emoji intact with diff-match-patch', () => {
		const res = diffInlineRuns(
			'本周五 15:00 完成桌面端联调 🚀\n重试 3 次',
			'本周四 14:30 完成桌面与移动端联调 🔥\n重试 5 次',
		)
		expect(res.left).toEqual([
			{ text: '本周', changed: false },
			{ text: '五 15:00', changed: true },
			{ text: ' 完成桌面端联调 ', changed: false },
			{ text: '🚀', changed: true },
			{ text: '\n重试 ', changed: false },
			{ text: '3', changed: true },
			{ text: ' 次', changed: false },
		])
		expect(res.right).toEqual([
			{ text: '本周', changed: false },
			{ text: '四 14:30', changed: true },
			{ text: ' 完成桌面', changed: false },
			{ text: '与移动', changed: true },
			{ text: '端联调 ', changed: false },
			{ text: '🔥', changed: true },
			{ text: '\n重试 ', changed: false },
			{ text: '5', changed: true },
			{ text: ' 次', changed: false },
		])
	})

	it('assembles common cell edits alongside base and drop-both hunk choices', () => {
		const doc = buildMarkerConflictDocument(
			[
				'序言 🌱',
				'<<<<<<< local',
				'左版',
				'||||||| base',
				'基准版',
				'=======',
				'右版',
				'>>>>>>> remote',
				'中段衔接',
				'<<<<<<< local',
				'冗余甲',
				'=======',
				'冗余乙',
				'>>>>>>> remote',
				'结尾 🚀',
			].join('\n'),
		)

		expect(
			assembleConflictDocument(
				doc,
				{
					'hunk-0': { kind: 'base' },
					'hunk-1': { kind: 'none' },
				},
				{
					0: '更新后的序言 🌿',
					2: '润色后的中段',
				},
			),
		).toBe('更新后的序言 🌿\n基准版\n润色后的中段\n结尾 🚀')
	})

	it('preserves CJK surrogate pairs, ZWJ emoji sequences, keycaps, and combining marks on grapheme boundaries', () => {
		const res = diffInlineRuns(
			'𠮷野家 👨‍👩‍👧‍👦 e\u0301 1️⃣ 旧',
			'𠮷野家 👨‍👩‍👧‍👧 e\u0301 2️⃣ 新',
		)
		const allSegments = [...res.left, ...res.right].map((run) => run.text)
		for (const segment of allSegments) {
			// Must never leave lone UTF-16 surrogates or orphaned combining/ZWJ pieces when changed runs exist.
			for (let i = 0; i < segment.length; i += 1) {
				const code = segment.charCodeAt(i)
				if (code >= 0xd800 && code <= 0xdbff) {
					const next = segment.charCodeAt(i + 1)
					expect(next >= 0xdc00 && next <= 0xdfff).toBe(true)
					i += 1
				} else {
					expect(code >= 0xdc00 && code <= 0xdfff).toBe(false)
				}
			}
		}
		expect(res.left.some((run) => run.changed && run.text.includes('👨‍👩‍👧‍👦'))).toBe(
			true,
		)
		expect(
			res.right.some((run) => run.changed && run.text.includes('👨‍👩‍👧‍👧')),
		).toBe(true)
		expect(res.left.map((run) => run.text).join('')).toBe(
			'𠮷野家 👨‍👩‍👧‍👦 e\u0301 1️⃣ 旧',
		)
		expect(res.right.map((run) => run.text).join('')).toBe(
			'𠮷野家 👨‍👩‍👧‍👧 e\u0301 2️⃣ 新',
		)
	})
})
