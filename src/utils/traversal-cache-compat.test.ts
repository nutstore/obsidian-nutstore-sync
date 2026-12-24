import { describe, expect, it } from 'vitest'
import type { StatModel } from '~/migrations/versioned-types'
import { isTraversalCacheCompatible } from './traversal-cache-compat'

const base = '/样式🌱/条目📘/'
const file: StatModel = {
	path: `${base}记录🌿.md`,
	basename: '记录🌿.md',
	isDir: false,
	isDeleted: false,
	mtime: 1,
	size: 1,
	etag: 'etag-1',
}

function cache(overrides: Record<string, unknown> = {}) {
	return {
		rootCursor: 'cursor-1',
		queue: [],
		pendingVerification: [],
		nodes: { [base]: [file] },
		...overrides,
	}
}

describe('traversal cache shape', () => {
	it('accepts a resumable cache and ignores unknown fields from another build', () => {
		expect(
			isTraversalCacheCompatible(
				cache({ schemaVersion: 3, extra: '无关字段 🌱' }),
				base,
			),
		).toBe(true)
	})

	it('rejects a cache that cannot prove its verification coverage', () => {
		const { pendingVerification: _omitted, ...withoutField } = cache()
		expect(isTraversalCacheCompatible(withoutField, base)).toBe(false)
		expect(
			isTraversalCacheCompatible(
				cache({ pendingVerification: [`${base}待核对🌱/`] }),
				base,
			),
		).toBe(true)
		expect(
			isTraversalCacheCompatible(
				cache({ nodes: { [base]: [{ path: 1 }] } }),
				base,
			),
		).toBe(false)
	})

	it('rejects entries outside the synced remote directory', () => {
		for (const overrides of [
			{ queue: ['/另一目录🌱/条目📘/'] },
			{ pendingVerification: ['/另一目录🌱/条目📘/'] },
			{ unreadablePaths: [{ path: '/另一目录🌱/条目📘/', operation: 'list' }] },
			{ nodes: { '/另一目录🌱/条目📘/': [file] } },
		]) {
			expect(isTraversalCacheCompatible(cache(overrides), base)).toBe(false)
		}
	})
})
