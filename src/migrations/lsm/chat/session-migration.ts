import { defineMigration } from '@nutstore/lsm'
import type { SessionsFileBackend } from '~/ai/chat/session/session-files'
import { encodeChatSessionForStorage } from '~/ai/chat/session/session-persistence'
import { UnsupportedChatSchemaVersionError } from '~/ai/chat/session/session-schema'
import type { ChatSession } from '~/ai/chat/types'
import logger from '~/utils/logger'
import type { IndexedDbSessionStore } from './indexed-db-import'
import { migrateStoredChatSession } from './session-storage'

export interface SessionContext {
	key: string
	backend: SessionsFileBackend
	source?: IndexedDbSessionStore
	title?: string
	stored?: unknown
	file?: ReturnType<typeof migrateStoredChatSession> & { title?: string }
	written?: boolean
}

function decodeSourceSession(
	key: string,
	stored: unknown,
): ChatSession | undefined {
	if (!stored || typeof stored !== 'object') return
	try {
		return migrateStoredChatSession(stored).session
	} catch (error) {
		if (error instanceof UnsupportedChatSchemaVersionError) throw error
		// Deterministically invalid records are retired with the rest of the source.
		logger.warn(`Skipping invalid source chat session ${key}`, error)
	}
}

// A session is at v1 when its normalized file is authoritative and there is
// no remaining IndexedDB entry. Invalid source-only entries may be retired.
async function detect(ctx: SessionContext) {
	const { backend, key, source } = ctx
	ctx.stored = await source?.getSession(key)
	ctx.file = undefined
	if (await backend.hasSessionFile(key)) {
		const payload = await backend.readSessionEnvelope(key)
		const file = migrateStoredChatSession(payload.session)
		if (file.session.id !== key) throw new Error('Chatbox session ID mismatch')
		ctx.file = { ...file, title: payload.title }
	}
	return ctx.stored != null || ctx.file?.changed ? 0 : 1
}

async function upgradeToV1(ctx: SessionContext) {
	const { backend, key, file, source, stored } = ctx
	const imported = decodeSourceSession(key, stored)
	if (imported && imported.id !== key)
		throw new Error('Source chat session ID mismatch')
	const session = file?.session ?? imported
	if (session && (!file || file.changed)) {
		await backend.writeSessionFile(key, {
			session: await encodeChatSessionForStorage(session),
			title: file ? file.title : ctx.title,
		})
		ctx.written = true
	}
	if (!source || stored == null) return
	if (session && (await backend.readSessionFile(key)).session.id !== key)
		throw new Error('Imported chat session ID mismatch')
	if (source.isUsingIndexedDb?.() === false) return 'pause' as const
	await source.unsetSession(key)
}

export const sessionMigration = defineMigration({
	detect,
	versions: [{ version: 0 }, { version: 1, upgrade: upgradeToV1 }],
})
