import { MemoryVault } from '@test/harness/memory-vault'
import { expect, it } from 'vitest'
import {
	SessionsFileBackend,
	getChatSessionPath,
	getChatMetaPath,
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
	mem.seedFile(getChatMetaPath(), meta)
	mem.seedFile(getChatSessionPath('future'), future)
	mem.seedFile(getChatSessionPath('broken'), '{')
	mem.seedFile(
		getChatSessionPath('readable'),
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
	expect(mem.readTextDirect(getChatMetaPath())).toBe(meta)
	expect(mem.readTextDirect(getChatSessionPath('future'))).toBe(future)
	expect(mem.readTextDirect(getChatSessionPath('broken'))).toBe('{')
})
