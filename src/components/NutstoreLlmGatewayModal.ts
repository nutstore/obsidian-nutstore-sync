import createId from '~/utils/create-id'
import { LlmGatewayRequestError } from '@nutstore/sso-js'
import { uniqBy } from 'es-toolkit'
import { ButtonComponent, Modal, Notice, setIcon } from 'obsidian'
import { listModels } from '~/ai/catalog/config'
import type { AIModelModality } from '~/migrations/versioned-types'
import type { MonthlyClaimHint } from '~/services/nutstore-llm-gateway-credits'
import type {
	NutstoreLlmGatewayCreditPackage,
	NutstoreLlmGatewayUsage,
	NutstoreLlmGatewayUsageWindow,
} from '~/services/nutstore-llm-gateway.service'
import { NUTSTORE_LLM_GATEWAY_PROVIDER_ID } from '~/consts'
import i18n from '~/i18n'
import logger from '~/utils/logger'
import type NutstorePlugin from '..'

type NutstoreLlmGatewayTab = 'models' | 'usage'
type RefreshState<T> =
	| { status: 'idle'; latest?: never }
	| { status: 'loading'; latest?: T }
	| { status: 'success'; latest: T }
	| { status: 'error'; latest?: T; message: string }

type RefreshStatus = RefreshState<unknown>['status']

const GATEWAY_PANEL_ID = 'nutstore-llm-gateway-panel'
const GATEWAY_RECHARGE_URL = 'https://ai.jianguoyun.com/'

interface ModelSummary {
	id: string
	name: string
	inputModalities: AIModelModality[]
}

// Model cards describe what the model accepts, so each modality gets a stable
// icon and a localized label instead of the raw schema token.
const INPUT_MODALITY_ICONS: Record<AIModelModality, string> = {
	text: 'type',
	image: 'image',
	audio: 'music',
	video: 'video',
	pdf: 'file-text',
	file: 'paperclip',
}

interface ModelListDiff {
	beforeCount: number
	afterCount: number
	added: ModelSummary[]
	removed: ModelSummary[]
}

function formatNumber(value: number) {
	return new Intl.NumberFormat().format(value)
}

function formatDate(value: string | null | undefined) {
	if (!value) {
		return ''
	}
	const date = new Date(value)
	return Number.isNaN(date.getTime()) ? value : date.toLocaleString()
}

function usedPercentage(remainingPercentage: number, total: number) {
	if (total <= 0) {
		return 0
	}
	if (!Number.isFinite(remainingPercentage)) {
		return 0
	}
	const remaining = Math.min(100, Math.max(0, remainingPercentage))
	return Math.round(100 - remaining)
}

function compareModels(
	before: ModelSummary[],
	after: ModelSummary[],
): ModelListDiff {
	const beforeById = new Map(before.map((model) => [model.id, model]))
	const afterById = new Map(after.map((model) => [model.id, model]))
	const added: ModelSummary[] = []
	const removed: ModelSummary[] = []

	for (const previous of before) {
		const current = afterById.get(previous.id)
		if (!current) {
			removed.push(previous)
		} else if (current.name !== previous.name) {
			removed.push(previous)
			added.push(current)
		}
	}
	for (const current of after) {
		if (!beforeById.has(current.id)) {
			added.push(current)
		}
	}

	return {
		beforeCount: before.length,
		afterCount: after.length,
		added,
		removed,
	}
}

function modelLabel(model: ModelSummary) {
	return model.name && model.name !== model.id
		? `${model.name} (${model.id})`
		: model.id
}

export default class NutstoreLlmGatewayModal extends Modal {
	private readonly moduleScope
	private readonly gateway
	private activeTab: NutstoreLlmGatewayTab = 'usage'
	private usage: RefreshState<{
		value: NutstoreLlmGatewayUsage
		updatedAt: number
	}> = { status: 'idle' }
	private models: RefreshState<{ diff: ModelListDiff; updatedAt: number }> = {
		status: 'idle',
	}
	private claim:
		{ status: 'idle' | 'loading' } | { status: 'error'; message: string } = {
		status: 'idle',
	}
	private active = false

	constructor(
		private plugin: NutstorePlugin,
		private onModelsUpdated: () => Promise<void> | void,
	) {
		super(plugin.app)
		this.moduleScope = plugin.ai.lifecycle.scope
		this.gateway = plugin.ai.gateway
		this.moduleScope.ownModal(this)
	}

	onOpen() {
		this.active = true
		this.titleEl.setText(i18n.t('settings.ai.nutstoreLlmGateway.usage.title'))
		this.modalEl.addClass('nutstore-llm-gateway-modal', 'mod-lg')
		this.contentEl.addClass('nutstore-llm-gateway-modal__content')
		void this.loadUsage()
	}

	private get isBusy() {
		return (
			this.usage.status === 'loading' ||
			this.models.status === 'loading' ||
			this.claim.status === 'loading'
		)
	}

	private getCurrentModels(): ModelSummary[] {
		const provider =
			this.plugin.settings.ai.providers[NUTSTORE_LLM_GATEWAY_PROVIDER_ID]
		return listModels(provider)
			.map((model) => ({
				id: model.id,
				name: model.name.trim() || model.id,
				inputModalities: [...model.modalities.input],
			}))
			.sort((left, right) => left.id.localeCompare(right.id))
	}

	private selectTab(tab: NutstoreLlmGatewayTab) {
		if (this.isBusy && tab !== this.activeTab) {
			return
		}
		this.activeTab = tab
		this.render()
		this.focusTab(tab)
	}

	private focusTab(tab: NutstoreLlmGatewayTab) {
		this.contentEl
			.querySelector<HTMLButtonElement>(`[data-nutstore-tab="${tab}"]`)
			?.focus()
	}

	private handleTabKeydown(event: KeyboardEvent, tab: NutstoreLlmGatewayTab) {
		if (this.isBusy) {
			return
		}
		let nextTab: NutstoreLlmGatewayTab | undefined
		if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
			nextTab = tab === 'usage' ? 'models' : 'usage'
		} else if (event.key === 'Home') {
			nextTab = 'usage'
		} else if (event.key === 'End') {
			nextTab = 'models'
		}
		if (!nextTab) {
			return
		}
		event.preventDefault()
		this.selectTab(nextTab)
	}

	private async loadUsage() {
		if (this.isBusy) return
		const { latest } = this.usage
		this.usage = { status: 'loading', latest }
		this.render()
		try {
			const value = await this.gateway.getUsage()
			this.usage = {
				status: 'success',
				latest: { value, updatedAt: Date.now() },
			}
		} catch (error) {
			if (this.moduleScope.signal.aborted) return
			this.usage = {
				status: 'error',
				latest,
				message:
					error instanceof Error
						? error.message
						: i18n.t('settings.ai.nutstoreLlmGateway.usage.loadFailed'),
			}
		}
		this.render()
	}

	private async claimMonthlyCredit(
		claim: Extract<MonthlyClaimHint, { status: 'not_claimed' }>,
	) {
		if (this.isBusy || this.usage.status !== 'success') return
		const { value } = this.usage.latest
		this.claim = { status: 'loading' }
		this.render()
		try {
			const { receipt, available_credit } =
				await this.gateway.claimMonthlyCredit(claim)
			this.claim = { status: 'idle' }
			this.usage = {
				status: 'success',
				latest: {
					value: {
						...value,
						available_credit,
						monthly_claim: {
							status: 'claimed',
							claim_month: receipt.claim_month,
						},
					},
					updatedAt: Date.now(),
				},
			}
			new Notice(
				i18n.t(
					receipt.debt_repaid_credit > 0
						? 'settings.ai.nutstoreLlmGateway.usage.claimedWithDebt'
						: 'settings.ai.nutstoreLlmGateway.usage.claimed',
					{
						credited: formatNumber(receipt.credited_credit),
						repaid: formatNumber(receipt.debt_repaid_credit),
					},
				),
			)
			if (this.active) await this.loadUsage()
		} catch (error) {
			if (this.moduleScope.signal.aborted) return
			const status =
				error instanceof LlmGatewayRequestError ? error.status : undefined
			const expired =
				error instanceof LlmGatewayRequestError &&
				error.code === 'claim_month_expired'
			this.claim = {
				status: 'error',
				message: i18n.t(
					expired
						? 'settings.ai.nutstoreLlmGateway.errors.claimMonthExpired'
						: status === 401
							? 'settings.ai.nutstoreLlmGateway.errors.claimReauthorize'
							: status === 403 || status === 503
								? 'settings.ai.nutstoreLlmGateway.errors.claimUnavailable'
								: 'settings.ai.nutstoreLlmGateway.errors.claimFailed',
				),
			}
			if (expired && this.active) await this.loadUsage()
		}
		this.render()
	}

	private async updateModels() {
		if (this.isBusy) return
		const previousModels = this.getCurrentModels()
		let { latest } = this.models
		this.models = { status: 'loading', latest }
		this.render()
		try {
			const refreshed = await this.gateway.refreshModels({
				removeOnAuthError: true,
			})
			if (refreshed) {
				latest = {
					diff: compareModels(previousModels, this.getCurrentModels()),
					updatedAt: Date.now(),
				}
			}
			await this.onModelsUpdated()
			this.models =
				refreshed && latest
					? { status: 'success', latest }
					: {
							status: 'error',
							latest,
							message: i18n.t(
								'settings.ai.nutstoreLlmGateway.errors.authorizationRequired',
							),
						}
		} catch (error) {
			if (this.moduleScope.signal.aborted) return
			logger.error(error)
			this.models = {
				status: 'error',
				latest,
				message:
					error instanceof Error
						? error.message
						: i18n.t('settings.ai.nutstoreLlmGateway.errors.refreshFailed'),
			}
		}
		this.render()
	}

	private render() {
		if (this.moduleScope.signal.aborted) return
		if (!this.active) {
			return
		}
		const { contentEl } = this
		contentEl.empty()
		const container = contentEl.createDiv({
			cls: ':uno: flex flex-col w-full h-full min-w-0 min-h-0 gap-3.5',
		})
		const tabList = container.createDiv({
			cls: ':uno: flex shrink-0 gap-1 border-b border-b-solid border-[var(--background-modifier-border)]',
		})
		tabList.setAttribute('role', 'tablist')
		this.titleEl.id ||= createId('accessible-label')
		tabList.setAttribute('aria-labelledby', this.titleEl.id)
		this.renderTab(tabList, 'usage')
		this.renderTab(tabList, 'models')

		const panel = container.createDiv({
			cls: ':uno: flex flex-1 flex-col min-w-0 min-h-0 gap-3.5 overflow-y-auto overscroll-contain',
		})
		panel.setAttribute('role', 'tabpanel')
		panel.setAttribute('id', GATEWAY_PANEL_ID)
		panel.setAttribute(
			'aria-labelledby',
			`nutstore-llm-gateway-tab-${this.activeTab}`,
		)
		if (this.activeTab === 'models') {
			this.renderModels(panel)
		} else {
			this.renderUsage(panel)
		}
	}

	private renderTab(parent: HTMLElement, tab: NutstoreLlmGatewayTab) {
		const selected = this.activeTab === tab
		const button = new ButtonComponent(parent)
			.setButtonText(i18n.t(`settings.ai.nutstoreLlmGateway.tabs.${tab}`))
			.setDisabled(this.isBusy && !selected)
			.onClick(() => this.selectTab(tab))
		button.buttonEl.addClass('nutstore-llm-gateway__tab')
		if (selected) {
			button.buttonEl.addClass('is-active')
		}
		button.buttonEl.setAttribute('id', `nutstore-llm-gateway-tab-${tab}`)
		button.buttonEl.setAttribute('role', 'tab')
		button.buttonEl.setAttribute('aria-selected', String(selected))
		button.buttonEl.setAttribute('aria-controls', GATEWAY_PANEL_ID)
		button.buttonEl.setAttribute('tabindex', selected ? '0' : '-1')
		button.buttonEl.setAttribute('data-nutstore-tab', tab)
		button.buttonEl.addEventListener('keydown', (event) =>
			this.handleTabKeydown(event, tab),
		)
	}

	private renderModels(parent: HTMLElement) {
		const models = this.getCurrentModels()
		const toolbar = parent.createDiv({
			cls: ':uno: flex items-start justify-between gap-3',
		})
		this.renderPanelHeading(
			toolbar,
			i18n.t('settings.ai.nutstoreLlmGateway.models.available'),
			this.models.latest?.updatedAt,
			'settings.ai.nutstoreLlmGateway.models.updatedAt',
			models.length,
		)
		const actions = toolbar.createDiv({
			cls: ':uno: flex flex-wrap justify-end gap-1.5',
		})
		const refreshButton = new ButtonComponent(actions)
			.setButtonText(this.getModelRefreshButtonText())
			.setIcon(this.getRefreshIcon(this.models.status, 'refresh-cw'))
			.setDisabled(this.isBusy)
			.onClick(() => void this.updateModels())
		this.setRefreshButtonState(refreshButton.buttonEl, this.models.status)

		if (this.models.status === 'error') {
			parent
				.createDiv({
					cls: ':uno: text-[var(--text-error)] text-size-[var(--font-ui-small)]',
					text: this.models.message,
				})
				.setAttribute('role', 'alert')
		}
		if (this.models.status === 'success') {
			const { diff } = this.models.latest
			if (diff.added.length || diff.removed.length)
				this.renderModelDiff(parent, diff)
		}

		if (!models.length) {
			parent.createDiv({
				cls: ':uno: p-4 text-[var(--text-muted)] text-center',
				text: i18n.t('settings.ai.nutstoreLlmGateway.models.empty'),
			})
			return
		}
		const grid = parent.createDiv({
			cls: ':uno: grid grid-cols-1 gap-2 content-start',
		})
		grid.setAttribute('role', 'list')
		for (const model of models) {
			this.renderModelCard(grid, model)
		}
	}

	private renderModelCard(parent: HTMLElement, model: ModelSummary) {
		const card = parent.createDiv({
			cls: ':uno: nutstore-llm-models__card flex min-w-0 items-center justify-between gap-4 px-3.5 py-2.5 border border-solid border-[var(--background-modifier-border)] rounded-[var(--radius-m)] bg-[var(--background-secondary)]',
		})
		card.setAttribute('role', 'listitem')

		const identity = card.createDiv({
			cls: ':uno: flex min-w-0 flex-auto flex-col gap-0.5',
		})
		identity.createDiv({
			cls: ':uno: min-w-0 text-size-[var(--font-ui-medium)] font-semibold leading-[1.35] break-words',
			text: model.name,
		})
		identity
			.createEl('code', {
				cls: ':uno: nutstore-llm-models__id min-w-0 text-[var(--text-muted)] font-mono text-size-[var(--font-ui-smaller)] leading-[1.35] break-words',
				text: model.id,
			})
			.setAttribute('title', model.id)

		const modalities = card.createDiv({
			cls: ':uno: nutstore-llm-models__modalities flex min-w-0 flex-[0_1_auto] flex-wrap items-center justify-end gap-1.5 max-w-[60%]',
		})
		modalities.setAttribute(
			'aria-label',
			i18n.t('settings.ai.model.inputModalities'),
		)
		if (!model.inputModalities.length) {
			modalities.createSpan({
				cls: ':uno: text-[var(--text-faint)]',
				text: '—',
			})
			return
		}
		// Render from the least common capability to text so the primary
		// text chip anchors the card's trailing edge.
		for (let index = model.inputModalities.length - 1; index >= 0; index--) {
			const modality = model.inputModalities[index]
			const chip = modalities.createSpan({
				cls: `:uno: nutstore-llm-models__modality nutstore-llm-models__modality--${modality} inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-size-[var(--font-ui-smaller)] leading-[1.5] whitespace-nowrap`,
			})
			const icon = chip.createSpan({
				cls: ':uno: inline-flex text-inherit [&_svg]:w-[0.8rem] [&_svg]:h-[0.8rem]',
			})
			icon.setAttribute('aria-hidden', 'true')
			setIcon(icon, INPUT_MODALITY_ICONS[modality])
			chip.createSpan({
				text: i18n.t(
					`settings.ai.nutstoreLlmGateway.models.modalities.${modality}`,
				),
			})
		}
	}

	private getModelRefreshButtonText() {
		switch (this.models.status) {
			case 'loading':
				return i18n.t('settings.ai.nutstoreLlmGateway.usage.updatingModels')
			case 'success':
				return i18n.t('settings.ai.nutstoreLlmGateway.models.refreshed')
			default:
				return i18n.t('settings.ai.nutstoreLlmGateway.refreshModels')
		}
	}

	private getUsageRefreshButtonText() {
		switch (this.usage.status) {
			case 'loading':
				return i18n.t('settings.ai.nutstoreLlmGateway.usage.refreshing')
			case 'success':
				return i18n.t('settings.ai.nutstoreLlmGateway.usage.refreshed')
			default:
				return i18n.t('settings.ai.nutstoreLlmGateway.usage.refresh')
		}
	}

	private getRefreshIcon(status: RefreshStatus, idleIcon: string) {
		if (status === 'loading') {
			return 'refresh-cw'
		}
		if (status === 'success') {
			return 'check'
		}
		if (status === 'error') {
			return 'circle-alert'
		}
		return idleIcon
	}

	private setRefreshButtonState(
		button: HTMLButtonElement,
		status: RefreshStatus,
	) {
		button.addClass('connection-button')
		button.addClass('nutstore-llm-usage__refresh-button')
		if (status === 'loading') {
			button.addClass('nutstore-llm-usage__refresh-button--loading')
		} else if (status === 'success') {
			button.addClass('success')
		} else if (status === 'error') {
			button.addClass('error')
		}
	}

	private renderModelDiff(parent: HTMLElement, diff: ModelListDiff) {
		const section = parent.createDiv({
			cls: ':uno: overflow-hidden border border-solid border-[var(--background-modifier-border)] rounded-[var(--radius-m)]',
		})
		const heading = section.createDiv({
			cls: ':uno: flex items-center justify-between gap-3 px-3 py-2 bg-[var(--background-secondary)]',
		})
		heading.createDiv({
			cls: ':uno: m-0 text-size-[var(--font-ui-small)] font-semibold',
			text: i18n.t('settings.ai.nutstoreLlmGateway.models.changes'),
		})
		heading.createDiv({
			cls: ':uno: text-[var(--text-muted)] font-mono text-size-[var(--font-ui-small)]',
			text: i18n.t('settings.ai.nutstoreLlmGateway.models.diffSummary', {
				added: diff.added.length,
				removed: diff.removed.length,
			}),
		})
		const hunk = section.createDiv({
			cls: ':uno: overflow-hidden font-mono text-size-[var(--font-ui-small)] leading-[1.6]',
		})
		hunk.createDiv({
			cls: ':uno: px-3 py-1 bg-[var(--background-secondary-alt)] text-[var(--text-muted)]',
			text: `@@ -${diff.beforeCount} +${diff.afterCount} @@`,
		})
		for (const model of diff.removed) {
			this.renderModelDiffLine(hunk, 'remove', model)
		}
		for (const model of diff.added) {
			this.renderModelDiffLine(hunk, 'add', model)
		}
	}

	private renderModelDiffLine(
		parent: HTMLElement,
		kind: 'add' | 'remove',
		model: ModelSummary,
	) {
		const line = parent.createDiv({
			cls: `:uno: nutstore-llm-models__diff-line--${kind} grid grid-cols-[2rem_minmax(0,1fr)] gap-1 px-3 py-0.5`,
		})
		line.createSpan({
			cls: ':uno: nutstore-llm-models__diff-marker text-center',
			text: kind === 'add' ? '+' : '−',
		})
		line.createSpan({
			cls: ':uno: min-w-0 break-words',
			text: modelLabel(model),
		})
	}

	private renderPanelHeading(
		toolbar: HTMLElement,
		title: string,
		updatedAt: number | undefined,
		updatedAtKey:
			| 'settings.ai.nutstoreLlmGateway.usage.updatedAt'
			| 'settings.ai.nutstoreLlmGateway.models.updatedAt',
		count?: number,
	) {
		const heading = toolbar.createDiv({
			cls: ':uno: flex flex-1 flex-col items-start min-w-0 gap-0.5',
		})
		const titleRow = heading.createDiv({
			cls: ':uno: flex min-w-0 items-center gap-2',
		})
		titleRow.createDiv({
			cls: ':uno: text-size-[var(--font-ui-medium)] font-semibold',
			text: title,
		})
		if (count !== undefined) {
			titleRow.createDiv({
				cls: ':uno: px-1.5 rounded-full bg-[var(--background-modifier-hover)] text-[var(--text-muted)] text-size-[var(--font-ui-smaller)] font-medium leading-[1.6]',
				text: i18n.t('settings.ai.nutstoreLlmGateway.models.count', {
					count,
				}),
			})
		}
		if (updatedAt) {
			heading.createDiv({
				cls: ':uno: min-w-0 text-[var(--text-muted)] text-size-[var(--font-ui-small)]',
				text: i18n.t(updatedAtKey, {
					time: new Date(updatedAt).toLocaleTimeString(),
				}),
			})
		}
	}

	private renderUsage(parent: HTMLElement) {
		const toolbar = parent.createDiv({
			cls: ':uno: flex items-start justify-between gap-3',
		})
		this.renderPanelHeading(
			toolbar,
			i18n.t('settings.ai.nutstoreLlmGateway.usage.overviewTitle'),
			this.usage.latest?.updatedAt,
			'settings.ai.nutstoreLlmGateway.usage.updatedAt',
		)
		const actions = toolbar.createDiv({
			cls: ':uno: flex flex-wrap justify-end gap-1.5',
		})
		actions.createEl('a', {
			cls: ':uno: external-link inline-flex items-center self-center whitespace-nowrap',
			text: i18n.t('settings.ai.nutstoreLlmGateway.usage.recharge'),
			href: GATEWAY_RECHARGE_URL,
			attr: { target: '_blank', rel: 'noopener noreferrer' },
		})
		const refreshButton = new ButtonComponent(actions)
			.setButtonText(this.getUsageRefreshButtonText())
			.setIcon(this.getRefreshIcon(this.usage.status, 'refresh-cw'))
			.setDisabled(this.isBusy)
			.onClick(() => void this.loadUsage())
		this.setRefreshButtonState(refreshButton.buttonEl, this.usage.status)

		const usage = this.usage.latest?.value
		if (this.usage.status === 'error') {
			parent
				.createDiv({
					cls: usage
						? ':uno: text-[var(--text-error)] text-size-[var(--font-ui-small)]'
						: ':uno: p-4 text-[var(--text-error)] text-center',
					text: this.usage.message,
				})
				.setAttribute('role', 'alert')
		}
		if (this.claim.status === 'error') {
			parent.createDiv({
				cls: ':uno: text-[var(--text-error)] text-size-[var(--font-ui-small)]',
				text: this.claim.message,
				attr: { role: 'alert' },
			})
		}
		if (!usage && this.usage.status === 'loading') {
			parent.createDiv({
				cls: ':uno: p-4 text-[var(--text-muted)] text-center',
				text: i18n.t('settings.ai.nutstoreLlmGateway.usage.loading'),
			})
		}
		if (!usage) return

		const claim = usage.monthly_claim
		if (claim?.status === 'not_claimed' && this.usage.status === 'success') {
			const row = parent.createDiv({
				cls: ':uno: flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 rounded-[var(--radius-m)] bg-[var(--background-secondary)]',
			})
			row.createSpan({
				text:
					claim.claimable_credit === null
						? i18n.t('settings.ai.nutstoreLlmGateway.usage.claimPossible')
						: i18n.t('settings.ai.nutstoreLlmGateway.usage.claimEstimate', {
								credit: formatNumber(claim.claimable_credit),
							}),
			})
			new ButtonComponent(row)
				.setButtonText(
					i18n.t(
						this.claim.status === 'loading'
							? 'settings.ai.nutstoreLlmGateway.usage.claiming'
							: 'settings.ai.nutstoreLlmGateway.usage.claim',
					),
				)
				.setDisabled(this.isBusy)
				.onClick(() => void this.claimMonthlyCredit(claim))
		}

		const creditUsage = usage.credit_usage
		const bonusPackages = uniqBy(
			[
				...(creditUsage?.bonus_packages ?? []),
				...(creditUsage?.grant_packages ?? []),
			],
			(creditPackage) => creditPackage.package_id,
		).filter((creditPackage) => creditPackage.status === 'active')
		const legacyMonthlyPackage = claim ? undefined : creditUsage?.monthly
		const topupPackages = creditUsage?.topup_packages?.filter(
			(creditPackage) => creditPackage.status === 'active',
		)
		const hasAvailableCredit = typeof usage.available_credit === 'number'
		const hasUsage =
			hasAvailableCredit ||
			!!usage.unbilled_requests ||
			!!legacyMonthlyPackage ||
			bonusPackages.length > 0 ||
			(topupPackages?.length ?? 0) > 0
		if (!hasUsage) {
			parent.createDiv({
				cls: ':uno: p-4 text-[var(--text-muted)] text-center',
				text: i18n.t('settings.ai.nutstoreLlmGateway.usage.empty'),
			})
			return
		}

		const overview = parent.createDiv({
			cls: ':uno: overflow-hidden border border-solid border-[var(--background-modifier-border)] rounded-[var(--radius-m)] bg-[var(--background-secondary)]',
		})
		if (hasAvailableCredit) {
			const summary = overview.createDiv({
				cls: ':uno: nutstore-llm-usage__summary flex items-center justify-between gap-3 px-4 py-3',
			})
			summary.createDiv({
				cls: ':uno: font-semibold',
				text: i18n.t('settings.ai.nutstoreLlmGateway.usage.availableCredit'),
			})
			summary.createDiv({
				cls: ':uno: text-[var(--interactive-accent)] text-size-[var(--font-ui-large)] font-bold',
				text: formatNumber(usage.available_credit!),
			})
		}
		const details = overview.createDiv({
			cls: ':uno: nutstore-llm-usage__details flex flex-col',
		})
		if (usage.unbilled_requests) {
			const section = this.createSection(
				details,
				i18n.t('settings.ai.nutstoreLlmGateway.usage.requestLimit'),
			)
			this.renderWindow(section, usage.unbilled_requests)
		}
		if (legacyMonthlyPackage) {
			const section = this.createSection(
				details,
				i18n.t('settings.ai.nutstoreLlmGateway.usage.monthly'),
			)
			this.renderCreditPackage(section, legacyMonthlyPackage)
		}
		this.renderCreditPackages(
			details,
			bonusPackages,
			'settings.ai.nutstoreLlmGateway.usage.grant',
		)
		this.renderCreditPackages(
			details,
			topupPackages,
			'settings.ai.nutstoreLlmGateway.usage.topup',
		)
	}

	private createSection(parent: HTMLElement, title: string) {
		const section = parent.createDiv({
			cls: ':uno: flex flex-col gap-1 px-4 py-2.5 border-b border-b-solid border-[var(--background-modifier-border)] last:border-b-0',
		})
		section.createDiv({
			cls: ':uno: m-0 text-size-[var(--font-ui-small)] font-semibold',
			text: title,
		})
		return section
	}

	private renderWindow(
		parent: HTMLElement,
		window: NutstoreLlmGatewayUsageWindow,
	) {
		const usedPercent = usedPercentage(
			window.remaining_percentage,
			window.limit,
		)
		const card = parent.createDiv({
			cls: ':uno: nutstore-llm-usage__card flex flex-col gap-1.5 pt-0.5 pb-1.5',
		})
		this.renderProgress(card, usedPercent)
		const metrics = card.createDiv({
			cls: ':uno: flex flex-wrap items-center justify-between gap-3',
		})
		metrics.createDiv({
			cls: ':uno: text-size-[var(--font-ui-small)] font-medium',
			text: i18n.t('settings.ai.nutstoreLlmGateway.usage.requestCount', {
				used: formatNumber(window.used),
				total: formatNumber(window.limit),
			}),
		})
		metrics.createDiv({
			cls: ':uno: text-[var(--text-muted)] text-size-[var(--font-ui-small)]',
			text: i18n.t('settings.ai.nutstoreLlmGateway.usage.usedPercent', {
				percent: usedPercent,
			}),
		})
		if (window.next_reset_at) {
			card.createDiv({
				cls: ':uno: text-[var(--text-muted)] text-size-[var(--font-ui-small)] leading-[1.35]',
				text: i18n.t('settings.ai.nutstoreLlmGateway.usage.resetsAt', {
					time: formatDate(window.next_reset_at),
				}),
			})
		}
	}

	private renderCreditPackages(
		container: HTMLElement,
		packages: NutstoreLlmGatewayCreditPackage[] | undefined,
		labelKey:
			| 'settings.ai.nutstoreLlmGateway.usage.grant'
			| 'settings.ai.nutstoreLlmGateway.usage.topup',
	) {
		if (!packages?.length) {
			return
		}
		const section = this.createSection(container, i18n.t(labelKey))
		for (const creditPackage of packages) {
			this.renderCreditPackage(section, creditPackage)
		}
	}

	private renderCreditPackage(
		parent: HTMLElement,
		creditPackage: NutstoreLlmGatewayCreditPackage,
	) {
		const used = creditPackage.used_credit
		const usedPercent =
			used === null
				? undefined
				: usedPercentage(
						creditPackage.remaining_percentage,
						creditPackage.total_credit,
					)
		const card = parent.createDiv({
			cls: ':uno: nutstore-llm-usage__card flex flex-col gap-1.5 pt-0.5 pb-1.5',
		})
		if (usedPercent !== undefined) this.renderProgress(card, usedPercent)
		const metrics = card.createDiv({
			cls: ':uno: flex flex-wrap items-center justify-between gap-3',
		})
		metrics.createDiv({
			cls: ':uno: text-size-[var(--font-ui-small)] font-medium',
			text: i18n.t('settings.ai.nutstoreLlmGateway.usage.creditAmount', {
				used: used === null ? '—' : formatNumber(used),
				total: formatNumber(creditPackage.total_credit),
			}),
		})
		if (usedPercent !== undefined) {
			metrics.createDiv({
				cls: ':uno: text-[var(--text-muted)] text-size-[var(--font-ui-small)]',
				text: i18n.t('settings.ai.nutstoreLlmGateway.usage.usedPercent', {
					percent: usedPercent,
				}),
			})
		}
		if (creditPackage.expires_at) {
			card.createDiv({
				cls: ':uno: text-[var(--text-muted)] text-size-[var(--font-ui-small)] leading-[1.35]',
				text: i18n.t('settings.ai.nutstoreLlmGateway.usage.expiresAt', {
					time: formatDate(creditPackage.expires_at),
				}),
			})
		}
	}

	private renderProgress(parent: HTMLElement, percent: number) {
		const bar = parent.createDiv({
			cls: ':uno: relative h-[0.55rem] overflow-hidden rounded-full bg-[var(--background-primary)]',
		})
		bar.setAttribute('role', 'progressbar')
		bar.setAttribute('aria-valuemin', '0')
		bar.setAttribute('aria-valuemax', '100')
		bar.setAttribute('aria-valuenow', String(percent))
		const label = bar.createSpan({ attr: { hidden: '' } })
		label.id = createId('accessible-label')
		label.setText(
			i18n.t('settings.ai.nutstoreLlmGateway.usage.usedPercent', {
				percent,
			}),
		)
		bar.setAttribute('aria-labelledby', label.id)
		const fill = bar.createDiv({
			cls: ':uno: absolute inset-y-0 left-0 rounded-[inherit] bg-[var(--interactive-accent)] transition-[width] duration-250 ease',
		})
		fill.style.width = `${percent}%`
	}

	onClose() {
		this.active = false
		this.contentEl.empty()
		this.contentEl.removeClass('nutstore-llm-gateway-modal__content')
		this.modalEl.removeClass('nutstore-llm-gateway-modal', 'mod-lg')
	}
}
