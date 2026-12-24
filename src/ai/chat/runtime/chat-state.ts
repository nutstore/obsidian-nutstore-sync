import type {
	ChatSubmission,
	ChatSession,
	ChatSessionIndexItem,
} from '~/ai/chat/types'
import type { ViewImageAttachmentRegistry } from '~/ai/tools/view-image-attachments'
import type { MasterTurnScheduler } from '~/ai/chat/runtime/master-turn-scheduler'

export interface SessionRuntimeState {
	worker?:
		| { kind: 'turn'; work: Promise<void> }
		| { kind: 'compression'; work: Promise<void>; controller: AbortController }
	viewImageAttachments?: ViewImageAttachmentRegistry
	draft: ChatSubmission
	scheduler: MasterTurnScheduler
}

export class ChatState {
	readonly loadedSessions = new Map<string, ChatSession>()
	readonly autoApproveRequestsBySessionId = new Map<string, Set<string>>()
	sessionIds: string[] = []
	sessionIndex: ReadonlyMap<string, ChatSessionIndexItem> = new Map()
	readonly deletedSessionIds = new Set<string>()
	activeSessionId?: string
	readonly runtimeBySessionId = new Map<string, SessionRuntimeState>()
	chatModalHostEl?: HTMLElement

	get loadedActiveSession() {
		return this.activeSessionId
			? this.loadedSessions.get(this.activeSessionId)
			: undefined
	}
}
