import { isAbortError } from '~/utils/abort'
import { Notice } from 'obsidian'
import type {
	ChatSession,
	ChatSessionIndexItem,
	ChatAgentState,
} from '~/ai/chat/types'
import type {
	ChatMetaFile,
	ChatMetaSessionInfo,
	ChatSessionFilePayload,
	ReversibleToolOp,
} from '~/migrations/versioned-types'

import { deriveTitle } from '~/ai/chat/messages/message-utils'
import type { ChatState } from '~/ai/chat/runtime/chat-state'
import type { Selection } from '~/ai/chat/runtime/selection'
import {
	SessionFileCorruptError,
	SessionsFileBackend,
	getChatSessionPath,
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
	private preservedFutureMeta = new Map<
		string,
		ChatMetaSessionInfo | undefined
	>()
	private preservedFutureActiveId?: string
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

	private async readMetaFileSafe(): Promise<ChatMetaFile | null> {
		try {
			return await this.backend.readMetaFile()
		} catch (error) {
			if (error instanceof UnsupportedChatSchemaVersionError) {
				logger.warn(
					`Chat meta file uses unsupported future schemaVersion ${error.schemaVersion}; keeping on-disk file untouched`,
				)
				return null
			}
			throw error
		}
	}

	async loadSessionIndex() {
		const diskIds = new Set(await this.backend.listSessionIds())
		const meta = await this.readMetaFileSafe()
		const cachedIndex = buildSessionIndexFromMeta(meta, diskIds)
		if (cachedIndex) {
			this.preservedFutureMeta.clear()
			this.preservedFutureActiveId = undefined
			this.state.sessionIndex = cachedIndex
			this.state.activeSessionId =
				meta?.activeSessionId && diskIds.has(meta.activeSessionId)
					? meta.activeSessionId
					: cachedIndex[0]?.id
			return
		}
		await this.reconcileSessionIndex({ diskIds, meta })
	}

	async loadInitialSession() {
		await this.loadSessionIndex()
		const activeSessionId = this.state.activeSessionId
		if (!activeSessionId) return undefined

		try {
			return await this.loadSessionById(activeSessionId)
		} catch (error) {
			if (!(error instanceof SessionUnavailableError)) throw error
		}

		await this.reconcileSessionIndex()
		const fallbackSessionId = this.state.activeSessionId
		if (!fallbackSessionId) return undefined
		return this.loadSessionById(fallbackSessionId)
	}

	private async reconcileSessionIndex(known?: {
		diskIds: Set<string>
		meta: ChatMetaFile | null
	}) {
		const diskIds =
			known?.diskIds ?? new Set(await this.backend.listSessionIds())
		const meta = known ? known.meta : await this.readMetaFileSafe()
		const preferredOrders = [meta?.orderedSessionIds ?? []]
		const validItems = new Map<string, ChatSessionIndexItem>()
		const futureMeta = new Map<string, ChatMetaSessionInfo | undefined>()
		for (const id of new Set([...preferredOrders.flat(), ...diskIds])) {
			if (!diskIds.has(id)) continue
			try {
				const payload = await this.backend.readSessionFile(id)
				const stored = decodeChatSessionFromStorage(payload.session)
				const { session } = this.rehydrateSession(stored)
				const cached = meta?.sessions?.[id]
				validItems.set(id, {
					id,
					title: payload.title || cached?.title || i18n.t('chatbox.newChat'),
					createdAt: cached?.createdAt ?? numberOrZero(session.createdAt),
					updatedAt: cached?.updatedAt ?? numberOrZero(session.updatedAt),
					appId: session.appId,
				})
			} catch (error) {
				if (error instanceof UnsupportedChatSchemaVersionError) {
					futureMeta.set(id, meta?.sessions?.[id])
				}
				/* skip unreadable/future session files from active index */
			}
		}

		this.preservedFutureMeta = futureMeta
		this.preservedFutureActiveId =
			meta?.activeSessionId && futureMeta.has(meta.activeSessionId)
				? meta.activeSessionId
				: undefined
		this.state.sessionIndex = [...validItems.values()]
		const preferredActive = [meta?.activeSessionId]
		this.state.activeSessionId =
			preferredActive.find((id): id is string => !!id && validItems.has(id)) ??
			this.state.sessionIndex[0]?.id
		await this.persistMetaAndIndex()
	}

	async loadSessionById(sessionId: string) {
		try {
			return await this.loadSessionByIdUnchecked(sessionId)
		} catch (error) {
			if (!(error instanceof SessionUnavailableError)) throw error
			if (!(error.cause instanceof UnsupportedChatSchemaVersionError)) {
				try {
					await this.reconcileSessionIndex()
				} catch (reconcileError) {
					logger.warn(
						`Failed to reconcile unavailable chat session ${sessionId}`,
						reconcileError,
					)
				}
			}
			throw error
		}
	}

	private async loadSessionByIdUnchecked(sessionId: string) {
		const cached = this.state.loadedSessions.get(sessionId)
		if (cached) {
			return cached
		}

		let payload: ChatSessionFilePayload | undefined
		try {
			payload = await this.backend.readSessionFile(sessionId)
		} catch (error) {
			if (error instanceof UnsupportedChatSchemaVersionError) {
				new Notice(
					i18n.t('chatbox.errors.unsupportedSessionSchemaVersion', {
						path: getChatSessionPath(sessionId),
					}),
					10000,
				)
				throw new SessionUnavailableError(sessionId, {
					cause: error,
				})
			}
			if (error instanceof SessionFileCorruptError) {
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
				new Notice(
					i18n.t('chatbox.errors.corruptSessionFile', {
						path: getChatSessionPath(sessionId),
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
			new Notice(
				i18n.t(
					error instanceof UnsupportedChatSchemaVersionError
						? 'chatbox.errors.unsupportedSessionSchemaVersion'
						: 'chatbox.errors.corruptSessionFile',
					{
						path: getChatSessionPath(sessionId),
					},
				),
				10000,
			)
			throw new SessionUnavailableError(sessionId, { cause: error })
		}
		const { session, changed } = rehydrated
		this.resetSessionExecution(sessionId, session)
		this.state.loadedSessions.set(sessionId, session)

		const existing = this.state.sessionIndex.find(
			(item) => item.id === sessionId,
		)
		const freshTitle =
			embeddedTitle && embeddedTitle !== i18n.t('chatbox.newChat')
				? embeddedTitle
				: existing?.title && existing.title !== i18n.t('chatbox.newChat')
					? existing.title
					: deriveTitle(session)
		this.upsertSessionIndexItem(session, freshTitle)

		if (changed || !payload || !embeddedTitle) {
			await this.persistSession(session)
			await this.persistMetaAndIndex()
		}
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

	async persistMetaAndIndex() {
		const sessions: ChatMetaFile['sessions'] = {}
		const orderedIds = new Set<string>()
		for (const item of this.state.sessionIndex) {
			orderedIds.add(item.id)
			sessions[item.id] = {
				title: item.title,
				createdAt: item.createdAt,
				updatedAt: item.updatedAt,
				appId: item.appId,
			}
		}
		let activeSessionId = this.state.activeSessionId
		for (const [id, info] of this.preservedFutureMeta) {
			if (this.state.deletedSessionIds.has(id) || orderedIds.has(id)) continue
			orderedIds.add(id)
			if (info) sessions[id] = info
			if (id === this.preservedFutureActiveId) activeSessionId ??= id
		}
		const meta: ChatMetaFile = {
			activeSessionId,
			orderedSessionIds: [...orderedIds],
			sessions,
		}
		try {
			await this.backend.writeMetaFile(meta)
		} catch (error) {
			if (error instanceof UnsupportedChatSchemaVersionError) {
				logger.warn(
					`Skipped overwriting chat meta file with unsupported future schemaVersion ${error.schemaVersion}`,
				)
				return
			}
			throw error
		}
	}

	async deleteSession(sessionId: string) {
		this.state.deletedSessionIds.add(sessionId)
		await this.persistQueues.get(sessionId)?.catch(() => undefined)
		await this.backend.deleteSessionFile(sessionId)
	}

	private getIndexedTitle(session: ChatSession): string | undefined {
		const title = this.state.sessionIndex.find(
			(item) => item.id === session.id,
		)?.title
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
		const existingTitle =
			this.state.sessionIndex.find((e) => e.id === session.id)?.title ??
			i18n.t('chatbox.newChat')
		const item: ChatSessionIndexItem = {
			id: session.id,
			title: title ?? existingTitle,
			createdAt: session.createdAt,
			updatedAt: session.updatedAt,
			appId: session.appId,
		}
		const existingIndex = this.state.sessionIndex.findIndex(
			(entry) => entry.id === session.id,
		)
		if (existingIndex === -1) {
			this.state.sessionIndex = prepend
				? [item, ...this.state.sessionIndex]
				: [...this.state.sessionIndex, item]
			return
		}

		const nextIndex = this.state.sessionIndex.slice()
		nextIndex[existingIndex] = item
		if (prepend && existingIndex > 0) {
			nextIndex.splice(existingIndex, 1)
			nextIndex.unshift(item)
		}
		this.state.sessionIndex = nextIndex
	}
}

function numberOrZero(value: unknown): number {
	return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function buildSessionIndexFromMeta(
	meta: ChatMetaFile | null,
	diskIds: Set<string>,
): ChatSessionIndexItem[] | null {
	if (!meta || meta.orderedSessionIds.length !== diskIds.size) return null

	const indexedIds = new Set<string>()
	const items: ChatSessionIndexItem[] = []
	for (const id of meta.orderedSessionIds) {
		const info = meta.sessions[id]
		if (
			!diskIds.has(id) ||
			indexedIds.has(id) ||
			!info ||
			typeof info.title !== 'string' ||
			!Number.isFinite(info.createdAt) ||
			!Number.isFinite(info.updatedAt)
		) {
			return null
		}
		indexedIds.add(id)
		items.push({ id, ...info })
	}

	return Object.keys(meta.sessions).length === diskIds.size ? items : null
}
