import type {
	PersistedChatSession,
	SessionTimes,
} from '~/migrations/versioned-types'
import { sessionTimesSchema } from '~/migrations/versioned-types/chat-meta'
import { getIOIdentity } from '~/modules/guard-io'
import { LocalObjectStorage } from '~/storage'
import { isAbortError, throwIfAborted } from '~/utils/abort'
import { runAsyncPool } from '~/utils/async-pool'
import { localJson } from '~/utils/local-json'
import logger from '~/utils/logger'
import { getSessionActivityTime } from './session-schema'
import type { SessionsFileBackend } from './session-files'

// Startup migration and Chatbox may access the same vault through different
// guards. Batch their timestamp changes into the next history scan.
type Change = { entry: SessionTimes[number] | undefined }
const pendingChanges = new WeakMap<object, Map<string, Change>>()

function changesFor(files: SessionsFileBackend) {
	const identity = getIOIdentity(files.app.vault.adapter)
	let changes = pendingChanges.get(identity)
	if (!changes) {
		changes = new Map()
		pendingChanges.set(identity, changes)
	}
	return changes
}

export function invalidateSessionTime(files: SessionsFileBackend, id: string) {
	changesFor(files).set(id, { entry: undefined })
}

export async function rememberSessionWrite(
	files: SessionsFileBackend,
	session: PersistedChatSession,
) {
	const { id } = session
	const updatedAt = getSessionActivityTime(session)
	const changes = changesFor(files)
	const change: Change = { entry: undefined }
	changes.set(id, change)
	const stat = await files.statSessionFile(id)
	if (stat) change.entry = { id, updatedAt, ...stat }
}

function timeCache(files: SessionsFileBackend) {
	return localJson(
		new LocalObjectStorage(files.app).plain,
		'chat/session-times-v1.json',
		(value): value is SessionTimes =>
			sessionTimesSchema.safeParse(value).success,
	)
}

// Migration and sync can rewrite an old conversation today. File stats only
// validate cached timestamps, never determine the order of the history.
export async function readSessionTimes(
	files: SessionsFileBackend,
	ids: readonly string[],
	signal?: AbortSignal,
) {
	const times = new Map<string, number | null | undefined>()
	const changes = changesFor(files)
	const pending = new Map(changes)
	let cache: ReturnType<typeof timeCache> | undefined
	let saved: SessionTimes = []
	try {
		cache = timeCache(files)
		saved = (await cache.read()).value ?? []
	} catch (error) {
		if (isAbortError(error)) throw error
		logger.warn('Could not read chat session times', error)
	}
	const previous = new Map(saved.map((entry) => [entry.id, entry]))
	const next: SessionTimes = []
	let changed = false
	await runAsyncPool(
		ids,
		async (id) => {
			const stat = await files.statSessionFile(id)
			const change = pending.get(id)
			const entry = change ? change.entry : previous.get(id)
			if (
				entry &&
				stat &&
				entry.mtime === stat.mtime &&
				entry.size === stat.size
			)
				return { id, updatedAt: entry.updatedAt, entry }
			throwIfAborted(signal)
			try {
				const { updatedAt } = await files.readSessionMetadata(id)
				// Do not cache a stale stat when sync writes during a read.
				const afterRead = changes.get(id)
				return {
					id,
					updatedAt,
					entry:
						afterRead === change
							? stat && { id, updatedAt, ...stat }
							: afterRead?.entry,
				}
			} catch (error) {
				if (isAbortError(error)) throw error
				// Leave unreadable sessions in the list and retry on a later refresh.
				return { id, updatedAt: undefined, entry: undefined }
			}
		},
		(result) => {
			times.set(result.id, result.updatedAt)
			if (!result.entry) return
			next.push(result.entry)
			if (result.entry !== previous.get(result.id)) changed = true
		},
		{ concurrency: 4, signal },
	)
	throwIfAborted(signal)
	if (!cache) return times
	try {
		if (changed || next.length !== saved.length) await cache.write(next)
		// A later notification may have arrived during the scan.
		for (const [id, change] of pending)
			if (changes.get(id) === change) changes.delete(id)
	} catch (error) {
		if (isAbortError(error)) throw error
		logger.warn('Could not cache chat session times', error)
	}
	return times
}
