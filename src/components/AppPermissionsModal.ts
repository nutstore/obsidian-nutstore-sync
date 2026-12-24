import { App, Modal, Notice, Setting } from 'obsidian'
import type { AppStore } from '~/ai/apps/store'
import { appError } from '~/ai/apps/error'
import type { PermissionOperationSignature } from '~/ai/tools/file-operation'
import { getPermissionOperationLabel } from '~/components/AIPermissionModal'
import i18n from '~/i18n'

type AppPermissionsStore = Pick<
	AppStore,
	'readPermissions' | 'revokePermission' | 'clearPermissions'
>

export default class AppPermissionsModal extends Modal {
	private epoch = 0
	private closed = false
	private listEl?: HTMLElement

	constructor(
		app: App,
		private readonly apps: AppPermissionsStore,
		private readonly appId: string,
		appTitle: string,
	) {
		super(app)
		this.setTitle(`${i18n.t('apps.permissions')} · ${appTitle}`)
	}

	onOpen() {
		this.closed = false
		this.listEl = this.contentEl.createDiv({ attr: { 'aria-live': 'polite' } })
		void this.refresh()
	}

	private async refresh() {
		if (this.closed) return
		const epoch = ++this.epoch
		try {
			const permissions = await this.apps.readPermissions(this.appId)
			if (this.closed || epoch !== this.epoch) return
			this.render(permissions.autoApprovedOperations)
		} catch (error) {
			if (!this.closed && epoch === this.epoch) this.renderError(error)
		}
	}

	private render(operations: PermissionOperationSignature[]) {
		const list = this.listEl
		if (!list) return
		list.empty()
		if (!operations.length) {
			list.createEl('p', {
				text: i18n.t('apps.noAutoApprovedPermissions'),
			})
			return
		}
		for (const operation of operations) {
			new Setting(list)
				.setName(getPermissionOperationLabel(operation))
				.addButton((button) =>
					button
						.setButtonText(i18n.t('apps.revokePermission'))
						.onClick(async () => {
							const epoch = this.epoch
							button.setDisabled(true)
							try {
								await this.apps.revokePermission(this.appId, operation)
								if (this.closed || epoch !== this.epoch) return
								await this.refresh()
							} catch (error) {
								if (this.closed || epoch !== this.epoch) return
								new Notice(appError(error))
								button.setDisabled(false)
							}
						}),
				)
		}
		this.renderClearAll(list)
	}

	private renderError(error: unknown) {
		const list = this.listEl
		if (!list) return
		list.empty()
		list.createEl('p', { text: appError(error) })
		this.renderClearAll(list)
	}

	private renderClearAll(container: HTMLElement) {
		new Setting(container).addButton((button) =>
			button
				.setButtonText(i18n.t('apps.clearPermissions'))
				.setClass('mod-warning')
				.onClick(async () => {
					const epoch = this.epoch
					button.setDisabled(true)
					try {
						await this.apps.clearPermissions(this.appId)
						if (this.closed || epoch !== this.epoch) return
						await this.refresh()
					} catch (error) {
						if (this.closed || epoch !== this.epoch) return
						new Notice(appError(error))
						button.setDisabled(false)
					}
				}),
		)
	}

	onClose() {
		this.closed = true
		this.epoch++
		this.listEl = undefined
		this.contentEl.empty()
	}
}
