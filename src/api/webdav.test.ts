import { describe, expect, it } from 'vitest'
import { resolveDavNextPage } from './webdav'

describe('resolveDavNextPage', () => {
	const base = 'https://dav.example/dav/'
	const query = '?mk=%2520%23%25%2B'

	it('decodes the extra layer in a Nutstore Link while preserving the cursor', () => {
		// Directory name: 中 空格%20#
		const first = base + '%E4%B8%AD%20%E7%A9%BA%E6%A0%BC%2520%23'
		const link =
			base +
			'%25E4%25B8%25AD%2520%25E7%25A9%25BA%25E6%25A0%25BC%252520%2523' +
			query
		expect(resolveDavNextPage(link, first)).toBe(first + query)
	})

	it('decodes the path supplied by the server even with a different suffix', () => {
		expect(
			resolveDavNextPage(
				'/dav/999%2520files/2026/' + query,
				base + '999%20files/2026',
			),
		).toBe(base + '999%20files/2026/' + query)
	})

	it('keeps the inherited pathname on query-only links', () => {
		const first = base + '%2520%2523%25/'
		expect(resolveDavNextPage(query, first + '?mk=1')).toBe(first + query)
	})

	it('rejects cross-origin links', () => {
		expect(() => resolveDavNextPage('//other.example/dav/', base)).toThrow(
			'Untrusted pagination Link origin',
		)
	})
})
