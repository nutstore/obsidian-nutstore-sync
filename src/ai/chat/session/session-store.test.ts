import type { App } from 'obsidian'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryVault } from '@test/harness/memory-vault'
import { obsidianRuntime } from '@test/obsidian-runtime'
import { ChatState } from '~/ai/chat/runtime/chat-state'
import type { Selection } from '~/ai/chat/runtime/selection'
import type { ChatSession } from '~/ai/chat/types'
import { createEmptyMasterAgent } from '~/ai/chat/messages/ui-message'
import { SessionsFileBackend } from './session-files'
import { UnsupportedChatSchemaVersionError } from './session-schema'
import { encodeChatSessionForStorage } from './session-persistence'
import { SessionStore, SessionUnavailableError } from './session-store'

vi.mock('~/i18n', () => ({ default: { t: (key: string) => key } }))

afterEach(() => {
	obsidianRuntime.reset()
})

describe('session loading failures', () => {
	it('checks the model selection for a current session', () => {
		const sanitizeSessionSelection = vi.fn(() => true)
		const store = new SessionStore(
			new ChatState(),
			{ sanitizeSessionSelection } as unknown as Selection,
			{} as SessionsFileBackend,
		)
		const result = store.rehydrateSession({
			id: 'current-当前对话-🌿',
			createdAt: 1,
			updatedAt: 1,
			model: { providerId: 'missing-失效-🌿', modelId: 'model-模型-🌿' },
			schemaVersion: 2,
			subagents: { master: createEmptyMasterAgent(1) },
		})
		expect(result.changed).toBe(true)
		expect(sanitizeSessionSelection).toHaveBeenCalledWith(result.session)
	})

	it('preserves prototype-named agent, operation and timing ids during normalization', () => {
		const master = createEmptyMasterAgent(1)
		master.subagents = Object.fromEntries([
			[
				'__proto__',
				{
					...createEmptyMasterAgent(2),
					id: 'child-子项-🌿',
				},
			],
		])
		master.operations = Object.fromEntries([['__proto__', []]])
		master.toolTimings = Object.fromEntries([['__proto__', { startedAt: 1 }]])
		const session: ChatSession = {
			schemaVersion: 2,
			id: 'neutral-中性-🌿',
			createdAt: 1,
			updatedAt: 1,
			subagents: { master },
		}
		const store = new SessionStore(
			new ChatState(),
			{} as Selection,
			{} as SessionsFileBackend,
		)
		const normalized = store.normalizeSession(session).session.subagents.master
		for (const map of [
			normalized.subagents,
			normalized.operations,
			normalized.toolTimings,
		]) {
			expect(Object.keys(map)).toEqual(['__proto__'])
			expect(Object.getPrototypeOf(map)).toBe(Object.prototype)
		}
	})

	it.each([null, undefined, { mode: 'summary', preservedTurnCount: null }])(
		'reports invalid checkpoint data through the unavailable-session boundary (%j)',
		async (data) => {
			obsidianRuntime.reset()
			const session: ChatSession = {
				schemaVersion: 2,
				id: 'neutral-中性-🌿',
				createdAt: 1,
				updatedAt: 1,
				subagents: { master: createEmptyMasterAgent(1) },
			}
			// Persisted JSON is untrusted, so deliberately bypass the source type.
			session.subagents.master.timeline = JSON.parse(
				JSON.stringify([
					{
						id: 'checkpoint-摘要-🌿',
						role: 'user',
						parts: [{ type: 'data-context-checkpoint', data }],
					},
				]),
			)
			const backend = Object.create(
				SessionsFileBackend.prototype,
			) as SessionsFileBackend
			vi.spyOn(backend, 'readSessionFile').mockResolvedValue({
				session: await encodeChatSessionForStorage(session),
			})
			vi.spyOn(backend, 'listSessionIds').mockResolvedValue([session.id])
			vi.spyOn(backend, 'readMetaFile').mockResolvedValue(null)
			const state = new ChatState()
			const store = new SessionStore(state, {} as Selection, backend)
			vi.spyOn(store, 'persistMetaAndIndex').mockResolvedValue()
			await expect(store.loadSessionById(session.id)).rejects.toBeInstanceOf(
				SessionUnavailableError,
			)
			expect(obsidianRuntime.notices).toContainEqual({
				message: 'chatbox.errors.corruptSessionFile',
				timeout: 10000,
			})
			expect(state.loadedSessions.has(session.id)).toBe(false)
		},
	)

	it('does not fall back to v162 storage or overwrite disk when a session file uses an unsupported future envelope schemaVersion', async () => {
		const mem = new MemoryVault({ name: 'FutureSessionStoreVault' })
		const app = mem.app as unknown as App
		const backend = new SessionsFileBackend(app)
		const id = 'future-envelope-会话-🌱'
		const sessionPath = `.agents/nutstore-sync/sessions/${id}.json`
		const futurePayload = JSON.stringify({
			schemaVersion: 3,
			session: await encodeChatSessionForStorage({
				schemaVersion: 2,
				id,
				createdAt: 1,
				updatedAt: 2,
				subagents: { master: createEmptyMasterAgent(1) },
			}),
			title: '未来版本会话 🌱',
		})
		await app.vault.adapter.mkdir('.agents/nutstore-sync/sessions')
		await app.vault.adapter.write(sessionPath, futurePayload)
		const state = new ChatState()
		const store = new SessionStore(
			state,
			{ sanitizeSessionSelection: () => false } as unknown as Selection,
			backend,
		)

		let caught: unknown
		try {
			await store.loadSessionById(id)
		} catch (error) {
			caught = error
		}
		expect(caught).toBeInstanceOf(SessionUnavailableError)
		expect((caught as Error).cause).toBeInstanceOf(
			UnsupportedChatSchemaVersionError,
		)
		expect(await app.vault.adapter.read(sessionPath)).toBe(futurePayload)
	})

	it('does not read pre-migration storage after startup migration', async () => {
		const mem = new MemoryVault({ name: 'CurrentSessionOnlyVault' })
		const backend = new SessionsFileBackend(mem.app as unknown as App)
		const store = new SessionStore(
			new ChatState(),
			{ sanitizeSessionSelection: () => false } as unknown as Selection,
			backend,
		)

		await expect(
			store.loadSessionById('旧会话-中性-🌿'),
		).rejects.toBeInstanceOf(SessionUnavailableError)
	})

	it('keeps a future-schema chat-meta.json untouched on disk during index load and reconciliation', async () => {
		const mem = new MemoryVault({ name: 'FutureMetaStoreVault' })
		const app = mem.app as unknown as App
		const backend = new SessionsFileBackend(app)
		const validId = 'valid-当前会话-🌿'
		const validSession: ChatSession = {
			schemaVersion: 2,
			id: validId,
			createdAt: 10,
			updatedAt: 20,
			subagents: { master: createEmptyMasterAgent(10) },
		}
		await backend.writeSessionFile(validId, {
			session: await encodeChatSessionForStorage(validSession),
			title: '当前版本会话 🌿',
		})
		const metaPath = '.agents/nutstore-sync/chat-meta.json'
		const futureMetaPayload = JSON.stringify({
			schemaVersion: 2,
			activeSessionId: validId,
			orderedSessionIds: [validId],
			sessions: {},
		})
		await app.vault.adapter.write(metaPath, futureMetaPayload)

		const state = new ChatState()
		const store = new SessionStore(
			state,
			{ sanitizeSessionSelection: () => false } as unknown as Selection,
			backend,
		)

		await store.loadSessionIndex()
		expect(state.sessionIndex.map((item) => item.id)).toEqual([validId])
		await store.persistMetaAndIndex()
		expect(await app.vault.adapter.read(metaPath)).toBe(futureMetaPayload)

		// A compatible file can arrive via sync without a plugin restart.
		await app.vault.adapter.write(
			metaPath,
			JSON.stringify({ orderedSessionIds: [], sessions: {} }),
		)
		await store.persistMetaAndIndex()
		expect((await backend.readMetaFile())?.orderedSessionIds).toEqual([validId])
	})

	it('preserves future-schema session metadata and order alongside current sessions during reconciliation', async () => {
		const mem = new MemoryVault({ name: 'FutureSessionReconcileVault' })
		const app = mem.app as unknown as App
		const backend = new SessionsFileBackend(app)
		const currentId = 'current-当前-🌿'
		const futureId = 'future-未来-📘'

		const currentSession: ChatSession = {
			schemaVersion: 2,
			id: currentId,
			createdAt: 10,
			updatedAt: 20,
			subagents: { master: createEmptyMasterAgent(10) },
		}
		await backend.writeSessionFile(currentId, {
			session: await encodeChatSessionForStorage(currentSession),
			title: '当前对话 🌱',
		})
		await app.vault.adapter.write(
			`.agents/nutstore-sync/sessions/${futureId}.json`,
			JSON.stringify({
				schemaVersion: 99,
				session: { schemaVersion: 99, id: futureId },
				title: '未来版本对话 📘',
			}),
		)
		const metaPath = '.agents/nutstore-sync/chat-meta.json'
		await app.vault.adapter.write(
			metaPath,
			JSON.stringify({
				schemaVersion: 1,
				activeSessionId: futureId,
				orderedSessionIds: [futureId, currentId],
				sessions: {
					[futureId]: {
						id: futureId,
						title: '未来版本对话 📘',
						createdAt: 30,
						updatedAt: 40,
					},
				},
			}),
		)

		const state = new ChatState()
		const store = new SessionStore(
			state,
			{ sanitizeSessionSelection: () => false } as unknown as Selection,
			backend,
		)

		await store.loadSessionIndex()
		expect(state.sessionIndex.map((item) => item.id)).toEqual([currentId])
		await store.persistMetaAndIndex()

		const writtenMeta = JSON.parse(await app.vault.adapter.read(metaPath)) as {
			activeSessionId?: string
			orderedSessionIds: string[]
			sessions: Record<string, { title?: string }>
		}
		expect(writtenMeta.orderedSessionIds).toEqual([currentId, futureId])
		expect(writtenMeta.activeSessionId).toBe(currentId)
		expect(writtenMeta.sessions[futureId]?.title).toBe('未来版本对话 📘')
	})

	it('reuses a valid chat-meta cache and reads only the active session on startup', async () => {
		const mem = new MemoryVault({ name: 'MetaCacheStartupVault' })
		const app = mem.app as unknown as App
		const backend = new SessionsFileBackend(app)
		const firstId = '会话-历史-🌿'
		const activeId = '会话-当前-📘'
		const firstSession: ChatSession = {
			schemaVersion: 2,
			id: firstId,
			createdAt: 5,
			updatedAt: 6,
			subagents: { master: createEmptyMasterAgent(5) },
		}
		const activeSession: ChatSession = {
			schemaVersion: 2,
			id: activeId,
			createdAt: 10,
			updatedAt: 20,
			subagents: { master: createEmptyMasterAgent(10) },
		}
		await backend.writeSessionFile(firstId, {
			session: await encodeChatSessionForStorage(firstSession),
			title: '历史标题 🌱',
		})
		await backend.writeSessionFile(activeId, {
			session: await encodeChatSessionForStorage(activeSession),
			title: '当前标题 🚀',
		})
		await backend.writeMetaFile({
			activeSessionId: activeId,
			orderedSessionIds: [activeId, firstId],
			sessions: {
				[activeId]: { title: '当前标题 🚀', createdAt: 10, updatedAt: 20 },
				[firstId]: { title: '历史标题 🌱', createdAt: 5, updatedAt: 6 },
			},
		})

		const state = new ChatState()
		const store = new SessionStore(
			state,
			{ sanitizeSessionSelection: () => false } as unknown as Selection,
			backend,
		)
		const readSpy = vi.spyOn(backend, 'readSessionFile')

		await store.loadSessionIndex()
		expect(state.sessionIndex.map((item) => item.id)).toEqual([
			activeId,
			firstId,
		])
		expect(state.activeSessionId).toBe(activeId)
		expect(readSpy).not.toHaveBeenCalled()

		const restored = await store.loadInitialSession()
		expect(restored?.id).toBe(activeId)
		expect(readSpy).toHaveBeenCalledTimes(1)
		expect(readSpy).toHaveBeenCalledWith(activeId)
		expect(state.loadedSessions.has(activeId)).toBe(true)
		expect(state.loadedSessions.has(firstId)).toBe(false)
	})
})
