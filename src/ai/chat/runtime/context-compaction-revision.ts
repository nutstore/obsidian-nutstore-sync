import type { ChatSession } from '~/ai/chat/types'
import type {
	AIModelConfig,
	AIProviderConfig,
} from '~/migrations/versioned-types'

/** Immutable identity of the model and session settings used by compaction. */
export function createContextCompactionRevision(
	session: ChatSession,
	provider: AIProviderConfig,
	model: AIModelConfig,
) {
	return JSON.stringify({
		providerId: provider.id,
		modelId: model.id,
		systemPrompt: session.systemPrompt ?? null,
		disabledMcpServers: session.disabledMcpServers ?? [],
	})
}
