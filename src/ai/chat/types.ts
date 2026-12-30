import type {
	DynamicToolUIPart,
	FilePart,
	FinishReason,
	LanguageModelUsage,
	UIMessage,
	UIMessagePart,
	UITools,
} from 'ai'

import type {
	UserContextItem,
	WorkspaceContextDelta,
	ContextCheckpointData,
	SystemNotificationData,
	ChatTodoItem,
	ToolTiming,
	ReversibleToolOp,
	PersistedAgent,
	PersistedChatSession,
	SelectedTextContextItem,
} from '~/migrations/versioned-types'
type ChatDataParts = {
	'workspace-context': { deltas: WorkspaceContextDelta[] }
	'user-context': { items: UserContextItem[] }
	'context-checkpoint': ContextCheckpointData
	'system-notification': SystemNotificationData
	'model-file': { file: FilePart }
	todos: { items: ChatTodoItem[] }
}

interface ChatMessageMetadata {
	createdAt: number
	llm?: ChatMessageMeta
	status?: 'error'
}

export type AppUIMessage = UIMessage<
	ChatMessageMetadata,
	ChatDataParts,
	UITools
>

export type AppUIMessagePart = UIMessagePart<ChatDataParts, UITools>

export interface ChatDisplayContentBlock {
	kind: 'content'
	parts: Array<Extract<AppUIMessagePart, { type: 'text' }> | FilePart>
}

export interface ChatDisplayReasoningBlock {
	kind: 'reasoning'
	part: Extract<AppUIMessagePart, { type: 'reasoning' }>
}

export interface ChatDisplayToolCallBlock {
	kind: 'tool-call'
	toolCall: DynamicToolUIPart
	timing?: ToolTiming
	todos?: ChatTodoItem[]
	fileChanges?: ReversibleToolOp[]
}

export interface ChatDisplaySystemNotificationBlock {
	kind: 'system-notification'
	notification: SystemNotificationData
}

export type ChatDisplayBlock =
	| ChatDisplayContentBlock
	| ChatDisplayReasoningBlock
	| ChatDisplayToolCallBlock
	| ChatDisplaySystemNotificationBlock

export type ChatRunState =
	| 'idle'
	| 'thinking'
	| 'compressing'
	| 'waiting_for_tools'
	| 'waiting_for_agents'

export interface ChatMessageMeta {
	providerId?: string
	providerName?: string
	modelId?: string
	modelName?: string
	usage?: LanguageModelUsage
	finishReason?: FinishReason
	responseId?: string
}

export interface ChatSubmission {
	text: string
	userContext: UserContextItem[]
}

export interface ChatAgentState extends Omit<
	PersistedAgent,
	'timeline' | 'pendingInputs' | 'operations' | 'subagents'
> {
	timeline: AppUIMessage[]
	pendingInputs: AppUIMessage[]
	operations: Record<string, ReversibleToolOp[]>
	subagents: Record<string, ChatSubagentState>
}
export interface ChatSubagentState extends ChatAgentState {
	createdAt: number
}
export type ChatSession = Omit<PersistedChatSession, 'subagents'> & {
	subagents: { master: ChatAgentState }
}
export type ChatSessionIndexItem = Pick<
	ChatSession,
	'id' | 'createdAt' | 'appId'
> & {
	title: string
	updatedAt: number | null
}
export type NewSelectedTextContextItem = Omit<SelectedTextContextItem, 'hash'>
export interface AppToolMetadata {
	reversibleOps?: ReversibleToolOp[]
	todos?: ChatTodoItem[]
	sessionTitle?: string
}
