import { describe, expect, it } from 'vitest'
import { resolveAutoMerge } from './merge-utils'

describe('resolveAutoMerge routing', () => {
	it('rejects decoded text equality for an unknown file type', () => {
		expect(
			resolveAutoMerge({
				filePath: 'a.bin',
				localContentText: 'same',
				remoteContentText: 'same',
				baseContentText: '',
				hasBase: false,
			}),
		).toMatchObject({ success: false, conflictReason: 'not-mergeable' })
	})

	it('merges disjoint text edits through the router', () => {
		const result = resolveAutoMerge({
			filePath: '笔记/说明-🌱.md',
			baseContentText: '标题 Title\n共享段落 Shared line\n结尾 Summary',
			localContentText: '更新标题 🌿\n共享段落 Shared line\n结尾 Summary',
			remoteContentText: '标题 Title\n共享段落 Shared line\n更新结尾 📘',
			hasBase: true,
		})
		expect(result.success).toBe(true)
		expect(result.mergedText).toBe(
			'更新标题 🌿\n共享段落 Shared line\n更新结尾 📘',
		)
	})

	it('declines to fabricate a 3-way merge without a base when sides differ', () => {
		expect(
			resolveAutoMerge({
				filePath: '笔记/无基线-🌱.md',
				baseContentText: '',
				localContentText: '本地版本 🌿',
				remoteContentText: '远端版本 📘',
				hasBase: false,
			}),
		).toMatchObject({
			success: false,
			conflictReason: 'missing-base',
		})
	})

	it('refuses to merge plugin release scripts', () => {
		expect(
			resolveAutoMerge({
				filePath: '.obsidian/plugins/helper/main.js',
				configDir: '.obsidian',
				baseContentText: 'const a = 1;\nconst b = 2;',
				localContentText: 'const a = 10;\nconst b = 2;',
				remoteContentText: 'const a = 1;\nconst b = 20;',
				hasBase: true,
			}),
		).toMatchObject({
			success: false,
			conflictReason: 'not-mergeable',
		})
	})
})
