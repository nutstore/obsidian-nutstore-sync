import { Modal, type App } from 'obsidian'
import {
	onMigrationProgress,
	type MigrationProgress,
} from '~/events/migration-progress'
import i18n from '~/i18n'

type Running = Extract<MigrationProgress, { phase: 'running' }>

class MigrationProgressModal extends Modal {
	private readonly label = this.contentEl.createEl('p', {
		attr: { 'aria-live': 'polite' },
	})
	private readonly bar = this.contentEl.createEl('progress', {
		cls: ':uno: w-full',
	})

	update({ area, completed, total }: Running) {
		this.setTitle(i18n.t('migration.title'))
		const name = i18n.t(`migration.${area}`)
		this.label.setText(total > 1 ? `${name} · ${completed} / ${total}` : name)
		this.bar.setAttribute('aria-label', name)
		this.bar.max = total
		if (total > 1) this.bar.value = completed
		else this.bar.removeAttribute('value')
	}
}

/** Nested session conversions share the outer import's window. Closing hides it for this batch. */
export function observeMigrations(app: App) {
	const active = new Map<symbol, Running>()
	let modal: MigrationProgressModal | undefined
	let timer: number | undefined
	const reset = () => {
		if (timer !== undefined) window.clearTimeout(timer)
		timer = undefined
		modal?.close()
		modal = undefined
	}
	const subscription = onMigrationProgress().subscribe((event) => {
		if (event.phase === 'finished') active.delete(event.id)
		else active.set(event.id, event)
		const first = active.values().next().value
		if (!first) return reset()
		if (modal) {
			if (first.id === event.id || event.phase === 'finished')
				modal.update(first)
		} else if (timer === undefined) {
			timer = window.setTimeout(() => {
				const current = active.values().next().value
				if (!current) return
				modal = new MigrationProgressModal(app)
				modal.update(current)
				modal.open()
			}, 400)
		}
	})
	return () => {
		subscription.unsubscribe()
		active.clear()
		reset()
	}
}
