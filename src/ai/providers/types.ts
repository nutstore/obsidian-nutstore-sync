import type { LanguageModel } from 'ai'
import type { AIProviderConfig } from '~/migrations/versioned-types'

export interface ResolvedLanguageModel {
	model: LanguageModel
	providerName: string
}

export interface AIProviderResolver {
	assertUsable: (provider: AIProviderConfig) => void
	createLanguageModel: (
		provider: AIProviderConfig,
		modelId: string,
	) => ResolvedLanguageModel
}
