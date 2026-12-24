import type { App } from 'obsidian'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryVault } from '@test/harness/memory-vault'
import { obsidianRuntime } from '@test/obsidian-runtime'
import { ChatState } from '~/ai/chat/runtime/chat-state'
import type { Selection } from '~/ai/chat/runtime/selection'
import type { ChatSession } from '~/ai/chat/types'
import { createEmptyMasterAgent } from '~/ai/chat/messages/ui-message'
import { SessionsFileBackend, getChatSessionPath } from './session-files'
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
			const backend = new SessionsFileBackend(new MemoryVault().app)
			await backend.writeSessionFile(session.id, {
				session: await encodeChatSessionForStorage(session),
			})
			const state = new ChatState()
			const store = new SessionStore(state, {} as Selection, backend)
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
		const sessionPath = getChatSessionPath(id)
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
		mem.seedFile(sessionPath, futurePayload)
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
})
