import { chatMetaSchema } from '~/migrations/versioned-types/chat-meta'
import { isPersistedChatSession } from '~/migrations/versioned-types/chat-session'
import { normalizePath, type App } from 'obsidian'
import { mkdirsVault } from '~/utils/mkdirs-vault'
import {
	UnsupportedChatSchemaVersionError,
	getUnsupportedChatMetaSchemaVersion,
	getUnsupportedChatSessionSchemaVersion,
} from '~/ai/chat/session/session-schema'
import type {
	ChatMetaFile,
	ChatSessionFilePayload,
} from '~/migrations/versioned-types'
import {
	readLocalText,
	removeLocalPath,
	writeLocalTextAtomic,
} from '~/utils/local-vault-io'

/**
 * Chat sessions are persisted as individual JSON files inside the vault (next
 * to the other plugin-managed agent config), so they are grep-able, cross-device
 * syncable via the existing sync module, and resilient to meta/index loss.
 *
 * Layout:
 *   .agents/nutstore-sync/
 *     chat-meta.json          # lightweight index: order + active + cached titles
 *     sessions/<id>.json      # one whole ChatSession snapshot per file
 *
 * The title is embedded in EACH session file as well as cached in chat-meta.json
 * so a deleted or corrupted meta file never destroys the session titles.
 */
export const CHAT_ROOT_DIR = '.agents/nutstore-sync'
export const CHAT_SESSIONS_DIR = `${CHAT_ROOT_DIR}/sessions`
export const CHAT_META_FILENAME = 'chat-meta.json'

export class SessionFileCorruptError extends Error {
	constructor(public readonly filePath: string) {
		super(`Corrupted chat session file: ${filePath}`)
		this.name = 'SessionFileCorruptError'
	}
}

export function getChatSessionPath(id: string) {
	return normalizePath(`${CHAT_SESSIONS_DIR}/${id}.json`)
}

export function getChatMetaPath() {
	return normalizePath(`${CHAT_ROOT_DIR}/${CHAT_META_FILENAME}`)
}

export function isChatMetaFile(value: unknown): value is ChatMetaFile {
	return chatMetaSchema.safeParse(value).success
}

/**
 * Session snapshots stay compact because every save rewrites the whole file;
 * the small meta index keeps its indentation for readable diffs.
 */
function stringifyJsonFile(value: unknown, pretty = false) {
	return `${JSON.stringify(value, null, pretty ? 2 : undefined)}\n`
}

function parseChatFile(content: string, kind: 'session' | 'meta'): unknown {
	let parsed: unknown
	try {
		parsed = JSON.parse(content)
	} catch {
		return undefined
	}
	const futureVersion =
		kind === 'session'
			? getUnsupportedChatSessionSchemaVersion(parsed)
			: getUnsupportedChatMetaSchemaVersion(parsed)
	if (futureVersion !== undefined) {
		throw new UnsupportedChatSchemaVersionError(futureVersion, kind)
	}
	return parsed
}

export class SessionsFileBackend {
	constructor(private app: Pick<App, 'vault' | 'fileManager'>) {}

	private get vault() {
		return this.app.vault
	}

	private get adapter() {
		return this.vault.adapter
	}

	private async prepareWrite(filePath: string, kind: 'session' | 'meta') {
		let existing: string
		try {
			existing = await readLocalText(this.vault, filePath)
		} catch (error) {
			if (await this.adapter.exists(filePath)) throw error
			await mkdirsVault(
				this.vault,
				kind === 'session' ? CHAT_SESSIONS_DIR : CHAT_ROOT_DIR,
			)
			return
		}
		parseChatFile(existing, kind)
	}

	async writeSessionFile(id: string, payload: ChatSessionFilePayload) {
		const filePath = getChatSessionPath(id)
		await this.prepareWrite(filePath, 'session')
		await writeLocalTextAtomic(this.vault, filePath, stringifyJsonFile(payload))
	}

	hasSessionFile(id: string) {
		return this.adapter.exists(getChatSessionPath(id))
	}

	async readSessionFile(id: string): Promise<ChatSessionFilePayload> {
		const payload = await this.readSessionEnvelope(id)
		if (!isPersistedChatSession(payload.session))
			throw new SessionFileCorruptError(getChatSessionPath(id))
		return { session: payload.session, title: payload.title }
	}

	// The migration reader also accepts fragment sessions without schemaVersion.
	async readSessionEnvelope(id: string) {
		const filePath = getChatSessionPath(id)
		let content: string
		try {
			content = await readLocalText(this.vault, filePath)
		} catch {
			const exists = await this.adapter.exists(filePath)
			if (!exists) {
				throw new Error(`Session file not found: ${filePath}`)
			}
			throw new SessionFileCorruptError(filePath)
		}
		const record = parseChatFile(content, 'session')
		if (
			!record ||
			typeof record !== 'object' ||
			!('session' in record) ||
			!record.session ||
			typeof record.session !== 'object'
		) {
			throw new SessionFileCorruptError(filePath)
		}
		return {
			session: record.session,
			title:
				'title' in record && typeof record.title === 'string'
					? record.title
					: undefined,
		}
	}

	async deleteSessionFile(id: string) {
		if (!id || id === '.' || id === '..' || /[/\\]/.test(id))
			throw new Error('Invalid session identity')
		await removeLocalPath(this.app, getChatSessionPath(id))
	}

	async listSessionIds(): Promise<string[]> {
		let files: string[]
		try {
			files = (await this.adapter.list(CHAT_SESSIONS_DIR)).files
		} catch {
			return []
		}
		return files
			.map((path) => normalizePath(path).split('/').pop() ?? '')
			.filter((name) => name.endsWith('.json'))
			.map((name) => name.slice(0, -'.json'.length))
			.filter((id) => id.length > 0)
	}

	async writeMetaFile(meta: ChatMetaFile) {
		const filePath = getChatMetaPath()
		await this.prepareWrite(filePath, 'meta')
		await writeLocalTextAtomic(
			this.vault,
			filePath,
			stringifyJsonFile(meta, true),
		)
	}

	async readMetaFile(): Promise<ChatMetaFile | null> {
		const filePath = getChatMetaPath()
		let content: string
		try {
			content = await readLocalText(this.vault, filePath)
		} catch {
			return null
		}
		const parsed = parseChatFile(content, 'meta')
		return isChatMetaFile(parsed) ? parsed : null
	}
}
