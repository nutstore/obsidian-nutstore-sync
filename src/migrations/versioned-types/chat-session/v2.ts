import * as z from 'zod/mini'
import type { JsonValue } from '../json'
interface UserContextItemBase {
	hash: string
}

export interface VaultPathContextItem extends UserContextItemBase {
	type: 'vault-path'
	kind: 'file' | 'folder'
	path: string
}

export interface SelectedTextContextItem extends UserContextItemBase {
	type: 'selection'
	filePath: string
	range: {
		from: { line: number; ch: number }
		to: { line: number; ch: number }
	}
	selectedText: string
}

export interface ImageContextItem extends UserContextItemBase {
	type: 'image'
	blob: Blob
	mimeType: string
	name?: string
	size: number
}

export interface FileContextItem extends UserContextItemBase {
	type: 'file'
	blob: Blob
	mimeType: string
	filename: string
	size: number
}

export interface PendingContextItem {
	type: 'pending-context'
	placeholderType: string
	id: string
	placeholder?: string
}

export type UserContextItem =
	| VaultPathContextItem
	| SelectedTextContextItem
	| ImageContextItem
	| FileContextItem
	| PendingContextItem

export interface ContextCheckpointData {
	mode: 'summary' | 'reset'
	summary?: string
	/**
	 * Last message represented by this summary. Newer messages remain in the
	 * model context even when the summary was generated in the background.
	 */
	summarizedThroughMessageId?: string
	/**
	 * Message ids retained outside the summary when the checkpoint was made.
	 * Also defines the retained context when a migrated checkpoint has no
	 * snapshot boundary, or that boundary is absent from the timeline.
	 */
	retainedMessageIds?: string[]
}

export type SystemNotificationData =
	| {
			kind: 'task-result-ready'
			taskId: string
			resultPath: string
			runId?: string
			sender?: string
			recipient?: string
			createdAt?: number
	  }
	| {
			kind: 'agent-message' | 'followup-task'
			sender: string
			recipient: string
			message: string
			createdAt: number
	  }

export interface WorkspaceContextDelta {
	hash: string
	key: string
	content: JsonValue
}

const chatTodoStatusSchema = z.enum([
	'pending',
	'in_progress',
	'completed',
	'cancelled',
])

const chatTodoPrioritySchema = z.enum(['high', 'medium', 'low'])

export const chatTodoItemSchema = z.object({
	content: z.string().check(z.trim(), z.minLength(1)),
	status: chatTodoStatusSchema,
	priority: z._default(chatTodoPrioritySchema, 'medium'),
})

export type ChatTodoStatus = z.infer<typeof chatTodoStatusSchema>
export type ChatTodoItem = z.infer<typeof chatTodoItemSchema>

const blobRecord = z.object({
	__nutstore_chat_blob_v2: z.literal(true),
	type: z.string(),
	data: z.string(),
})
export type PersistedBlobRecord = z.infer<typeof blobRecord>

export interface PersistedUrlRecord {
	__nutstore_chat_url_v1: true
	href: string
}

export interface PersistedBinaryRecord {
	__nutstore_chat_binary_v2: true
	kind: string
	data: string
}

// The operation shape is shared. A snapshot carries a Blob in memory and
// a JSON marker on disk.
const compressed = z.object({
	compress: z.literal('deflate'),
	blob: blobRecord,
})
const file = z.object({
	kind: z.literal('file'),
	contentCompressed: z.optional(compressed),
	contentBase64: z.optional(z.string()),
})
const directory = z.object({ kind: z.literal('dir') })
const entry = z.discriminatedUnion('kind', [file, directory])
const operationFields = {
	vaultPath: z.string(),
	toolCallId: z.optional(z.string()),
}
const operation = z.discriminatedUnion('operation', [
	z.object({
		...operationFields,
		operation: z.literal('create'),
		before: z.object({ kind: z.enum(['file', 'dir']) }),
		after: z.optional(entry),
	}),
	z.object({
		...operationFields,
		operation: z.literal('update'),
		before: file,
		after: z.optional(file),
	}),
	z.object({
		...operationFields,
		operation: z.literal('delete'),
		before: entry,
	}),
])
type Decoded<T> = T extends PersistedBlobRecord
	? Blob
	: T extends object
		? { [K in keyof T]: Decoded<T[K]> }
		: T
export type ReversibleCompressedContent = Decoded<z.infer<typeof compressed>>
export type ReversibleFileSnapshot = Decoded<z.infer<typeof file>>
export type ReversibleToolOp = Decoded<z.infer<typeof operation>>

// Message parts carry provider-specific data. Check their envelope and
// preserve the original payload, including opaque tool inputs and outputs.
const messageSchema = z.looseObject({
	id: z.string(),
	role: z.enum(['system', 'user', 'assistant']),
	parts: z.array(z.looseObject({ type: z.string() })),
	metadata: z.optional(z.looseObject({ createdAt: z.number() })),
})
const model = z.object({ providerId: z.string(), modelId: z.string() })
const agentSchema = z.object({
	id: z.string(),
	type: z.string(),
	model: z.optional(model),
	status: z.enum([
		'idle',
		'queued',
		'running',
		'waiting',
		'completed',
		'failed',
		'cancelled',
	]),
	createdAt: z.number(),
	startedAt: z.optional(z.number()),
	finishedAt: z.optional(z.number()),
	resultPath: z.optional(z.string()),
	executionId: z.optional(z.string()),
	executions: z.optional(
		z.array(
			z.object({
				id: z.string(),
				initiator: z.string(),
				createdAt: z.number(),
				finishedAt: z.optional(z.number()),
				status: z.optional(z.enum(['completed', 'failed', 'cancelled'])),
				resultPath: z.optional(z.string()),
			}),
		),
	),
	timeline: z.array(messageSchema),
	pendingInputs: z.array(messageSchema),
	operations: z.record(z.string(), z.array(operation)),
	toolTimings: z.record(
		z.string(),
		z.object({ startedAt: z.number(), finishedAt: z.optional(z.number()) }),
	),
	readVaultPaths: z.optional(z.array(z.string())),
	get subagents() {
		return z.record(z.string(), agentSchema)
	},
})
export const CHAT_SESSION_VERSION = 2
// Older snapshots can lack these three times. Child tasks and executions
// still require a creation time for scheduling and duration calculations.
const sessionTime = z.optional(z.nullable(z.number()))
const masterSchema = z.extend(agentSchema, { createdAt: sessionTime })
const sessionFields = {
	schemaVersion: z.literal(CHAT_SESSION_VERSION),
	id: z.string(),
	createdAt: sessionTime,
	updatedAt: sessionTime,
	appId: z.optional(z.string()),
}
// Scanning the history should not validate or copy every message part.
export const sessionMetadataSchema = z.object({
	...sessionFields,
	subagents: z.object({
		master: z.object({
			createdAt: sessionTime,
			timeline: z.array(z.unknown()),
		}),
	}),
})
export const persistedSessionSchema = z.object({
	...sessionFields,
	model: z.optional(model),
	systemPrompt: z.optional(z.string()),
	disabledMcpServers: z.optional(z.array(z.string())),
	subagents: z.object({ master: masterSchema }),
})
export type PersistedChatSession = z.infer<typeof persistedSessionSchema>
export type PersistedAgent = z.infer<typeof masterSchema>
export type SessionMetadata = z.infer<typeof sessionMetadataSchema>
export interface ChatSessionFilePayload {
	session: PersistedChatSession
	title?: string
}
export type ChatAgentStatus = PersistedAgent['status']
export type ToolTiming = PersistedAgent['toolTimings'][string]
export type AgentExecution = NonNullable<PersistedAgent['executions']>[number]

// Use guards so validation never rewrites opaque parts or prototype-named keys.
export function isPersistedChatSession(
	value: unknown,
): value is PersistedChatSession {
	return persistedSessionSchema.safeParse(value).success
}
export function isSessionFilePayload(
	value: unknown,
): value is ChatSessionFilePayload {
	return (
		!!value &&
		typeof value === 'object' &&
		'session' in value &&
		isPersistedChatSession(value.session) &&
		(!('title' in value) ||
			value.title === undefined ||
			typeof value.title === 'string')
	)
}
