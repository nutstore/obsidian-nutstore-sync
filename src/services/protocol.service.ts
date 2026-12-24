import { Notice } from 'obsidian'
import { getProviderById, sanitizeDefaultSelections } from '~/ai/catalog/config'
import ProviderEditorModal from '~/components/ProviderEditorModal'
import type { ChatModalMountTarget } from '~/ai/chat/ui/modal-mount'
import i18n from '~/i18n'
import { isAbortError } from '~/utils/abort'
import logger from '~/utils/logger'
import { BaseService } from './service.interface'
import type NutstorePlugin from '..'

export default class ProtocolService extends BaseService {
	constructor(private plugin: NutstorePlugin) {
		super()
	}

	override onload() {
		this.plugin.registerObsidianProtocolHandler(
			'nutstore-sync/sso',
			async (data) => {
				if (!this.plugin.sync.lifecycle.active) return
				const scope = this.plugin.sync.lifecycle.scope
				try {
					await this.plugin.sync.sso.completeCallback(data, scope)
					if (scope.signal.aborted) return
					if (!this.plugin.remoteBaseDir)
						this.plugin.sync.chooseFolder(() => this.plugin.sync.requestSync())
					else new Notice(i18n.t('settings.login.success'), 5000)
				} catch (error) {
					if (scope.signal.aborted || isAbortError(error)) return
					logger.error(error)
					new Notice(i18n.t('settings.login.failure'), 5000)
				}
			},
		)

		this.plugin.registerObsidianProtocolHandler(
			'nutstore-sync/modal/provider-edit',
			async (data) => {
				const providerId =
					typeof data?.providerId === 'string' ? data.providerId.trim() : ''
				if (!providerId) {
					return
				}
				await this.openProviderEditor(providerId)
			},
		)
	}

	async openProviderEditor(
		providerId: string,
		mountTarget?: ChatModalMountTarget,
	) {
		if (!this.plugin.ai.lifecycle.active) return
		const scope = this.plugin.ai.lifecycle.scope
		await this.plugin.ai.models.ensureInitialized()
		if (!this.plugin.ai.lifecycle.active) return
		const provider = getProviderById(
			this.plugin.settings.ai.providers,
			providerId,
		)
		if (!provider) {
			logger.warn(`Provider not found for protocol open: ${providerId}`)
			new Notice(
				i18n.t('settings.ai.errors.providerNotFoundForProtocolOpen', {
					providerId,
				}),
			)
			return
		}

		new ProviderEditorModal(
			this.plugin,
			provider,
			async (savedProvider) => {
				scope.check()
				this.plugin.settings.ai.providers = {
					...this.plugin.settings.ai.providers,
					[providerId]: savedProvider,
				}
				this.plugin.settings.ai.defaultModel = sanitizeDefaultSelections(
					this.plugin.settings.ai.providers,
					this.plugin.settings.ai.defaultModel,
				)
				await this.plugin.settingsService.saveAiSettings()
				return true
			},
			false,
			mountTarget,
		).open()
	}
}
