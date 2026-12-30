import {
	CHAT_ROOT_DIR,
	SessionsFileBackend,
} from '~/ai/chat/session/session-files'
import { trackMigration } from '~/events/migration-progress'
import {
	createIndexedDbSessionStore,
	importIndexedDbChatSessions,
} from './indexed-db-import'
import { sessionMigration, v1Files } from './session-migration'
import type { App } from 'obsidian'
import logger from '~/utils/logger'
import { getUnsupportedChatMetaSchemaVersion } from '~/ai/chat/session/session-schema'
import { chatMetaSchema } from '../../versioned-types/chat-meta'
import { readLocalText, removeLocalPath } from '~/utils/local-vault-io'

const metaPath = `${CHAT_ROOT_DIR}/chat-meta.json`

export async function migrateChatSessions(
	app: Pick<App, 'vault' | 'fileManager' | 'secretStorage'>,
) {
	const source = createIndexedDbSessionStore()
	const backend = new SessionsFileBackend(app)
	const diskIds = await v1Files(backend).listSessionIds()
	const meta = await readLegacyMeta(app)
	const imported = await importIndexedDbChatSessions(
		source,
		backend,
		meta?.titles,
	).catch((error: unknown) => {
		logger.warn('Could not read Chatbox IndexedDB sessions', error)
		return undefined
	})
	if (imported && !imported.completed)
		logger.warn('Chatbox IndexedDB migration remains incomplete')
	const pending = diskIds.filter((key) => !imported?.keys.has(key))
	let completed =
		imported?.completed === true ||
		(imported === null && source.isUsingIndexedDb?.() !== false)
	await trackMigration('sessions', pending.length, async (advance) => {
		for (const [index, key] of pending.entries()) {
			advance(index)
			try {
				const version = await sessionMigration.run({
					key,
					backend,
					title: meta?.titles.get(key),
				})
				if (version !== sessionMigration.latest) completed = false
			} catch (error) {
				completed = false
				logger.warn(`Could not migrate Chatbox session ${key}`, error)
			}
		}
	})
	if (
		meta &&
		completed &&
		(await readLocalText(app.vault, metaPath)) === meta.text
	)
		await removeLocalPath(app, metaPath)
}

async function readLegacyMeta(app: Pick<App, 'vault'>) {
	if (!(await app.vault.adapter.exists(metaPath))) return
	try {
		const text = await readLocalText(app.vault, metaPath)
		const raw: unknown = JSON.parse(text)
		if (getUnsupportedChatMetaSchemaVersion(raw) !== undefined) return
		const parsed = chatMetaSchema.safeParse(raw)
		if (parsed.success)
			return {
				text,
				titles: new Map(
					Object.entries(parsed.data.sessions).map(([id, item]) => [
						id,
						item.title,
					]),
				),
			}
	} catch (error) {
		logger.warn('Could not read legacy Chatbox metadata', error)
	}
}
