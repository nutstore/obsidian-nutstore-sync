import { defineMigration } from '@nutstore/lsm'
import { isEqual } from 'es-toolkit'
import {
	CHAT_ROOT_DIR,
	SessionsFileBackend,
} from '~/ai/chat/session/session-files'
import { encodeChatSessionForStorage } from '~/ai/chat/session/session-persistence'
import {
	UnsupportedChatSchemaVersionError,
	getUnsupportedChatSessionSchemaVersion,
} from '~/ai/chat/session/session-schema'
import i18n from '~/i18n'
import { deriveTitle } from '~/ai/chat/messages/message-utils'
import type { ChatSession } from '~/ai/chat/types'
import type { ChatSessionFilePayload } from '../../versioned-types'
import logger from '~/utils/logger'
import type { IndexedDbSessionStore } from './indexed-db-import'
import { migrateStoredChatSession } from './session-storage'

export function v1Files(backend: SessionsFileBackend) {
	return new SessionsFileBackend(backend.app, `${CHAT_ROOT_DIR}/sessions`)
}

export interface SessionContext {
	key: string
	backend: SessionsFileBackend
	source?: IndexedDbSessionStore
	title?: string
	stored?: unknown
	written?: boolean
	invalidSource?: boolean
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
		logger.warn(`Skipping invalid source chat session ${key}`, error)
	}
}

// A remaining v1 file also represents interrupted cleanup after a v2 write.
async function detect(ctx: SessionContext) {
	const { backend, key, source } = ctx
	ctx.stored = await source?.getSession(key)
	const version = getUnsupportedChatSessionSchemaVersion(ctx.stored)
	if (version !== undefined)
		throw new UnsupportedChatSchemaVersionError(version, 'session')
	if (await v1Files(backend).hasSessionFile(key)) return 1
	if (await backend.hasSessionFile(key)) {
		const copy = await backend.readSessionFile(key)
		if (ctx.stored != null) {
			const original = decodeSourceSession(key, ctx.stored)
			if (
				!original ||
				!matchesSnapshot(copy, await encodeChatSessionForStorage(original))
			)
				throw new Error(`Chatbox session differs from migration source: ${key}`)
		}
		return 2
	}
	return ctx.stored != null ? 0 : ('empty' as const)
}

function matchesSnapshot(
	copy: ChatSessionFilePayload,
	expected: ChatSessionFilePayload['session'],
) {
	// JSON drops optional fields whose in-memory values are undefined.
	return isEqual(copy.session, JSON.parse(JSON.stringify(expected)))
}

async function writeVerified(
	files: SessionsFileBackend,
	key: string,
	payload: ChatSessionFilePayload,
) {
	if (payload.session.id !== key) throw new Error('Chatbox session ID mismatch')
	const created = !(await files.hasSessionFile(key))
	if (created) await files.writeSessionFile(key, payload)
	const copy = await files.readSessionFile(key)
	if (copy.title !== payload.title || !matchesSnapshot(copy, payload.session))
		throw new Error(`Chatbox session differs from migration source: ${key}`)
	return created
}

async function upgradeToV1(ctx: SessionContext) {
	const session = decodeSourceSession(ctx.key, ctx.stored)
	if (!session) {
		ctx.invalidSource = true
		return 'pause' as const
	}
	await writeVerified(v1Files(ctx.backend), ctx.key, {
		session: await encodeChatSessionForStorage(session),
		title: ctx.title,
	})
}

async function upgradeToV2(ctx: SessionContext) {
	const { backend, key } = ctx
	const files = v1Files(backend)
	const original = await files.readSessionEnvelope(key)
	const { session } = migrateStoredChatSession(original.session)
	const savedTitle = original.title || ctx.title
	const derivedTitle = savedTitle ? undefined : deriveTitle(session)
	ctx.written = await writeVerified(backend, key, {
		session: await encodeChatSessionForStorage(session),
		title:
			savedTitle ||
			(derivedTitle === i18n.t('chatbox.newChat') ? undefined : derivedTitle),
	})
	// Decoding consumes the parsed graph. Recheck the source before removing it.
	if ((await files.readSessionText(key)) !== original.content)
		throw new Error('Chatbox session changed during migration')
	await files.deleteSessionFile(key)
}

export const sessionMigration = defineMigration({
	detect,
	versions: [
		{ version: 0 },
		{ version: 1, upgrade: upgradeToV1 },
		{ version: 2, upgrade: upgradeToV2 },
	],
})
