import { groupBy } from 'es-toolkit'
import type { App, Vault } from 'obsidian'
import { sha256 } from 'ohash'
import type NutstorePlugin from '~/index'
import { isDigest } from '~/model/stat.model'
import { isSyncRecordModel } from '~/model/sync-record.model'
import type {
	SyncRecordModel,
	TraverseWebDAVCache,
	BaselineBucket,
} from '~/migrations/versioned-types'
import { getIOIdentity } from '~/modules/guard-io'
import type { AsyncMutex } from '~/utils/async-lock'
import { normalizeVaultPath } from '~/utils/normalize-vault-path'
import { getNutstoreDavEndpoint } from '~/utils/nutstore-endpoints'
import { sha256Hex } from '~/utils/sha256'
import { getSyncBindingKey } from '~/utils/sync-binding'
import { isTraversalCacheCompatible } from '~/utils/traversal-cache-compat'
import {
	getAdapterPathMutex,
	type LocalStorageHost,
} from '~/utils/local-vault-io'
import {
	decodeLocalJson,
	type LocalJsonStore,
	localJson,
} from '~/utils/local-json'
import {
	type LocalBinaryKV,
	type LocalKVResult,
	LocalObjectStorage,
} from '~/storage'
import { getObsidianAppId } from '~/utils/local-vault-io'

const encoder = new TextEncoder()

export const BASELINE_BUCKET_IDS = [
	'0',
	'1',
	'2',
	'3',
	'4',
	'5',
	'6',
	'7',
	'8',
	'9',
	'a',
	'b',
	'c',
	'd',
	'e',
	'f',
] as const

export type BaselineBucketId = (typeof BASELINE_BUCKET_IDS)[number]

const baselineBucketIdSet = new Set<string>(BASELINE_BUCKET_IDS)

function isBaselineBucketId(value: string): value is BaselineBucketId {
	return baselineBucketIdSet.has(value)
}

export function getBaselineBucketId(path: string): BaselineBucketId {
	const hash = sha256(normalizeVaultPath(path))
	const id = hash[0]
	if (!id || !isBaselineBucketId(id)) {
		throw new Error(`Invalid baseline bucket digest for path: ${path}`)
	}
	return id
}

function isBucketSnapshot(
	bucketId: BaselineBucketId,
	value: unknown,
): value is BaselineBucket {
	if (!value || typeof value !== 'object') return false
	const snapshot = value as Partial<BaselineBucket>
	return (
		Array.isArray(snapshot.records) &&
		snapshot.records.every(
			(entry) =>
				Array.isArray(entry) &&
				entry.length === 2 &&
				typeof entry[0] === 'string' &&
				getBaselineBucketId(entry[0]) === bucketId &&
				isSyncRecordModel(entry[1]),
		)
	)
}

const baselineDiskStates = new WeakMap<
	object,
	Map<string, Map<BaselineBucketId, BucketDiskState>>
>()

type BucketDiskState =
	{ kind: 'missing' } | { kind: 'damaged' } | { kind: 'valid'; raw: string }

export interface BaselineSnapshot {
	records: Map<string, SyncRecordModel>
	damaged: boolean
}

function assertKVOk<T>(result: LocalKVResult<T>, action: string): T {
	if (!result.ok) {
		if (result.error.cause instanceof Error) throw result.error.cause
		throw new Error(`${action}: ${result.error.code}: ${result.error.message}`)
	}
	return result.value
}

/**
 * 16-bucket sharded baseline store (`baseline/[0-f].json`) keyed by `sha256(path)[0]`.
 *
 * Reads all present buckets concurrently; writes and clears only buckets whose
 * serialized snapshot actually changed.
 */
export class BaselineStore {
	private readonly mutex: AsyncMutex
	private readonly vault: Vault
	private get diskState(): Map<BaselineBucketId, BucketDiskState> | undefined {
		return baselineDiskStates
			.get(getIOIdentity(this.vault.adapter))
			?.get(this.prefix)
	}

	private set diskState(
		state: Map<BaselineBucketId, BucketDiskState> | undefined,
	) {
		const identity = getIOIdentity(this.vault.adapter)
		let dirs = baselineDiskStates.get(identity)
		if (!state) {
			dirs?.delete(this.prefix)
			return
		}
		if (!dirs) {
			dirs = new Map()
			baselineDiskStates.set(identity, dirs)
		}
		dirs.set(this.prefix, state)
	}

	constructor(
		host: LocalStorageHost,
		private readonly kv: LocalBinaryKV,
		readonly prefix: string,
	) {
		this.vault = host.vault
		this.mutex = getAdapterPathMutex(host.vault.adapter, prefix)
	}

	bucketKey(id: BaselineBucketId): string {
		return `${this.prefix}/${id}.json`
	}

	bucketKeyFor(path: string): string {
		return this.bucketKey(getBaselineBucketId(path))
	}

	private get importMarker() {
		return `${this.prefix}/import-pending`
	}

	async hasPendingImport() {
		return assertKVOk(
			await this.kv.has(this.importMarker),
			'Could not check baseline import',
		)
	}

	// The marker survives process exit. Never clear a failed import recursively:
	// the marker could disappear before the partially written buckets.
	async importRecords(records: ReadonlyMap<string, SyncRecordModel>) {
		if (!(await this.hasPendingImport())) {
			assertKVOk(
				await this.kv.put(this.importMarker, new Uint8Array()),
				'Could not start baseline import',
			)
		}
		await this.write(records)
	}

	async exists(): Promise<boolean> {
		const listed = await this.kv.list(this.prefix)
		if (!listed.ok) {
			throw new Error(`Could not list local baseline: ${listed.error.message}`)
		}
		return listed.value.length > 0
	}

	private async readBucket(
		id: BaselineBucketId,
	): Promise<
		| { kind: 'missing' }
		| { kind: 'damaged' }
		| { kind: 'valid'; snapshot: BaselineBucket; raw: string }
	> {
		const result = await this.kv.get(this.bucketKey(id))
		if (!result.ok) return { kind: 'damaged' }
		if (!result.value) return { kind: 'missing' }
		const snapshot = decodeLocalJson(
			result.value,
			(value): value is BaselineBucket => isBucketSnapshot(id, value),
		)
		if (!snapshot) return { kind: 'damaged' }
		return { kind: 'valid', snapshot, raw: JSON.stringify(snapshot) }
	}

	async read(): Promise<BaselineSnapshot> {
		return this.mutex.runExclusive(async () => {
			if (await this.hasPendingImport())
				return { records: new Map(), damaged: true }
			const results = await Promise.all(
				BASELINE_BUCKET_IDS.map(async (id) => ({
					id,
					bucket: await this.readBucket(id),
				})),
			)
			const nextDiskState = new Map<BaselineBucketId, BucketDiskState>()
			const records = new Map<string, SyncRecordModel>()
			let damaged = false
			for (const { id, bucket } of results) {
				if (bucket.kind === 'damaged') {
					damaged = true
					nextDiskState.set(id, { kind: 'damaged' })
					continue
				}
				if (bucket.kind === 'missing') {
					nextDiskState.set(id, { kind: 'missing' })
					continue
				}
				nextDiskState.set(id, { kind: 'valid', raw: bucket.raw })
				for (const [path, record] of bucket.snapshot.records) {
					records.set(path, record)
				}
			}
			this.diskState = nextDiskState
			return { records, damaged }
		})
	}

	async readRecord(path: string): Promise<SyncRecordModel | undefined> {
		return this.mutex.runExclusive(async () => {
			if (await this.hasPendingImport()) return undefined
			const bucket = await this.readBucket(getBaselineBucketId(path))
			if (bucket.kind !== 'valid') return undefined
			for (const [entryPath, record] of bucket.snapshot.records) {
				if (entryPath === path) return record
			}
			return undefined
		})
	}

	async write(records: ReadonlyMap<string, SyncRecordModel>): Promise<void> {
		await this.mutex.runExclusive(async () => {
			const pending = await this.hasPendingImport()
			if (pending) this.diskState = undefined
			const grouped: Partial<
				Record<BaselineBucketId, Array<[string, SyncRecordModel]>>
			> = groupBy([...records], ([path]) => getBaselineBucketId(path))
			if (!this.diskState) {
				const states = new Map<BaselineBucketId, BucketDiskState>()
				await Promise.all(
					BASELINE_BUCKET_IDS.map(async (id) => {
						const exists = assertKVOk(
							await this.kv.has(this.bucketKey(id)),
							`Could not inspect baseline bucket ${id}`,
						)
						states.set(id, exists ? { kind: 'damaged' } : { kind: 'missing' })
					}),
				)
				this.diskState = states
			}
			const states = this.diskState
			// Keep the lock until every bucket settles, even when one write fails.
			const results = await Promise.allSettled(
				BASELINE_BUCKET_IDS.map(async (id) => {
					const entries = grouped[id] ?? []
					const prev = states.get(id)
					const key = this.bucketKey(id)
					try {
						if (!entries.length) {
							if (prev?.kind === 'missing') return
							assertKVOk(
								await this.kv.delete(key),
								`Could not clear baseline bucket ${id}`,
							)
							states.set(id, { kind: 'missing' })
							return
						}
						entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
						const raw = JSON.stringify({
							records: entries,
						} satisfies BaselineBucket)
						if (prev?.kind === 'valid' && prev.raw === raw) return
						assertKVOk(
							await this.kv.put(key, encoder.encode(raw)),
							`Could not write baseline bucket ${id}`,
						)
						states.set(id, { kind: 'valid', raw })
					} catch (error) {
						states.set(id, { kind: 'damaged' })
						throw error
					}
				}),
			)
			for (const result of results) {
				if (result.status === 'rejected') throw result.reason
			}
			// Publish only after every bucket has been replaced or removed.
			if (pending)
				assertKVOk(
					await this.kv.delete(this.importMarker),
					'Could not finish baseline import',
				)
		})
	}

	async clear(): Promise<void> {
		await this.mutex.runExclusive(async () => {
			assertKVOk(
				await this.kv.deletePrefix(this.prefix),
				'Could not clear local baseline',
			)
			this.diskState = new Map(
				BASELINE_BUCKET_IDS.map((id) => [id, { kind: 'missing' }]),
			)
		})
	}
}

export class SyncLocalState {
	private readonly kv: LocalBinaryKV
	readonly keyPrefix: string
	readonly baseline: BaselineStore
	readonly traversal: LocalJsonStore<TraverseWebDAVCache>

	static async forPlugin(
		plugin: NutstorePlugin,
		vault: Vault = plugin.app.vault,
	) {
		const settings = { ...plugin.settings }
		const endpoint = getNutstoreDavEndpoint(settings)
		const remoteBaseDir = plugin.remoteBaseDir
		const connection = plugin.getConnectionSnapshot(settings)
		return new SyncLocalState(
			{
				vault,
				secretStorage: plugin.app.secretStorage,
				appId: getObsidianAppId(plugin.app),
			},
			await plugin.getRemoteAccountId(connection),
			endpoint,
			remoteBaseDir,
		)
	}

	constructor(
		host: LocalStorageHost | App,
		account: string,
		endpoint: string,
		readonly remoteBaseDir: string,
	) {
		const localHost: LocalStorageHost =
			'appId' in host && typeof host.appId === 'string'
				? host
				: {
						vault: host.vault,
						secretStorage: host.secretStorage,
						appId: getObsidianAppId(host as App),
					}
		const binding = getSyncBindingKey(account, endpoint, remoteBaseDir)
		this.keyPrefix = `bindings/${binding}`
		this.kv = new LocalObjectStorage(localHost).plain
		this.baseline = new BaselineStore(
			localHost,
			this.kv,
			`${this.keyPrefix}/baseline`,
		)
		this.traversal = localJson(
			this.kv,
			`${this.keyPrefix}/traversal.json`,
			(value): value is TraverseWebDAVCache =>
				isTraversalCacheCompatible(value, remoteBaseDir),
		)
	}

	private get baseKeyPrefix() {
		return `${this.keyPrefix}/bases`
	}

	private baseStorageKey(key: string) {
		return `${this.baseKeyPrefix}/${key.slice(0, 2)}/${key}`
	}

	private async readVerifiedBase(key: string) {
		const result = await this.kv.get(this.baseStorageKey(key))
		if (!result.ok || !result.value) return null
		const bytes = result.value
		return (await sha256Hex(bytes)) === key ? new Blob([bytes]) : null
	}

	async hasBase(key: string) {
		if (!isDigest(key)) return false
		const result = await this.kv.has(this.baseStorageKey(key))
		return result.ok && result.value
	}

	async getBase(key: string) {
		if (!isDigest(key)) return null
		return await this.readVerifiedBase(key)
	}

	async storeBase(bytes: ArrayBuffer) {
		const key = await sha256Hex(bytes)
		if (await this.readVerifiedBase(key)) return key
		assertKVOk(
			await this.kv.put(this.baseStorageKey(key), new Uint8Array(bytes)),
			'Could not store local base',
		)
		return key
	}

	async clearBases() {
		assertKVOk(
			await this.kv.deletePrefix(this.baseKeyPrefix),
			'Could not clear local bases',
		)
	}

	async collectBases(
		onProgress?: (current: number, total: number) => void,
		shouldStop?: () => boolean,
	) {
		if (shouldStop?.() || (await this.baseline.hasPendingImport())) return 0
		const { records, damaged } = await this.baseline.read()
		if (damaged || shouldStop?.()) return 0
		const retained = new Set<string>()
		for (const [, record] of records) {
			const key = record.base?.key
			if (key) retained.add(this.baseStorageKey(key))
		}
		const listed = await this.kv.list(this.baseKeyPrefix)
		if (!listed.ok) {
			throw new Error(`Could not list local bases: ${listed.error.message}`)
		}
		let deleted = 0
		for (const [index, key] of listed.value.entries()) {
			if (shouldStop?.()) break
			if (!retained.has(key)) {
				assertKVOk(
					await this.kv.delete(key),
					'Could not delete orphan local base',
				)
				deleted++
			}
			onProgress?.(index + 1, listed.value.length)
		}
		return deleted
	}
}
