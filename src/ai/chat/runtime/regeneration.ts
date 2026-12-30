import type {
	AppUIMessage,
	ChatSession,
	ChatSessionIndexItem,
} from '~/ai/chat/types'
import type { ReversibleToolOp, ToolTiming } from '~/migrations/versioned-types'

export interface RegenerationTransaction {
	targetMessageId: string
	targetToolCallIds: string[]
	originalTimeline: AppUIMessage[]
	originalOperations: Record<string, ReversibleToolOp[]>
	originalToolTimings: Record<string, ToolTiming>
	originalReadVaultPaths?: string[]
	originalSessionUpdatedAt: ChatSession['updatedAt']
	originalSessionIndexItem?: ChatSessionIndexItem
	prefixLength: number
	suffix: AppUIMessage[]
}
