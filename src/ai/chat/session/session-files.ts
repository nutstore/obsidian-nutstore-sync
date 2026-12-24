import { isPersistedChatSession } from '~/migrations/versioned-types/chat-session'
import { normalizePath, type App } from 'obsidian'
import { sha256 } from 'ohash'
import { dirname } from 'path-browserify'
import { runAsyncPool } from '~/utils/async-pool'
import { mkdirsVault } from '~/utils/mkdirs-vault'
import {
	UnsupportedChatSchemaVersionError,
	getUnsupportedChatSessionSchemaVersion,
} from '~/ai/chat/session/session-schema'
import type { ChatSessionFilePayload } from '~/migrations/versioned-types'
import {
	readLocalText,
	removeLocalPath,
	writeLocalTextAtomic,
} from '~/utils/local-vault-io'

export const CHAT_ROOT_DIR = '.agents/nutstore-sync'
export const CHAT_SESSIONS_DIR = `${CHAT_ROOT_DIR}/sessions/v2`

export function getChatSessionPath(id: string) {
	return sessionPath(id, `${CHAT_SESSIONS_DIR}/${sha256(id)[0]}`)
}

export function getChatSessionId(path: string) {
	const prefix = `${CHAT_SESSIONS_DIR}/`
	if (!path.startsWith(prefix)) return
	const [bucket, name, ...extra] = path.slice(prefix.length).split('/')
	const id = name && sessionIdFromFilename(name)
	if (id && !extra.length && sha256(id)[0] === bucket) return id
}

export class SessionFileCorruptError extends Error {
	constructor(public readonly filePath: string) {
		super(`Corrupted chat session file: ${filePath}`)
		this.name = 'SessionFileCorruptError'
	}
}

function validSessionId(id: string) {
	return id !== '' && id !== '.' && id !== '..' && !/[/\\]/.test(id)
}

function sessionIdFromFilename(name: string) {
	if (!name.endsWith('.json')) return
	const id = name.slice(0, -5)
	if (validSessionId(id)) return id
}

function sessionPath(id: string, directory: string) {
	if (!validSessionId(id)) throw new Error('Invalid session identity')
	return normalizePath(`${directory}/${id}.json`)
}

function parseChatFile(content: string): unknown {
	let parsed: unknown
	try {
		parsed = JSON.parse(content)
	} catch {
		return undefined
	}
	const futureVersion = getUnsupportedChatSessionSchemaVersion(parsed)
	if (futureVersion !== undefined)
		throw new UnsupportedChatSchemaVersionError(futureVersion, 'session')
	return parsed
}

export class SessionsFileBackend {
	constructor(
		readonly app: Pick<App, 'vault' | 'fileManager'>,
		private readonly flatDirectory?: string,
	) {}

	private pathFor(id: string) {
		return this.flatDirectory
			? sessionPath(id, this.flatDirectory)
			: getChatSessionPath(id)
	}

	private get vault() {
		return this.app.vault
	}

	private get adapter() {
		return this.vault.adapter
	}

	private async prepareWrite(filePath: string) {
		let existing: string
		try {
			existing = await readLocalText(this.vault, filePath)
		} catch (error) {
			if (await this.adapter.exists(filePath)) throw error
			await mkdirsVault(this.vault, dirname(filePath))
			return
		}
		parseChatFile(existing)
	}

	async writeSessionFile(id: string, payload: ChatSessionFilePayload) {
		if (payload.session.id !== id) throw new Error('Session ID mismatch')
		const filePath = this.pathFor(id)
		await this.prepareWrite(filePath)
		await writeLocalTextAtomic(
			this.vault,
			filePath,
			`${JSON.stringify(payload)}\n`,
		)
	}

	async hasSessionFile(id: string) {
		return this.adapter.exists(this.pathFor(id))
	}

	async readSessionFile(id: string): Promise<ChatSessionFilePayload> {
		const payload = await this.readSessionEnvelope(id)
		if (!isPersistedChatSession(payload.session) || payload.session.id !== id)
			throw new SessionFileCorruptError(this.pathFor(id))
		return { session: payload.session, title: payload.title }
	}

	async readSessionText(id: string) {
		const filePath = this.pathFor(id)
		try {
			return await readLocalText(this.vault, filePath)
		} catch {
			const exists = await this.adapter.exists(filePath)
			if (!exists) {
				throw new Error(`Session file not found: ${filePath}`)
			}
			throw new SessionFileCorruptError(filePath)
		}
	}

	// The migration reader also accepts fragment sessions without schemaVersion.
	async readSessionEnvelope(id: string) {
		const content = await this.readSessionText(id)
		const record = parseChatFile(content)
		if (
			!record ||
			typeof record !== 'object' ||
			!('session' in record) ||
			!record.session ||
			typeof record.session !== 'object'
		) {
			throw new SessionFileCorruptError(this.pathFor(id))
		}
		return {
			content,
			session: record.session,
			title:
				'title' in record && typeof record.title === 'string'
					? record.title
					: undefined,
		}
	}

	async deleteSessionFile(id: string) {
		await removeLocalPath(this.app, this.pathFor(id))
	}

	async listSessionIds(signal?: AbortSignal): Promise<string[]> {
		const root = this.flatDirectory ?? CHAT_SESSIONS_DIR
		let listing: Awaited<ReturnType<App['vault']['adapter']['list']>>
		try {
			listing = await this.adapter.list(root)
		} catch (error) {
			if (await this.adapter.exists(root)) throw error
			return []
		}
		if (this.flatDirectory)
			return listing.files.flatMap((path) => {
				const id = sessionIdFromFilename(path.slice(root.length + 1))
				return id ? [id] : []
			})
		const buckets = listing.folders.filter((path) =>
			/^[0-9a-f]$/.test(path.slice(root.length + 1)),
		)
		const ids: string[] = []
		await runAsyncPool(
			buckets,
			(path) => this.adapter.list(path),
			({ files: entries }) => {
				for (const path of entries) {
					const id = getChatSessionId(path)
					if (id) ids.push(id)
				}
			},
			{ concurrency: 4, signal },
		)
		return ids
	}
}
