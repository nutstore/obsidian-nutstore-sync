import { describe, expect, it } from 'vitest'
import {
	computeEffectiveFilterRulesFromParts,
	getConfigDirSystemTraversalRules,
} from '~/utils/config-dir-rules'
import { compileFilterRules, isPathIncluded } from '~/utils/glob-match'
import { matchMergeEngine } from './merge-engines/router'
import {
	allowsConflictCopy,
	allowsTextComparison,
	classifyPath,
	isChatMetaPath,
	isChatSessionPath,
	type PathClass,
} from './path-classifier'

describe('path classification', () => {
	const config = '.配置-🌿'
	const session = '.agents/nutstore-sync/sessions/图形🌱.json'
	const meta = '.agents/nutstore-sync/chat-meta.json'

	it.each([
		['笔记/指南-📘.md', 'markdown', true, true],
		['笔记/指南-📘.MARKDOWN', 'markdown', true, true],
		['记录/纯文本-🌱.txt', 'plain-text', true, true],
		['画布/构思-🎨.canvas', 'canvas', true, true],
		['数据/示例-📘.json', 'vault-json', true, true],
		[session, 'chat-session', true, false],
		[
			'.agents/nutstore-sync/sessions/v2/a/图形🌱.json',
			'chat-session',
			true,
			false,
		],
		[meta, 'chat-meta', true, false],
		[`${config}/community-plugins.json`, 'community-plugins-json', true, false],
		[`${config}/app.json`, 'config-json', true, false],
		[`${config}/plugins/扩展-🧩/data.json`, 'config-json', true, false],
		[`${config}/plugins/nutstore-sync/data.json`, 'config-json', true, false],
		[`${config}/snippets/样式-🎨.css`, 'snippet-css', true, false],
	] satisfies [string, PathClass['kind'], boolean, boolean][])(
		'classifies mergeable %s as %s',
		(path, kind, storeBase, allowConflictCopy) => {
			expect(classifyPath(path, config)).toEqual({
				kind,
				storeBase,
				allowConflictCopy,
			})
			expect(matchMergeEngine(path, config)).toBeDefined()
			expect(allowsTextComparison(path, config)).toBe(true)
		},
	)

	it('keeps existing recursive session exclusions across storage versions', () => {
		const rules = compileFilterRules([
			{
				type: 'exclude',
				expr: '.agents/nutstore-sync/sessions/**',
				options: { caseSensitive: false },
			},
		])
		expect(isPathIncluded(session, rules)).toBe(false)
		expect(
			isPathIncluded('.agents/nutstore-sync/sessions/v2/a/图形🌱.json', rules),
		).toBe(false)
		expect(isPathIncluded(meta, rules)).toBe(true)
	})

	it('recognizes only chat metadata and direct session JSON files', () => {
		expect(isChatMetaPath(meta)).toBe(true)
		expect(isChatSessionPath(session)).toBe(true)
		expect(
			isChatSessionPath('.agents/nutstore-sync/sessions/草稿/图形🌱.json'),
		).toBe(false)
		expect(isChatMetaPath(session)).toBe(false)
	})

	it.each(['css', 'js', 'ts', 'py', 'tex', 'org', 'rst'])(
		'stores a base and routes vault .%s files to Diff3',
		(ext) => {
			const path = `素材/示例🎨.${ext}`
			expect(classifyPath(path, config)).toEqual({
				kind: 'plain-text',
				storeBase: true,
				allowConflictCopy: true,
			})
			expect(matchMergeEngine(path, config)?.id).toBe('clean-text-diff3')
		},
	)

	it.each(['csv', 'SVG', 'xml', 'html', 'yaml', 'yml'])(
		'compares .%s as text without storing a merge base or routing to Diff3',
		(ext) => {
			const path = `assets/file.${ext}`
			expect(allowsTextComparison(path, config)).toBe(true)
			expect(classifyPath(path, config).storeBase).toBe(false)
			expect(matchMergeEngine(path, config)).toBeUndefined()
		},
	)

	it.each([
		...['bin', 'png', 'pdf'].map(
			(ext) => [`素材/示例🎨.${ext}`, true] as const,
		),
		[`${config}/plugins/扩展-🧩/main.js`, false],
		[`${config}/plugins/扩展-🧩/manifest.json`, false],
		[`${config}/themes/主题-🎨/manifest.json`, false],
		[`${config}/themes/主题-🎨/theme.css`, false],
		[`${config}/snippets/目录📁/样式-🎨.css`, false],
		['.agents/NUTSTORE-SYNC/草稿🌿.json', false],
		[config, false],
		['', false],
	] as const)(
		'never routes opaque %s to a merge engine',
		(path, allowConflictCopy) => {
			expect(allowsConflictCopy(path, config)).toBe(allowConflictCopy)
			expect(allowsTextComparison(path, config)).toBe(false)
			expect(matchMergeEngine(path, config)).toBeUndefined()
		},
	)

	it('excludes v162 App authorization files from both traversal and sync', () => {
		const config = '.配置-🌿'
		const permissions =
			'.agents/nutstore-sync/apps/org.example.notes/permissions.json'
		const { rules } = computeEffectiveFilterRulesFromParts(config, 'all', {
			rules: [],
		})
		const compiled = compileFilterRules(rules)
		expect(isPathIncluded(permissions, compiled)).toBe(false)
		expect(
			isPathIncluded(
				'.agents/nutstore-sync/apps/org.example.notes/index.html',
				compiled,
			),
		).toBe(true)
		const traversal = getConfigDirSystemTraversalRules(config).map(
			({ expr }) => expr,
		)
		expect(traversal.some((expr) => expr.includes('permissions.json'))).toBe(
			true,
		)
	})
})
