import { Modal, Notice, Setting } from 'obsidian'
import i18n from '~/i18n'
import { SyncLocalState } from '~/sync/local-state'
import logger from '~/utils/logger'
import type NutstorePlugin from '..'

export interface CacheClearOptions {
	syncRecordEnabled: boolean
	blobEnabled: boolean
	traverseWebDAVEnabled: boolean
}

export default class CacheClearModal extends Modal {
	private options: CacheClearOptions = {
		syncRecordEnabled: false,
		blobEnabled: false,
		traverseWebDAVEnabled: false,
	}

	constructor(
		plugin: NutstorePlugin,
		private onSuccess?: (options: CacheClearOptions) => void | Promise<void>,
	) {
		super(plugin.app)
	}

	onOpen() {
		const { contentEl } = this

		new Setting(contentEl)
			.setName(i18n.t('settings.cache.clearModal.title'))
			.setDesc(i18n.t('settings.cache.clearModal.description'))

		const optionsContainer = contentEl.createDiv({
			cls: ':uno: py-2',
		})

		// Sync Record Cache Option
		new Setting(optionsContainer)
			.setName(i18n.t('settings.cache.clearModal.syncRecordCache.name'))
			.setDesc(i18n.t('settings.cache.clearModal.syncRecordCache.desc'))
			.addToggle((toggle) => {
				toggle.setValue(this.options.syncRecordEnabled).onChange((value) => {
					this.options.syncRecordEnabled = value
				})
			})

		// Blob Cache Option
		new Setting(optionsContainer)
			.setName(i18n.t('settings.cache.clearModal.blobCache.name'))
			.setDesc(i18n.t('settings.cache.clearModal.blobCache.desc'))
			.addToggle((toggle) => {
				toggle.setValue(this.options.blobEnabled).onChange((value) => {
					this.options.blobEnabled = value
				})
			})

		// TraverseWebDAV Cache Option
		new Setting(optionsContainer)
			.setName(i18n.t('settings.cache.clearModal.traverseWebDAVCache.name'))
			.setDesc(i18n.t('settings.cache.clearModal.traverseWebDAVCache.desc'))
			.addToggle((toggle) => {
				toggle
					.setValue(this.options.traverseWebDAVEnabled)
					.onChange((value) => {
						this.options.traverseWebDAVEnabled = value
					})
			})

		// Action buttons
		new Setting(contentEl)
			.addButton((button) => {
				button
					.setButtonText(i18n.t('settings.cache.clearModal.cancel'))
					.onClick(() => {
						this.close()
					})
			})
			.addButton((button) => {
				let confirmed = false
				button
					.setButtonText(i18n.t('settings.cache.clear'))
					.onClick(async () => {
						if (confirmed) {
							try {
								if (this.onSuccess) {
									await this.onSuccess(this.options)
								}
								this.close()
							} catch (error) {
								logger.error('Error clearing cache:', error)
								new Notice(
									error instanceof Error ? error.message : String(error),
								)
							} finally {
								button.setButtonText(
									i18n.t('settings.cache.clearModal.confirm'),
								)
								button.buttonEl.removeClass('mod-warning')
								confirmed = false
							}
						} else {
							confirmed = true
							button.buttonEl.addClass('mod-warning')
							button.setButtonText(i18n.t('settings.cache.confirm'))
						}
					})

				button.buttonEl.addEventListener('blur', () => {
					if (confirmed) {
						confirmed = false
						button.buttonEl.removeClass('mod-warning')
						button.setButtonText(i18n.t('settings.cache.clear'))
					}
				})
			})
	}

	onClose() {
		const { contentEl } = this
		contentEl.empty()
	}

	/**
	 * Static method to clear selected caches
	 */
	static async clearSelectedCaches(
		plugin: NutstorePlugin,
		options: CacheClearOptions,
	) {
		const { syncRecordEnabled, blobEnabled, traverseWebDAVEnabled } = options
		const cleared: string[] = []
		if (!syncRecordEnabled && !blobEnabled && !traverseWebDAVEnabled)
			return cleared

		return plugin.sync.gc.runCacheMaintenance(async () => {
			if (!plugin.isAccountConfigured()) {
				throw new Error(i18n.t('sync.error.accountNotConfigured'))
			}
			let storage: SyncLocalState
			try {
				storage = await SyncLocalState.forPlugin(plugin)
			} catch (error) {
				if (plugin.settings.loginMode === 'sso') {
					throw new Error(i18n.t('sync.error.ssoTokenInvalid'), {
						cause: error,
					})
				}
				throw error
			}
			if (syncRecordEnabled) {
				await storage.baseline.clear()
				cleared.push(i18n.t('settings.cache.clearModal.syncRecordCache.name'))
			}

			if (blobEnabled) {
				await storage.clearBases()
				cleared.push(i18n.t('settings.cache.clearModal.blobCache.name'))
			}

			if (traverseWebDAVEnabled) {
				await storage.traversal.clear()
				cleared.push(
					i18n.t('settings.cache.clearModal.traverseWebDAVCache.name'),
				)
			}

			return cleared
		})
	}
}
