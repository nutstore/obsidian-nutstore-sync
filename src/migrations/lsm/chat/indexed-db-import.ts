import type { SessionsFileBackend } from '~/ai/chat/session/session-files'
import type { ChatSessionIndexItem } from '~/ai/chat/types'
import { trackMigration } from '~/events/migration-progress'
import logger from '~/utils/logger'
import type { PersistedChatSession } from '../../versioned-types'
import type { StoredFragmentSession } from '../../versioned-types/chat-session/fragments'
import { sessionMigration, type SessionContext } from './session-migration'
import {
	createIndexedDbStorage,
	PLUGIN_CACHE_DB_NAME,
} from '../shared/indexed-db'

const CHAT_META_KEY = 'chat_meta'
const CHAT_INDEX_KEY = 'chat_index'

interface ChatMetaRecord {
	activeSessionId?: string
	orderedSessionIds: string[]
}

const chatSessionKV = createIndexedDbStorage<
	PersistedChatSession | StoredFragmentSession
>(PLUGIN_CACHE_DB_NAME, 'chat_sessions')

const chatMetaKV = createIndexedDbStorage<
	ChatMetaRecord | ChatSessionIndexItem[]
>(PLUGIN_CACHE_DB_NAME, 'chat_meta')

interface SessionMetadata {
	meta: ChatMetaRecord | null
	index: ChatSessionIndexItem[]
}

export interface IndexedDbSessionStore {
	listSessionKeys(): Promise<string[]>
	getSession(id: string): Promise<unknown>
	unsetSession(id: string): Promise<void>
	/** Remove the captured source index/order metadata after all sessions migrated. */
	clearMeta(): Promise<void>
	getMeta(): Promise<SessionMetadata>
	/** False when localforage fell back instead of reading the IndexedDB store. */
	isUsingIndexedDb?(): boolean
}

export function createIndexedDbSessionStore(): IndexedDbSessionStore {
	return {
		listSessionKeys: () => chatSessionKV.keys(),
		getSession: (id) => chatSessionKV.get(id),
		unsetSession: (id) => chatSessionKV.unset(id),
		clearMeta: async () => {
			await Promise.all([
				chatMetaKV.unset(CHAT_META_KEY),
				chatMetaKV.unset(CHAT_INDEX_KEY),
			])
		},
		getMeta: async () => {
			const [metaRaw, indexRaw] = await Promise.all([
				chatMetaKV.get(CHAT_META_KEY),
				chatMetaKV.get(CHAT_INDEX_KEY),
			])
			const meta = isChatMetaRecord(metaRaw) ? metaRaw : null
			const index = Array.isArray(indexRaw)
				? indexRaw.filter(isChatSessionIndexItem)
				: []
			return { meta, index }
		},
		isUsingIndexedDb: () =>
			chatSessionKV.isUsingIndexedDb() && chatMetaKV.isUsingIndexedDb(),
	}
}

function isChatMetaRecord(value: unknown): value is ChatMetaRecord {
	return (
		!!value &&
		typeof value === 'object' &&
		Array.isArray((value as ChatMetaRecord).orderedSessionIds)
	)
}

function isChatSessionIndexItem(value: unknown): value is ChatSessionIndexItem {
	return (
		!!value &&
		typeof value === 'object' &&
		typeof (value as ChatSessionIndexItem).id === 'string' &&
		typeof (value as ChatSessionIndexItem).title === 'string' &&
		typeof (value as ChatSessionIndexItem).createdAt === 'number' &&
		typeof (value as ChatSessionIndexItem).updatedAt === 'number'
	)
}

interface ChatImportResult extends SessionMetadata {
	keys: Set<string>
	migrated: boolean
	completed: boolean
}

/**
 * One-way import of the released 1.6.2 IndexedDB chat sessions into vault JSON
 * files. Each migrated session is removed from IndexedDB after its disk file is
 * written, so no migration checkpoint is needed.
 */
export async function importIndexedDbChatSessions(
	source: IndexedDbSessionStore,
	backend: SessionsFileBackend,
	legacyTitles?: ReadonlyMap<string, string>,
): Promise<ChatImportResult | null> {
	let keys: string[]
	try {
		keys = await source.listSessionKeys()
	} catch (error) {
		throw new Error('Could not list source chat sessions', { cause: error })
	}
	if (keys.length === 0) {
		if (source.isUsingIndexedDb?.() !== false) {
			try {
				await source.clearMeta()
			} catch (error) {
				logger.warn('Could not clear source chat metadata', error)
			}
		}
		return null
	}
	let meta: SessionMetadata
	try {
		meta = await source.getMeta()
	} catch (error) {
		throw new Error('Could not read source chat metadata', { cause: error })
	}
	return trackMigration('sessions', keys.length, async (advance) => {
		const canMutateSource = source.isUsingIndexedDb?.() !== false
		let allSucceeded = true
		const titles = new Map(meta.index.map(({ id, title }) => [id, title]))
		let migrated = false
		for (const [index, key] of keys.entries()) {
			advance(index)
			try {
				const ctx: SessionContext = {
					key,
					title: titles.get(key) || legacyTitles?.get(key),
					source,
					backend,
				}
				const state = await sessionMigration.run(ctx)
				if (ctx.written) migrated = true
				if (state !== sessionMigration.latest && !ctx.invalidSource) {
					allSucceeded = false
					continue
				}
				// Keep the IndexedDB source until both file upgrades have settled.
				if (canMutateSource && source.isUsingIndexedDb?.() !== false)
					await source.unsetSession(key)
			} catch (error) {
				allSucceeded = false
				logger.warn(
					`Failed to migrate chat session ${key}, will retry later`,
					error,
				)
			}
		}
		if (allSucceeded && canMutateSource) {
			try {
				await source.clearMeta()
			} catch (error) {
				allSucceeded = false
				logger.warn('Could not clear source chat metadata', error)
			}
		}
		return {
			...meta,
			keys: new Set(keys),
			migrated,
			completed: allSucceeded && canMutateSource,
		}
	})
}
