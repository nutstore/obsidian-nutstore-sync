import { migrationHost } from '@test/harness/migration-host'
import { migrateSync } from '~/migrations/lsm/sync/migration'
import { describe, expect, it } from 'vitest'
import { MemoryVault } from '@test/harness/memory-vault'
import { objectHash } from 'ohash'
import { join } from 'path-browserify'
import type {
	FileSyncRecordModel,
	SyncRecordModel,
} from '~/migrations/versioned-types'
import { isRecord } from '~/settings/normalize-local'
import { LocalObjectStorage } from '~/storage'
import { getLocalObjectStorageDir } from '~/utils/local-vault-io'
import { localJson } from '~/utils/local-json'
import { SyncLocalState } from '~/sync/local-state'
import { sha256Base64, sha256Hex } from '~/utils/sha256'
import { stdRemotePath } from '~/utils/std-remote-path'
import { baseBlobKV, syncRecordKV } from '~/migrations/lsm/sync/baseline'

async function sourceDigestOf(text: string): Promise<string> {
	return sha256Base64(new TextEncoder().encode(text).buffer)
}

async function digestOf(text: string): Promise<string> {
	return sha256Hex(new TextEncoder().encode(text).buffer)
}

function sourceNamespace(vault: MemoryVault, remoteBaseDir: string): string {
	return objectHash({
		vaultName: vault.vault.getName(),
		remoteBaseDir: stdRemotePath(remoteBaseDir),
	})
}

function fileRecord(
	path: string,
	baseKey: string,
	size: number,
	etag: string,
): FileSyncRecordModel {
	const basename = path.split('/').pop() ?? path
	return {
		local: {
			path,
			basename,
			isDir: false,
			isDeleted: false,
			mtime: 100,
			size,
		},
		remote: {
			path,
			basename,
			isDir: false,
			isDeleted: false,
			mtime: 100,
			size,
			etag,
		},
		base: { key: baseKey },
	}
}

function upgrade(mem: MemoryVault, remoteDir: string) {
	return migrateSync(
		migrationHost(mem, {
			loginMode: 'manual',
			account: '账号 🌿',
			credential: 'password',
			nutstoreEnterpriseBaseUrl: 'https://dav.example.test',
			remoteDir,
		}),
	)
}

async function targetFor(mem: MemoryVault, remoteBaseDir: string) {
	return new SyncLocalState(
		mem.app,
		'账号 🌿',
		'https://dav.example.test/dav',
		remoteBaseDir,
	)
}

describe('sync-baseline direct IndexedDB import', () => {
	it('imports 1.6.2 IDB records and base blobs directly into .local with a verified binding', async () => {
		const mem = new MemoryVault({ name: '迁移仓库 🌱', configDir: '.配置 ⚙️' })
		const remoteBaseDir = '/样本目录 📘/'
		const namespace = sourceNamespace(mem, remoteBaseDir)
		const contentText = '基线正文 Baseline 🌱\n第二行 📘'
		const contentBytes = new TextEncoder().encode(contentText).buffer
		const baseKey = await sourceDigestOf(contentText)
		const hexKey = await digestOf(contentText)
		await baseBlobKV.set(baseKey, new Blob([contentBytes]))
		const validPath = '文档 目录 📁/示例 笔记 🌱.md'
		const validRecord = {
			local: {
				path: validPath,
				basename: '示例 笔记 🌱.md',
				isDir: false,
				isDeleted: false,
				mtime: 100,
				size: contentBytes.byteLength,
			},
			remote: {
				path: validPath,
				basename: '示例 笔记 🌱.md',
				isDir: false,
				isDeleted: false,
				mtime: 100,
				size: contentBytes.byteLength,
			},
			base: { key: baseKey },
		}
		const unhashedBinaryRecord = {
			local: {
				path: '未哈希图片 🖼️.png',
				basename: '未哈希图片 🖼️.png',
				isDir: false,
				isDeleted: false,
				mtime: 300,
				size: 16,
			},
			remote: {
				path: '未哈希图片 🖼️.png',
				basename: '未哈希图片 🖼️.png',
				isDir: false,
				isDeleted: false,
				mtime: 300,
				size: 16,
			},
		}
		await syncRecordKV.set(
			namespace,
			new Map<string, unknown>([
				[validPath, validRecord],
				['非法记录.md', { local: { path: 123 } }],
				['损坏 基线 🌿.md', { ...validRecord, base: { key: 'bad' } }],
				['未哈希图片 🖼️.png', unhashedBinaryRecord],
			]),
		)

		const target = await targetFor(mem, remoteBaseDir)
		await upgrade(mem, remoteBaseDir)

		const { records } = await target.baseline.read()
		const migrated = records.get(validPath)
		expect(migrated?.base?.key).toBe(hexKey)
		expect(records.get('损坏 基线 🌿.md')).toBeDefined()
		expect(records.get('非法记录.md')).toBeUndefined()
		expect(records.get('未哈希图片 🖼️.png')).toBeDefined()
		const storedBase = await target.getBase(hexKey)
		expect(storedBase).not.toBeNull()
		expect(new TextDecoder().decode(await storedBase!.arrayBuffer())).toBe(
			contentText,
		)
		const bucketRaw = mem.readBytesDirect(
			join(
				getLocalObjectStorageDir(mem.vault.configDir, mem.app.appId),
				'plain/data',
				target.baseline.bucketKeyFor(validPath),
			),
		)
		expect(bucketRaw).toBeDefined()
		const baseRaw = mem.readBytesDirect(
			join(
				getLocalObjectStorageDir(mem.vault.configDir, mem.app.appId),
				'plain/data',
				`${target.keyPrefix}/bases/${hexKey.slice(0, 2)}/${hexKey}`,
			),
		)
		expect(baseRaw).toBeDefined()
		expect(await syncRecordKV.get(namespace)).toBeNull()
		expect(await baseBlobKV.get(baseKey)).toBeNull()
	})

	it('trusts an existing new-format baseline instead of re-importing stale IDB records', async () => {
		const mem = new MemoryVault({ name: '续传仓库 🧩', configDir: '.配置' })
		const remoteBaseDir = '/中断目录 📘/'
		const namespace = sourceNamespace(mem, remoteBaseDir)
		const pathOld = '旧记录 🌿.md'
		const pathNew = '新记录 🌱.md'
		const oldBase = await sourceDigestOf('旧正文')
		const newBase = await digestOf('新正文')
		const local = {
			path: pathOld,
			basename: '旧记录 🌿.md',
			isDir: false as const,
			isDeleted: false,
			mtime: 1,
			size: 3,
		}
		const oldRecord: SyncRecordModel = {
			local,
			remote: { ...local, etag: 'old-etag' },
			base: { key: oldBase },
		}
		const newLocal = {
			...local,
			path: pathNew,
			basename: '新记录 🌱.md',
		}
		const newRecord: FileSyncRecordModel = {
			local: newLocal,
			remote: { ...newLocal, etag: 'new-etag' },
			base: { key: newBase },
		}
		await syncRecordKV.set(namespace, new Map([[pathOld, oldRecord]]))
		const target = await targetFor(mem, remoteBaseDir)
		await target.baseline.write(new Map([[pathNew, newRecord]]))

		await upgrade(mem, remoteBaseDir)
		const { records } = await target.baseline.read()
		expect(records.get(pathOld)).toBeUndefined()
		expect(records.get(pathNew)?.base?.key).toBe(newBase)
		expect(await syncRecordKV.get(namespace)).toBeNull()
	})

	it('discards an incomplete baseline when a bucket write fails', async () => {
		const mem = new MemoryVault({ name: '失败重试仓库 🧩', configDir: '.配置' })
		const remoteBaseDir = '/失败目录 📘/'
		const namespace = sourceNamespace(mem, remoteBaseDir)
		const path = '笔记 🌿.md'
		const baseKey = await sourceDigestOf('失败重试正文')
		await syncRecordKV.set(
			namespace,
			new Map([[path, fileRecord(path, baseKey, 8, 'etag-1')]]),
		)
		const target = await targetFor(mem, remoteBaseDir)
		const bucketPath = join(
			getLocalObjectStorageDir(mem.vault.configDir, mem.app.appId),
			'plain/data',
			target.baseline.bucketKeyFor(path),
		)
		mem.faults.onWrite = (writePath) =>
			writePath === bucketPath ? new Error('写入分片失败 🧩') : undefined
		await upgrade(mem, remoteBaseDir)
		expect(await target.baseline.hasPendingImport()).toBe(false)
		expect(await syncRecordKV.get(namespace)).toBeNull()
		mem.faults.onWrite = undefined
		await migrateSync(migrationHost(mem))
		expect((await target.baseline.read()).records.size).toBe(0)
	})

	it('imports records without dropping them when a source base blob is unreadable', async () => {
		const mem = new MemoryVault({
			name: '快照容错仓库 🧩',
			configDir: '.配置 ⚙️',
		})
		const remoteBaseDir = '/快照目录 📘/'
		const namespace = sourceNamespace(mem, remoteBaseDir)
		const path = '快照 目录 🌿/示例 🧩.md'
		const baseKey = await sourceDigestOf('缺失快照')
		const hexKey = await digestOf('缺失快照')
		await syncRecordKV.set(
			namespace,
			new Map([[path, fileRecord(path, baseKey, 8, 'etag-2')]]),
		)
		const target = await targetFor(mem, remoteBaseDir)
		try {
			await upgrade(mem, remoteBaseDir)
			const migrated = (await target.baseline.read()).records.get(path)
			expect(migrated?.base?.key).toBe(hexKey)
			expect(await target.getBase(hexKey)).toBeNull()
		} finally {
			await syncRecordKV.unset(namespace)
		}
	})

	it('discards the scoped IDB source and ciphertext after decryption fails', async () => {
		const mem = new MemoryVault({ name: '清理仓库 🌿', configDir: '.配置' })
		const remoteBaseDir = '/清理目录 📘/'
		const namespace = sourceNamespace(mem, remoteBaseDir)
		const baseKey = await sourceDigestOf('清理快照 🌿')
		await baseBlobKV.set(baseKey, new Blob(['清理快照 🌿']))
		await syncRecordKV.set(
			namespace,
			new Map([['a.md', fileRecord('a.md', baseKey, 8, 'etag-1')]]),
		)
		const host = migrationHost(mem, {
			loginMode: 'sso',
			remoteDir: remoteBaseDir,
			oauthResponseText: 'invalid',
			accountId: 'discard',
		})
		await migrateSync(host)
		expect(await host.loadData()).toEqual({})
		const device = localJson(
			new LocalObjectStorage(mem.app).aead,
			'settings.json',
			isRecord,
		)
		expect((await device.read()).value).toMatchObject({
			loginMode: 'sso',
			remoteDir: remoteBaseDir,
		})
		expect(await syncRecordKV.get(namespace)).toBeNull()
		expect(await baseBlobKV.get(baseKey)).toBeNull()
	})

	it('keeps a source base blob shared by another unmigrated namespace', async () => {
		const mem = new MemoryVault({ name: '共享仓库 🧩', configDir: '.配置' })
		const remoteBaseDir = '/当前目录 📘/'
		const otherBaseDir = '/其他目录 🌱/'
		const namespace = sourceNamespace(mem, remoteBaseDir)
		const otherNamespace = sourceNamespace(mem, otherBaseDir)
		const baseKey = await sourceDigestOf('共享快照 🌿')
		const record = fileRecord('笔记 🌿.md', baseKey, 8, 'etag-1')
		await baseBlobKV.set(baseKey, new Blob(['共享快照 🌿']))
		await syncRecordKV.set(namespace, new Map([['笔记 🌿.md', record]]))
		await syncRecordKV.set(otherNamespace, new Map([['笔记 🌿.md', record]]))
		try {
			await upgrade(mem, remoteBaseDir)
			expect(await syncRecordKV.get(namespace)).toBeNull()
			expect(await baseBlobKV.get(baseKey)).not.toBeNull()
			await upgrade(mem, otherBaseDir)
			expect(await baseBlobKV.get(baseKey)).toBeNull()
		} finally {
			await syncRecordKV.unset(namespace)
			await syncRecordKV.unset(otherNamespace)
			await baseBlobKV.unset(baseKey)
		}
	})
})
