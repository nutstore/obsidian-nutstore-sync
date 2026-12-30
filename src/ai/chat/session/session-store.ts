import { isAbortError, throwIfAborted } from '~/utils/abort'
import { Notice } from 'obsidian'
import { runAsyncPool } from '~/utils/async-pool'
import type {
	ChatSession,
	ChatSessionIndexItem,
	ChatAgentState,
} from '~/ai/chat/types'
import type { PersistedChatSession } from '~/migrations/versioned-types'

import { deriveTitle } from '~/ai/chat/messages/message-utils'
import type { ChatState } from '~/ai/chat/runtime/chat-state'
import { isSessionBusy } from '~/ai/chat/runtime/runtime-state'
import type { Selection } from '~/ai/chat/runtime/selection'
import {
	getChatSessionPath,
	SessionFileCorruptError,
	SessionsFileBackend,
} from '~/ai/chat/session/session-files'
import i18n from '~/i18n'
import {
	decodeChatSessionFromStorage,
	encodeChatSessionForStorage,
} from '~/ai/chat/session/session-persistence'
import {
	getSessionActivityTime,
	UnsupportedChatSchemaVersionError,
} from '~/ai/chat/session/session-schema'
import { invalidateSessionTime, readSessionTimes } from './session-times'
import { normalizeReversibleToolOpRecord } from '~/ai/chat/messages/reversible-op-utils'
import { MASTER_AGENT_ID } from '~/ai/chat/agents/registry'
import { normalizeRehydratedExecution } from '~/ai/chat/session/rehydration-execution'
import logger from '~/utils/logger'

export class SessionUnavailableError extends Error {
	constructor(
		public readonly sessionId: string,
		options?: { cause?: unknown },
	) {
		super(i18n.t('chatbox.errors.sessionNotFound'), options)
		this.name = 'SessionUnavailableError'
	}
}

// The schema has already checked every persisted agent. Only runtime status
// and vault-specific operation paths need normalization after decoding.
export function normalizeSession(session: ChatSession): ChatSession {
	function normalizeAgent<T extends ChatAgentState>(agent: T): T {
		return {
			...agent,
			type:
				agent.type ||
				(agent.id === MASTER_AGENT_ID ? MASTER_AGENT_ID : 'subagent'),
			operations: Object.fromEntries(
				Object.entries(agent.operations).map(([messageId, operations]) => [
					messageId,
					operations.flatMap((op) => normalizeReversibleToolOpRecord(op) ?? []),
				]),
			),
			subagents: Object.fromEntries(
				Object.entries(agent.subagents).map(([id, child]) => [
					id,
					normalizeAgent(child),
				]),
			),
		}
	}
	const master = normalizeAgent(session.subagents.master)
	master.status = 'idle'
	return { ...session, subagents: { ...session.subagents, master } }
}

export class SessionStore {
	private static readonly noopLoaded = () => {}
	private readonly persistQueues = new Map<string, Promise<void>>()
	// Only a successful load or save establishes a clean baseline. A later
	// external change can invalidate it even if the two timestamps are equal.
	private readonly saved = new WeakMap<
		ChatSession,
		{
			content: string
			updatedAt: number | null
			status: 'current' | 'stale' | 'read-failed' | 'write-failed'
		}
	>()
	private readonly sessionReads = new Map<string, Promise<ChatSession>>()
	private readonly metadataReads = new Map<
		string,
		Promise<ChatSessionIndexItem>
	>()
	private readonly unavailableMetadata = new Set<string>()
	private sessionTimes = new Map<string, number | null | undefined>()
	private readonly state: ChatState
	private readonly selection: Selection
	private readonly backend: SessionsFileBackend
	private readonly onSessionLoaded: (
		sessionId: string,
		session: ChatSession,
	) => void

	constructor(
		state: ChatState,
		selection: Selection,
		backend: SessionsFileBackend,
		onSessionLoaded: (
			sessionId: string,
			session: ChatSession,
		) => void = SessionStore.noopLoaded,
	) {
		this.state = state
		this.selection = selection
		this.backend = backend
		this.onSessionLoaded = onSessionLoaded
	}

	async refreshSessionIds(signal?: AbortSignal) {
		// A save completed during the scan takes precedence over its earlier stat.
		const before = new Map(
			[...this.state.loadedSessions.values()].map((session) => [
				session,
				this.saved.get(session),
			]),
		)
		const listed = await this.backend.listSessionIds(signal)
		throwIfAborted(signal)
		const times = await readSessionTimes(this.backend, listed, signal)
		throwIfAborted(signal)

		for (const session of this.state.loadedSessions.values()) {
			const { id } = session
			const saved = this.saved.get(session)
			if (
				!saved ||
				saved !== before.get(session) ||
				this.hasLocalWork(session)
			) {
				times.set(id, getSessionActivityTime(session))
				continue
			}
			if (times.has(id) && times.get(id) === undefined) {
				// A transient read failure must not discard a readable conversation.
				times.set(id, getSessionActivityTime(session))
				continue
			}
			if (saved.status === 'current' && times.get(id) === saved.updatedAt)
				continue
			saved.status = 'stale'
			if (id !== this.state.activeSessionId) {
				this.state.loadedSessions.delete(id)
				this.removeHistoryItem(id)
			} else if (!times.has(id)) {
				times.set(id, getSessionActivityTime(session))
			}
		}
		for (const id of this.state.deletedSessionIds) times.delete(id)
		this.sessionTimes = times
		this.sortSessions()
		await this.refreshActiveSession()
	}

	private hasLocalWork(session: ChatSession) {
		const saved = this.saved.get(session)
		return (
			!saved ||
			saved.status === 'write-failed' ||
			this.persistQueues.has(session.id) ||
			saved.updatedAt !== getSessionActivityTime(session) ||
			isSessionBusy(session, this.state.runtimeBySessionId.get(session.id))
		)
	}

	private sortSessions() {
		this.state.sessionIds = [...this.sessionTimes.keys()].sort(
			(a, b) =>
				(this.sessionTimes.get(b) ?? -Infinity) -
					(this.sessionTimes.get(a) ?? -Infinity) || b.localeCompare(a),
		)
	}

	private updateHistoryItems(items: ChatSessionIndexItem[]) {
		const next = new Map(this.state.sessionIndex)
		let reorder = false
		for (const item of items) {
			const { id, updatedAt } = item
			next.set(id, item)
			const previous = this.sessionTimes.get(id)
			if (previous === updatedAt) continue
			this.sessionTimes.set(id, updatedAt)
			// Most writes are further edits to the conversation already at the top.
			if (
				this.state.sessionIds[0] !== id ||
				previous === undefined ||
				(updatedAt ?? -Infinity) < (previous ?? -Infinity)
			)
				reorder = true
		}
		this.state.sessionIndex = next
		if (reorder) this.sortSessions()
	}

	async loadInitialSession(signal?: AbortSignal) {
		await this.refreshSessionIds(signal)
		return this.loadFirstAvailableSession(signal)
	}

	async loadFirstAvailableSession(signal?: AbortSignal) {
		for (const id of this.state.sessionIds) {
			throwIfAborted(signal)
			try {
				const session = await this.loadSessionByIdUnchecked(id, false)
				this.state.activeSessionId = id
				return session
			} catch (error) {
				if (!(error instanceof SessionUnavailableError)) throw error
			}
		}
	}

	async loadHistoryItems(ids: string[], signal?: AbortSignal) {
		const reads = new Map<string, Promise<ChatSessionIndexItem>>()
		const entries: ChatSessionIndexItem[] = []
		try {
			await runAsyncPool(
				ids,
				async (id) => {
					throwIfAborted(signal)
					if (
						this.state.sessionIndex.has(id) ||
						this.state.deletedSessionIds.has(id) ||
						this.unavailableMetadata.has(id) ||
						this.metadataReads.has(id)
					)
						return
					const read = this.readHistoryItem(id)
					reads.set(id, read)
					this.metadataReads.set(id, read)
					try {
						return await read
					} catch (error) {
						if (isAbortError(error)) throw error
						if (this.metadataReads.get(id) === read)
							this.unavailableMetadata.add(id)
					}
				},
				(item) => {
					if (item) entries.push(item)
				},
				{ concurrency: 4, signal },
			)
			const added = entries.filter(
				({ id }) =>
					this.metadataReads.get(id) === reads.get(id) &&
					this.sessionTimes.has(id) &&
					!this.state.deletedSessionIds.has(id) &&
					!this.state.sessionIndex.has(id),
			)
			if (!added.length) return false
			this.updateHistoryItems(added)
			return true
		} finally {
			for (const [id, read] of reads)
				if (this.metadataReads.get(id) === read) this.metadataReads.delete(id)
		}
	}

	retryUnavailableHistoryItems() {
		this.unavailableMetadata.clear()
	}

	watchSessionFiles(onChange: (metadataChanged: boolean) => void) {
		return this.backend.onExternalChange((id) => {
			if (this.state.deletedSessionIds.has(id)) return
			onChange(this.invalidateHistoryItem(id))
			if (id === this.state.activeSessionId) void this.refreshActiveSession()
		})
	}

	// An active turn owns references to its agents, messages and scheduler.
	// Reload only at a quiet boundary, keeping the old copy if the read fails.
	async refreshActiveSession() {
		const active = this.state.loadedActiveSession
		if (!active || this.state.deletedSessionIds.has(active.id)) return
		const saved = this.saved.get(active)
		if (saved?.status !== 'stale' || this.hasLocalWork(active)) return
		try {
			await this.loadSessionByIdUnchecked(active.id, false)
		} catch (error) {
			// A notification is also sent for every draft edit. Retry a failed
			// read on explicit access, a history scan or the next file change.
			if (saved !== this.saved.get(active) || saved.status !== 'stale') return
			saved.status = 'read-failed'
			if (!isAbortError(error))
				logger.warn('Could not refresh active chat session', error)
		}
	}

	invalidateHistoryItem(id: string) {
		invalidateSessionTime(this.backend, id)
		this.sessionReads.delete(id)
		const loaded = this.state.loadedSessions.get(id)
		if (loaded && !this.state.deletedSessionIds.has(id)) {
			const saved = this.saved.get(loaded)
			if (saved)
				this.saved.set(loaded, {
					...saved,
					status: saved.status === 'write-failed' ? 'write-failed' : 'stale',
				})
			if (id === this.state.activeSessionId || this.hasLocalWork(loaded))
				return false
			this.state.loadedSessions.delete(id)
		}
		return this.removeHistoryItem(id)
	}

	private removeHistoryItem(id: string) {
		const pending = this.metadataReads.delete(id)
		const unavailable = this.unavailableMetadata.delete(id)
		if (!this.state.sessionIndex.has(id)) {
			if (pending || unavailable)
				this.state.sessionIndex = new Map(this.state.sessionIndex)
			return pending || unavailable
		}
		const next = new Map(this.state.sessionIndex)
		next.delete(id)
		this.state.sessionIndex = next
		return true
	}

	private async readHistoryItem(id: string): Promise<ChatSessionIndexItem> {
		const item = await this.backend.readSessionMetadata(id)
		return { ...item, title: item.title || i18n.t('chatbox.newChat') }
	}

	async loadSessionById(sessionId: string) {
		return this.loadSessionByIdUnchecked(sessionId)
	}

	private async loadSessionByIdUnchecked(
		sessionId: string,
		report = true,
	): Promise<ChatSession> {
		const cached = this.state.loadedSessions.get(sessionId)
		if (
			cached &&
			(this.saved.get(cached)?.status === 'current' ||
				this.hasLocalWork(cached))
		)
			return cached
		const pending = this.sessionReads.get(sessionId)
		if (pending) return pending
		const read: Promise<ChatSession> = this.readSession(
			sessionId,
			report,
			() => this.sessionReads.get(sessionId) === read,
		)
		this.sessionReads.set(sessionId, read)
		try {
			return await read
		} finally {
			if (this.sessionReads.get(sessionId) === read)
				this.sessionReads.delete(sessionId)
		}
	}

	private decodeSession(stored: PersistedChatSession) {
		try {
			const session = normalizeSession(decodeChatSessionFromStorage(stored))
			this.selection.sanitizeSessionSelection(session)
			normalizeRehydratedExecution(session)
			return session
		} catch (error) {
			if (
				isAbortError(error) ||
				error instanceof UnsupportedChatSchemaVersionError
			)
				throw error
			throw new SessionFileCorruptError(getChatSessionPath(stored.id), {
				cause: error,
			})
		}
	}

	private async readSession(
		sessionId: string,
		report: boolean,
		isCurrent: () => boolean,
	): Promise<ChatSession> {
		const previous = this.state.loadedSessions.get(sessionId)
		const baseline = previous && this.saved.get(previous)
		let session: ChatSession
		let content: string
		let embeddedTitle: string | undefined
		try {
			const file = await this.backend.readSessionSnapshot(sessionId)
			content = file.content
			embeddedTitle = file.payload.title
			session = this.decodeSession(file.payload.session)
		} catch (error) {
			if (isAbortError(error)) throw error
			if (report && error instanceof UnsupportedChatSchemaVersionError) {
				new Notice(
					i18n.t('chatbox.errors.unsupportedSessionSchemaVersion', {
						path: sessionId,
					}),
					10000,
				)
			} else if (report && error instanceof SessionFileCorruptError) {
				new Notice(
					i18n.t('chatbox.errors.corruptSessionFile', {
						path: error.filePath,
					}),
					10000,
				)
			}
			throw new SessionUnavailableError(sessionId, { cause: error })
		}
		if (this.state.deletedSessionIds.has(sessionId))
			throw new SessionUnavailableError(sessionId)
		if (!isCurrent()) return this.loadSessionByIdUnchecked(sessionId, report)
		// A new turn or save may have started while reading the synced file.
		if (
			previous &&
			(this.hasLocalWork(previous) || baseline !== this.saved.get(previous))
		)
			return previous
		this.state.loadedSessions.set(sessionId, session)
		this.saved.set(session, {
			content,
			updatedAt: getSessionActivityTime(session),
			status: 'current',
		})

		const title =
			embeddedTitle && embeddedTitle !== i18n.t('chatbox.newChat')
				? embeddedTitle
				: deriveTitle(session)
		this.upsertSessionIndexItem(session, title)
		this.onSessionLoaded(sessionId, session)

		return session
	}

	async persistSession(
		session: ChatSession,
		isCurrent: () => boolean = () =>
			this.state.loadedSessions.get(session.id) === session,
	) {
		if (this.state.deletedSessionIds.has(session.id) || !isCurrent()) {
			return
		}
		const sessionId = session.id
		const activity = getSessionActivityTime(session)
		if (
			this.state.sessionIndex.get(sessionId)?.updatedAt !== activity ||
			this.sessionTimes.get(sessionId) !== activity
		)
			this.upsertSessionIndexItem(session)
		const previous = this.persistQueues.get(sessionId) ?? Promise.resolve()
		const title = this.getIndexedTitle(session)
		const write = previous
			.catch(() => undefined)
			.then(async () => {
				if (this.state.deletedSessionIds.has(sessionId) || !isCurrent()) return
				const snapshot = await encodeChatSessionForStorage(session)
				if (this.state.deletedSessionIds.has(sessionId) || !isCurrent()) return
				const baseline = this.saved.get(session)
				const result = await this.backend.writeSessionFile(
					sessionId,
					{
						session: snapshot,
						title,
					},
					baseline?.content,
				)
				// Until the worker releases this session, later saves are edits to
				// the local branch. A remote-only message is not a local deletion.
				this.saved.set(session, {
					content: result.local,
					updatedAt: getSessionActivityTime(snapshot),
					status:
						result.merged || baseline !== this.saved.get(session)
							? 'stale'
							: 'current',
				})
			})
		this.persistQueues.set(sessionId, write)
		try {
			await write
		} catch (error) {
			const saved = this.saved.get(session)
			if (saved) saved.status = 'write-failed'
			if (!isAbortError(error))
				logger.error('Failed to persist chat session', error)
			throw error
		} finally {
			if (this.persistQueues.get(sessionId) === write) {
				this.persistQueues.delete(sessionId)
				if (this.state.loadedActiveSession === session)
					await this.refreshActiveSession()
			}
		}
	}

	async deleteSession(sessionId: string) {
		this.state.deletedSessionIds.add(sessionId)
		await this.persistQueues.get(sessionId)?.catch(() => undefined)
		await this.backend.deleteSessionFile(sessionId)
		this.sessionTimes.delete(sessionId)
		this.state.sessionIds = this.state.sessionIds.filter(
			(id) => id !== sessionId,
		)
		this.invalidateHistoryItem(sessionId)
	}

	private getIndexedTitle(session: ChatSession): string | undefined {
		const title = this.state.sessionIndex.get(session.id)?.title
		if (title && title !== i18n.t('chatbox.newChat')) {
			return title
		}
		return undefined
	}

	upsertSessionIndexItem(session: ChatSession, title?: string) {
		const loaded = this.state.loadedSessions.get(session.id)
		if (
			this.state.deletedSessionIds.has(session.id) ||
			(loaded && loaded !== session)
		)
			return
		const existingTitle = this.state.sessionIndex.get(session.id)?.title
		this.updateHistoryItems([
			{
				id: session.id,
				title: title ?? existingTitle ?? i18n.t('chatbox.newChat'),
				createdAt: session.createdAt,
				updatedAt: getSessionActivityTime(session),
				appId: session.appId,
			},
		])
	}
}
