import { describe, expect, it } from 'vitest'
import {
	buildConflictCopyPath,
	parseConflictCopyPath,
	resolveConflictCopyPath,
} from './conflict-copy'

describe('safe conflict copies', () => {
	it.each([
		['目录📁/条目🌱.md', '目录📁/条目🌱-NSConflict-1234abcd.md'],
		[
			'目录📁/条目🌱-NSConflict-a1a1a1a.md',
			'目录📁/条目🌱-NSConflict-a1a1a1a-NSConflict-1234abcd.md',
		],
		[
			'目录📁/条目🌱-冲突-成员甲.md',
			'目录📁/条目🌱-冲突-成员甲-NSConflict-1234abcd.md',
		],
		['归档📦/草案.v2.tar.gz', '归档📦/草案.v2.tar-NSConflict-1234abcd.gz'],
		['目录📁/条目🌱', '目录📁/条目🌱-NSConflict-1234abcd'],
	])(
		'derives a Nutstore-style fingerprinted copy name from %s',
		(path, expected) => {
			expect(buildConflictCopyPath(path, '1234ABCD5678')).toBe(expected)
			expect(parseConflictCopyPath(expected)).not.toBeNull()
			expect(parseConflictCopyPath('目录📁/条目🌱.md')).toBeNull()
		},
	)

	it.each([
		[
			'note-NSConflict-1234abcd.md',
			{
				originalPath: 'note.md',
				label: 'NSConflict-1234abcd',
				hash: '1234abcd',
			},
		],
		[
			'./root-NSConflict-deadbeef.md',
			{
				originalPath: 'root.md',
				label: 'NSConflict-deadbeef',
				hash: 'deadbeef',
			},
		],
		[
			'归档📦/笔记🌱/草案.v2.tar-NSConflict-cafe1234.gz',
			{
				originalPath: '归档📦/笔记🌱/草案.v2.tar.gz',
				label: 'NSConflict-cafe1234',
				hash: 'cafe1234',
			},
		],
		[
			'目录📁/扩展名无-NSConflict-9988aabb',
			{
				originalPath: '目录📁/扩展名无',
				label: 'NSConflict-9988aabb',
				hash: '9988aabb',
			},
		],
		[
			'a-NSConflict-11111111-NSConflict-22222222.md',
			{
				originalPath: 'a-NSConflict-11111111.md',
				label: 'NSConflict-22222222',
				hash: '22222222',
			},
		],
		[
			'归档📦/草案 🌿-NSConflict-ABCD1234.md',
			{
				originalPath: '归档📦/草案 🌿.md',
				label: 'NSConflict-ABCD1234',
				hash: 'abcd1234',
			},
		],
		[
			'归档📦/草案 🌿-NSConflict.md',
			{ originalPath: '归档📦/草案 🌿.md', label: 'NSConflict' },
		],
		[
			'归档📦/草案 🌿-冲突-成员甲.docx',
			{ originalPath: '归档📦/草案 🌿.docx', label: '冲突-成员甲' },
		],
		[
			'归档📦/笔记 🧭-NSConflict2514-成员乙-mac13.3.1.json',
			{
				originalPath: '归档📦/笔记 🧭.json',
				label: 'NSConflict2514-成员乙-mac13.3.1',
			},
		],
		[
			'归档📦/图例 🎨-conflict.txt',
			{ originalPath: '归档📦/图例 🎨.txt', label: 'conflict' },
		],
		[
			'归档📦/条目 🌱-冲突-草稿-NSConflict-成员丙.md',
			{
				originalPath: '归档📦/条目 🌱-冲突-草稿.md',
				label: 'NSConflict-成员丙',
			},
		],
		[
			'归档📦/条目 🌱-NSConflict',
			{ originalPath: '归档📦/条目 🌱', label: 'NSConflict' },
		],
	])(
		'parses conflict copy path %s back to original and label',
		(path, expected) => {
			const parsed = parseConflictCopyPath(path)
			expect(parsed).toEqual(expected)
			expect(parsed?.originalPath.startsWith('./')).toBe(false)
		},
	)

	it.each([
		'note.md',
		'note.conflict-1234abcd.md',
		'目录📁/条目🌱.conflict-旧.md',
		'目录📁/条目🌱.conflict-draft.md',
		'目录📁/条目🌱-冲突记录.md',
		'目录📁/条目🌱-NSConflictX.md',
		'目录📁/-NSConflict.md',
		'.conflict-1234abcd.md',
		'.conflict-1234abcd',
		'folder/plain-file',
	])('returns null for non-conflict path %s', (path) => {
		expect(parseConflictCopyPath(path)).toBeNull()
	})

	it('requires the original sibling unless the copy has an exact fingerprint suffix', () => {
		const genericPath = '目录📁/条目 🌱-NSConflict-成员甲.md'
		expect(resolveConflictCopyPath(genericPath, () => false)).toBeNull()
		expect(
			resolveConflictCopyPath(
				genericPath,
				(originalPath) => originalPath === '目录📁/条目 🌱.md',
			),
		).toEqual({
			originalPath: '目录📁/条目 🌱.md',
			label: 'NSConflict-成员甲',
		})

		const fingerprintPath = '目录📁/条目 🌱-NSConflict-1234abcd.md'
		expect(resolveConflictCopyPath(fingerprintPath, () => false)).toEqual({
			originalPath: '目录📁/条目 🌱.md',
			label: 'NSConflict-1234abcd',
			hash: '1234abcd',
		})
		expect(
			resolveConflictCopyPath(
				fingerprintPath,
				(originalPath) => originalPath === '目录📁/条目 🌱.md',
			),
		).toEqual({
			originalPath: '目录📁/条目 🌱.md',
			label: 'NSConflict-1234abcd',
			hash: '1234abcd',
		})
	})
})
