import { apiVersion, Platform, setIcon } from 'obsidian'
import { CHATBOX_AI_ICON_ID } from '~/assets/icons/obsidian-nutstore-ai-icon'
import { PLUGIN_VERSION } from '~/consts'
import i18n from '~/i18n'
import { getWebviewRuntimeInfo } from '~/utils/webview-runtime-info'
import BaseSettings from '../settings.base'

export default class PluginRuntimeInfoSettings extends BaseSettings {
	readonly name = () => i18n.t('settings.troubleshooting.pluginInfo')
	readonly searchable = false
	readonly showGroupHeading = false

	getSearchTerms(): string[] {
		return []
	}

	async display() {
		this.containerEl.empty()
		const card = this.containerEl.createDiv({
			cls: ':uno: nutstore-plugin-info mb-6 p-5 border border-solid border-[var(--background-modifier-border)] rounded-[var(--radius-l)] bg-[var(--background-secondary)]',
		})
		const header = card.createDiv({
			cls: ':uno: flex items-center gap-3',
		})
		const icon = header.createDiv({
			cls: ':uno: flex items-center justify-center shrink-0 w-11 h-11 rounded-[var(--radius-l)] text-[var(--text-accent)] bg-[var(--background-primary)]',
		})
		icon.setAttribute('aria-hidden', 'true')
		setIcon(icon, CHATBOX_AI_ICON_ID)
		const identity = header.createDiv({
			cls: ':uno: min-w-0 break-words',
		})
		identity.createDiv({
			cls: ':uno: text-[var(--text-normal)] text-size-[var(--font-ui-medium)] font-semibold',
			text: this.plugin.manifest.name,
		})
		identity.createDiv({
			cls: ':uno: mt-1 text-[var(--text-muted)] text-size-[var(--font-ui-small)] tabular-nums',
			text: `v${PLUGIN_VERSION}`,
		})

		const details = card.createEl('dl', {
			cls: ':uno: grid gap-2.5 mt-4 mb-0 pt-4 border-t border-t-solid border-[var(--background-modifier-border)]',
		})
		const { runtime, userAgent } = getWebviewRuntimeInfo()
		const fields = [
			['Obsidian', apiVersion],
			[i18n.t('settings.troubleshooting.platform'), this.platformName],
			[
				i18n.t('settings.troubleshooting.language'),
				i18n.resolvedLanguage === 'zh' ? '简体中文' : 'English',
			],
			[
				i18n.t('settings.troubleshooting.webviewRuntime'),
				runtime ?? i18n.t('settings.troubleshooting.unknownRuntime'),
			],
		]
		for (const [label, value] of fields) {
			const field = details.createDiv({
				cls: ':uno: grid grid-cols-[minmax(90px,0.3fr)_minmax(0,1fr)] items-baseline gap-4 min-w-0 break-words leading-[1.5] text-size-[var(--font-ui-small)]',
			})
			field.createEl('dt', {
				cls: ':uno: text-[var(--text-muted)]',
				text: label,
			})
			field.createEl('dd', {
				cls: ':uno: m-0 text-[var(--text-normal)]',
				text: value,
			})
		}
		const userAgentDetails = card.createEl('details', {
			cls: ':uno: mt-4 pt-3 border-t border-t-solid border-[var(--background-modifier-border)] text-[var(--text-muted)] text-size-[var(--font-ui-smaller)]',
		})
		userAgentDetails.createEl('summary', {
			cls: ':uno: cursor-pointer hover:text-[var(--text-normal)]',
			text: 'User agent',
		})
		userAgentDetails.createEl('p', {
			cls: ':uno: mt-2.5 mb-0 px-3 py-2.5 rounded-[var(--radius-m)] bg-[var(--background-primary)] font-mono leading-[1.6] break-words select-text',
			text: userAgent,
		})
	}

	private get platformName() {
		if (Platform.isIosApp) return 'iOS'
		if (Platform.isAndroidApp) return 'Android'
		if (Platform.isMacOS) return 'macOS'
		if (Platform.isWin) return 'Windows'
		if (Platform.isLinux) return 'Linux'
		return i18n.t('settings.troubleshooting.unknownPlatform')
	}
}
