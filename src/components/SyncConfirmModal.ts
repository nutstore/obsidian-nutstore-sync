import { App, ButtonComponent, Modal, setIcon } from 'obsidian'
import { addClassTokens, removeClassTokens } from '~/utils/class-tokens'
import createId from '~/utils/create-id'
import { ConflictStrategy } from '~/sync/tasks/conflict-resolve.task'
import i18n from '../i18n'
import {
	getConflictStrategyI18nKey,
	getSyncPolicyI18nKey,
	getSyncPolicyNameI18nKey,
	SyncPolicy,
} from '../settings'
import type {
	NutstoreLocalSettings,
	NutstoreSettings,
	SyncSelection,
} from '~/settings/types'
import { renderSyncPolicyRules } from './sync-policy-rules'

export default class SyncConfirmModal extends Modal {
	// Modal.open() owns `selection` for restoring the editor's text selection.
	#syncSelection: SyncSelection
	private readonly optionGroup = createId('sync-confirm')

	constructor(
		app: App,
		private settings: NutstoreSettings,
		localSettings: NutstoreLocalSettings,
		private onConfirm: (selection: SyncSelection) => void,
	) {
		super(app)
		this.#syncSelection = {
			syncPolicy: localSettings.syncPolicy,
			conflictStrategy: settings.conflictStrategy,
		}
	}

	onOpen() {
		this.setTitle(i18n.t('sync.confirmModal.title'))
		const { contentEl } = this
		addClassTokens(this.modalEl, ':uno: sync-confirm-modal')
		addClassTokens(contentEl, ':uno: sync-confirm-modal__content')
		const body = contentEl.createDiv({
			cls: ':uno: sync-confirm-modal__body flex-auto min-h-0 px-6 pt-2 pb-4.5 overflow-y-auto overscroll-contain',
		})
		body.createEl('p', {
			cls: ':uno: sync-confirm-modal__remote mt-0 mb-4 text-[var(--text-muted)] text-size-[var(--font-ui-smaller)] break-words',
			text: i18n.t('sync.confirmModal.remoteDir', {
				dir: this.settings.remoteDir,
			}),
		})
		const options = body.createDiv({
			cls: ':uno: sync-confirm-modal__options grid grid-cols-2 gap-x-6 gap-y-4',
		})
		const controls = options.createDiv({ cls: ':uno: min-w-0' })
		const policies = controls.createEl('fieldset', {
			cls: ':uno: min-w-0 m-0 p-0 border-0',
		})
		policies.createEl('legend', {
			cls: ':uno: m-0 mb-1.75 p-0 text-[var(--text-muted)] text-size-[var(--font-ui-smaller)] font-semibold',
			text: i18n.t('sync.confirmModal.policyTitle'),
		})
		const conflicts = controls.createEl('fieldset', {
			cls: ':uno: sync-confirm-modal__conflicts min-w-0 m-0 mt-4 p-0 border-0',
		})
		conflicts.createEl('legend', {
			cls: ':uno: m-0 mb-1.75 p-0 text-[var(--text-muted)] text-size-[var(--font-ui-smaller)] font-semibold',
			text: i18n.t('sync.confirmModal.conflictTitle'),
		})

		for (const policy of Object.values(SyncPolicy)) {
			const radio = this.createOption(
				policies,
				'policy',
				policy,
				i18n.t(getSyncPolicyNameI18nKey(policy)),
				policy === this.#syncSelection.syncPolicy,
			)
			radio.addEventListener('change', () => {
				if (!radio.checked) return
				this.#syncSelection.syncPolicy = policy
				update()
			})
		}
		for (const strategy of Object.values(ConflictStrategy)) {
			const radio = this.createOption(
				conflicts,
				'conflict',
				strategy,
				i18n.t(
					`settings.conflictStrategy.${getConflictStrategyI18nKey(strategy)}`,
				),
				strategy === this.#syncSelection.conflictStrategy,
			)
			radio.addEventListener('change', () => {
				if (!radio.checked) return
				this.#syncSelection.conflictStrategy = strategy
				update()
			})
		}
		const conflictNote = conflicts.createEl('p', {
			cls: ':uno: min-h-[4.5em] mt-1.75 mx-2 mb-0 text-[var(--text-muted)] text-size-[var(--font-ui-smaller)] leading-[1.5]',
			attr: { 'aria-live': 'polite' },
		})
		const rules = options.createEl('section', {
			cls: ':uno: sync-confirm-modal__rules flex flex-col min-w-0 min-h-0 pl-[23px] border-l border-l-solid border-[var(--background-modifier-border)]',
			attr: { 'aria-live': 'polite' },
		})
		rules.createEl('h3', {
			cls: ':uno: shrink-0 m-0 mb-1.75 text-[var(--text-muted)] text-size-[var(--font-ui-smaller)] font-semibold',
			text: i18n.t('sync.confirmModal.rulesTitle'),
		})
		const ruleContent = rules.createDiv({
			cls: ':uno: sync-confirm-modal__rule-scroll flex-auto min-h-0 overflow-y-auto overscroll-contain pr-1',
		})
		const basis = body.createDiv({
			cls: ':uno: mt-3 pt-2.75 border-t border-t-solid border-[var(--background-modifier-border)] text-[var(--text-muted)] text-size-[var(--font-ui-smaller)]',
		})
		const comparison = basis.createEl('p', { cls: ':uno: m-0 mb-1.25' })
		comparison.createEl('strong', {
			cls: ':uno: mr-2 text-[var(--text-normal)] font-medium',
			text: i18n.t('sync.confirmModal.basisTitle'),
		})
		comparison.createSpan({ text: i18n.t('sync.confirmModal.policyBasis') })
		basis.createEl('p', {
			cls: ':uno: m-0 mb-1.25',
			text: i18n.t('sync.confirmModal.policyRecordNote'),
		})
		const notice = body.createDiv({
			cls: ':uno: flex items-start gap-1.75 mt-2.5 text-[var(--text-warning)] text-size-[var(--font-ui-smaller)]',
		})
		const noticeIcon = notice.createSpan({
			cls: ':uno: shrink-0 mt-0.5 leading-none [&_svg]:size-4',
			attr: { 'aria-hidden': 'true' },
		})
		setIcon(noticeIcon, 'triangle-alert')
		notice.createEl('p', {
			cls: ':uno: m-0',
			text: i18n.t('sync.confirmModal.message'),
		})

		const footer = contentEl.createDiv({
			cls: ':uno: sync-confirm-modal__footer flex shrink-0 items-center justify-between flex-wrap gap-3 px-6 py-3 border-t border-t-solid border-[var(--background-modifier-border)] bg-[var(--background-secondary)]',
		})
		footer.createSpan({
			cls: ':uno: text-[var(--text-muted)] text-size-[var(--font-ui-smaller)]',
			text: i18n.t('sync.confirmModal.scope'),
		})
		const actions = footer.createDiv({
			cls: ':uno: sync-confirm-modal__actions flex flex-wrap justify-end gap-2 ml-auto',
		})
		new ButtonComponent(actions)
			.setButtonText(i18n.t('sync.confirmModal.cancel'))
			.onClick(() => this.close())
		const confirm = new ButtonComponent(actions).setCta().onClick(() => {
			this.close()
			this.onConfirm({ ...this.#syncSelection })
		})
		const update = () => {
			const { syncPolicy, conflictStrategy } = this.#syncSelection
			for (const choice of contentEl.querySelectorAll<HTMLElement>(
				'.sync-confirm-modal__choice',
			)) {
				choice.classList.toggle(
					'sync-confirm-modal__choice--selected',
					choice.querySelector('input')?.checked === true,
				)
			}
			const isTwoWay = syncPolicy === SyncPolicy.TwoWay
			// Reserve the same space so directions, rules and actions never move.
			conflicts.classList.toggle(
				'sync-confirm-modal__conflicts--inactive',
				!isTwoWay,
			)
			conflicts.setAttribute('aria-hidden', String(!isTwoWay))
			conflicts.disabled = !isTwoWay
			conflictNote.setText(
				i18n.t(
					conflictStrategy === ConflictStrategy.NSConflict
						? 'sync.confirmModal.mergeFilesOnly'
						: 'sync.confirmModal.priorityFilesOnly',
				),
			)
			renderSyncPolicyRules(ruleContent, syncPolicy, conflictStrategy)
			ruleContent.scrollTop = 0
			confirm.setButtonText(
				i18n.t(`sync.confirmModal.actions.${getSyncPolicyI18nKey(syncPolicy)}`),
			)
		}
		update()
	}

	private createOption(
		container: HTMLFieldSetElement,
		group: 'policy' | 'conflict',
		value: SyncPolicy | ConflictStrategy,
		text: string,
		checked: boolean,
	) {
		const label = container.createEl('label', {
			cls: ':uno: sync-confirm-modal__choice flex items-center gap-2.25 min-h-8 my-px px-2 py-1 border border-solid border-transparent rounded-[var(--radius-s)] leading-[1.5] hover:bg-[var(--background-modifier-hover)]',
		})
		const radio = label.createEl('input', {
			cls: ':uno: shrink-0 m-0',
			type: 'radio',
			value,
			attr: { name: `${this.optionGroup}-${group}` },
		})
		radio.checked = checked
		label.createSpan({ cls: ':uno: min-w-0 break-words', text })
		return radio
	}

	onClose() {
		this.contentEl.empty()
		removeClassTokens(this.contentEl, ':uno: sync-confirm-modal__content')
		removeClassTokens(this.modalEl, ':uno: sync-confirm-modal')
	}
}
