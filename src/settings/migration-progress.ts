import { Setting, type ProgressBarComponent } from 'obsidian'
import type { Subscription } from 'rxjs'
import {
	observeMigrationState,
	type MigrationState,
} from '~/events/migration-progress'
import i18n from '~/i18n'

export default class MigrationProgressSettings {
	readonly containerEl: HTMLElement
	private readonly setting: Setting
	private readonly progressBar: ProgressBarComponent
	private readonly subscription: Subscription

	constructor(containerEl: HTMLElement) {
		this.containerEl = containerEl
		const setting = new Setting(containerEl).setName(i18n.t('migration.title'))
		let progressBar: ProgressBarComponent | undefined
		setting.addProgressBar((bar) => {
			progressBar = bar
		})
		if (!progressBar) throw new Error('Progress bar was not created')
		this.setting = setting
		this.progressBar = progressBar
		this.setting.descEl.setAttribute('aria-live', 'polite')
		this.subscription = observeMigrationState().subscribe((state) => {
			this.update(state)
		})
	}

	dispose() {
		this.subscription.unsubscribe()
	}

	private update(state: MigrationState) {
		this.setting.setName(i18n.t('migration.title'))
		const task = state.phase === 'running' ? state.tasks[0] : undefined
		if (!task) {
			this.setting.setDesc('')
			this.progressBar.setValue(0)
			return
		}
		const name = i18n.t(`migration.${task.area}`)
		this.setting.setDesc(
			task.total > 1 ? `${name} · ${task.completed} / ${task.total}` : name,
		)
		this.progressBar.setValue(
			task.total > 0
				? Math.min(100, Math.round((task.completed / task.total) * 100))
				: 0,
		)
	}
}
