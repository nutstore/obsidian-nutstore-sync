import { describe, expect, it } from 'vitest'
import { cleanTextMergeEngine } from './diff3-merge'

describe('cleanTextMergeEngine', () => {
	it('preserves CRLF line endings when merging non-overlapping CJK and Emoji changes', () => {
		const res = cleanTextMergeEngine.merge({
			localContentText: '标题 🌱（本地）\r\n共享正文 📘\r\n末尾 🚀',
			baseContentText: '标题 🌱\r\n共享正文 📘\r\n末尾 🚀',
			remoteContentText: '标题 🌱\r\n共享正文 📘\r\n末尾 🚀（远端）',
		})

		expect(res.success).toBe(true)
		expect(res.mergedText).toBe(
			'标题 🌱（本地）\r\n共享正文 📘\r\n末尾 🚀（远端）',
		)
	})

	it('falls back to base or remote CRLF when local text has a single line', () => {
		const res = cleanTextMergeEngine.merge({
			localContentText: '首行 🌱',
			baseContentText: '首行 🌱',
			remoteContentText: '首行 🌱\r\n新增行 🚀',
		})

		expect(res.success).toBe(true)
		expect(res.mergedText).toBe('首行 🌱\r\n新增行 🚀')
	})
})
