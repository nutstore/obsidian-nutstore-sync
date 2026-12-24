import { Notice, Setting } from 'obsidian'
import LogoutConfirmModal from '~/components/LogoutConfirmModal'
import NutstoreEnterpriseBaseUrlModal from '~/components/NutstoreEnterpriseBaseUrlModal'
import i18n from '~/i18n'
import { isAbortError } from '~/utils/abort'
import { addClassTokens, removeClassTokens } from '~/utils/class-tokens'
import { is503Error } from '~/utils/is-503-error'
import logger from '~/utils/logger'
import BaseSettings from '../settings.base'

export default class AccountSettings extends BaseSettings {
	readonly name = () => i18n.t('settings.sections.account')
	readonly showGroupHeading = true

	getSearchTerms(): string[] {
		return [
			i18n.t('settings.loginMode.name'),
			i18n.t('settings.help.name'),
			i18n.t('settings.enterpriseBaseUrl.name'),
			i18n.t('settings.account.name'),
			i18n.t('settings.account.desc'),
			i18n.t('settings.credential.name'),
			i18n.t('settings.credential.desc'),
			i18n.t('settings.login.name'),
			i18n.t('settings.checkConnection.name'),
			i18n.t('settings.checkConnection.desc'),
		]
	}

	async display() {
		this.containerEl.empty()
		if (!this.plugin.sync.lifecycle.active) return

		new Setting(this.containerEl)
			.setName(i18n.t('settings.loginMode.name'))
			.addDropdown((dropdown) =>
				dropdown
					.addOption('manual', i18n.t('settings.loginMode.manual'))
					.addOption('sso', i18n.t('settings.loginMode.sso'))
					.setValue(this.plugin.settings.loginMode)
					.onChange(async (value) => {
						this.plugin.settings.loginMode =
							value === 'manual' ? 'manual' : 'sso'
						await this.plugin.settingsService.saveSyncSettings()
						void this.display()
					}),
			)

		if (this.settings.isSSO) {
			this.displaySSOLoginSettings()
		} else {
			this.displayManualLoginSettings()
		}
	}

	private displayManualLoginSettings(): void {
		const helper = new Setting(this.containerEl)
		addClassTokens(helper.descEl, ':uno: flex items-center flex-wrap gap-2')
		const anchor = helper.descEl.createEl('a', {
			href: 'https://help.jianguoyun.com/?p=2064',
			cls: ':uno: settings-helper-badge no-underline',
			text: i18n.t('settings.help.name'),
		})
		anchor.target = '_blank'
		const enterpriseAnchor = helper.descEl.createEl('a', {
			href: '#',
			cls: ':uno: settings-helper-badge no-underline',
			text: i18n.t('settings.enterpriseBaseUrl.name'),
		})
		enterpriseAnchor.addEventListener('click', (event) => {
			event.preventDefault()
			new NutstoreEnterpriseBaseUrlModal(this.plugin).open()
		})

		new Setting(this.containerEl)
			.setName(i18n.t('settings.account.name'))
			.setDesc(i18n.t('settings.account.desc'))
			.addText((text) =>
				text
					.setPlaceholder(i18n.t('settings.account.placeholder'))
					.setValue(
						this.plugin.localSettings.manualWebDavCredentials?.account ?? '',
					)
					.onChange(async (value) => {
						this.plugin.localSettings.manualWebDavCredentials = {
							account: value,
							password:
								this.plugin.localSettings.manualWebDavCredentials?.password ??
								'',
						}
						await this.plugin.settingsService.saveLocalSettings()
					}),
			)

		new Setting(this.containerEl)
			.setName(i18n.t('settings.credential.name'))
			.setDesc(i18n.t('settings.credential.desc'))
			.addText((text) => {
				text
					.setPlaceholder(i18n.t('settings.credential.placeholder'))
					.setValue(
						this.plugin.localSettings.manualWebDavCredentials?.password ?? '',
					)
					.onChange(async (value) => {
						this.plugin.localSettings.manualWebDavCredentials = {
							account:
								this.plugin.localSettings.manualWebDavCredentials?.account ??
								'',
							password: value,
						}
						await this.plugin.settingsService.saveLocalSettings()
					})
				text.inputEl.type = 'password'
			})

		this.displayCheckConnection()
	}

	private displaySSOLoginSettings(): void {
		const sso = this.plugin.getSsoCredentials()
		if (sso) {
			const el = new Setting(this.containerEl)
				.setName(i18n.t('settings.ssoStatus.loggedIn'))
				.setDesc(sso.username)
				.addButton((button) => {
					button.buttonEl.addClass('mod-warning')
					button
						.setButtonText(i18n.t('settings.ssoStatus.logout'))
						.onClick(() => {
							new LogoutConfirmModal(this.app, async () => {
								const scope = this.plugin.sync.lifecycle.active
									? this.plugin.sync.lifecycle.scope
									: undefined
								await this.plugin.sync.sso.logout(scope)
								new Notice(i18n.t('settings.ssoStatus.logoutSuccess'))
								void this.display()
							}).open()
						})
				})
			addClassTokens(el.descEl, ':uno: max-w-full', ':uno: truncate')
			addClassTokens(el.infoEl, ':uno: max-w-full')
			this.displayCheckConnection()
		} else {
			const loginSetting = new Setting(this.containerEl)
				.setName(i18n.t('settings.ssoStatus.notLoggedIn'))
				.addButton((button) => {
					button
						.setButtonText(i18n.t('settings.login.name'))
						.onClick(async () => {
							if (!this.plugin.sync.lifecycle.active) return
							const scope = this.plugin.sync.lifecycle.scope
							button.setDisabled(true)
							try {
								const authUrl = await this.plugin.sync.sso.startLogin(scope)
								if (scope.signal.aborted) return
								this.openExternalUrl(button.buttonEl.ownerDocument, authUrl)
							} catch (error) {
								if (!scope.signal.aborted && !isAbortError(error)) {
									logger.error(error)
									new Notice(i18n.t('settings.login.failure'), 5000)
								}
							} finally {
								if (button.buttonEl.isConnected) {
									button.setDisabled(false)
								}
							}
						})
				})

			const isWebViewerEnabled =
				this.app.internalPlugins?.getEnabledPluginById('webviewer') != null
			if (isWebViewerEnabled) {
				loginSetting.descEl.createSpan({
					text: i18n.t('settings.ssoStatus.webViewerWarning'),
					cls: ':uno: text-[var(--text-warning)]',
				})
			}
		}
	}

	private openExternalUrl(ownerDocument: Document, url: string) {
		const anchor = ownerDocument.win.createEl('a')
		anchor.href = url
		anchor.target = '_blank'
		anchor.rel = 'noopener noreferrer'
		ownerDocument.body.appendChild(anchor)
		anchor.click()
		ownerDocument.body.removeChild(anchor)
	}

	private displayCheckConnection() {
		new Setting(this.containerEl)
			.setName(i18n.t('settings.checkConnection.name'))
			.setDesc(i18n.t('settings.checkConnection.desc'))
			.addButton((button) => {
				button
					.setButtonText(i18n.t('settings.checkConnection.name'))
					.onClick(async (e) => {
						const buttonEl = e.target as HTMLElement
						addClassTokens(
							buttonEl,
							':uno: connection-button',
							':uno: loading',
							':uno: opacity-50',
							':uno: pointer-events-none',
						)
						removeClassTokens(buttonEl, ':uno: success', ':uno: error')
						buttonEl.textContent = i18n.t('settings.checkConnection.name')
						try {
							const { success, error } =
								await this.plugin.sync.webdav.checkWebDAVConnection()
							removeClassTokens(
								buttonEl,
								':uno: loading',
								':uno: opacity-50',
								':uno: pointer-events-none',
							)
							if (success) {
								addClassTokens(buttonEl, ':uno: success')
								buttonEl.textContent = i18n.t(
									'settings.checkConnection.successButton',
								)
								new Notice(i18n.t('settings.checkConnection.success'))
							} else if (error && is503Error(error)) {
								new Notice(i18n.t('sync.error.requestsTooFrequent'))
							} else {
								addClassTokens(buttonEl, ':uno: error')
								buttonEl.textContent = i18n.t(
									'settings.checkConnection.failureButton',
								)
								new Notice(i18n.t('settings.checkConnection.failure'))
							}
						} catch {
							removeClassTokens(
								buttonEl,
								':uno: loading',
								':uno: opacity-50',
								':uno: pointer-events-none',
							)
							addClassTokens(buttonEl, ':uno: error')
							buttonEl.textContent = i18n.t(
								'settings.checkConnection.failureButton',
							)
							new Notice(i18n.t('settings.checkConnection.failure'))
						}
					})
			})
	}
}
