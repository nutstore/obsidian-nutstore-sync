import { toUint8Array } from 'js-base64'
import type { App, Vault } from 'obsidian'
import { decryptOAuthUsername } from './oauth-response'
import { getNutstoreDavEndpoint } from '~/utils/nutstore-endpoints'
import { objectHash } from 'ohash'
import { trackMigration } from '~/events/migration-progress'
import type {
	StatModel,
	SyncRecordModel,
} from '../../versioned-types/sync-baseline/v2'
import { SyncLocalState } from '~/sync/local-state'
import logger from '~/utils/logger'
import { sha256Hex } from '~/utils/sha256'
import { stdRemotePath } from '~/utils/std-remote-path'
import type {
	StatModel as StatModelV1,
	SyncRecordModel as SyncRecordModelV1,
} from '../../versioned-types/sync-baseline/v1'
import {
	createIndexedDbStorage,
	PLUGIN_CACHE_DB_NAME,
} from '../shared/indexed-db'

export const syncRecordKV = createIndexedDbStorage<Map<string, unknown>>(
	PLUGIN_CACHE_DB_NAME,
	'sync_record',
)
export const baseBlobKV = createIndexedDbStorage<Blob>(
	PLUGIN_CACHE_DB_NAME,
	'base_blob_store',
)

const BASE64_DIGEST_PATTERN = /^[A-Za-z0-9+/]{43}=$/

function baseKeyToHex(value: unknown): string | undefined {
	if (typeof value !== 'string' || !BASE64_DIGEST_PATTERN.test(value)) {
		return undefined
	}
	try {
		const bytes = toUint8Array(value)
		if (bytes.byteLength !== 32) return undefined
		return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join(
			'',
		)
	} catch {
		return undefined
	}
}

function base64KeyOfRecord(raw: unknown): string | undefined {
	if (!raw || typeof raw !== 'object') return undefined
	const record = raw as { base?: unknown }
	const key =
		record.base && typeof record.base === 'object'
			? (record.base as { key?: unknown }).key
			: undefined
	return typeof key === 'string' && BASE64_DIGEST_PATTERN.test(key)
		? key
		: undefined
}

function sanitizeStatModel(raw: unknown): StatModel | undefined {
	if (!raw || typeof raw !== 'object') return undefined
	const stat = raw as Partial<StatModelV1>
	if (
		typeof stat.path !== 'string' ||
		typeof stat.basename !== 'string' ||
		typeof stat.isDeleted !== 'boolean'
	) {
		return undefined
	}
	if (stat.isDir === true) {
		return {
			path: stat.path,
			basename: stat.basename,
			isDir: true,
			isDeleted: stat.isDeleted,
			...(typeof stat.mtime === 'number' && Number.isFinite(stat.mtime)
				? { mtime: stat.mtime }
				: {}),
		}
	}
	if (stat.isDir !== false) return undefined
	const hasKnownSize =
		typeof stat.size === 'number' &&
		Number.isSafeInteger(stat.size) &&
		stat.size >= 0
	return {
		path: stat.path,
		basename: stat.basename,
		isDir: false,
		isDeleted: stat.isDeleted,
		mtime:
			typeof stat.mtime === 'number' && Number.isFinite(stat.mtime)
				? stat.mtime
				: 0,
		size: hasKnownSize ? stat.size! : 0,
	}
}

function sanitizeRecord(raw: unknown): SyncRecordModel | undefined {
	if (!raw || typeof raw !== 'object') return undefined
	const record = raw as Partial<SyncRecordModelV1>
	const local = sanitizeStatModel(record.local)
	const remote = sanitizeStatModel(record.remote)
	if (!local || !remote) return undefined
	if (local.isDir && remote.isDir) {
		return { local, remote }
	}
	if (local.isDir || remote.isDir) return undefined
	const rawBase =
		record.base && typeof record.base === 'object'
			? (record.base as { key?: unknown })
			: undefined
	const baseKey = baseKeyToHex(rawBase?.key)
	return {
		local,
		remote,
		...(baseKey ? { base: { key: baseKey } } : {}),
	}
}

function getIndexedDbNamespace(vault: Vault, remoteBaseDir: string) {
	return objectHash({
		vaultName: vault.getName(),
		remoteBaseDir: stdRemotePath(remoteBaseDir),
	})
}

function getRecordKeys(records: ReadonlyMap<string, unknown>): Set<string> {
	const keys = new Set<string>()
	for (const raw of records.values()) {
		const key = base64KeyOfRecord(raw)
		if (key) keys.add(key)
	}
	return keys
}

async function pruneBaseBlobs(
	namespace: string,
	candidates: ReadonlySet<string>,
) {
	if (candidates.size === 0) return
	let namespaces: string[]
	try {
		namespaces = await syncRecordKV.keys()
	} catch (error) {
		logger.warn('Could not inspect remaining IndexedDB sync baselines', error)
		return
	}
	const retained = new Set<string>()
	for (const other of namespaces) {
		if (other === namespace) continue
		let records: Map<string, unknown> | null
		try {
			records = await syncRecordKV.get(other)
		} catch (error) {
			logger.warn(
				`Could not inspect IndexedDB sync baseline ${other}, keeping IndexedDB base blobs`,
				error,
			)
			return
		}
		if (!(records instanceof Map)) continue
		for (const key of getRecordKeys(records)) retained.add(key)
	}
	for (const key of candidates) {
		if (retained.has(key)) continue
		try {
			// The blob store may not have been opened if decoding failed.
			if (!baseBlobKV.isUsingIndexedDb()) {
				await baseBlobKV.get(key)
				if (!baseBlobKV.isUsingIndexedDb()) return
			}
			await baseBlobKV.unset(key)
		} catch (error) {
			logger.warn(`Could not remove migrated IndexedDB base blob ${key}`, error)
		}
	}
}

async function sourceAccount(raw: Record<string, unknown>) {
	if (raw.loginMode === 'manual')
		return typeof raw.account === 'string' ? raw.account.trim() : undefined
	if (typeof raw.oauthResponseText === 'string')
		return decryptOAuthUsername(raw.oauthResponseText)
}

/** The cache is disposable. Retire this namespace even if the binding or copy fails. */
export async function migrateIndexedDbBaseline(
	app: App,
	raw: Record<string, unknown>,
	remoteBaseDir: string,
) {
	const namespace = getIndexedDbNamespace(app.vault, remoteBaseDir)
	let records: Map<string, unknown> | null = null
	let target: SyncLocalState | undefined
	try {
		records = await syncRecordKV.get(namespace)
		if (!syncRecordKV.isUsingIndexedDb()) return
		const account = await sourceAccount(raw)
		if (!account) return
		const endpoint = getNutstoreDavEndpoint({
			loginMode: raw.loginMode === 'manual' ? 'manual' : 'sso',
			nutstoreEnterpriseBaseUrl:
				typeof raw.nutstoreEnterpriseBaseUrl === 'string'
					? raw.nutstoreEnterpriseBaseUrl
					: '',
		})
		target = new SyncLocalState(app, account, endpoint, remoteBaseDir)
		const pending = await target.baseline.hasPendingImport()
		if (!pending && (!records || (await target.baseline.exists()))) return
		if (!(records instanceof Map))
			throw new Error('Missing sync baseline source')
		const prepared = prepareBaselineRecords(records)
		if (!prepared.imported.size) throw new Error('Invalid sync baseline source')
		await importBaselineRecords(prepared, target)
	} catch {
		logger.warn('Could not recover the IndexedDB sync baseline')
		try {
			if (target && (await target.baseline.hasPendingImport()))
				await target.baseline.write(new Map())
		} catch (error) {
			logger.warn('Could not discard incomplete baseline', error)
		}
	} finally {
		if (syncRecordKV.isUsingIndexedDb()) {
			try {
				await syncRecordKV.unset(namespace)
				if (records instanceof Map)
					await pruneBaseBlobs(namespace, getRecordKeys(records))
			} catch (error) {
				logger.warn('Could not retire the IndexedDB sync baseline', error)
			}
		}
	}
}

function prepareBaselineRecords(records: ReadonlyMap<string, unknown>) {
	const imported = new Map<string, SyncRecordModel>()
	const base64KeyByHexKey = new Map<string, string>()
	for (const [path, rawRecord] of records.entries()) {
		if (typeof path !== 'string') continue
		const clean = sanitizeRecord(rawRecord)
		if (!clean) continue
		imported.set(path, clean)
		const base64Key = base64KeyOfRecord(rawRecord)
		const hexKey = clean.base?.key
		if (base64Key && hexKey) base64KeyByHexKey.set(hexKey, base64Key)
	}

	return { imported, base64KeyByHexKey }
}

async function importBaselineRecords(
	{ imported, base64KeyByHexKey }: ReturnType<typeof prepareBaselineRecords>,
	target: SyncLocalState,
) {
	const keys = new Set<string>()
	for (const record of imported.values()) {
		if (!record.local.isDir && !record.remote.isDir) {
			const key = record.base?.key
			if (key) keys.add(key)
		}
	}
	return trackMigration('sync', keys.size + 1, async (advance) => {
		let index = 0
		for (const key of keys) {
			advance(index++)
			if (await target.getBase(key)) continue
			const base64Key = base64KeyByHexKey.get(key)
			if (!base64Key) continue
			let bytes: ArrayBuffer
			try {
				const blob = await baseBlobKV.get(base64Key)
				if (!baseBlobKV.isUsingIndexedDb() || !blob) continue
				bytes = await blob.arrayBuffer()
			} catch (error) {
				logger.warn(`Could not read IndexedDB base blob ${base64Key}`, error)
				continue
			}
			if ((await sha256Hex(bytes)) === key) {
				await target.storeBase(bytes)
			}
		}

		advance(keys.size)
		await target.baseline.importRecords(imported)
	})
}
