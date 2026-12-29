import { createMemoryClock, MemoryVault } from '@test/harness/memory-vault'
import { MemoryWebDAV } from '@test/harness/memory-webdav'
import { describe, expect, it, vi } from 'vitest'
import { sha256Hex } from '~/utils/sha256'
import { statVaultItem } from '~/utils/stat-vault-item'
import { statWebDAVItem } from '~/utils/stat-webdav-item'
import { getLocalStateDir, isLocalStatePath } from '~/utils/local-vault-io'
import {
	buildConflictCopyPath,
	parseConflictCopyPath,
	publishSafeConflictCopy,
	resolveConflictCopyPath,
} from './conflict-copy'

const localText = '本地样式 🌱'
const cloudText = '云端样式 📘'
const root = '/同步📁'
const configDir = '.配置⚙️'

async function fixture(localPath = '示例📁/条目🌿.md') {
	const clock = createMemoryClock()
	const vault = new MemoryVault({ clock, configDir })
	vault.seedFolder(getLocalStateDir(configDir))
	const remote = new MemoryWebDAV({ clock })
	const remotePath = `${root}/${localPath}`
	vault.seedFile(localPath, localText)
	remote.seedFile(remotePath, cloudText)
	const localStat = await statVaultItem(vault.vault, localPath)
	const remoteStat = await statWebDAVItem(remote.client, remotePath)
	if (!localStat || localStat.isDir || remoteStat.isDir)
		throw new Error('Expected two files')
	const localContentHash = await sha256Hex(new TextEncoder().encode(localText))
	const copyPath = buildConflictCopyPath(localPath, localContentHash)
	const snapshot = {
		localStat,
		remoteStat,
		localBuffer: new TextEncoder().encode(localText).buffer,
		remoteBuffer: new TextEncoder().encode(cloudText).buffer,
	}
	const publish = (allowsCopyPath?: (path: string) => boolean) =>
		publishSafeConflictCopy(
			{ vault: vault.vault, webdav: remote.client },
			snapshot,
			allowsCopyPath,
		)
	return {
		clock,
		vault,
		remote,
		localPath,
		remotePath,
		copyPath,
		remoteCopyPath: `${root}/${copyPath}`,
		publish,
	}
}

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

	it.each([`${configDir}/插件🌿.md`, '.agents/NUTSTORE-SYNC/草稿🌿.md'])(
		'does not create copies inside %s',
		async (path) => {
			const world = await fixture(path)
			await expect(world.publish()).rejects.toThrow('not available')
			expect(world.vault.mutations).toEqual([])
			expect(world.remote.mutatingOps).toEqual([])
		},
	)

	it.each([false, true])(
		'publishes directly and reuses an already-published copy (retry: %s)',
		async (retry) => {
			const world = await fixture()
			const move = vi.spyOn(world.remote.client, 'moveFile')
			if (retry) {
				world.vault.seedFile(world.copyPath, localText)
				world.remote.seedFile(world.remoteCopyPath, localText)
			}
			const records = await world.publish()
			expect(move).not.toHaveBeenCalled()
			expect(
				world.remote.mutatingOps
					.filter((op) => op.op === 'put')
					.map((op) => op.path),
			).toEqual(retry ? [] : [world.remoteCopyPath])
			expect(world.vault.readTextDirect(world.localPath)).toBe(cloudText)
			expect(world.vault.readTextDirect(world.copyPath)).toBe(localText)
			expect(world.vault.mutations.map(({ op }) => op)).not.toContain('rename')
			expect(records.original.local.path).toBe(world.localPath)
			expect(records.copy.local.path).toBe(world.copyPath)
			expect(
				world.remote.ops
					.filter(({ op }) => op === 'get')
					.map(({ path }) => path),
			).toEqual(retry ? [world.remoteCopyPath] : [])
			if (retry)
				expect(
					world.vault.mutations
						.map(({ path }) => path)
						.filter((path) => !isLocalStatePath(path, configDir)),
				).toEqual([world.localPath])
		},
	)

	it.each(['put', 'propfind'] as const)(
		'leaves the original untouched on direct conflict copy %s failure',
		async (failure) => {
			const world = await fixture()
			world.remote.addFault({
				op: failure,
				pathPattern: /NSConflict/,
				error: { status: 500 },
			})
			await expect(world.publish()).rejects.toThrow()
			expect(world.vault.readTextDirect(world.localPath)).toBe(localText)
			expect(world.vault.readTextDirect(world.copyPath)).toBe(
				failure === 'put' ? localText : undefined,
			)
		},
	)

	it('reuses an existing remote copy without comparing or uploading it again', async () => {
		const world = await fixture()
		world.remote.seedFile(world.remoteCopyPath, '已有副本')
		const records = await world.publish()
		expect(
			world.remote.mutatingOps.filter((op) => op.op === 'put'),
		).toHaveLength(1)
		expect(world.vault.readTextDirect(world.localPath)).toBe(cloudText)
		expect(records.copy.remote.path).toBe(
			`${world.copyPath.replace('.md', '')}-1.md`,
		)
	})

	it('leaves both originals untouched when the destination is out of scope', async () => {
		const world = await fixture()
		const allowsCopyPath = vi.fn(() => false)
		await expect(world.publish(allowsCopyPath)).rejects.toThrow('unavailable')
		expect(allowsCopyPath).toHaveBeenCalledWith(world.copyPath)
		expect(world.vault.mutations).toEqual([])
		expect(world.remote.mutatingOps).toEqual([])
	})

	it.each(['exact', 'case alias'] as const)(
		'keeps an occupied %s local destination and chooses another path',
		async (kind) => {
			const world = await fixture()
			const occupied =
				kind === 'exact' ? world.copyPath : world.copyPath.replace('.md', '.MD')
			world.vault.seedFile(occupied, '其他样式 🎨')
			await expect(world.publish()).resolves.toBeDefined()
			expect(world.vault.readTextDirect(occupied)).toBe('其他样式 🎨')
			expect(world.vault.mutations.length).toBeGreaterThan(0)
			expect(world.remote.mutatingOps.length).toBeGreaterThan(0)
		},
	)

	it.each(['local-stat', 'local-bytes'] as const)(
		'rejects a stale %s snapshot before publication',
		async (side) => {
			const world = await fixture()
			if (side === 'local-stat') world.clock.advance(2_000)
			world.vault.seedFile(world.localPath, '本地样式 🎨')
			await expect(world.publish()).rejects.toThrow('snapshot changed')
			expect(world.vault.mutations).toEqual([])
			expect(world.remote.mutatingOps).toEqual([])
		},
	)
})
