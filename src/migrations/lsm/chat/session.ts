import type {
	DynamicToolUIPart,
	FilePart,
	ModelMessage,
	UserModelMessage,
} from 'ai'
import type {
	ChatAgentState,
	AppUIMessage,
	ChatSession,
	ChatMessageMeta,
} from '~/ai/chat/types'
import type {
	ReversibleToolOp,
	UserContextItem,
	ChatTodoItem,
	WorkspaceContextDelta,
} from '~/migrations/versioned-types'
import {
	fragmentSessionSchema,
	type StoredFragmentSession,
	type ChatMessageRecord as StoredRecord,
	type ChatFragment as StoredFragment,
} from '../../versioned-types/chat-session/fragments'
import {
	createEmptyMasterAgent,
	getMessageText,
	modelMessageToUIMessage,
	selectContextTimeline,
} from '~/ai/chat/messages/ui-message'
import { toImageFilePart } from '~/ai/chat/messages/message-utils'
import { posix as pathPosix } from 'path-browserify'
import { BASH_TMP_MOUNT_POINT } from '~/ai/tools/bash/mount-points'
import { normalizeReversibleToolOpRecord } from '~/ai/chat/messages/reversible-op-utils'
import { normalizeVaultPath } from '~/utils/normalize-vault-path'
import createId from '~/utils/create-id'

import {
	getUnsupportedChatSessionSchemaVersion,
	UnsupportedChatSchemaVersionError,
} from '~/ai/chat/session/session-schema'

type ChatMessageRecord = Pick<StoredRecord, 'id' | 'createdAt' | 'isError'> & {
	message: ModelMessage
	meta?: ChatMessageMeta
	userContext?: UserContextItem[]
	todos?: ChatTodoItem[]
	workspaceContextDelta?: WorkspaceContextDelta[]
	reversibleOps?: ReversibleToolOp[]
}
type ChatFragment = Omit<StoredFragment, 'messages'> & {
	messages: ChatMessageRecord[]
}
export type FragmentSession = Omit<StoredFragmentSession, 'fragments'> & {
	fragments: ChatFragment[]
}

function lastFragmentMessageTime(fragments: ChatFragment[]) {
	for (let i = fragments.length - 1; i >= 0; i--) {
		const { messages } = fragments[i]
		if (messages.length) return messages[messages.length - 1].createdAt
	}
}

export function normalizeFragmentSession(
	session: FragmentSession,
): FragmentSession {
	const fragments =
		Array.isArray(session.fragments) && session.fragments.length > 0
			? session.fragments.map(normalizeFragment)
			: [
					{
						id: createId('fragment'),
						createdAt: Date.now(),
						updatedAt: Date.now(),
						messages: [],
					},
				]
	return {
		id: session.id,
		createdAt: session.createdAt,
		updatedAt:
			session.updatedAt ||
			lastFragmentMessageTime(fragments) ||
			session.createdAt,
		model: session.model ? { ...session.model } : undefined,
		systemPrompt: session.systemPrompt,
		disabledMcpServers: session.disabledMcpServers,
		fragments,
		activeFragmentId: session.activeFragmentId,
	}
}

function normalizeFragment(fragment: ChatFragment): ChatFragment {
	const { id, createdAt, updatedAt, summary, readVaultPaths, messages } =
		fragment
	return {
		id,
		createdAt,
		updatedAt: updatedAt || createdAt,
		summary,
		readVaultPaths: Array.isArray(readVaultPaths)
			? readVaultPaths.filter(
					(path) => typeof path === 'string' && path.length > 0,
				)
			: undefined,
		messages: Array.isArray(messages)
			? messages.map(normalizeFragmentRecord)
			: [],
	}
}

function normalizeFragmentRecord(record: ChatMessageRecord): ChatMessageRecord {
	const { meta, reversibleOps } = record
	return {
		...record,
		reversibleOps: Array.isArray(reversibleOps)
			? reversibleOps
					.map(normalizeMigratedOperation)
					.filter((op) => op !== null)
			: undefined,
		message: migrateStoredMessage(record.message),
		meta: meta
			? { ...meta, usage: meta.usage ? { ...meta.usage } : undefined }
			: undefined,
	}
}

const SOURCE_VAULT_MOUNT_POINT = '/vault'
const SOURCE_BASH_TMP_MOUNT_POINT = '/tmp'

function normalizeMountedVaultPath(path: string) {
	const trimmed = path.trim()
	if (!trimmed) return ''
	if (
		trimmed === SOURCE_VAULT_MOUNT_POINT ||
		trimmed.startsWith(`${SOURCE_VAULT_MOUNT_POINT}/`)
	) {
		const relative = normalizeVaultPath(
			trimmed.slice(SOURCE_VAULT_MOUNT_POINT.length + 1),
		)
		return relative === '.' ? '' : relative
	}
	const normalized = pathPosix.normalize(trimmed)
	if (
		normalized === SOURCE_BASH_TMP_MOUNT_POINT ||
		normalized.startsWith(`${SOURCE_BASH_TMP_MOUNT_POINT}/`)
	) {
		return `${BASH_TMP_MOUNT_POINT}${normalized.slice(SOURCE_BASH_TMP_MOUNT_POINT.length)}`
	}
	if (trimmed.startsWith('/')) {
		return `/${normalizeVaultPath(trimmed).replace(/^\/+/, '')}`
	}
	return normalizeVaultPath(trimmed.replace(/^\/+/, '')).replace(/^\.$/, '')
}

function normalizeMigratedOperation(
	op: ReversibleToolOp,
): ReversibleToolOp | null {
	if (!op || typeof op.vaultPath !== 'string') return null
	const kind = op.before?.kind
	switch (op.operation) {
		case 'create':
		case 'delete':
			if (kind !== 'file' && kind !== 'dir') return null
			break
		case 'update':
			if (kind !== 'file') return null
			break
		default:
			return null
	}
	const path = normalizeMountedVaultPath(op.vaultPath)
	if (!path) return null
	return normalizeReversibleToolOpRecord({ ...op, vaultPath: path })
}

function normalizeAgentOperations<T extends ChatAgentState>(
	agent: T,
): {
	agent: T
	changed: boolean
} {
	let changed = false
	const normalizeOperations = (operations: ReversibleToolOp[]) => {
		const normalized: ReversibleToolOp[] = []
		for (const operation of operations ?? []) {
			const canonical = normalizeMigratedOperation(operation)
			if (!canonical) {
				changed = true
				continue
			}
			if (canonical.vaultPath !== operation.vaultPath) changed = true
			normalized.push(canonical)
		}
		return normalized
	}
	const operations = Object.fromEntries(
		Object.entries(agent.operations ?? {}).map(([messageId, entries]) => [
			messageId,
			normalizeOperations(entries ?? []),
		]),
	)
	const subagents = Object.fromEntries(
		Object.entries(agent.subagents ?? {}).map(([id, child]) => {
			const normalized = normalizeAgentOperations(child)
			changed = normalized.changed || changed
			return [id, normalized.agent]
		}),
	)
	return {
		agent: changed ? { ...agent, operations, subagents } : agent,
		changed,
	}
}

function isV2Session(value: unknown): value is ChatSession {
	return (
		!!value &&
		typeof value === 'object' &&
		(value as { schemaVersion?: unknown }).schemaVersion === 2 &&
		!!(value as { subagents?: { master?: unknown } }).subagents?.master
	)
}

function appendFragmentRecord(
	agent: ChatAgentState,
	record: ChatMessageRecord,
) {
	if (record.message.role === 'tool') {
		mergeFragmentToolRecord(agent.timeline, record, agent.operations)
		return
	}
	const message = modelMessageToUIMessage(record.message, {
		id: record.id,
		createdAt: record.createdAt,
		meta: record.meta,
		isError: record.isError,
		workspaceContextDelta: record.workspaceContextDelta,
		userContext: record.userContext,
		todos: record.todos,
	})
	agent.timeline.push(message)
	if (record.reversibleOps?.length) {
		agent.operations[message.id] = record.reversibleOps
	}
}

function appendFragment(
	agent: ChatAgentState,
	fragment: ChatFragment,
	fragmentIndex: number,
) {
	let records = Array.isArray(fragment.messages) ? fragment.messages : []
	if (fragmentIndex > 0) {
		const mode = fragment.summary ? 'summary' : 'reset'
		agent.timeline.push({
			id: `checkpoint-${fragment.id}`,
			role: 'user',
			metadata: {
				createdAt: fragment.createdAt,
			},
			parts: [
				{
					type: 'data-context-checkpoint',
					data: {
						mode,
						...(fragment.summary ? { summary: fragment.summary } : {}),
					},
				},
			],
		})

		// Fragment compression stored the same summary both on the fragment and as its
		// first synthetic user message. The checkpoint replaces that duplicate.
		if (fragment.summary && records[0]?.message.role === 'user') {
			const first = modelMessageToUIMessage(records[0].message, {
				id: records[0].id,
				createdAt: records[0].createdAt,
			})
			if (getMessageText(first).trim() === fragment.summary.trim()) {
				records = records.slice(1)
			}
		}
	}

	for (const record of records) appendFragmentRecord(agent, record)
	if (fragment.readVaultPaths?.length) {
		agent.readVaultPaths = Array.from(
			new Set([...(agent.readVaultPaths ?? []), ...fragment.readVaultPaths]),
		)
	}
}

function migrateFragmentSession(session: FragmentSession): ChatSession {
	const master = createEmptyMasterAgent(session.createdAt)
	for (const [index, fragment] of (session.fragments ?? []).entries()) {
		appendFragment(master, fragment, index)
	}
	// Fragment tasks are intentionally not migrated. Their persisted records cannot
	// resume in the agent runtime and retaining them would only preserve inert
	// implementation history in every subsequently saved V2 session.
	return {
		schemaVersion: 2,
		id: session.id,
		createdAt: session.createdAt,
		updatedAt: session.updatedAt || session.createdAt,
		model: session.model ? { ...session.model } : undefined,
		systemPrompt: session.systemPrompt,
		disabledMcpServers: session.disabledMcpServers,
		subagents: { master },
	}
}

/**
 * Early V2 checkpoints counted user turns. Resolve that relative count once,
 * while loading the complete history, into the same message identities used by
 * snapshot checkpoints. Process oldest first so nested checkpoints see the
 * context established by their already migrated predecessors.
 */
function migrateAgentCheckpoints<T extends ChatAgentState>(
	agent: T,
): {
	agent: T
	changed: boolean
} {
	let changed = false
	const timeline: AppUIMessage[] = []
	for (const message of agent.timeline ?? []) {
		const parts = message.parts.map((part) => {
			if (part.type !== 'data-context-checkpoint') return part
			if (!part.data || typeof part.data !== 'object') {
				throw new Error('Invalid checkpoint data')
			}
			if (!('preservedTurnCount' in part.data)) return part
			const { preservedTurnCount, ...data } = part.data
			changed = true
			// Reset and snapshot checkpoints already have unambiguous semantics.
			if (
				data.mode === 'reset' ||
				data.summarizedThroughMessageId ||
				data.retainedMessageIds ||
				preservedTurnCount === undefined
			) {
				return { ...part, data }
			}
			if (
				typeof preservedTurnCount !== 'number' ||
				!Number.isSafeInteger(preservedTurnCount) ||
				preservedTurnCount < 0
			) {
				throw new Error('Invalid fragment checkpoint turn count')
			}
			const priorContext = selectContextTimeline(timeline)
			// Preserve the historical reader's zero-count behavior as well: it
			// walked all available turns rather than stopping before the scan.
			let remaining = preservedTurnCount
			let start = priorContext.length
			for (let index = priorContext.length - 1; index >= 0; index--) {
				const previous = priorContext[index]
				if (
					previous.role !== 'user' ||
					previous.parts.some(
						(value) => value.type === 'data-context-checkpoint',
					)
				)
					continue
				start = index
				remaining--
				if (remaining === 0) break
			}
			return {
				...part,
				data: {
					...data,
					retainedMessageIds: priorContext
						.slice(start)
						.map((value) => value.id),
				},
			}
		})
		timeline.push(
			parts.some((part, index) => part !== message.parts[index])
				? { ...message, parts }
				: message,
		)
	}
	const subagents: ChatAgentState['subagents'] = {}
	for (const id of Object.keys(agent.subagents ?? {})) {
		const migrated = migrateAgentCheckpoints(agent.subagents[id])
		changed = migrated.changed || changed
		subagents[id] = migrated.agent
	}
	return { agent: changed ? { ...agent, timeline, subagents } : agent, changed }
}

export function migrateChatSession(value: unknown): {
	session: ChatSession
	changed: boolean
} {
	// This is a direct 1.6.2-to-current conversion. Checkpoint cleanup is part
	// of the current V2 session shape, not a separately persisted schema.
	const futureVersion = getUnsupportedChatSessionSchemaVersion(value)
	if (futureVersion !== undefined) {
		throw new UnsupportedChatSchemaVersionError(futureVersion, 'session')
	}
	const current = isV2Session(value)
	if (
		!current &&
		(!value ||
			typeof value !== 'object' ||
			('schemaVersion' in value && value.schemaVersion !== undefined))
	) {
		throw new Error('Malformed versioned chat session')
	}
	if (!current) {
		const normalized = normalizeFragmentSession(value as FragmentSession)
		if (!fragmentSessionSchema.safeParse(normalized).success)
			throw new Error('Malformed fragment session')
		return {
			session: migrateFragmentSession(normalized),
			changed: true,
		}
	}

	// Both checkpoint encodings belong to the public session schema v2.
	const checkpoints = migrateAgentCheckpoints(value.subagents.master)
	const operations = normalizeAgentOperations(checkpoints.agent)
	const changed = checkpoints.changed || operations.changed
	return {
		session: changed
			? {
					...value,
					subagents: { ...value.subagents, master: operations.agent },
				}
			: value,
		changed,
	}
}

function migrateStoredMessage(message: ModelMessage): ModelMessage {
	const current = needsV0Migration(message)
		? migrateMessageFromV0(message)
		: message
	return migrateDeprecatedImageParts(current)
}

function migrateMessageFromV0(msg: unknown): ModelMessage {
	if (!msg || typeof msg !== 'object') {
		return msg as ModelMessage
	}
	const m = msg as Record<string, unknown>
	const role = m.role as string

	if (role === 'assistant') {
		const oldContent = Array.isArray(m.content) ? m.content : []
		const oldToolCalls = Array.isArray(m.tool_calls) ? m.tool_calls : []
		const contentParts: unknown[] = oldContent.map((part: unknown) => {
			const p = part as Record<string, unknown>
			if (p.type === 'image_url' && p.image_url) {
				const iu = p.image_url as Record<string, unknown>
				return toImageFilePart(iu.url as FilePart['data'])
			}
			if (p.type === 'unknown') {
				return { type: 'text', text: JSON.stringify(p.value) }
			}
			return { type: 'text', text: p.text ?? '' }
		})
		const toolCallParts = oldToolCalls.map((tc: unknown) => {
			const t = tc as Record<string, unknown>
			const fn = (t.function ?? {}) as Record<string, unknown>
			let input: unknown = {}
			try {
				input = JSON.parse((fn.arguments as string) || '{}')
			} catch (_e) {
				// keep default empty object
			}
			return {
				type: 'tool-call',
				toolCallId: t.id,
				toolName: fn.name,
				input,
			}
		})
		return {
			role: 'assistant',
			content: [...contentParts, ...toolCallParts],
		} as ModelMessage
	}

	if (role === 'tool') {
		const oldContent = Array.isArray(m.content) ? m.content : []
		const textValue = oldContent
			.filter((p: unknown) => (p as Record<string, unknown>).type === 'text')
			.map((p: unknown) => (p as Record<string, string>).text)
			.join('\n')
		return {
			role: 'tool',
			content: [
				{
					type: 'tool-result',
					toolCallId: m.tool_call_id as string,
					toolName: m.name as string,
					output: { type: 'text', value: textValue },
				},
			],
		}
	}

	if (role === 'user') {
		const oldContent = Array.isArray(m.content) ? m.content : []
		const parts = oldContent.map((part: unknown) => {
			const p = part as Record<string, unknown>
			if (p.type === 'image_url' && p.image_url) {
				const iu = p.image_url as Record<string, unknown>
				return toImageFilePart(iu.url as FilePart['data'])
			}
			if (p.type === 'unknown') {
				return { type: 'text', text: JSON.stringify(p.value) }
			}
			return { type: 'text', text: p.text ?? '' }
		})
		return { role: 'user', content: parts } as ModelMessage
	}

	return msg as ModelMessage
}

function needsV0Migration(msg: unknown): boolean {
	if (!msg || typeof msg !== 'object') return false
	const m = msg as Record<string, unknown>
	return (
		(m.role === 'assistant' && 'tool_calls' in m) ||
		(m.role === 'tool' && 'tool_call_id' in m)
	)
}

function migrateImagePartsToFiles(
	content: UserModelMessage['content'],
): UserModelMessage['content'] {
	if (typeof content === 'string') return content
	let changed = false
	const next = content.map((part) => {
		if (part.type === 'image') {
			changed = true
			return toImageFilePart(part.image, {
				mediaType: part.mediaType ?? '',
				providerOptions: part.providerOptions,
			})
		}
		return part
	})
	return changed ? next : content
}

function migrateDeprecatedImageParts(msg: ModelMessage): ModelMessage {
	if (msg.role !== 'user') return msg
	const migrated = migrateImagePartsToFiles(msg.content)
	if (migrated === msg.content) return msg
	return { ...msg, content: migrated }
}

function toolOutputValue(output: unknown): unknown {
	if (!output || typeof output !== 'object') return output
	const value = output as Record<string, unknown>
	if (
		(value.type === 'text' || value.type === 'error-text') &&
		typeof value.value === 'string'
	) {
		return value.value
	}
	if (value.type === 'json' || value.type === 'error-json') return value.value
	return output
}

function fragmentToolPart(
	result: Record<string, unknown>,
	toolCallId: string,
	previous: DynamicToolUIPart | undefined,
	isError: boolean,
): DynamicToolUIPart {
	const output = toolOutputValue(result.output)
	const common = {
		type: 'dynamic-tool' as const,
		toolName:
			typeof result.toolName === 'string'
				? result.toolName
				: (previous?.toolName ?? 'unknown-tool'),
		toolCallId,
		input: previous && 'input' in previous ? previous.input : undefined,
	}
	return isError
		? {
				...common,
				state: 'output-error',
				errorText:
					typeof output === 'string'
						? output
						: (JSON.stringify(output) ?? String(output)),
			}
		: { ...common, state: 'output-available', output }
}

function mergeFragmentToolRecord(
	timeline: AppUIMessage[],
	record: ChatMessageRecord,
	operations: Record<string, ReversibleToolOp[]>,
) {
	const rawParts = Array.isArray(record.message.content)
		? record.message.content
		: []
	const targets: AppUIMessage[] = []
	const orphanParts: DynamicToolUIPart[] = []
	for (const rawPart of rawParts) {
		if (!rawPart || typeof rawPart !== 'object') continue
		const result = rawPart as Record<string, unknown>
		if (
			result.type !== 'tool-result' ||
			typeof result.toolCallId !== 'string'
		) {
			continue
		}
		let target: AppUIMessage | undefined
		for (let index = timeline.length - 1; index >= 0; index -= 1) {
			const message = timeline[index]
			const partIndex = message.parts.findIndex(
				(part) =>
					part.type === 'dynamic-tool' && part.toolCallId === result.toolCallId,
			)
			if (partIndex < 0) continue
			const previous = message.parts[partIndex]
			if (previous.type !== 'dynamic-tool') continue
			message.parts[partIndex] = fragmentToolPart(
				result,
				result.toolCallId,
				previous,
				Boolean(record.isError),
			)
			target = message
			break
		}
		if (target) {
			if (!targets.includes(target)) targets.push(target)
		} else {
			orphanParts.push(
				fragmentToolPart(
					result,
					result.toolCallId,
					undefined,
					Boolean(record.isError),
				),
			)
		}
	}

	if (orphanParts.length) {
		const orphanMessage: AppUIMessage = {
			id: record.id,
			role: 'assistant',
			metadata: {
				createdAt: record.createdAt,
				...(record.isError ? { status: 'error' as const } : {}),
			},
			parts: orphanParts,
		}
		timeline.push(orphanMessage)
		targets.push(orphanMessage)
	}

	const metadataTarget = targets[targets.length - 1]
	if (metadataTarget) {
		if (record.todos?.length) {
			metadataTarget.parts.push({
				type: 'data-todos',
				data: { items: record.todos.map((todo) => ({ ...todo })) },
			})
		}
		if (record.reversibleOps?.length) {
			operations[metadataTarget.id] = [
				...(operations[metadataTarget.id] ?? []),
				...record.reversibleOps,
			]
		}
	}
}
