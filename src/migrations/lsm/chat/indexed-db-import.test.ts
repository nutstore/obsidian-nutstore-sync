import { MemoryVault } from '@test/harness/memory-vault'
import { SessionsFileBackend } from '~/ai/chat/session/session-files'
import { describe, expect, it } from 'vitest'
import {
	importIndexedDbChatSessions,
	type IndexedDbSessionStore,
} from './indexed-db-import'
import type { FragmentSession } from './session'

function createFragmentSession(id: string): FragmentSession {
	const fragmentId = `片段-${id}`
	return {
		id,
		createdAt: 1,
		updatedAt: 2,
		fragments: [
			{
				id: fragmentId,
				createdAt: 1,
				updatedAt: 2,
				messages: [],
			},
		],
		activeFragmentId: fragmentId,
	}
}

function createSessionSource(options: {
	keys: string[]
	getSession: (id: string) => Promise<unknown>
	getMeta?: IndexedDbSessionStore['getMeta']
	isUsingIndexedDb?: () => boolean
}) {
	const keys = new Set(options.keys)
	const removed: string[] = []
	let metaCleared = false
	const source: IndexedDbSessionStore = {
		listSessionKeys: async () => [...keys],
		getSession: async (id) => (keys.has(id) ? options.getSession(id) : null),
		unsetSession: async (id) => {
			removed.push(id)
			keys.delete(id)
		},
		clearMeta: async () => {
			metaCleared = true
		},
		getMeta: options.getMeta ?? (async () => ({ meta: null, index: [] })),
		...(options.isUsingIndexedDb
			? { isUsingIndexedDb: options.isUsingIndexedDb }
			: {}),
	}
	return {
		source,
		keys,
		removed,
		wasMetaCleared: () => metaCleared,
	}
}

describe('source chat migration without persistent state', () => {
	it('retries after listing failure, then migrates and removes source keys', async () => {
		const id = '旧会话-中性-🌿'
		let failListing = true
		const keys = new Set([id])
		const removed: string[] = []
		let metaCleared = false
		const source: IndexedDbSessionStore = {
			listSessionKeys: async () => {
				if (failListing) {
					failListing = false
					throw new Error('索引读取失败 🌿')
				}
				return [...keys]
			},
			getSession: async (key) =>
				keys.has(key) ? createFragmentSession(key) : null,
			unsetSession: async (key) => {
				keys.delete(key)
				removed.push(key)
			},
			clearMeta: async () => {
				metaCleared = true
			},
			getMeta: async () => ({ meta: null, index: [] }),
			isUsingIndexedDb: () => true,
		}
		const backend = new SessionsFileBackend(new MemoryVault().app)

		await expect(importIndexedDbChatSessions(source, backend)).rejects.toThrow(
			'Could not list source chat sessions',
		)
		expect(await backend.listSessionIds()).toEqual([])
		expect(removed).toEqual([])

		const result = await importIndexedDbChatSessions(source, backend)
		expect(result).toMatchObject({ migrated: true, completed: true })
		expect(await backend.listSessionIds()).toEqual([id])
		expect(removed).toEqual([id])
		expect(metaCleared).toBe(true)
	})

	it('keeps unreadable sessions for retry while migrating readable ones', async () => {
		const readableId = '可读会话-中性-🌿'
		const retryId = '重试会话-中性-🧩'
		let failRead = true
		const { source, removed } = createSessionSource({
			keys: [readableId, retryId],
			getSession: async (id) => {
				if (id === retryId && failRead) {
					failRead = false
					throw new Error('会话读取失败 🌿')
				}
				return createFragmentSession(id)
			},
		})
		const backend = new SessionsFileBackend(new MemoryVault().app)

		const first = await importIndexedDbChatSessions(source, backend)
		expect(first).toMatchObject({ migrated: true, completed: false })
		expect(await backend.listSessionIds()).toEqual([readableId])
		expect(removed).toEqual([readableId])

		const second = await importIndexedDbChatSessions(source, backend)
		expect(second).toMatchObject({ migrated: true, completed: true })
		expect((await backend.listSessionIds()).sort()).toEqual(
			[readableId, retryId].sort(),
		)
		expect(removed).toEqual([readableId, retryId])
	})

	it('does not migrate when source metadata cannot be read, then retries', async () => {
		const id = '元数据会话-中性-🌿'
		let failMeta = true
		const keys = new Set([id])
		let metaCleared = false
		const source: IndexedDbSessionStore = {
			listSessionKeys: async () => [...keys],
			getSession: async (key) =>
				keys.has(key) ? createFragmentSession(key) : null,
			unsetSession: async (key) => {
				keys.delete(key)
			},
			clearMeta: async () => {
				metaCleared = true
			},
			getMeta: async () => {
				if (failMeta) {
					failMeta = false
					throw new Error('元数据读取失败 🌿')
				}
				return {
					meta: { orderedSessionIds: [id] },
					index: [
						{
							id,
							title: '中性标题 🌿',
							createdAt: 1,
							updatedAt: 2,
						},
					],
				}
			},
		}
		const backend = new SessionsFileBackend(new MemoryVault().app)

		await expect(importIndexedDbChatSessions(source, backend)).rejects.toThrow(
			'Could not read source chat metadata',
		)
		expect(await backend.listSessionIds()).toEqual([])
		expect(keys.has(id)).toBe(true)
		expect(metaCleared).toBe(false)

		const result = await importIndexedDbChatSessions(source, backend)
		expect(result).toMatchObject({ migrated: true, completed: true })
		expect(await backend.listSessionIds()).toEqual([id])
		expect(keys.has(id)).toBe(false)
		expect(metaCleared).toBe(true)
	})

	it('keeps a future-schema session until it can be migrated', async () => {
		const id = '未来会话-中性-🌿'
		let stored: unknown = {
			...createFragmentSession(id),
			schemaVersion: 99,
		}
		const { source, keys, removed } = createSessionSource({
			keys: [id],
			getSession: async () => stored,
		})
		const backend = new SessionsFileBackend(new MemoryVault().app)

		const first = await importIndexedDbChatSessions(source, backend)
		expect(first).toMatchObject({ migrated: false, completed: false })
		expect(await backend.listSessionIds()).toEqual([])
		expect(removed).toEqual([])
		expect(keys.has(id)).toBe(true)

		stored = createFragmentSession(id)
		const second = await importIndexedDbChatSessions(source, backend)
		expect(second).toMatchObject({ migrated: true, completed: true })
		expect(await backend.listSessionIds()).toEqual([id])
		expect(keys.has(id)).toBe(false)
	})

	it('removes deterministically corrupt records so they do not retry forever', async () => {
		const validId = '有效会话-中性-🌿'
		const corruptId = '损坏会话-中性-🧩'
		const { source, removed } = createSessionSource({
			keys: [validId, corruptId],
			getSession: async (id) =>
				id === corruptId
					? { id: corruptId, __nutstore_chat_url_v1: true, href: '::invalid' }
					: createFragmentSession(id),
		})
		const backend = new SessionsFileBackend(new MemoryVault().app)

		const result = await importIndexedDbChatSessions(source, backend)
		expect(result).toMatchObject({ migrated: true, completed: true })
		expect(await backend.listSessionIds()).toEqual([validId])
		expect(removed).toEqual(expect.arrayContaining([validId, corruptId]))
	})

	it('does not remove source data when IndexedDB is unavailable', async () => {
		const id = '回退会话-中性-🌿'
		const { source, keys, removed } = createSessionSource({
			keys: [id],
			getSession: async () => createFragmentSession(id),
			isUsingIndexedDb: () => false,
		})
		const backend = new SessionsFileBackend(new MemoryVault().app)

		const result = await importIndexedDbChatSessions(source, backend)
		expect(result).toMatchObject({ migrated: true, completed: false })
		expect(await backend.listSessionIds()).toEqual([id])
		expect(removed).toEqual([])
		expect(keys.has(id)).toBe(true)
	})
})
