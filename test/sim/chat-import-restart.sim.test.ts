import { encodeChatSessionForStorage } from '~/ai/chat/session/session-persistence'
import { ChatState } from '~/ai/chat/runtime/chat-state'
import { Selection } from '~/ai/chat/runtime/selection'
import { DEFAULT_SETTINGS } from '~/settings'
import { SessionStore } from '~/ai/chat/session/session-store'
import { createEmptyMasterAgent } from '~/ai/chat/messages/ui-message'
import { MemoryVault } from '@test/harness/memory-vault'
import { expect, it } from 'vitest'
import {
	SessionsFileBackend,
	getChatSessionPath,
} from '~/ai/chat/session/session-files'
import { migrateChatSessions } from '~/migrations/lsm/chat/migration'
import {
	createIndexedDbStorage,
	PLUGIN_CACHE_DB_NAME,
} from '~/migrations/lsm/shared/indexed-db'

it('retains the IDB source until the existing vault file is readable and matches the session ID', async () => {
	const mem = new MemoryVault({ name: 'chat-import-restart' })
	const source = createIndexedDbStorage(PLUGIN_CACHE_DB_NAME, 'chat_sessions')
	const backend = new SessionsFileBackend(mem.app)
	const id = 'restart'
	const session = {
		id,
		createdAt: 1,
		updatedAt: 2,
		activeFragmentId: 'part',
		fragments: [{ id: 'part', createdAt: 1, updatedAt: 2, messages: [] }],
	}
	await source.set(id, session)
	const path = getChatSessionPath(id)
	try {
		mem.seedFile(path, '{')
		await expect(migrateChatSessions(mem.app)).resolves.toBeUndefined()
		expect(await source.get(id)).toEqual(session)

		mem.seedFile(path, JSON.stringify({ session: { ...session, id: 'other' } }))
		await expect(migrateChatSessions(mem.app)).resolves.toBeUndefined()
		expect(await source.get(id)).toEqual(session)

		mem.removeDirect(path)
		await backend.writeSessionFile(id, {
			session: await encodeChatSessionForStorage({
				schemaVersion: 2,
				id,
				createdAt: 1,
				updatedAt: 3,
				subagents: { master: createEmptyMasterAgent(1) },
			}),
		})
		await expect(migrateChatSessions(mem.app)).resolves.toBeUndefined()
		expect(await source.get(id)).toEqual(session)
		expect((await backend.readSessionFile(id)).session.updatedAt).toBe(3)

		await backend.deleteSessionFile(id)
		await migrateChatSessions(mem.app)
		expect((await backend.readSessionFile(id)).session.id).toBe(id)
		expect(await source.get(id)).toBeNull()
	} finally {
		await source.unset(id)
	}
})

it('preserves newer metadata and damaged or newer sessions while upgrading readable files', async () => {
	const mem = new MemoryVault({ name: 'mixed-versions' })
	const backend = new SessionsFileBackend(mem.app)
	const future = JSON.stringify({
		session: { schemaVersion: 99, id: 'future' },
	})
	const meta = JSON.stringify({
		schemaVersion: 99,
		orderedSessionIds: ['future'],
	})
	mem.seedFile(metaPath, meta)
	mem.seedFile('.agents/nutstore-sync/sessions/future.json', future)
	mem.seedFile('.agents/nutstore-sync/sessions/broken.json', '{')
	mem.seedFile(
		'.agents/nutstore-sync/sessions/readable.json',
		JSON.stringify({
			session: {
				id: 'readable',
				createdAt: 1,
				updatedAt: 2,
				activeFragmentId: 'part',
				fragments: [{ id: 'part', createdAt: 1, updatedAt: 2, messages: [] }],
			},
		}),
	)
	await migrateChatSessions(mem.app)
	expect((await backend.readSessionFile('readable')).session.id).toBe(
		'readable',
	)
	expect(mem.readTextDirect(metaPath)).toBe(meta)
	expect(mem.readTextDirect('.agents/nutstore-sync/sessions/future.json')).toBe(
		future,
	)
	expect(mem.readTextDirect('.agents/nutstore-sync/sessions/broken.json')).toBe(
		'{',
	)
})

const root = '.agents/nutstore-sync/sessions'
const metaPath = '.agents/nutstore-sync/chat-meta.json'
function fragmentFile(id: string, title: string) {
	return JSON.stringify({
		title,
		session: {
			id,
			createdAt: 1,
			updatedAt: 2,
			activeFragmentId: 'part',
			fragments: [{ id: 'part', createdAt: 1, updatedAt: 2, messages: [] }],
		},
	})
}

it('does not enumerate or read v2 during the startup migration', async () => {
	const mem = new MemoryVault()
	const backend = new SessionsFileBackend(mem.app)
	const original = root + '/note.json'
	mem.seedFile(original, fragmentFile('note', '标题 🌱'))
	await migrateChatSessions(mem.app)
	expect(mem.nodes.has(original)).toBe(false)
	expect(mem.nodes.has(getChatSessionPath('note'))).toBe(true)
	expect(await backend.readSessionFile('note')).toMatchObject({
		title: '标题 🌱',
		session: { schemaVersion: 2, id: 'note' },
	})
	expect(mem.nodes.has(metaPath)).toBe(false)
	const lists: string[] = []
	const reads: string[] = []
	mem.faults.onList = (path) => {
		lists.push(path)
	}
	mem.faults.onRead = (path) => {
		reads.push(path)
	}
	await migrateChatSessions(mem.app)
	expect(lists).toEqual([root])
	expect(reads).toEqual([])
	mem.seedFile(root + '/later.json', fragmentFile('later', '同步过来的会话'))
	await migrateChatSessions(mem.app)
	expect(mem.nodes.has(getChatSessionPath('later'))).toBe(true)
	expect(reads).not.toContain(getChatSessionPath('note'))
})

it('resumes an interrupted v1 cleanup without rewriting v2 and preserves divergent copies', async () => {
	const mem = new MemoryVault()
	const old = root + '/note.json'
	const current = getChatSessionPath('note')
	const initial = fragmentFile('note', '原始')
	mem.seedFile(old, initial)
	mem.faults.onRemove = (path) =>
		path === old ? new Error('interrupted') : undefined
	await migrateChatSessions(mem.app)
	expect(mem.readTextDirect(old)).toBe(initial)
	const upgraded = mem.readTextDirect(current)
	mem.faults.onRemove = undefined
	const writes: string[] = []
	mem.faults.onWrite = (path) => {
		writes.push(path)
	}
	await migrateChatSessions(mem.app)
	expect(mem.nodes.has(old)).toBe(false)
	const conflict = fragmentFile('note', '其他设备')
	mem.seedFile(old, conflict)
	await migrateChatSessions(mem.app)
	expect(mem.readTextDirect(old)).toBe(conflict)
	expect(mem.readTextDirect(current)).toBe(upgraded)
	expect(writes).toEqual([])
})

it('recovers the intermediate JSON after a failed v2 write', async () => {
	const mem = new MemoryVault()
	const source = createIndexedDbStorage(PLUGIN_CACHE_DB_NAME, 'chat_sessions')
	const id = 'two-edges'
	const old = root + '/' + id + '.json'
	const current = getChatSessionPath(id)
	await source.set(id, JSON.parse(fragmentFile(id, '')).session)
	try {
		mem.faults.onWrite = (path) =>
			path === current ? new Error('interrupted') : undefined
		await migrateChatSessions(mem.app)
		expect(mem.nodes.has(old)).toBe(true)
		expect(mem.nodes.has(current)).toBe(false)
		expect(await source.get(id)).not.toBeNull()
		mem.faults.onWrite = undefined
		await migrateChatSessions(mem.app)
		expect(mem.nodes.has(old)).toBe(false)
		expect(mem.nodes.has(current)).toBe(true)
		expect(await source.get(id)).toBeNull()
	} finally {
		await source.unset(id)
	}
})

it('keeps legacy index titles in the migrated sessions before removing the index', async () => {
	const mem = new MemoryVault()
	const id = 'indexed'
	mem.seedFile(root + '/' + id + '.json', fragmentFile(id, ''))
	mem.seedFile(
		metaPath,
		JSON.stringify({
			activeSessionId: id,
			orderedSessionIds: [id],
			sessions: { [id]: { title: '旧标题 🌱', createdAt: 1, updatedAt: 2 } },
		}),
	)
	await migrateChatSessions(mem.app)
	const backend = new SessionsFileBackend(mem.app)
	expect((await backend.readSessionFile(id)).title).toBe('旧标题 🌱')
	expect(mem.nodes.has(metaPath)).toBe(false)
})

it('lists at most sixteen buckets and reads history titles only when requested', async () => {
	const mem = new MemoryVault()
	const files = new SessionsFileBackend(mem.app)
	const state = new ChatState()
	const selection = new Selection(
		() => DEFAULT_SETTINGS.ai,
		state,
		() => {},
		async () => {},
	)
	const store = new SessionStore(state, selection, files)
	const ids = Array.from(
		{ length: 64 },
		(_, index) =>
			`session-019b0000-0000-7000-8000-${String(index).padStart(12, '0')}`,
	)
	const activeId = ids[63]
	const historyId = ids[1]
	const corruptId = ids[0]
	for (const [index, id] of ids.entries()) {
		await files.writeSessionFile(id, {
			title: `标题 ${index}`,
			session: await encodeChatSessionForStorage({
				id,
				schemaVersion: 2,
				createdAt: index + 1,
				updatedAt: index + 1,
				subagents: { master: createEmptyMasterAgent(index + 1) },
			}),
		})
	}
	mem.seedFile(getChatSessionPath(corruptId), '{')
	const lists: string[] = []
	const reads: string[] = []
	mem.faults.onList = (path) => {
		lists.push(path)
	}
	mem.faults.onRead = (path) => {
		reads.push(path)
	}
	const active = await store.loadInitialSession()
	expect(active?.id).toBe(activeId)
	expect(lists[0]).toBe(root + '/v2')
	expect(new Set(lists).size).toBe(lists.length)
	expect(lists.length).toBeLessThanOrEqual(17)
	expect(state.sessionIds).toEqual(ids.slice().reverse())
	expect(reads).toEqual([getChatSessionPath(activeId)])

	expect(await store.loadHistoryItems([historyId, corruptId])).toBe(true)
	expect(state.sessionIndex.get(historyId)?.title).toBe('标题 1')
	expect(state.sessionIndex.has(corruptId)).toBe(false)
	expect(state.loadedSessions.has(historyId)).toBe(false)
	expect(reads.slice(1).sort()).toEqual(
		[historyId, corruptId].map(getChatSessionPath).sort(),
	)
	expect(await store.loadHistoryItems([historyId, corruptId])).toBe(false)
	expect(reads).toHaveLength(3)
	expect(lists.length).toBeLessThanOrEqual(17)

	expect(active).toBeDefined()
	if (!active) throw new Error('Expected the active session')
	const previousPaths = [...mem.nodes.keys()]
	store.upsertSessionIndexItem(active, '标题改了 🌱')
	await store.persistSession(active)
	expect([...mem.nodes.keys()]).toEqual(previousPaths)
	expect((await files.readSessionFile(activeId)).title).toBe('标题改了 🌱')
	expect(mem.nodes.has(metaPath)).toBe(false)
	await store.deleteSession(historyId)
	expect(mem.nodes.has(getChatSessionPath(historyId))).toBe(false)
})
