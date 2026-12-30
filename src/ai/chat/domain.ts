import type { LanguageModelUsage } from 'ai'
import type {
	AppUIMessage,
	ChatAgentState,
	ChatSession,
	ChatSubagentState,
} from '~/ai/chat/types'
import type { ChatTodoItem } from '~/migrations/versioned-types'

export function resolveUsedContextTokens(usage?: LanguageModelUsage) {
	if (!usage) return 0
	if (typeof usage.totalTokens === 'number' && usage.totalTokens > 0) {
		return usage.totalTokens
	}
	return Math.max(0, (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0))
}

export function getMasterAgent(session: ChatSession): ChatAgentState {
	return session.subagents.master
}

function getActiveTimeline(session: ChatSession): AppUIMessage[] {
	return getMasterAgent(session).timeline
}

function collectSubagents(agent: ChatAgentState): ChatSubagentState[] {
	return Object.values(agent.subagents).flatMap((child) => [
		child,
		...collectSubagents(child),
	])
}

export function getSessionSubagents(session: ChatSession) {
	return collectSubagents(getMasterAgent(session)).sort(
		(left, right) => right.createdAt - left.createdAt,
	)
}

export function findLatestTodos(session: ChatSession): ChatTodoItem[] {
	const timeline = getActiveTimeline(session)
	for (let i = timeline.length - 1; i >= 0; i -= 1) {
		const part = timeline[i]?.parts.find(
			(candidate) => candidate.type === 'data-todos',
		)
		if (part?.type === 'data-todos') {
			return part.data.items.map((todo) => ({
				...todo,
			}))
		}
	}
	return []
}

export function isTerminalAgent(agent: ChatAgentState) {
	return (
		agent.status === 'completed' ||
		agent.status === 'failed' ||
		agent.status === 'cancelled'
	)
}
