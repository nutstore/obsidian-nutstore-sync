import { SessionsFileBackend as ChatFiles } from '~/ai/chat/session/session-files'
import { decodeChatSessionFromStorage } from '~/ai/chat/session/session-persistence'
import {
	createIndexedDbSessionStore,
	importIndexedDbChatSessions,
} from './indexed-db-import'
import { sessionMigration } from './session-migration'
import type { ChatMetaFile } from '../../versioned-types'
import type { App } from 'obsidian'
import logger from '~/utils/logger'
import { UnsupportedChatSchemaVersionError } from '~/ai/chat/session/session-schema'

export async function migrateChatSessions(
	app: Pick<App, 'vault' | 'fileManager'>,
) {
	const source = createIndexedDbSessionStore()
	const backend = new ChatFiles(app)
	const diskIds = await backend.listSessionIds()
	const imported = await importIndexedDbChatSessions(source, backend).catch(
		(error: unknown) => {
			logger.warn('Could not read Chatbox IndexedDB sessions', error)
			return null
		},
	)
	if (imported && !imported.completed)
		logger.warn('Chatbox IndexedDB migration remains incomplete')
	for (const key of diskIds) {
		if (imported?.keys.has(key)) continue
		try {
			await sessionMigration.run({ key, backend })
		} catch (error) {
			logger.warn(`Could not migrate Chatbox session ${key}`, error)
		}
	}
	await ensureChatMetaFile(backend, imported)
}

async function ensureChatMetaFile(
	backend: ChatFiles,
	imported: Awaited<ReturnType<typeof importIndexedDbChatSessions>>,
) {
	try {
		if (await backend.readMetaFile()) return
	} catch (error) {
		if (error instanceof UnsupportedChatSchemaVersionError) {
			logger.warn('Keeping the newer Chatbox metadata file', error)
			return
		}
		throw error
	}
	const diskIds = await backend.listSessionIds()
	const indexed = new Map(imported?.index.map((item) => [item.id, item]) ?? [])
	const orderedIds = [
		...(imported?.meta?.orderedSessionIds ?? []).filter((id) =>
			diskIds.includes(id),
		),
		...diskIds.filter(
			(id) => !(imported?.meta?.orderedSessionIds ?? []).includes(id),
		),
	]
	const sessions: ChatMetaFile['sessions'] = {}
	const validOrderedIds: string[] = []
	for (const id of orderedIds) {
		try {
			const payload = await backend.readSessionFile(id)
			const session = decodeChatSessionFromStorage(payload.session)
			if (session.id !== id) throw new Error('Chatbox session ID mismatch')
			const cached = indexed.get(id)
			sessions[id] = {
				title: payload.title ?? cached?.title ?? '',
				createdAt: session.createdAt,
				updatedAt: session.updatedAt,
				appId: session.appId,
			}
			validOrderedIds.push(id)
		} catch (error) {
			logger.warn(`Could not index Chatbox session ${id}`, error)
		}
	}
	if (validOrderedIds.length === 0) return
	const activeSessionId = imported?.meta?.activeSessionId
	await backend.writeMetaFile({
		activeSessionId:
			activeSessionId && sessions[activeSessionId]
				? activeSessionId
				: validOrderedIds[0],
		orderedSessionIds: validOrderedIds,
		sessions,
	})
}
