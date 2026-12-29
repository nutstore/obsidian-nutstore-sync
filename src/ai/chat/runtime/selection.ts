import type { ChatSession } from '~/ai/chat/types'
import type { AIProviderConfig } from '~/migrations/versioned-types'
import type { AiModelSettings } from '~/settings/types'
import { Notice } from 'obsidian'
import {
	getFirstModel,
	getModelById,
	getProviderById,
	listProviders,
	resolveInitialSelection,
	sanitizeDefaultSelections,
} from '~/ai/catalog/config'
import { assertProviderUsable } from '~/ai/core/runtime'
import type { ChatState } from '~/ai/chat/runtime/chat-state'
import i18n from '~/i18n'
import logger from '~/utils/logger'

export class Selection {
	private pending?: { providerId: string; modelId?: string }

	constructor(
		private getSettings: () => AiModelSettings,
		private state: ChatState,
		private notify: () => void,
		private persistSession: (session: ChatSession) => Promise<void>,
	) {}

	selectProvider(providerId: string) {
		const provider = getProviderById(this.getSettings().providers, providerId)
		if (providerId && !provider) return
		this.setSelection(provider, getFirstModel(provider)?.id)
	}

	selectModel(modelId: string) {
		const session = this.state.loadedActiveSession
		const provider = getProviderById(
			this.getSettings().providers,
			session
				? session.model?.providerId
				: this.getEmptyStateSelection().providerId,
		)
		const model = getModelById(provider, modelId)
		if (modelId && !model) return
		this.setSelection(provider, model?.id)
	}

	private setSelection(
		provider: AIProviderConfig | undefined,
		modelId: string | undefined,
	) {
		const session = this.state.loadedActiveSession
		if (session) {
			session.model =
				provider && modelId ? { providerId: provider.id, modelId } : undefined
			void this.persistSession(session)
		} else {
			this.pending = provider ? { providerId: provider.id, modelId } : undefined
		}
		this.notify()
	}

	sanitizeSessionSelection(session: ChatSession) {
		const { providers, defaultModel } = this.getSettings()
		if (!session.model) {
			if (session.subagents.master.timeline.length > 0) return false
			const fallback = sanitizeDefaultSelections(providers, defaultModel)
			if (!fallback) return false
			session.model = fallback
			return true
		}

		const provider = getProviderById(providers, session.model.providerId)
		if (provider && getModelById(provider, session.model.modelId)) return false

		const fallback =
			provider ??
			listProviders(providers).find((candidate) => getFirstModel(candidate))
		const model = getFirstModel(fallback)
		session.model =
			fallback && model
				? { providerId: fallback.id, modelId: model.id }
				: undefined
		return true
	}

	getEmptyStateSelection() {
		const { providers, defaultModel } = this.getSettings()
		const provider = getProviderById(providers, this.pending?.providerId)
		if (!provider) return resolveInitialSelection(providers, defaultModel)

		const model =
			getModelById(provider, this.pending?.modelId) ??
			(defaultModel?.providerId === provider.id
				? getModelById(provider, defaultModel.modelId)
				: undefined) ??
			getFirstModel(provider)
		return { providerId: provider.id, modelId: model?.id }
	}

	resetPendingSelection() {
		this.pending = undefined
	}

	validateSessionSelection(session: ChatSession) {
		try {
			const provider = this.getProviderOrThrow(session)
			this.getModelOrThrow(provider, session)
			return true
		} catch (error) {
			const message =
				error instanceof Error ? error.message : i18n.t('chatbox.requestFailed')
			logger.error(error)
			new Notice(message)
			return false
		}
	}

	requireProvider(id: string | undefined): AIProviderConfig {
		const provider = getProviderById(this.getSettings().providers, id)
		if (!provider) throw new Error(i18n.t('chatbox.errors.noProvider'))
		assertProviderUsable(provider)
		return provider
	}

	requireModel(provider: AIProviderConfig, id: string | undefined) {
		const model = getModelById(provider, id)
		if (!model) throw new Error(i18n.t('chatbox.errors.noModel'))
		return model
	}

	getProviderOrThrow(session: ChatSession) {
		return this.requireProvider(session.model?.providerId)
	}

	getProviderByIdOrThrow(id: string) {
		return this.requireProvider(id)
	}

	getModelOrThrow(provider: AIProviderConfig, session: ChatSession) {
		return this.requireModel(provider, session.model?.modelId)
	}

	getModelByIdsOrThrow(provider: AIProviderConfig, id: string) {
		return this.requireModel(provider, id)
	}
}
