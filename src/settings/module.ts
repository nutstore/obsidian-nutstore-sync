import { Setting } from 'obsidian'
import i18n from '~/i18n'
import { ModuleState } from '~/modules/lifecycle'
import type { FeatureModule } from '~/migrations/versioned-types'
import BaseSettings from './settings.base'

export default class ModuleSettings extends BaseSettings {
	module: FeatureModule = 'sync'
	readonly name = () =>
		i18n.t(
			this.module === 'sync'
				? 'settings.modules.syncHeading'
				: 'settings.modules.aiHeading',
		)
	readonly showGroupHeading = true

	private label() {
		return i18n.t(
			this.module === 'sync' ? 'settings.modules.sync' : 'settings.modules.ai',
		)
	}

	getSearchTerms() {
		return [
			i18n.t('settings.modules.heading'),
			this.label(),
			i18n.t('settings.modules.description'),
		]
	}

	async display() {
		this.containerEl.empty()
		new Setting(this.containerEl)
			.setName(this.label())
			.setDesc(i18n.t('settings.modules.description'))
			.addToggle((toggle) =>
				toggle
					.setValue(
						this.plugin.localSettings.modules[this.module] ===
							ModuleState.Enabled,
					)
					.onChange(async (enabled) => {
						toggle.setDisabled(true)
						try {
							await this.plugin.settingsService.setModuleState(
								this.module,
								enabled ? ModuleState.Enabled : ModuleState.Disabled,
							)
							await this.settings.rerenderIfVisible()
						} finally {
							toggle.setDisabled(false)
						}
					}),
			)
	}
}
