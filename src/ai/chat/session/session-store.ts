import { isAbortError, throwIfAborted } from '~/utils/abort'
import { Notice } from 'obsidian'
import { runAsyncPool } from '~/utils/async-pool'
import type {
	ChatSession,
	ChatSessionIndexItem,
	ChatAgentState,
} from '~/ai/chat/types'
import type {
	ChatSessionFilePayload,
	ReversibleToolOp,
} from '~/migrations/versioned-types'

import { deriveTitle } from '~/ai/chat/messages/message-utils'
import type { ChatState } from '~/ai/chat/runtime/chat-state'
import type { Selection } from '~/ai/chat/runtime/selection'
import {
	SessionFileCorruptError,
	SessionsFileBackend,
} from '~/ai/chat/session/session-files'
import i18n from '~/i18n'
import {
	decodeChatSessionFromStorage,
	encodeChatSessionForStorage,
} from '~/ai/chat/session/session-persistence'
import { UnsupportedChatSchemaVersionError } from '~/ai/chat/session/session-schema'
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

export class SessionStore {
	private static readonly noopReset = () => {}
	private persistQueues = new Map<string, Promise<void>>()
	private readonly metadataReads = new Map<
		string,
		Promise<ChatSessionIndexItem>
	>()
	private readonly unavailableMetadata = new Set<string>()
	private readonly state: ChatState
	private readonly selection: Selection
	private readonly backend: SessionsFileBackend
	private readonly resetSessionExecution: (
		sessionId: string,
		session: ChatSession,
	) => void

	constructor(
		state: ChatState,
		selection: Selection,
		backend: SessionsFileBackend,
		resetSessionExecution: (
			sessionId: string,
			session: ChatSession,
		) => void = SessionStore.noopReset,
	) {
		this.state = state
		this.selection = selection
		this.backend = backend
		this.resetSessionExecution = resetSessionExecution
	}

	async refreshSessionIds(signal?: AbortSignal) {
		const listed = await this.backend.listSessionIds(signal)
		throwIfAborted(signal)
		const ids = new Set([...listed, ...this.state.loadedSessions.keys()])
		this.state.sessionIds = [...ids]
			.filter((id) => !this.state.deletedSessionIds.has(id))
			.map((id) => ({ id, time: sessionIdTime(id) }))
			.sort((a, b) => b.time - a.time || b.id.localeCompare(a.id))
			.map(({ id }) => id)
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
					!this.state.deletedSessionIds.has(id) &&
					!this.state.sessionIndex.has(id),
			)
			if (!added.length) return false
			const next = new Map(this.state.sessionIndex)
			for (const item of added) next.set(item.id, item)
			this.state.sessionIndex = next
			return true
		} finally {
			for (const [id, read] of reads)
				if (this.metadataReads.get(id) === read) this.metadataReads.delete(id)
		}
	}

	retryUnavailableHistoryItems() {
		this.unavailableMetadata.clear()
	}

	invalidateHistoryItem(id: string) {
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
		const { title, session } = await this.backend.readSessionEnvelope(id)
		if (
			!('id' in session) ||
			session.id !== id ||
			!('createdAt' in session) ||
			typeof session.createdAt !== 'number' ||
			!Number.isFinite(session.createdAt) ||
			!('updatedAt' in session) ||
			typeof session.updatedAt !== 'number' ||
			!Number.isFinite(session.updatedAt)
		)
			throw new Error(`Invalid chat session metadata: ${id}`)
		return {
			id,
			title: title || i18n.t('chatbox.newChat'),
			createdAt: session.createdAt,
			updatedAt: session.updatedAt,
			appId:
				'appId' in session && typeof session.appId === 'string'
					? session.appId
					: undefined,
		}
	}

	async loadSessionById(sessionId: string) {
		return this.loadSessionByIdUnchecked(sessionId)
	}

	private async loadSessionByIdUnchecked(sessionId: string, report = true) {
		const cached = this.state.loadedSessions.get(sessionId)
		if (cached) {
			return cached
		}

		let payload: ChatSessionFilePayload | undefined
		try {
			payload = await this.backend.readSessionFile(sessionId)
		} catch (error) {
			if (isAbortError(error)) throw error
			if (error instanceof UnsupportedChatSchemaVersionError) {
				if (report)
					new Notice(
						i18n.t('chatbox.errors.unsupportedSessionSchemaVersion', {
							path: sessionId,
						}),
						10000,
					)
				throw new SessionUnavailableError(sessionId, {
					cause: error,
				})
			}
			if (error instanceof SessionFileCorruptError) {
				if (report)
					new Notice(
						i18n.t('chatbox.errors.corruptSessionFile', {
							path: error.filePath,
						}),
						10000,
					)
				throw new SessionUnavailableError(sessionId, {
					cause: error,
				})
			}
			payload = undefined
		}

		let stored: ChatSession | undefined
		let embeddedTitle: string | undefined
		if (payload) {
			try {
				stored = decodeChatSessionFromStorage(payload.session)
			} catch (error) {
				if (report)
					new Notice(
						i18n.t('chatbox.errors.corruptSessionFile', {
							path: sessionId,
						}),
						10000,
					)
				throw new SessionUnavailableError(sessionId, { cause: error })
			}
			embeddedTitle = payload.title
		}
		if (!stored) {
			throw new SessionUnavailableError(sessionId)
		}

		let rehydrated: ReturnType<SessionStore['rehydrateSession']>
		try {
			// Normalization validates persisted history too. Report its failures
			// through the same boundary as decoding failures.
			rehydrated = this.rehydrateSession(stored)
		} catch (error) {
			if (report)
				new Notice(
					i18n.t(
						error instanceof UnsupportedChatSchemaVersionError
							? 'chatbox.errors.unsupportedSessionSchemaVersion'
							: 'chatbox.errors.corruptSessionFile',
						{
							path: sessionId,
						},
					),
					10000,
				)
			throw new SessionUnavailableError(sessionId, { cause: error })
		}
		const { session, changed } = rehydrated
		this.resetSessionExecution(sessionId, session)
		this.state.loadedSessions.set(sessionId, session)

		const existing = this.state.sessionIndex.get(sessionId)
		const freshTitle =
			embeddedTitle && embeddedTitle !== i18n.t('chatbox.newChat')
				? embeddedTitle
				: existing?.title && existing.title !== i18n.t('chatbox.newChat')
					? existing.title
					: deriveTitle(session)
		this.upsertSessionIndexItem(session, freshTitle)

		if (changed || (!embeddedTitle && freshTitle !== i18n.t('chatbox.newChat')))
			await this.persistSession(session)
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
		const previous = this.persistQueues.get(sessionId) ?? Promise.resolve()
		const title = this.getIndexedTitle(session)
		const write = previous
			.catch(() => undefined)
			.then(async () => {
				if (this.state.deletedSessionIds.has(sessionId) || !isCurrent()) return
				const snapshot = await encodeChatSessionForStorage(session)
				if (this.state.deletedSessionIds.has(sessionId) || !isCurrent()) return
				await this.backend.writeSessionFile(sessionId, {
					session: snapshot,
					title,
				})
			})
		this.persistQueues.set(sessionId, write)
		void write
			.finally(() => {
				if (this.persistQueues.get(sessionId) === write) {
					this.persistQueues.delete(sessionId)
				}
			})
			.catch((error) => {
				if (!isAbortError(error))
					logger.error('Failed to persist chat session', error)
			})
		await write
	}

	async deleteSession(sessionId: string) {
		this.state.deletedSessionIds.add(sessionId)
		await this.persistQueues.get(sessionId)?.catch(() => undefined)
		await this.backend.deleteSessionFile(sessionId)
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

	rehydrateSession(session: ChatSession) {
		const { session: rehydrated, changed: opsRewritten } =
			this.normalizeSession(session)
		const selectionChanged = this.selection.sanitizeSessionSelection(rehydrated)
		let changed = selectionChanged || opsRewritten

		changed = normalizeRehydratedExecution(rehydrated) || changed

		return {
			session: rehydrated,
			changed,
		}
	}

	normalizeSession(session: ChatSession): {
		session: ChatSession
		changed: boolean
	} {
		let changed = false
		const normalizeMessage = (message: ChatAgentState['timeline'][number]) => ({
			...message,
			metadata: message.metadata
				? {
						...message.metadata,
						llm: message.metadata.llm ? { ...message.metadata.llm } : undefined,
					}
				: { createdAt: session.createdAt },
			parts: [...message.parts],
		})
		const normalizeAgent = (agent: ChatAgentState): ChatAgentState => {
			const normalizeTimestamp = (value: unknown) =>
				typeof value === 'number' && Number.isFinite(value) ? value : undefined
			const subagents = Object.fromEntries(
				Object.entries(agent.subagents ?? {}).map(([id, child]) => [
					id,
					normalizeAgent(child),
				]),
			)
			const normalizeOperations = (operations: ReversibleToolOp[]) => {
				const normalized: ReversibleToolOp[] = []
				for (const operation of operations) {
					const canonical = normalizeReversibleToolOpRecord(operation)
					if (!canonical) {
						changed = true
						continue
					}
					if (canonical.vaultPath !== operation.vaultPath) {
						changed = true
					}
					normalized.push(canonical)
				}
				return normalized
			}
			const storedPendingInputs = Array.isArray(agent.pendingInputs)
				? agent.pendingInputs
				: []
			const pendingInputs = storedPendingInputs.map(normalizeMessage)
			const timeline = Array.isArray(agent.timeline)
				? agent.timeline.map(normalizeMessage)
				: []
			const model =
				agent.model &&
				typeof agent.model.providerId === 'string' &&
				typeof agent.model.modelId === 'string'
					? {
							providerId: agent.model.providerId,
							modelId: agent.model.modelId,
						}
					: undefined
			if (agent.model !== undefined && !model) changed = true
			return {
				id: agent.id,
				type:
					agent.type ||
					(agent.id === MASTER_AGENT_ID ? MASTER_AGENT_ID : 'subagent'),
				model,
				status: agent.id === MASTER_AGENT_ID ? 'idle' : agent.status,
				createdAt: agent.createdAt || session.createdAt,
				startedAt: normalizeTimestamp(agent.startedAt),
				finishedAt: normalizeTimestamp(agent.finishedAt),
				resultPath:
					typeof agent.resultPath === 'string' ? agent.resultPath : undefined,
				executionId: agent.executionId,
				executions: agent.executions,
				timeline,
				pendingInputs,
				operations: Object.fromEntries(
					Object.entries(agent.operations ?? {}).map(
						([messageId, operations]) => [
							messageId,
							normalizeOperations(operations ?? []),
						],
					),
				),
				toolTimings: Object.fromEntries(
					Object.entries(agent.toolTimings ?? {}).flatMap(
						([toolCallId, timing]) => {
							const startedAt = normalizeTimestamp(timing?.startedAt)
							if (startedAt === undefined) return []
							const finishedAt = normalizeTimestamp(timing.finishedAt)
							return [
								[
									toolCallId,
									{
										startedAt,
										...(finishedAt === undefined ? {} : { finishedAt }),
									},
								],
							]
						},
					),
				),
				readVaultPaths: Array.isArray(agent.readVaultPaths)
					? agent.readVaultPaths.filter((path) => typeof path === 'string')
					: undefined,
				subagents,
			}
		}
		const master = normalizeAgent(session.subagents.master)
		return {
			session: {
				schemaVersion: 2,
				id: session.id,
				createdAt: session.createdAt,
				updatedAt: session.updatedAt || session.createdAt,
				model: session.model ? { ...session.model } : undefined,
				systemPrompt: session.systemPrompt,
				disabledMcpServers: Array.isArray(session.disabledMcpServers)
					? session.disabledMcpServers.filter(
							(name): name is string => typeof name === 'string',
						)
					: undefined,
				subagents: { master },
				appId: session.appId,
			},
			changed,
		}
	}

	upsertSessionIndexItem(
		session: ChatSession,
		title?: string,
		prepend = false,
	) {
		if (this.state.deletedSessionIds.has(session.id)) {
			return
		}
		const existingTitle = this.state.sessionIndex.get(session.id)?.title
		const item: ChatSessionIndexItem = {
			id: session.id,
			title: title ?? existingTitle ?? i18n.t('chatbox.newChat'),
			createdAt: session.createdAt,
			updatedAt: session.updatedAt,
			appId: session.appId,
		}
		this.state.sessionIndex = new Map(this.state.sessionIndex).set(
			session.id,
			item,
		)
		if (prepend) {
			this.state.sessionIds = [
				session.id,
				...this.state.sessionIds.filter((id) => id !== session.id),
			]
		} else if (!this.state.sessionIds.includes(session.id)) {
			this.state.sessionIds = [...this.state.sessionIds, session.id]
		}
	}
}

const uuidV7Session =
	/^(?:session-)?([0-9a-f]{8})-([0-9a-f]{4})-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function sessionIdTime(id: string) {
	const match = uuidV7Session.exec(id)
	return match ? Number.parseInt(match[1] + match[2], 16) : 0
}
