import type { ChatSessionIndexItem } from '~/ai/chat/types'
import type {
	ChatDisplayBlock,
	AppUIMessage,
	ChatRunState,
	ChatSubmission,
} from '~/ai/chat/types'
import type {
	ChatAgentStatus,
	UserContextItem,
	AIModelConfig,
} from '~/migrations/versioned-types'
import type { LanguageModelUsage } from 'ai'
import type { ChatModalMountTarget } from '~/ai/chat/ui/modal-mount'

interface ChatModelOption {
	id: string
	name: string
}

export interface ChatProviderOption {
	id: string
	name: string
	models: ChatModelOption[]
}

export type ProviderSetupState =
	| { kind: 'no-provider' }
	| { kind: 'no-model'; providerId: string; providerName: string }

export interface ChatNutstoreSetupState {
	status: 'idle' | 'authorizing'
	userCode?: string
}

export interface ChatProviderSetupDraft {
	existingProviderId?: string
	env?: string[]
	doc?: string
	name: string
	npm: string
	api?: string
	apiKey: string
	allowBrowserCors: boolean
	models: Record<string, AIModelConfig>
}

export interface ChatMcpServerOption {
	name: string
	connected: boolean
	toolCount: number
	/** Whether this MCP server is disabled for the active session. */
	disabled: boolean
}

export interface ChatTimelineMessageItem {
	createdAt?: number
	message: AppUIMessage
	displayBlocks: ChatDisplayBlock[]
	showHeader: boolean
}

export interface ChatAgentView {
	id: string
	type: string
	status: ChatAgentStatus
	createdAt: number
	startedAt?: number
	finishedAt?: number
	timeline: ChatTimelineMessageItem[]
}

interface ChatboxViewModel {
	loading: boolean
	title: string
	activeContextItems: UserContextItem[]
	sessionHistory: string[]
	sessionHistoryMetadata: ReadonlyMap<string, ChatSessionIndexItem>
	activeSessionId?: string
	timeline: ChatTimelineMessageItem[]
	agentsById: Record<string, ChatAgentView>
	otherBusySessionIds: string[]
	providers: ChatProviderOption[]
	/** Provider setup replaces the whole chat surface until a usable model exists. */
	providerSetup?: ProviderSetupState
	providerSetupDraft?: ChatProviderSetupDraft
	nutstoreSetup: ChatNutstoreSetupState
	selectedProviderId?: string
	selectedModelId?: string
	runState: ChatRunState
	draft: ChatSubmission
	pending: ChatSubmission[]
	canSend: boolean
	canCompress: boolean
	/** Globally enabled MCP servers with per-session state, for the session MCP popover. */
	mcpServers: ChatMcpServerOption[]
	/**
	 * Most recent assistant token usage record in the active agent context, or
	 * undefined when no usage data is available yet. Carries inputTokens,
	 * outputTokens, and their breakdowns — the UI decides how to present them.
	 */
	usage?: LanguageModelUsage
	/** Total context window (tokens) of the active model, or undefined when no model is selected. */
	contextWindow?: number
}

export interface RecallMessageResult {
	text: string
	userContext: UserContextItem[]
}

export interface ChatboxProps extends ChatboxViewModel {
	onNewSession: () => void
	onOpenSessionHistory: () => void
	onLoadSessionHistoryItems: (ids: string[]) => void
	onCompressContext: () => Promise<void>
	onSwitchSession: (sessionId: string) => void
	onExportSession: (
		sessionId: string,
		modalMountTarget?: ChatModalMountTarget,
	) => Promise<void>
	onDeleteSession: (sessionId: string) => Promise<void>
	onStartNutstoreSetup: () => Promise<void>
	onOpenNutstoreAuthorization: () => Promise<void>
	onCancelNutstoreSetup: () => Promise<void>
	onFetchProviderSetupModels: (
		draft: ChatProviderSetupDraft,
	) => Promise<AIModelConfig[]>
	onCreateProviderSetupModel: (
		modelId: string,
		providerApi?: string,
	) => AIModelConfig
	onSaveProviderSetup: (draft: ChatProviderSetupDraft) => Promise<void>
	onEditProviderSetupModel: (
		model: AIModelConfig,
		save: (model: AIModelConfig) => boolean,
	) => void
	onSelectProvider: (providerId: string) => void
	onSelectModel: (modelId: string) => void
	onSendMessage: (
		text: string,
		activeContextItems?: UserContextItem[],
	) => Promise<boolean>
	onUpdateInputDraft: (text: string) => void
	onStopActiveRun?: () => void
	onAddUserContext: (item: UserContextItem) => void
	onRemoveUserContext: (index: number) => void
	onResolvePendingContextItem: (
		id: string,
		replacement: UserContextItem | null,
	) => void
	onDropContextItem: (path: string) => Promise<void> | void
	/** Vault Markdown paths available to the composer; resolved through the existing context flow. */
	onListMentionPaths?: () => string[]
	onCaptureActiveContext?: () => void
	/** Mounts the host-owned chat target selector beside composer context. */
	onWorkspaceHostChange?: (host?: HTMLElement) => void
	onModalHostChange?: (rootEl?: HTMLElement) => void
	onDeleteMessage?: (messageId: string) => void
	onRegenerateMessage?: (messageId: string) => void
	onRecallMessage?: (
		messageId: string,
		options?: { restoreFiles?: boolean },
	) => Promise<RecallMessageResult | void> | void
	onRecallHasReversibleOps?: (messageId: string) => boolean
	onToggleSessionMcpServer?: (serverName: string) => void
	onOpenFileChange?: (vaultPath: string, line?: number) => Promise<void> | void
	onResolveResourceDataUrl?: (
		path: string,
		mediaType: string,
	) => Promise<string | undefined>
	renderMarkdown?: (
		el: HTMLElement,
		markdown: string,
		options?: { streaming?: boolean },
	) => void | (() => void) | Promise<void | (() => void)>
}

export interface ChatboxController {
	update: (props: ChatboxProps) => void
	destroy: () => void
}
