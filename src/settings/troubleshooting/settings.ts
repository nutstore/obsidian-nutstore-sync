import { Notice, Setting } from 'obsidian'
import CacheClearModal from '~/components/CacheClearModal'
import { IN_DEV, PLUGIN_VERSION } from '~/consts'
import i18n from '~/i18n'
import { SyncLocalState } from '~/sync/local-state'
import { formatLocalTimestampForFilename } from '~/utils/local-date'
import logger from '~/utils/logger'
import { getWebviewRuntimeInfo } from '~/utils/webview-runtime-info'
import BaseSettings from '../settings.base'

export default class TroubleshootingSettings extends BaseSettings {
	readonly name = () => i18n.t('settings.troubleshooting.title')
	readonly showGroupHeading = true

	getSearchTerms(): string[] {
		return [
			i18n.t('settings.cache.clearName'),
			i18n.t('settings.cache.clearDesc'),
			i18n.t('settings.log.name'),
			i18n.t('settings.log.desc'),
			i18n.t('settings.log.clearName'),
			i18n.t('settings.log.clearDesc'),
			i18n.t('settings.cache.generateBlobGarbageName'),
			i18n.t('settings.cache.generateBlobGarbageDesc'),
		]
	}

	private readonly blobGarbageCount = 5000
	private readonly blobGarbageSizeBytes = 64 * 1024

	async display() {
		this.containerEl.empty()

		new Setting(this.containerEl)
			.setName(i18n.t('settings.cache.clearName'))
			.setDesc(i18n.t('settings.cache.clearDesc'))
			.addButton((button) => {
				button
					.setButtonText(i18n.t('settings.cache.clear'))
					.onClick(async () => {
						new CacheClearModal(this.plugin, async (options) => {
							try {
								const cleared = await CacheClearModal.clearSelectedCaches(
									this.plugin,
									options,
								)
								if (cleared.length > 0) {
									new Notice(i18n.t('settings.cache.cleared'))
								} else {
									new Notice(
										i18n.t('settings.cache.clearModal.nothingSelected'),
									)
								}
							} catch (error) {
								logger.error('Error clearing cache:', error)
								const message =
									error instanceof Error ? error.message : String(error)
								new Notice(`Error clearing cache: ${message}`)
							}
						}).open()
					})
			})

		new Setting(this.containerEl)
			.setName(i18n.t('settings.log.name'))
			.setDesc(i18n.t('settings.log.desc'))
			.addButton((button) => {
				button
					.setButtonText(i18n.t('settings.log.saveToNote'))
					.onClick(async () => {
						await this.saveLogsToNote()
					})
			})

		new Setting(this.containerEl)
			.setName(i18n.t('settings.log.clearName'))
			.setDesc(i18n.t('settings.log.clearDesc'))
			.addButton((button) => {
				button.setButtonText(i18n.t('settings.log.clear')).onClick(() => {
					this.plugin.loggerService.clear()
					new Notice(i18n.t('settings.log.cleared'))
				})
			})

		if (IN_DEV) {
			new Setting(this.containerEl)
				.setName(i18n.t('settings.cache.generateBlobGarbageName'))
				.setDesc(
					i18n.t('settings.cache.generateBlobGarbageDesc', {
						count: this.blobGarbageCount,
						sizeKiB: this.blobGarbageSizeBytes / 1024,
					}),
				)
				.addButton((button) => {
					button
						.setButtonText(i18n.t('settings.cache.generateBlobGarbage'))
						.onClick(async () => {
							button.setDisabled(true)
							try {
								new Notice(i18n.t('settings.cache.generateBlobGarbageRunning'))
								const created = await this.generateBlobGarbage()
								new Notice(
									i18n.t('settings.cache.generateBlobGarbageDone', {
										count: created,
									}),
								)
							} catch (error) {
								logger.error('Error generating blob garbage:', error)
								new Notice(`Error: ${(error as Error).message}`)
							} finally {
								button.setDisabled(false)
							}
						})
				})
		}
	}

	hide() {}

	private async saveLogsToNote() {
		try {
			const now = new Date()
			const timestamp = formatLocalTimestampForFilename(now)
			const fileName = `nutstore-logs-${timestamp}.md`
			const dirPath = 'nutstore-sync/logs'
			const filePath = `${dirPath}/${fileName}`
			const { runtime, userAgent } = getWebviewRuntimeInfo()
			const header = `# Nutstore Plugin Logs\n\nGenerated at: ${now.toLocaleString()}\n\nPlugin version: ${PLUGIN_VERSION}\n\nRuntime (UA-reported): ${runtime ?? 'Unknown'}\n\nUser Agent: ${userAgent}\n\n---\n\n`

			const folderExists = await this.app.vault.adapter.exists(dirPath)
			if (!folderExists) {
				await this.app.vault.adapter.mkdir(dirPath)
			}

			const file = await this.app.vault.create(filePath, header)
			try {
				// Append chunk by chunk through the adapter. The vault owns the TFile
				// (so the note can be opened), while the adapter writes straight to
				// disk instead of emitting one vault modification per chunk - which
				// would feed this plugin's own vault watcher hundreds of times.
				await this.plugin.loggerService.writeLogsTo((text) =>
					this.app.vault.adapter.append(file.path, text),
				)
			} catch (error) {
				// Never leave a note that looks complete but stops mid-history.
				await this.app.fileManager.trashFile(file).catch(() => undefined)
				throw error
			}

			new Notice(i18n.t('settings.log.savedToNote', { fileName: filePath }))
			await this.app.workspace.getLeaf().openFile(file)
		} catch (error) {
			new Notice(i18n.t('settings.log.saveError'))
			logger.error('Failed to save logs to note:', error)
		}
	}

	private async generateBlobGarbage() {
		function createRandomBytes(size: number) {
			const bytes = new Uint8Array(size)
			if (window.crypto?.getRandomValues) {
				window.crypto.getRandomValues(bytes)
				return bytes
			}
			for (let i = 0; i < bytes.length; i++) {
				bytes[i] = Math.floor(Math.random() * 256)
			}
			return bytes
		}

		const storage = await SyncLocalState.forPlugin(this.plugin)
		let created = 0
		for (let i = 0; i < this.blobGarbageCount; i++) {
			const payload = createRandomBytes(this.blobGarbageSizeBytes)
			await storage.storeBase(payload.buffer)
			created++
		}
		return created
	}
}
