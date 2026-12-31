import { describe, expect, it } from 'vitest'
import { resolveAutoMerge } from '../merge-utils'
import { chatMetaMergeEngine, chatSessionMergeEngine } from './chat-merge'
import { jsonMergeEngine } from './json-merge'
import { matchMergeEngine } from './router'

describe('jsonMergeEngine routing and fault tolerance', () => {
	it('routes config and vault .json paths to jsonMergeEngine without matching chat engines or plugin/theme manifests', () => {
		expect(matchMergeEngine('.obsidian/app.json', '.obsidian')?.id).toBe(
			jsonMergeEngine.id,
		)
		expect(
			matchMergeEngine('.配置-🌿/plugins/扩展-🧩/data.json', '.配置-🌿')?.id,
		).toBe(jsonMergeEngine.id)
		expect(matchMergeEngine('settings/示例.JSON', '.obsidian')?.id).toBe(
			jsonMergeEngine.id,
		)
		expect(
			matchMergeEngine('.配置-🌿/plugins/扩展-🧩/manifest.json', '.配置-🌿'),
		).toBeUndefined()

		expect(matchMergeEngine('.agents/nutstore-sync/sessions/s1.json')?.id).toBe(
			chatSessionMergeEngine.id,
		)
		expect(matchMergeEngine('.agents/nutstore-sync/chat-meta.json')?.id).toBe(
			chatMetaMergeEngine.id,
		)
	})

	it('merges JSON without emitting conflict markers', () => {
		const base = JSON.stringify(
			{ theme: 'light', 标签: '初始 🌱', obsolete: true },
			null,
			2,
		)
		const local = JSON.stringify({ theme: 'dark', 标签: '本地 🌿' }, null, 2)
		const remote = JSON.stringify(
			{ theme: 'light', 标签: '初始 🌱', obsolete: true, 远端项: '保留 📘' },
			null,
			2,
		)

		const result = resolveAutoMerge({
			filePath: '.配置-🌿/app.json',
			configDir: '.配置-🌿',
			baseContentText: base,
			localContentText: local,
			remoteContentText: remote,
			hasBase: true,
		})

		expect(result.success).toBe(true)
		expect(result.mergedText).not.toContain('<<<<<<<')
		expect(JSON.parse(result.mergedText!)).toEqual({
			theme: 'dark',
			标签: '本地 🌿',
			远端项: '保留 📘',
		})
	})

	it('auto-merges config JSON with local values taking precedence', () => {
		const local = JSON.stringify({ 标题: '本地 🌱', nested: { a: 1 } }, null, 2)
		const remote = JSON.stringify(
			{ 标题: '远端 📘', nested: { a: 2, b: '保留' }, remoteOnly: true },
			null,
			2,
		)

		for (const base of ['', '{未闭合 🌿']) {
			const result = resolveAutoMerge({
				filePath: '.obsidian/plugins/图形🎨/data.json',
				configDir: '.obsidian',
				baseContentText: base,
				localContentText: local,
				remoteContentText: remote,
				hasBase: true,
			})
			expect(result.success).toBe(true)
			expect(JSON.parse(result.mergedText!)).toEqual({
				标题: '本地 🌱',
				nested: { a: 1, b: '保留' },
				remoteOnly: true,
			})
		}
	})

	it('keeps remote-only nested settings while local wins the same setting', () => {
		const result = resolveAutoMerge({
			filePath: '.obsidian/app.json',
			configDir: '.obsidian',
			baseContentText: JSON.stringify({
				appearance: { theme: 'light', fontSize: 14 },
			}),
			localContentText: JSON.stringify({
				appearance: { theme: 'dark', fontSize: 14 },
			}),
			remoteContentText: JSON.stringify({
				appearance: { theme: 'blue', fontSize: 16 },
				language: 'zh',
			}),
			hasBase: true,
		})

		expect(result.success).toBe(true)
		expect(JSON.parse(result.mergedText!)).toEqual({
			appearance: { theme: 'dark', fontSize: 16 },
			language: 'zh',
		})
	})

	it('keeps overlapping edits pending for ordinary vault JSON', () => {
		const result = resolveAutoMerge({
			filePath: 'data/settings.json',
			baseContentText: JSON.stringify({ value: 1 }),
			localContentText: JSON.stringify({ value: 2 }),
			remoteContentText: JSON.stringify({ value: 3 }),
			hasBase: true,
		})
		expect(result).toMatchObject({
			success: false,
			conflictReason: 'overlapping-edits',
		})
	})

	it('fails cleanly when either side is invalid JSON instead of overwriting the invalid side', () => {
		const validJson = '{\n  "模式": "标准 🌱"\n}\n'
		const invalidDraft = '// 草稿注释 🌿\n{\n  "模式": "未闭合"\n'

		const remoteInvalid = resolveAutoMerge({
			filePath: '.obsidian/bookmarks.json',
			configDir: '.obsidian',
			baseContentText: '{}',
			localContentText: validJson,
			remoteContentText: invalidDraft,
			hasBase: true,
		})
		expect(remoteInvalid).toEqual({
			success: false,
			conflictReason: 'invalid-syntax',
			error: 'Invalid JSON on remote',
		})

		const localInvalid = resolveAutoMerge({
			filePath: 'data/自定义-📘.json',
			baseContentText: '{}',
			localContentText: invalidDraft,
			remoteContentText: validJson,
			hasBase: true,
		})
		expect(localInvalid).toEqual({
			success: false,
			conflictReason: 'invalid-syntax',
			error: 'Invalid JSON on local',
		})
	})

	it('fails cleanly when both sides fail JSON.parse', () => {
		const base = '// 注释 base 🌱\n{ invalid }'
		const local = '// 注释 local 🌿\n{ local-invalid }'
		const remote = '// 注释 remote 📘\n{ remote-invalid }'

		const result = resolveAutoMerge({
			filePath: '.obsidian/app.json',
			configDir: '.obsidian',
			baseContentText: base,
			localContentText: local,
			remoteContentText: remote,
			hasBase: true,
		})
		expect(result).toEqual({
			success: false,
			conflictReason: 'invalid-syntax',
			error: 'Invalid JSON on both local and remote',
		})
	})
})
