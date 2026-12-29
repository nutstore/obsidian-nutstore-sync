import { describe, expect, it } from 'vitest'
import {
	countMergeConflictBlocks,
	parseMergeConflictDocument,
} from './merge-conflict-markers'

describe('countMergeConflictBlocks', () => {
	it('counts complete conflict blocks in English content', () => {
		const content = [
			'# Shared notes',
			'<<<<<<< local',
			'Keep the first neutral detail.',
			'=======',
			'Keep the second neutral detail.',
			'>>>>>>> remote',
			'',
			'<<<<<<< local',
			'Current wording.',
			'||||||| base',
			'Original wording.',
			'=======',
			'Incoming wording.',
			'>>>>>>> remote',
		].join('\n')

		expect(countMergeConflictBlocks(content)).toBe(2)
	})

	it('counts complete conflict blocks in Chinese content', () => {
		const content = [
			'# 共享笔记',
			'<<<<<<< 本地版本',
			'保留第一条中性内容。',
			'=======',
			'保留第二条中性内容。',
			'>>>>>>> 远端版本',
		].join('\n')

		expect(countMergeConflictBlocks(content)).toBe(1)
	})

	it('ignores marker-like text without a complete block', () => {
		const content = [
			'<<<<<<< example',
			'This is neutral sample text.',
			'The separator and end marker are absent.',
		].join('\n')

		expect(countMergeConflictBlocks(content)).toBe(0)
	})

	it('does not count a block without a separator', () => {
		const content = [
			'<<<<<<< 示例',
			'这是一段中性示例内容。',
			'>>>>>>> 示例',
		].join('\n')

		expect(countMergeConflictBlocks(content)).toBe(0)
	})
})

describe('parseMergeConflictDocument', () => {
	it('parses 2-way and diff3 blocks with CJK, Emoji, and labels', () => {
		const content = [
			'序言 🌱',
			'<<<<<<< 本地 📘',
			'条目甲 🚀',
			'=======',
			'条目乙 🎯',
			'>>>>>>> 远端 🛰️',
			'中间段落',
			'<<<<<<< current',
			'alpha',
			'||||||| ancestor',
			'origin',
			'=======',
			'beta',
			'>>>>>>> incoming',
			'',
		].join('\n')

		const parsed = parseMergeConflictDocument(content)
		expect(parsed.eol).toBe('\n')
		expect(parsed.hasConflicts).toBe(true)
		expect(parsed.hunkCount).toBe(2)
		expect(parsed.segments).toEqual([
			{ kind: 'common', lines: ['序言 🌱'] },
			{
				kind: 'hunk',
				id: 'hunk-0',
				leftLines: ['条目甲 🚀'],
				rightLines: ['条目乙 🎯'],
				leftLabel: '本地 📘',
				rightLabel: '远端 🛰️',
			},
			{ kind: 'common', lines: ['中间段落'] },
			{
				kind: 'hunk',
				id: 'hunk-1',
				leftLines: ['alpha'],
				baseLines: ['origin'],
				rightLines: ['beta'],
				leftLabel: 'current',
				rightLabel: 'incoming',
			},
			{ kind: 'common', lines: [''] },
		])
	})

	it('detects CRLF line endings cleanly', () => {
		const content = [
			'header',
			'<<<<<<< left',
			'line A',
			'=======',
			'line B',
			'>>>>>>> right',
		].join('\r\n')

		const parsed = parseMergeConflictDocument(content)
		expect(parsed.eol).toBe('\r\n')
		expect(parsed.hunkCount).toBe(1)
		expect(parsed.hasConflicts).toBe(true)
	})

	it('preserves malformed and unclosed marker lines intact in common segments', () => {
		const content = [
			'Start line',
			'<<<<<<< unclosed-one',
			'kept line 1',
			'||||||| orphaned-base',
			'kept base line',
			'<<<<<<< valid-start',
			'left 🌿',
			'=======',
			'right 🌺',
			'>>>>>>> valid-end',
			'<<<<<<< unclosed-eof',
			'=======',
			'tail content',
		].join('\n')

		const parsed = parseMergeConflictDocument(content)
		expect(parsed.hunkCount).toBe(1)
		expect(parsed.segments).toEqual([
			{
				kind: 'common',
				lines: [
					'Start line',
					'<<<<<<< unclosed-one',
					'kept line 1',
					'||||||| orphaned-base',
					'kept base line',
				],
			},
			{
				kind: 'hunk',
				id: 'hunk-0',
				leftLines: ['left 🌿'],
				rightLines: ['right 🌺'],
				leftLabel: 'valid-start',
				rightLabel: 'valid-end',
			},
			{
				kind: 'common',
				lines: ['<<<<<<< unclosed-eof', '=======', 'tail content'],
			},
		])
	})

	it('preserves blocks missing a separator intact in common segments', () => {
		const content = ['<<<<<<< sample', '中性文本 📄', '>>>>>>> sample'].join(
			'\n',
		)

		const parsed = parseMergeConflictDocument(content)
		expect(parsed.hasConflicts).toBe(false)
		expect(parsed.hunkCount).toBe(0)
		expect(parsed.segments).toEqual([
			{
				kind: 'common',
				lines: ['<<<<<<< sample', '中性文本 📄', '>>>>>>> sample'],
			},
		])
	})
})
