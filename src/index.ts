import 'blob-polyfill'

import './polyfill'
import './webdav-patch'

import './assets/styles/global.css'

import { toBase64 } from 'js-base64'
import { Plugin } from 'obsidian'
import type {
	NutstoreConnection,
	NutstoreLocalSettings,
	NutstoreSettings,
	NutstoreSyncSettings,
} from '~/settings/types'
import { registerChatboxAiIcon } from './assets/icons/obsidian-nutstore-ai-icon'
import { observeMigrations } from './components/MigrationProgressModal'
import i18n from './i18n'
import { AiModule } from './modules/ai-module'
import { ModuleState } from './modules/lifecycle'
import { SyncModule } from './modules/sync-module'
import I18nService from './services/i18n.service'
import LoggerService from './services/logger.service'
import MigrationService from './services/migration.service'
import ProtocolService from './services/protocol.service'
import SettingsService from './services/settings.service'
import { normalizeWebDavCredentials } from './services/webdav-sso.service'
import { NutstoreSettingTab } from './settings'
import logger from './utils/logger'
import { getRemoteBaseDir } from './utils/std-remote-path'

export default class NutstorePlugin extends Plugin {
	declare public settings: NutstoreSettings

	public localSettings!: NutstoreLocalSettings
	public settingTab!: NutstoreSettingTab

	private readonly migrationService = new MigrationService(this)
	public readonly settingsService = new SettingsService(this)
	public readonly i18nService = new I18nService(this)
	public readonly loggerService = new LoggerService(this)
	public readonly protocolService = new ProtocolService(this)
	public readonly sync = new SyncModule(this)
	public readonly ai = new AiModule(this)
	private lifecycle: 'loading' | 'ready' | 'unloaded' = 'unloaded'

	async onload() {
		this.lifecycle = 'loading'
		this.loggerService.onload()
		this.register(observeMigrations(this.app))
		await this.migrationService.onload()
		await this.settingsService.onload()
		if (this.lifecycle !== 'loading') return
		await this.i18nService.onload()
		if (this.lifecycle !== 'loading') return
		registerChatboxAiIcon()
		this.settingTab = new NutstoreSettingTab(this.app, this)
		this.lifecycle = 'ready'
		await this.applySettings()
		if (this.lifecycle !== 'ready') return
		this.sync.registerViews()
		this.ai.registerViews()
		this.protocolService.onload()
		this.addSettingTab(this.settingTab)
	}

	/** Every settings writer reconciles the same two module lifetimes. */
	async applySettings() {
		if (this.lifecycle !== 'ready') return
		await Promise.all([
			this.sync.lifecycle.update(
				this.localSettings.modules.sync === ModuleState.Enabled,
			),
			this.ai.lifecycle.update(
				this.localSettings.modules.ai === ModuleState.Enabled,
			),
		])

		await this.i18nService.update()
		if (this.sync.lifecycle.active) this.sync.scheduled.updateInterval()
		if (this.ai.lifecycle.active) {
			await this.ai.chat.handleSettingsChanged()
		}
	}

	onunload() {
		this.lifecycle = 'unloaded'
		this.settingTab?.unload()
		this.settingsService.onunload()
		// Obsidian reuses this module across disable/enable: the log reporter must
		// be detached or the dead service keeps retaining its log text.
		this.loggerService.onunload()
		void Promise.all([
			this.sync.lifecycle.update(false),
			this.ai.lifecycle.update(false),
		]).catch((error: unknown) => logger.error('Module shutdown failed', error))
	}

	getConnectionSnapshot(
		settings: NutstoreSyncSettings = this.settings,
	): NutstoreConnection {
		return {
			account: this.localSettings.manualWebDavCredentials?.account ?? '',
			loginMode: settings.loginMode,
			nutstoreEnterpriseBaseUrl: settings.nutstoreEnterpriseBaseUrl,
			credential: this.localSettings.manualWebDavCredentials?.password ?? '',
			ssoCredentials: this.localSettings.ssoCredentials
				? { ...this.localSettings.ssoCredentials }
				: undefined,
		}
	}

	getSsoCredentials(connection = this.getConnectionSnapshot()) {
		return normalizeWebDavCredentials(connection.ssoCredentials)
	}

	async getToken(connection = this.getConnectionSnapshot()) {
		let token: string
		if (connection.loginMode === 'sso') {
			const sso = this.getSsoCredentials(connection)
			if (!sso) {
				throw new Error(i18n.t('sync.error.ssoTokenInvalid'))
			}
			token = `${sso.username}:${sso.access_token}`
		} else {
			token = `${connection.account}:${connection.credential}`
		}
		return toBase64(token)
	}

	async getRemoteAccountId(connection = this.getConnectionSnapshot()) {
		if (connection.loginMode === 'sso') {
			const sso = this.getSsoCredentials(connection)
			if (!sso) {
				throw new Error(i18n.t('sync.error.ssoTokenInvalid'))
			}
			return sso.username.trim()
		}
		return connection.account.trim()
	}

	/**
	 * 检查账号配置是否完整
	 * @returns true 表示配置完整，false 表示未配置或配置不完整
	 */
	isAccountConfigured(connection = this.getConnectionSnapshot()): boolean {
		if (connection.loginMode === 'sso') {
			return this.getSsoCredentials(connection) !== undefined
		} else {
			// 手动模式：检查账号和凭证是否都已填写
			return (
				!!connection.account &&
				connection.account.trim() !== '' &&
				!!connection.credential &&
				connection.credential.trim() !== ''
			)
		}
	}

	get remoteBaseDir() {
		return getRemoteBaseDir(this.settings.remoteDir)
	}
}
