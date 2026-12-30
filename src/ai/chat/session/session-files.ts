import {
	sessionMetadataSchema,
	isSessionFilePayload,
} from '~/migrations/versioned-types/chat-session'
import { normalizePath, type App } from 'obsidian'
import { sha256Text } from '~/utils/sha256'
import { dirname } from 'path-browserify'
import { isAbortError } from '~/utils/abort'
import { runAsyncPool } from '~/utils/async-pool'
import { mergeSessionPayloads } from '~/sync/core/merge-engines/chat-merge'
import { mkdirsVault } from '~/utils/mkdirs-vault'
import {
	UnsupportedChatSchemaVersionError,
	getUnsupportedChatSessionSchemaVersion,
	getSessionActivityTime,
} from '~/ai/chat/session/session-schema'
import type { ChatSessionFilePayload } from '~/migrations/versioned-types'
import { invalidateSessionTime, rememberSessionWrite } from './session-times'
import {
	emitLocalPathChanged,
	onLocalPathChanged,
	readLocalText,
	removeLocalPath,
	writeLocalTextAtomic,
} from '~/utils/local-vault-io'

export const CHAT_ROOT_DIR = '.agents/nutstore-sync'
export const CHAT_SESSIONS_DIR = `${CHAT_ROOT_DIR}/sessions/v2`

export function getChatSessionPath(id: string) {
	return sessionPath(id, `${CHAT_SESSIONS_DIR}/${sha256Text(id)[0]}`)
}

export function getChatSessionId(path: string) {
	const prefix = `${CHAT_SESSIONS_DIR}/`
	if (!path.startsWith(prefix)) return
	const [bucket, name, ...extra] = path.slice(prefix.length).split('/')
	const id = name && sessionIdFromFilename(name)
	if (id && !extra.length && sha256Text(id)[0] === bucket) return id
}

export class SessionFileCorruptError extends Error {
	constructor(
		public readonly filePath: string,
		options?: { cause: unknown },
	) {
		super(`Corrupted chat session file: ${filePath}`, options)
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

function parseChatFile(content: string) {
	let parsed: unknown
	try {
		parsed = JSON.parse(content)
	} catch {
		return undefined
	}
	const futureVersion = getUnsupportedChatSessionSchemaVersion(parsed)
	if (futureVersion !== undefined)
		throw new UnsupportedChatSchemaVersionError(futureVersion, 'session')
	if (
		!parsed ||
		typeof parsed !== 'object' ||
		!('session' in parsed) ||
		!parsed.session ||
		typeof parsed.session !== 'object'
	)
		return
	return {
		content,
		record: parsed,
		session: parsed.session,
		title:
			'title' in parsed && typeof parsed.title === 'string'
				? parsed.title
				: undefined,
	}
}

function readSnapshot(content: string, id: string, path: string) {
	const file = parseChatFile(content)
	if (
		!file ||
		!isSessionFilePayload(file.record) ||
		file.record.session.id !== id
	)
		throw new SessionFileCorruptError(path)
	return file.record
}

export class SessionsFileBackend {
	private readonly source = Symbol()

	constructor(
		readonly app: Pick<App, 'vault' | 'fileManager' | 'secretStorage'>,
		private readonly flatDirectory?: string,
	) {}

	onExternalChange(listener: (id: string) => void) {
		return onLocalPathChanged((path, source) => {
			if (source === this.source) return
			const id = getChatSessionId(path)
			if (id) listener(id)
		})
	}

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

	async statSessionFile(id: string) {
		try {
			const stat = await this.adapter.stat(this.pathFor(id))
			if (stat?.type === 'file') return { mtime: stat.mtime, size: stat.size }
		} catch (error) {
			if (isAbortError(error)) throw error
			// Stat is optional. The session remains readable without a cache entry.
		}
	}

	async writeSessionFile(
		id: string,
		payload: ChatSessionFilePayload,
		base?: string,
	) {
		if (payload.session.id !== id) throw new Error('Session ID mismatch')
		const path = this.pathFor(id)
		// Preserve unrecognized envelope fields on edits. The local branch must
		// be serialized separately from a merge that the running agent hasn't seen.
		const record =
			base === undefined
				? payload
				: {
						...parseChatFile(base)?.record,
						...payload,
						title: payload.title,
					}
		const local = `${JSON.stringify(record)}\n`
		let saved = payload
		if (base === undefined && !(await this.adapter.exists(path))) {
			await mkdirsVault(this.vault, dirname(path))
			await writeLocalTextAtomic(this.vault, path, local, this.source)
		} else {
			// An existing session must still exist when this callback runs.
			// Checking the exact bytes here also covers missed notifications,
			// same-mtime changes and a sync that finished during Blob encoding.
			const unchanged = new Error('Unchanged chat session')
			try {
				await this.adapter.process(path, (current) => {
					if (current === local) throw unchanged
					if (current === base) return local
					const remote = readSnapshot(current, id, path)
					if (base === undefined)
						throw new Error(`Chat session already exists: ${id}`)
					const original = readSnapshot(base, id, path)
					const edit = readSnapshot(local, id, path)
					const merged = mergeSessionPayloads(original, edit, remote)
					if (!merged) throw new SessionFileCorruptError(path)
					if (merged === edit) return local
					saved = merged
					if (merged === remote) throw unchanged
					return `${JSON.stringify(merged)}\n`
				})
				emitLocalPathChanged(path, this.source)
			} catch (error) {
				if (error !== unchanged) throw error
			}
		}
		if (!this.flatDirectory) await rememberSessionWrite(this, saved.session)
		return { local, merged: saved !== payload }
	}

	async hasSessionFile(id: string) {
		return this.adapter.exists(this.pathFor(id))
	}

	async readSessionFile(id: string): Promise<ChatSessionFilePayload> {
		return (await this.readSessionSnapshot(id)).payload
	}

	async readSessionSnapshot(id: string) {
		const content = await this.readSessionText(id)
		return { content, payload: readSnapshot(content, id, this.pathFor(id)) }
	}

	async readSessionMetadata(id: string) {
		const { title, session } = await this.readSessionEnvelope(id)
		const metadata = sessionMetadataSchema.safeParse(session)
		if (!metadata.success || metadata.data.id !== id)
			throw new SessionFileCorruptError(this.pathFor(id))
		return {
			id,
			title,
			createdAt: metadata.data.createdAt,
			updatedAt: getSessionActivityTime(metadata.data),
			appId: metadata.data.appId,
		}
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
		const file = parseChatFile(await this.readSessionText(id))
		if (!file) throw new SessionFileCorruptError(this.pathFor(id))
		return file
	}

	async deleteSessionFile(id: string) {
		await removeLocalPath(this.app, this.pathFor(id))
		if (!this.flatDirectory) invalidateSessionTime(this, id)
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
