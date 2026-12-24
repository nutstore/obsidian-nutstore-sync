import { createDeferred, flushMicrotasks } from '@test/harness/async-scheduler'
import { describe, expect, it, vi } from 'vitest'
import type { Stat, Vault } from 'obsidian'
import { LocalVaultFileSystem } from '~/fs/local-vault'
import { SyncScope } from '~/sync/scope'
import { traverseLocalVault } from './traverse-local-vault'

function fixture(folder: string, file: string) {
	const list = vi.fn(async (path: string) =>
		path === '/'
			? { files: [], folders: [folder] }
			: { files: [file], folders: [] },
	)
	const stat = vi.fn(async (path: string): Promise<Stat | null> => ({
		type: path === folder ? 'folder' : 'file',
		mtime: 1,
		ctime: 1,
		size: 8,
	}))
	const vault = {
		configDir: '.obsidian',
		getAbstractFileByPath: () => null,
		adapter: { list, stat },
	} as unknown as Vault
	return { vault, list, stat }
}

describe.each([
	['Notes', 'Notes/Example.md'],
	['笔记', '笔记/示例.md'],
	['记录🌱', '记录🌱/Note 笔记🌱.md'],
])('complete local scanning: %s', (folder, file) => {
	it('reads adapter metadata even when the vault index is empty', async () => {
		const f = fixture(folder, file)
		const snapshot = await traverseLocalVault(f.vault, '/')
		expect(snapshot.entries.map((s) => s.path)).toEqual([folder, file])
	})

	it('isolates a subtree when a nested listing fails', async () => {
		const f = fixture(folder, file)
		const cause = new Error('Folder unavailable')
		f.list.mockImplementation(async (path) => {
			if (path === folder) throw cause
			return { files: [], folders: [folder] }
		})
		const scope = new SyncScope()
		const snapshot = await traverseLocalVault(f.vault, '/', scope)

		expect(snapshot.entries).toEqual([])
		expect(snapshot.issues).toEqual([
			{
				path: folder,
				operation: 'list',
				cause,
			},
		])
	})

	it.each(['folder', 'file'])(
		'isolates missing %s metadata and scans afresh on a later attempt',
		async (kind) => {
			const f = fixture(folder, file)
			const readStat = f.stat.getMockImplementation()!
			f.stat.mockImplementation(async (path) =>
				path === (kind === 'folder' ? folder : file) ? null : readStat(path),
			)
			expect((await traverseLocalVault(f.vault, '/')).issues).toEqual([
				expect.objectContaining({
					path: kind === 'folder' ? folder : file,
					operation: 'stat',
				}),
			])
			f.stat.mockImplementation(readStat)
			const snapshot = await traverseLocalVault(f.vault, '/')
			expect(snapshot.entries.map((s) => s.path)).toEqual([folder, file])
		},
	)

	it('preserves metadata errors as diagnostics', async () => {
		const f = fixture(folder, file)
		const cause = new Error('Metadata unavailable')
		f.stat.mockRejectedValueOnce(cause)
		expect((await traverseLocalVault(f.vault, '/')).issues[0]).toMatchObject({
			cause,
		})
	})

	it('preserves cancellation without reporting a scan failure', async () => {
		const f = fixture(folder, file)
		const cause = new DOMException('Module disabled', 'AbortError')
		f.list.mockRejectedValueOnce(cause)
		await expect(traverseLocalVault(f.vault, '/')).rejects.toBe(cause)
	})

	it('accepts a successfully scanned empty vault', async () => {
		const f = fixture(folder, file)
		f.list.mockResolvedValue({ files: [], folders: [] })
		await expect(traverseLocalVault(f.vault, '/')).resolves.toEqual({
			entries: [],
			issues: [],
		})
	})
	it('ignores inaccessible excluded directories', async () => {
		const f = fixture(folder, file)
		f.stat.mockRejectedValue(new Error('Excluded path unavailable'))
		f.list.mockImplementation(async (path) => {
			if (path !== '/') throw new Error('Excluded path unavailable')
			return { files: [], folders: [folder] }
		})
		const scope = new SyncScope([
			{
				expr: `/${folder}/`,
				type: 'exclude',
				options: { caseSensitive: false },
			},
		])
		expect(await traverseLocalVault(f.vault, '/', scope)).toEqual({
			entries: [],
			issues: [],
		})
	})

	it('still aborts when the root listing fails', async () => {
		const f = fixture(folder, file)
		f.list.mockRejectedValueOnce(new Error('Root unavailable'))
		await expect(traverseLocalVault(f.vault, '/')).rejects.toMatchObject({
			name: 'LocalScanError',
		})
	})
})

describe('scanning with many unreadable folders', () => {
	it('isolates every unreadable folder while keeping healthy siblings in scope', async () => {
		const count = 200
		const folders = Array.from(
			{ length: count },
			(_, i) => `目录 Folder ${i}🌱`,
		)
		const files = Array.from({ length: count }, (_, i) => `笔记 Note ${i}📘.md`)
		const vault = {
			configDir: '.obsidian',
			getAbstractFileByPath: () => null,
			adapter: {
				list: async (path: string) => {
					if (path === '/') return { files, folders }
					throw new Error('Unavailable 暂不可用🌿')
				},
				stat: async (path: string): Promise<Stat> => ({
					type: path.endsWith('.md') ? 'file' : 'folder',
					mtime: 1,
					ctime: 1,
					size: 8,
				}),
			},
		} as unknown as Vault
		const scope = new SyncScope()
		const snapshot = await traverseLocalVault(vault, '/', scope)

		expect(snapshot.issues).toHaveLength(count)
		expect(scope.issues).toHaveLength(count)
		// Healthy siblings stay in scope; every failed folder is protected.
		expect(files.every((f) => scope.allows(f, { subtree: true }))).toBe(true)
		expect(folders.some((f) => scope.allows(f, { subtree: true }))).toBe(false)
	})
})

describe('bounded concurrency and yielding during traversal', () => {
	it('yields while listing many sibling folders, including empty folders', async () => {
		const folders = Array.from({ length: 100 }, (_, i) => `目录 ${i}📁`)
		let listed = 0
		let timerRan = false
		let timerRanBeforeLastList = false
		const vault = {
			configDir: '.obsidian',
			getAbstractFileByPath: () => null,
			adapter: {
				list: async (path: string) => {
					if (path === '/') return { files: [], folders }
					listed++
					if (listed === 1) setTimeout(() => (timerRan = true), 0)
					if (listed === folders.length) timerRanBeforeLastList = timerRan
					return { files: [], folders: [] }
				},
				stat: async (): Promise<Stat> => ({
					type: 'folder',
					mtime: 1,
					ctime: 1,
					size: 0,
				}),
			},
		} as unknown as Vault

		const snapshot = await traverseLocalVault(vault, '/', new SyncScope(), {
			concurrency: 4,
			yieldEvery: 16,
		})
		expect(snapshot.entries).toHaveLength(folders.length)
		expect(timerRanBeforeLastList).toBe(true)
	})

	it('cancels the local walk before blocked reads finish and ignores their late results', async () => {
		const controller = new AbortController()
		const folder = '慢速目录📁'
		const broken = '暂不可读🌿.md'
		const queued = '排队目录🌱'
		const folderRead = createDeferred<Stat>()
		const brokenRead = createDeferred<Stat>()
		const readsStarted = createDeferred()
		const list = vi.fn(async () => ({
			files: [broken],
			folders: [folder, queued],
		}))
		let started = 0
		const stat = vi.fn(async (path: string) => {
			if (++started === 2) readsStarted.resolve()
			if (path === folder) return folderRead.promise
			if (path === broken) return brokenRead.promise
			throw new Error(`Unexpected stat: ${path}`)
		})
		const vault = {
			configDir: '.obsidian',
			getRoot: () => ({ path: '/' }),
			getAbstractFileByPath: () => null,
			adapter: { list, stat },
		} as unknown as Vault
		const fs = new LocalVaultFileSystem({
			vault,
			filterRules: {
				configDir: vault.configDir,
				configDirSyncMode: 'all',
				rules: [],
			},
			traversal: { concurrency: 2, signal: controller.signal },
		})

		let outcome: unknown
		const scanning = fs.walk().then(
			(snapshot) => (outcome = snapshot),
			(error: unknown) => (outcome = error),
		)
		await readsStarted.promise
		controller.abort()
		try {
			await flushMicrotasks()
			expect(outcome).toMatchObject({ name: 'AbortError' })
			expect(folderRead.settled).toBe(false)
			expect(brokenRead.settled).toBe(false)
		} finally {
			folderRead.resolve({ type: 'folder', mtime: 1, ctime: 1, size: 0 })
			brokenRead.reject(new Error('延迟读取失败🌿'))
		}
		await scanning
		await flushMicrotasks()
		expect(list.mock.calls).toHaveLength(1)
		expect(stat.mock.calls).toEqual([[broken], [folder]])
		expect(fs.scope.issues).toEqual([])
		expect(fs.scope.allows(broken)).toBe(true)
	})

	it('caps concurrent adapter list/stat calls across nested CJK and emoji entries', async () => {
		const folders = ['归档 Archive📁', '草稿 Draft🌱']
		const files = Array.from(
			{ length: 20 },
			(_, i) => `${folders[i % 2]}/条目 Item ${i}📘.md`,
		)
		let active = 0
		let peak = 0
		const track = async <T>(fn: () => Promise<T> | T): Promise<T> => {
			active++
			peak = Math.max(peak, active)
			await Promise.resolve()
			try {
				return await fn()
			} finally {
				active--
			}
		}
		const vault = {
			configDir: '.obsidian',
			getAbstractFileByPath: () => null,
			adapter: {
				list: (path: string) =>
					track(() =>
						path === '/'
							? { files: [], folders }
							: {
									files: files.filter((f) => f.startsWith(`${path}/`)),
									folders: [],
								},
					),
				stat: (path: string) =>
					track((): Stat => ({
						type: folders.includes(path) ? 'folder' : 'file',
						mtime: 1,
						ctime: 1,
						size: 16,
					})),
			},
		} as unknown as Vault

		const snapshot = await traverseLocalVault(vault, '/', new SyncScope(), {
			concurrency: 3,
			yieldEvery: 8,
		})

		expect(peak).toBeLessThanOrEqual(3)
		expect(snapshot.issues).toEqual([])
		expect(snapshot.entries).toHaveLength(folders.length + files.length)
	})

	it('yields to macrotasks between batches and stops on abort', async () => {
		const files = Array.from(
			{ length: 12 },
			(_, i) => `媒体库 Media📦/片段 Clip ${i}🎬.mp4`,
		)
		let macrotaskRanBeforeLastStat = false
		let macrotaskScheduled = false
		let macrotaskRan = false
		let statIndex = 0

		const vault = {
			configDir: '.obsidian',
			getAbstractFileByPath: () => null,
			adapter: {
				list: async (path: string) =>
					path === '/'
						? { files: [], folders: ['媒体库 Media📦'] }
						: { files, folders: [] },
				stat: async (path: string): Promise<Stat> => {
					statIndex++
					if (statIndex === 2 && !macrotaskScheduled) {
						macrotaskScheduled = true
						setTimeout(() => {
							macrotaskRan = true
						}, 0)
					}
					if (statIndex === files.length + 1) {
						macrotaskRanBeforeLastStat = macrotaskRan
					}
					return {
						type: path === '媒体库 Media📦' ? 'folder' : 'file',
						mtime: 1,
						ctime: 1,
						size: 1024,
					}
				},
			},
		} as unknown as Vault

		const snapshot = await traverseLocalVault(vault, '/', new SyncScope(), {
			concurrency: 2,
			yieldEvery: 4,
		})
		expect(snapshot.entries).toHaveLength(files.length + 1)
		expect(macrotaskRanBeforeLastStat).toBe(true)

		const controller = new AbortController()
		let abortedStatCount = 0
		const abortVault = {
			configDir: '.obsidian',
			getAbstractFileByPath: () => null,
			adapter: {
				list: async (path: string) =>
					path === '/'
						? { files: [], folders: ['媒体库 Media📦'] }
						: { files, folders: [] },
				stat: async (path: string): Promise<Stat> => {
					abortedStatCount++
					if (abortedStatCount === 5) controller.abort()
					return {
						type: path === '媒体库 Media📦' ? 'folder' : 'file',
						mtime: 1,
						ctime: 1,
						size: 1024,
					}
				},
			},
		} as unknown as Vault

		await expect(
			traverseLocalVault(abortVault, '/', new SyncScope(), {
				concurrency: 2,
				yieldEvery: 4,
				signal: controller.signal,
			}),
		).rejects.toMatchObject({ name: 'AbortError' })
		expect(abortedStatCount).toBeLessThan(files.length + 1)
	})
})
