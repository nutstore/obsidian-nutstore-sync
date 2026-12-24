import { describe, expect, it } from 'vitest'
import GlobMatch, {
	appendExcludePathRules,
	compileFilterRules,
	getExactPathExclusionRemoval,
	isFilterPathExcluded,
	isPathIncluded,
	toExactPathPattern,
} from './glob-match'
import type { GlobFilterRule } from '~/migrations/versioned-types'

const options = { caseSensitive: false }

const decide = (path: string, rules: GlobFilterRule[]) =>
	isPathIncluded(path, compileFilterRules(rules), path.endsWith('/'))

describe('GlobMatch unit behavior', () => {
	it('matches dot-prefixed basenames for **/.*', () => {
		const match = new GlobMatch('**/.*', { caseSensitive: false })
		expect(match.test('.obsidian')).toBe(true)
		expect(match.test('.obsidian/app.json')).toBe(false)
		expect(match.test('notes/.hidden')).toBe(true)
		expect(match.test('notes/visible.md')).toBe(false)
	})
})

describe('disabled filter rules', () => {
	it('a disabled exclude no longer matches', () => {
		const rules: GlobFilterRule[] = [
			{ expr: '*.log', options, type: 'exclude', disabled: true },
		]
		expect(decide('debug.log', rules)).toBe(true)
	})

	it('a disabled include does not resurrect paths', () => {
		const rules: GlobFilterRule[] = [
			{ expr: '*.log', options, type: 'exclude' },
			{ expr: 'important.log', options, type: 'include', disabled: true },
		]
		expect(decide('important.log', rules)).toBe(false)
	})

	it('absent disabled means the rule stays active', () => {
		const rules: GlobFilterRule[] = [
			{ expr: '*.log', options, type: 'exclude' },
		]
		expect(decide('debug.log', rules)).toBe(false)
	})

	it('disabled rules do not prune their subtree', () => {
		const rules: GlobFilterRule[] = [
			{ expr: 'private', options, type: 'exclude', disabled: true },
		]
		expect(decide('private/note.md', rules)).toBe(true)
	})
})

describe('exact-path exclude helpers', () => {
	it('formats vault paths as root-anchored literal gitignore patterns', () => {
		expect(toExactPathPattern('')).toBe('')
		expect(toExactPathPattern('/')).toBe('')
		expect(toExactPathPattern('.')).toBe('')
		expect(toExactPathPattern('..')).toBe('')
		expect(toExactPathPattern('notes/draft.md')).toBe('/notes/draft.md')
		expect(toExactPathPattern('/目录 🌱/示例.md/')).toBe('/目录 🌱/示例.md')
		expect(toExactPathPattern('章节/问题?*[1].md')).toBe(
			'/章节/问题\\?\\*\\[1].md',
		)
		expect(toExactPathPattern('笔记/末尾空格  ')).toBe('/笔记/末尾空格\\ \\ ')
		expect(toExactPathPattern('#标签/!重要 🌿.md')).toBe('/#标签/!重要 🌿.md')
		expect(toExactPathPattern(' 前导空格.md')).toBe('/ 前导空格.md')
		expect(toExactPathPattern('目录\\特殊字符:*?"<>|路径.md')).toBe(
			'/目录/特殊字符:\\*\\?"<>|路径.md',
		)
	})

	it('excludes only the exact root path without over-matching nested names or wildcards', () => {
		const { rules, added } = appendExcludePathRules(
			[],
			[
				{ path: '示例.md', isDir: false },
				{ path: '问题?*[1]:"<>|.md', isDir: false },
				{ path: '草稿 🌿  ', isDir: false },
				{ path: '目录 🌱', isDir: true },
			],
		)
		expect(added).toHaveLength(4)

		expect(decide('示例.md', rules)).toBe(false)
		expect(decide('子目录/示例.md', rules)).toBe(true)

		expect(decide('问题?*[1]:"<>|.md', rules)).toBe(false)
		expect(decide('问题A1:"<>|.md', rules)).toBe(true)
		expect(decide('问题?*[2]:"<>|.md', rules)).toBe(true)

		expect(decide('草稿 🌿  ', rules)).toBe(false)
		expect(decide('草稿 🌿', rules)).toBe(true)

		expect(decide('目录 🌱/', rules)).toBe(false)
		expect(decide('目录 🌱/子笔记.md', rules)).toBe(false)
		expect(decide('其他/目录 🌱/子笔记.md', rules)).toBe(true)
	})

	it('respects disabled rules, last-match-wins overrides, dir-only rules, and deduplication', () => {
		const rules: GlobFilterRule[] = [
			{ expr: '*.log', options, type: 'exclude' },
			{ expr: 'keep.log', options, type: 'include' },
			{ expr: '/暂存 🌿', options, type: 'exclude', disabled: true },
			{ expr: '/目录/', options, type: 'exclude' },
		]
		const compiled = compileFilterRules(rules)

		expect(
			isFilterPathExcluded({ path: 'keep.log', isDir: false }, compiled),
		).toBe(false)
		expect(
			isFilterPathExcluded({ path: '暂存 🌿', isDir: false }, compiled),
		).toBe(false)
		expect(isFilterPathExcluded({ path: '目录', isDir: true }, compiled)).toBe(
			true,
		)
		expect(isFilterPathExcluded({ path: '目录' }, compiled)).toBe(false)
		expect(isFilterPathExcluded({ path: '.' }, compiled)).toBe(false)

		const result = appendExcludePathRules(rules, [
			{ path: '' },
			{ path: '.' },
			{ path: 'keep.log', isDir: false },
			{ path: '暂存 🌿', isDir: false },
			{ path: '目录' },
			{ path: '归档 📘', isDir: true },
			{ path: '归档 📘/笔记.md', isDir: false },
			{ path: '归档 📘', isDir: true },
		])
		expect(result.added.map((rule) => rule.expr)).toEqual([
			'/keep.log',
			'/暂存 🌿',
			'/目录',
			'/归档 📘',
		])
		expect(decide('keep.log', result.rules)).toBe(false)
		expect(decide('暂存 🌿', result.rules)).toBe(false)
		expect(decide('目录', result.rules)).toBe(false)
		expect(decide('归档 📘/笔记.md', result.rules)).toBe(false)
	})

	it('undoes an exact folder exclusion while preserving other rules and their order', () => {
		const target = { path: '笔记/草稿 [旧]', isDir: true }
		const before: GlobFilterRule[] = [
			{ expr: '*.tmp', options, type: 'exclude' },
			{ expr: '/笔记/草稿 \\[旧]/保留.md', options, type: 'exclude' },
		]
		const { rules } = appendExcludePathRules(before, [target])
		const removal = getExactPathExclusionRemoval(rules, target)

		expect(removal).toEqual({
			rule: rules[2],
			rules: before,
			stillExcluded: false,
		})
		expect(removal?.rule).toBe(rules[2])
		expect(decide(`${target.path}/笔记.md`, removal?.rules ?? [])).toBe(true)
		expect(decide(`${target.path}/保留.md`, removal?.rules ?? [])).toBe(false)
	})

	it('leaves ancestor and wildcard exclusions in force when removing an exact rule', () => {
		const target = { path: '归档/草稿', isDir: true }
		const {
			added: [exact],
		} = appendExcludePathRules([], [target])
		const disabled = { ...exact, disabled: true }
		const laterInclude: GlobFilterRule = { ...exact, type: 'include' }
		const ancestor: GlobFilterRule = {
			expr: '/归档/',
			options,
			type: 'exclude',
		}
		const wildcard: GlobFilterRule = {
			expr: '/归档/草*',
			options,
			type: 'exclude',
		}

		expect(
			getExactPathExclusionRemoval(
				[ancestor, wildcard, disabled, laterInclude],
				target,
			),
		).toBeUndefined()
		const remaining = [ancestor, wildcard, disabled, laterInclude]
		expect(getExactPathExclusionRemoval([...remaining, exact], target)).toEqual(
			{
				rule: exact,
				rules: remaining,
				stillExcluded: true,
			},
		)
		expect(
			getExactPathExclusionRemoval([wildcard, exact], target)?.stillExcluded,
		).toBe(true)
	})
})
