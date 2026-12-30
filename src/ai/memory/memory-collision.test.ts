import { describe, expect, it } from 'vitest'
import { editMemoryNote, listMemoryEntries } from './memory-note'

// UTF-8 encoding replaces a lone surrogate with U+FFFD. Both distinct
// JS strings therefore produce the same bytes for the memory reference.
const FIRST = 'Weekly review 每周复盘 \uFFFD'
const SECOND = 'Weekly review 每周复盘 \uD800'

describe('memory hash ambiguity', () => {
	it('rejects a hash matching different text before applying any part of the edit', () => {
		const note = `${FIRST}\n${SECOND}\n`
		const [first, second] = listMemoryEntries(note)
		expect(first.text).not.toBe(second.text)
		expect(first.id).toBe(second.id)
		expect(() =>
			editMemoryNote(note, {
				forget: [first.id],
				remember: ['Drafts in inbox 草稿收件箱 📥'],
			}),
		).toThrow('ambiguous memory IDs, nothing was changed')
	})

	it('treats identical lines as copies rather than a collision', () => {
		const note = `${FIRST}\n${FIRST}\n`
		const result = editMemoryNote(note, {
			forget: [listMemoryEntries(note)[0].id],
			remember: [],
		})
		expect(result.content).toBe('')
		expect(result.forgotten).toEqual([FIRST])
	})
})
