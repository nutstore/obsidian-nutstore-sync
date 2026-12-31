import { Notice } from 'obsidian'
import i18n from '../i18n'
import NutstorePlugin from '../index'
import { formatDuration } from '../utils/format-duration'
import { formatRelativeTime } from '../utils/format-relative-time'
import { BaseService } from './service.interface'

export class StatusService extends BaseService {
	private syncStatusBar?: HTMLElement
	private syncStatusButton?: HTMLButtonElement
	private updateInterval?: number
	private retryWaitInterval?: number

	constructor(private plugin: NutstorePlugin) {
		super()
	}

	override onload(): void {
		if (this.syncStatusBar) return
		this.syncStatusBar = this.plugin.addStatusBarItem()
		this.syncStatusButton = this.syncStatusBar.createEl('button', {
			cls: 'ns-sync-status-button',
			attr: { type: 'button', title: i18n.t('sync.showProgressButton') },
		})
		this.syncStatusButton.hidden = true
		this.syncStatusButton.addEventListener('click', () =>
			this.plugin.sync.progress.showProgressModal(),
		)
	}

	public updateSyncStatus(status: {
		text: string
		showNotice?: boolean
	}): void {
		this.stopTimeUpdates()
		this.stopRetryWaitUpdates()
		this.setStatusText(status.text)
		if (status.showNotice) new Notice(status.text)
	}

	public showRetryWait(until: number): void {
		this.stopTimeUpdates()
		this.stopRetryWaitUpdates()
		const update = () => {
			const remainingMs = until - Date.now()
			if (remainingMs <= 0) {
				this.stopRetryWaitUpdates()
				this.setStatusText(i18n.t('sync.retryWaitNow'))
				return
			}
			this.setStatusText(
				i18n.t('sync.retryWait', { time: formatDuration(remainingMs) }),
			)
		}
		update()
		this.retryWaitInterval = window.setInterval(update, 1000)
	}

	public clearRetryWait(): void {
		this.stopRetryWaitUpdates()
	}

	public setLastSyncTime(
		timestamp: number,
		failedCount = 0,
		pendingCount = 0,
	): void {
		this.stopTimeUpdates()
		this.stopRetryWaitUpdates()
		const update = () => {
			const text =
				failedCount > 0
					? i18n.t('sync.completeWithFailed', { failedCount })
					: pendingCount > 0
						? i18n.t('sync.needsAttention', { count: pendingCount })
						: i18n.t('sync.complete')
			this.setStatusText(
				Date.now() - timestamp < 60_000
					? text
					: `${text} (${formatRelativeTime(timestamp)})`,
			)
		}
		update()
		this.updateInterval = window.setInterval(update, 60_000)
	}

	private setStatusText(text: string): void {
		if (!this.syncStatusButton) return
		this.syncStatusButton.setText(text)
		this.syncStatusButton.hidden = !text
	}

	private stopTimeUpdates(): void {
		if (this.updateInterval !== undefined)
			window.clearInterval(this.updateInterval)
		this.updateInterval = undefined
	}

	private stopRetryWaitUpdates(): void {
		if (this.retryWaitInterval !== undefined)
			window.clearInterval(this.retryWaitInterval)
		this.retryWaitInterval = undefined
	}

	override onunload(): void {
		this.stopTimeUpdates()
		this.stopRetryWaitUpdates()
		this.syncStatusBar?.remove()
		this.syncStatusBar = undefined
		this.syncStatusButton = undefined
	}
}
