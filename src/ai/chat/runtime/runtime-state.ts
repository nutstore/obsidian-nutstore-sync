import type {
	ChatState,
	SessionRuntimeState,
} from '~/ai/chat/runtime/chat-state'
import { createMasterTurnScheduler } from '~/ai/chat/runtime/master-turn-scheduler'
import { getSessionSubagents } from '~/ai/chat/domain'
import type { ChatSession } from '~/ai/chat/types'

export function createSessionRuntime(): SessionRuntimeState {
	return {
		draft: { text: '', userContext: [] },
		scheduler: createMasterTurnScheduler(),
	}
}

export function getSessionRunState(runtime: SessionRuntimeState) {
	return runtime.worker?.kind === 'compression'
		? 'compressing'
		: (runtime.scheduler.active?.phase ?? 'idle')
}

export class RuntimeStates {
	constructor(private state: ChatState) {}

	get(sessionId: string): SessionRuntimeState {
		let runtime = this.state.runtimeBySessionId.get(sessionId)
		if (!runtime) {
			runtime = createSessionRuntime()
			this.state.runtimeBySessionId.set(sessionId, runtime)
		}
		return runtime
	}

	/** Runtime execution never survives a session rehydration. */
	resetExecution(sessionId: string) {
		const previous = this.state.runtimeBySessionId.get(sessionId)
		if (!previous) return
		previous.scheduler.active?.abortController.abort()
		if (previous.worker?.kind === 'compression')
			previous.worker.controller.abort()
		this.state.runtimeBySessionId.set(sessionId, {
			draft: {
				text: previous.draft.text,
				userContext: previous.draft.userContext.slice(),
			},
			scheduler: createMasterTurnScheduler(),
		})
	}

	getAutoApproveRequests(sessionId: string) {
		let requests = this.state.autoApproveRequestsBySessionId.get(sessionId)
		if (!requests) {
			requests = new Set<string>()
			this.state.autoApproveRequestsBySessionId.set(sessionId, requests)
		}
		return requests
	}
}

/** `runState` is a UI projection, not an execution ownership signal. */
export function isSessionExecutionPending(runtime: SessionRuntimeState) {
	return Boolean(
		runtime.worker ||
		runtime.scheduler.active ||
		runtime.scheduler.queued.length > 0,
	)
}

export function isSessionBusy(
	session: ChatSession,
	runtime?: SessionRuntimeState,
) {
	return (
		(runtime && isSessionExecutionPending(runtime)) ||
		getSessionSubagents(session).some(
			(agent) =>
				agent.status === 'running' ||
				agent.status === 'queued' ||
				agent.status === 'waiting',
		)
	)
}
