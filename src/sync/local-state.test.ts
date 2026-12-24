import { getLocalObjectStorageDir } from '~/utils/local-vault-io'
import { createDeferred } from '@test/harness/async-scheduler'
import { MemoryVault } from '@test/harness/memory-vault'
import { describe, expect, it, vi } from 'vitest'
import type {
	FileSyncRecordModel,
	SyncRecordModel,
} from '~/migrations/versioned-types'
import { SyncRecord } from './record'
import {
	BASELINE_BUCKET_IDS,
	getBaselineBucketId,
	SyncLocalState,
} from './local-state'

const TEST_DIGEST = 'a'.repeat(64)

function createTestRecord(
	path: string,
	mtime = 1,
	baseKey = TEST_DIGEST,
): FileSyncRecordModel {
	const basename = path.split('/').pop() ?? path
	return {
		local: {
			path,
			basename,
			isDir: false,
			isDeleted: false,
			mtime,
			size: 1,
		},
		remote: {
			path,
			basename,
			isDir: false,
			isDeleted: false,
			mtime,
			size: 1,
			etag: `etag-${mtime}`,
		},
		base: { key: baseKey },
	}
}

function physicalPath(key: string) {
	return `${getLocalObjectStorageDir('.obsidian', 'memory-vault')}/plain/data/${key}`
}

function baselineDirectory(state: SyncLocalState) {
	return physicalPath(`${state.baseline.prefix}/placeholder`).replace(
		/\/placeholder$/,
		'',
	)
}

describe('device-local state', () => {
	it('isolates a baseline and merge base by account, endpoint, and normalized remote directory', async () => {
		const memory = new MemoryVault()
		const personal = 'https://personal.example.test/dav'
		const enterprise = 'https://team.example.test/tenant/dav'
		const folder = '/样式🌱/条目📘/'
		const state = new SyncLocalState(memory.app, '账号🌱', personal, folder)
		const bytes = new TextEncoder().encode('共同版本 📘').buffer
		const key = await state.storeBase(bytes)
		expect(key).toMatch(/^[0-9a-f]{64}$/)
		const recordPath = '条目📘.md'
		const record: SyncRecordModel = {
			local: {
				path: recordPath,
				basename: recordPath,
				isDir: false,
				isDeleted: false,
				mtime: 1,
				size: 1,
			},
			remote: {
				path: recordPath,
				basename: recordPath,
				isDir: false,
				isDeleted: false,
				mtime: 1,
				size: 1,
				etag: 'meaningless-etag',
			},
			base: { key },
		}
		await new SyncRecord(state).setRecords(new Map([[recordPath, record]]))
		expect(
			await memory.adapter.exists(
				physicalPath(state.baseline.bucketKeyFor(recordPath)),
			),
		).toBe(true)
		expect(
			await memory.adapter.exists(
				physicalPath(`${state.keyPrefix}/bases/${key.slice(0, 2)}/${key}`),
			),
		).toBe(true)
		const equivalent = new SyncLocalState(
			memory.app,
			'账号🌱',
			personal,
			'/样式🌱//条目📘/.',
		)
		expect([...(await new SyncRecord(equivalent).getRecords()).keys()]).toEqual(
			[recordPath],
		)
		expect(await (await equivalent.getBase(key))?.arrayBuffer()).toEqual(bytes)
		const enterpriseState = new SyncLocalState(
			memory.app,
			'账号🌱',
			enterprise,
			folder,
		)
		expect(await new SyncRecord(enterpriseState).getRecords()).toEqual(
			new Map(),
		)
		expect(await enterpriseState.getBase(key)).toBeNull()
		expect([...(await new SyncRecord(state).getRecords()).keys()]).toEqual([
			recordPath,
		])
		for (const other of [
			new SyncLocalState(memory.app, '另一个账号🍃', personal, folder),
			new SyncLocalState(memory.app, '账号🌱', personal, '/另一目录🌱/'),
		]) {
			expect(await new SyncRecord(other).getRecords()).toEqual(new Map())
			expect(await other.getBase(key)).toBeNull()
		}
	})

	it('rejects a valid digest whose stored base bytes do not match the key', async () => {
		const memory = new MemoryVault()
		const state = new SyncLocalState(
			memory.app,
			'账号🌱',
			'https://personal.example.test/dav',
			'/样式🌱/',
		)
		const key = TEST_DIGEST
		await memory.adapter.writeBinary(
			physicalPath(`${state.keyPrefix}/bases/${key.slice(0, 2)}/${key}`),
			new TextEncoder().encode('wrong').buffer,
		)
		expect(await state.getBase(key)).toBeNull()
	})

	it('shards baseline into 16 path-hash buckets with differential writes and single-bucket lookup', async () => {
		const memory = new MemoryVault()
		const { adapter } = memory
		const state = new SyncLocalState(
			memory.app,
			'账号🌱',
			'https://personal.example.test/dav',
			'/样式🌱/',
		)

		expect(getBaselineBucketId('/目录🌿//笔记📘.md')).toBe(
			getBaselineBucketId('目录🌿\\笔记📘.md'),
		)
		const allPaths = Array.from(
			{ length: 48 },
			(_, i) => `分区-${i}/条目-${i}🌱📘.md`,
		)
		const bucketsByPath = new Map(
			allPaths.map((p) => [p, getBaselineBucketId(p)] as const),
		)
		for (const id of bucketsByPath.values()) {
			expect(BASELINE_BUCKET_IDS).toContain(id)
		}

		const distinctPaths: string[] = []
		const seenBuckets = new Set<string>()
		for (const [p, id] of bucketsByPath) {
			if (!seenBuckets.has(id)) {
				seenBuckets.add(id)
				distinctPaths.push(p)
				if (distinctPaths.length === 3) break
			}
		}
		expect(distinctPaths).toHaveLength(3)
		const [pathA, pathB, pathC] = distinctPaths

		const syncRecord = new SyncRecord(state)
		const initial = new Map<string, SyncRecordModel>([
			[pathA, createTestRecord(pathA, 1)],
			[pathB, createTestRecord(pathB, 1)],
			[pathC, createTestRecord(pathC, 1)],
		])
		await syncRecord.setRecords(initial)

		const { files: createdFiles } = await adapter.list(baselineDirectory(state))
		expect(createdFiles.sort()).toEqual(
			distinctPaths
				.map((p) => physicalPath(state.baseline.bucketKeyFor(p)))
				.sort(),
		)

		const writeSpy = vi.spyOn(adapter, 'writeBinary')
		const removeSpy = vi.spyOn(adapter, 'remove')
		const next = await syncRecord.getRecords()
		next.set(pathA, createTestRecord(pathA, 2))
		await syncRecord.setRecords(next)
		expect(writeSpy.mock.calls.map(([p]) => p)).toEqual([
			physicalPath(state.baseline.bucketKeyFor(pathA)),
		])
		expect(removeSpy).not.toHaveBeenCalled()

		writeSpy.mockClear()
		removeSpy.mockClear()
		await syncRecord.batchDelete([pathB])
		expect(writeSpy).not.toHaveBeenCalled()
		expect(removeSpy.mock.calls.map(([p]) => p)).toEqual([
			physicalPath(state.baseline.bucketKeyFor(pathB)),
		])
		expect(
			await adapter.exists(physicalPath(state.baseline.bucketKeyFor(pathB))),
		).toBe(false)

		const readSpy = vi.spyOn(adapter, 'readBinary')
		const freshReader = new SyncRecord(state)
		expect(await freshReader.getRecord(pathA)).toEqual(
			createTestRecord(pathA, 2),
		)
		expect(readSpy.mock.calls.map(([p]) => p)).toEqual([
			physicalPath(state.baseline.bucketKeyFor(pathA)),
		])
		expect(await freshReader.getRecord(pathB)).toBeUndefined()

		await state.baseline.clear()
		expect(await adapter.exists(baselineDirectory(state))).toBe(false)
		expect(await new SyncRecord(state).getRecords()).toEqual(new Map())
	})

	it('isolates a damaged or mismatched bucket without losing other buckets or GC safety', async () => {
		const memory = new MemoryVault()
		const { adapter } = memory
		const state = new SyncLocalState(
			memory.app,
			'账号🌱',
			'https://personal.example.test/dav',
			'/样式🌱/',
		)
		const pathA = '目录🌿/条目-A📘.md'
		const pathB = Array.from(
			{ length: 48 },
			(_, i) => `其他-${i}/条目-${i}🧩.md`,
		).find((p) => getBaselineBucketId(p) !== getBaselineBucketId(pathA))!
		const bucketA = physicalPath(state.baseline.bucketKeyFor(pathA))
		const bucketB = physicalPath(state.baseline.bucketKeyFor(pathB))

		const retainedBase = await state.storeBase(
			new TextEncoder().encode('保留基底 📘').buffer,
		)
		const orphanBase = await state.storeBase(
			new TextEncoder().encode('孤立基底 🌿').buffer,
		)

		const syncRecord = new SyncRecord(state)
		await syncRecord.setRecords(
			new Map([
				[pathA, createTestRecord(pathA, 1)],
				[pathB, createTestRecord(pathB, 1, retainedBase)],
			]),
		)

		await adapter.write(bucketA, '{"半截 🧩')
		const partialRead = await state.baseline.read()
		expect(partialRead.damaged).toBe(true)
		expect([...partialRead.records.keys()]).toEqual([pathB])

		expect(await state.collectBases()).toBe(0)
		expect(await state.getBase(orphanBase)).not.toBeNull()

		const bucketBBytes = await adapter.readBinary(bucketB)
		await adapter.writeBinary(bucketA, bucketBBytes)
		const mismatchedRead = await state.baseline.read()
		expect(mismatchedRead.damaged).toBe(true)
		expect([...mismatchedRead.records.keys()]).toEqual([pathB])

		await new SyncRecord(state).setRecords(
			new Map([[pathB, createTestRecord(pathB, 1, retainedBase)]]),
		)
		expect(await state.baseline.read()).toMatchObject({ damaged: false })
		expect(await adapter.exists(bucketA)).toBe(false)
		expect(await state.collectBases()).toBe(1)
		expect(await state.getBase(orphanBase)).toBeNull()
		expect(await state.getBase(retainedBase)).not.toBeNull()
	})

	it('holds the baseline lock until outstanding bucket writes settle after a failure', async () => {
		const memory = new MemoryVault()
		const { adapter } = memory
		const state = new SyncLocalState(
			memory.app,
			'账号 🌱',
			'https://example.test/dav',
			'/样例 📘/',
		)
		const slowPath = '写入中的条目 🌱.md'
		const failedPath = Array.from(
			{ length: 32 },
			(_, i) => `失败分片-${i} 🧩.md`,
		).find(
			(path) => getBaselineBucketId(path) !== getBaselineBucketId(slowPath),
		)!
		const slowBucket = physicalPath(state.baseline.bucketKeyFor(slowPath))
		const failedBucket = physicalPath(state.baseline.bucketKeyFor(failedPath))
		const originalWrite = adapter.writeBinary.bind(adapter)
		const delayed = createDeferred()
		const started = createDeferred()
		const fault = new Error('分片写入失败 📘')
		const write = vi
			.spyOn(adapter, 'writeBinary')
			.mockImplementation(async (path, data) => {
				if (path === failedBucket) throw fault
				if (path === slowBucket) {
					started.resolve()
					await delayed.promise
				}
				await originalWrite(path, data)
			})

		const first = state.baseline
			.write(
				new Map([
					[slowPath, createTestRecord(slowPath)],
					[failedPath, createTestRecord(failedPath)],
				]),
			)
			.catch((error: unknown) => error)
		await started.promise
		const retry = new SyncLocalState(
			memory.app,
			'账号 🌱',
			'https://example.test/dav',
			'/样例 📘/',
		)
		let readSettled = false
		const read = retry.baseline.read().then((snapshot) => {
			readSettled = true
			return snapshot
		})
		try {
			await new Promise<void>((resolve) => window.setTimeout(resolve, 0))
			expect(readSettled).toBe(false)
		} finally {
			delayed.resolve()
			await first
			await read
			write.mockRestore()
		}
		expect(await first).toBe(fault)
		expect((await read).records).toEqual(
			new Map([[slowPath, createTestRecord(slowPath)]]),
		)
	})
})
