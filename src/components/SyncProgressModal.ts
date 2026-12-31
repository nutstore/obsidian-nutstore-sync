import createId from '~/utils/create-id'
import { ButtonComponent, Modal, Notice, Platform, setIcon } from 'obsidian'
import { Subscription } from 'rxjs'
import {
	addClassTokens,
	removeClassTokens,
	toggleClassTokens,
} from '~/utils/class-tokens'
import { describeSyncRunError } from '~/utils/describe-sync-error'
import {
	formatTaskDisplayPath,
	getSkipReasonText,
	getTaskLabel,
	type TaskKind,
} from '~/utils/get-task-name'
import { compileFilterRules } from '~/utils/glob-match'
import type { FilterPathTarget } from '~/utils/filter-rules'
import { formatDuration } from '~/utils/format-duration'
import { getSyncPreparationText } from '~/utils/sync-preparation-text'
import {
	applyIgnoreButtonState,
	areTargetsExcluded,
	executeIgnoreTargets,
	getTaskIgnoreTargets,
	type SyncFilterRuleController,
} from './sync-filter-ignore'
import NutstorePlugin from '..'
import {
	emitCancelSync,
	onSyncUpdateMtimeProgress,
	type SyncPreparationProgress,
} from '../events'
import i18n from '../i18n'
import {
	isSyncRunActive,
	type SyncRunSnapshot,
	type SyncRunStatus,
	type SyncTaskRecord,
	type SyncTaskRef,
} from '../services/progress.service'

const TASK_ICONS: Record<TaskKind, string> = {
	cleanRecord: 'archive-x',
	initialCheck: 'search',
	merge: 'git-merge',
	filenameError: 'refresh-cw-off',
	createLocalDir: 'folder-plus',
	createRemoteDir: 'folder-plus',
	createRemoteDirs: 'folder-plus',
	moveRemote: 'arrow-right',
	download: 'arrow-down-narrow-wide',
	upload: 'arrow-up-narrow-wide',
	removeLocal: 'trash',
	removeRemote: 'trash',
	removeRemoteRecursively: 'trash',
	skip: 'chevron-last',
	noop: 'arrow-left-right',
	sync: 'arrow-left-right',
}

const STATUS_TONES = [
	'preparing',
	'syncing',
	'complete',
	'warning',
	'error',
	'cancelled',
] as const

/** How each run status presents; exhaustive, so a new status must pick a look. */
const STATUS_VIEWS: Record<
	SyncRunStatus,
	{
		tone: (typeof STATUS_TONES)[number]
		icon: string
		title: (run: SyncRunSnapshot) => string
	}
> = {
	preparing: {
		tone: 'preparing',
		icon: 'loader-circle',
		title: () => i18n.t('sync.progressTitle'),
	},
	syncing: {
		tone: 'syncing',
		icon: 'refresh-cw',
		title: () => i18n.t('sync.syncingFiles'),
	},
	cancelling: {
		tone: 'syncing',
		icon: 'loader-circle',
		title: () => i18n.t('sync.syncingFiles'),
	},
	complete: {
		tone: 'complete',
		icon: 'circle-check-big',
		title: () => i18n.t('sync.progressCompleteTitle'),
	},
	partialScan: {
		tone: 'warning',
		icon: 'triangle-alert',
		title: () => i18n.t('sync.partialScanTitle'),
	},
	failedTasks: {
		tone: 'warning',
		icon: 'triangle-alert',
		title: ({ failedCount }) =>
			i18n.t('sync.completeWithFailed', { failedCount }),
	},
	needsAttention: {
		tone: 'warning',
		icon: 'circle-help',
		title: ({ pendingCount }) =>
			i18n.t('sync.needsAttention', { count: pendingCount ?? 0 }),
	},
	error: {
		tone: 'error',
		icon: 'circle-x',
		title: () => i18n.t('sync.failedStatus'),
	},
	cancelled: {
		tone: 'cancelled',
		icon: 'circle-stop',
		title: () => i18n.t('sync.cancelled'),
	},
}

export default class SyncProgressModal extends Modal {
	private progressTitle!: HTMLElement
	private statusIcon!: HTMLDivElement
	private statusSection!: HTMLDivElement
	private statusMessage!: HTMLDivElement
	private retryWaitHint!: HTMLDivElement
	private scanIssuesSummary!: HTMLDivElement
	private scanIssuesText!: HTMLSpanElement
	private scanIssuesButton!: ButtonComponent
	private conflictCopySummary!: HTMLDivElement
	private conflictCopyText!: HTMLSpanElement
	private conflictCopyButton!: ButtonComponent
	private progressCard!: HTMLDivElement
	private progressBar!: HTMLDivElement
	private progressText!: HTMLDivElement
	private progressLabel!: HTMLDivElement
	private progressTrack!: HTMLDivElement
	private progressHint!: HTMLDivElement
	private largeUploadHint!: HTMLDivElement
	private scanStats!: HTMLDivElement
	private scannedCount!: HTMLDivElement
	private queuedCount!: HTMLDivElement
	private discoveredCount!: HTMLDivElement
	private currentFile!: HTMLDivElement
	private filesList!: HTMLDivElement
	private filesSection!: HTMLDivElement
	/** What `filesList` currently shows, so updates only add what is new. */
	private renderedRecords?: readonly SyncTaskRecord[]
	private renderedCount = 0
	private failuresFirst = false
	private inFlightRow: HTMLElement | null = null
	private isOpen = false
	private ignoreRows: Array<{
		targets: FilterPathTarget[]
		button: HTMLButtonElement
		pending: boolean
	}> = []
	private updateMtimeSubscription: Subscription
	private retryCountdownTimer?: number
	private stopButtonComponent!: ButtonComponent
	private hideButtonComponent!: ButtonComponent

	private cacheProgressBar!: HTMLDivElement
	private cacheProgressText!: HTMLDivElement
	private cacheCurrentOperation!: HTMLDivElement
	private cacheProgressSection!: HTMLDivElement

	constructor(
		private plugin: NutstorePlugin,
		private closeCallback?: () => void,
	) {
		super(plugin.app)
		this.updateMtimeSubscription = onSyncUpdateMtimeProgress().subscribe(
			(progress) => {
				if (this.plugin.sync.progress.isShowingRetainedRun()) return
				this.updateCacheProgress(progress.total, progress.completed)
			},
		)
	}

	public update(): void {
		if (
			!this.progressTitle ||
			!this.statusIcon ||
			!this.statusSection ||
			!this.statusMessage ||
			!this.retryWaitHint ||
			!this.progressBar ||
			!this.progressText ||
			!this.progressLabel ||
			!this.currentFile ||
			!this.filesList ||
			this.stopButtonComponent === undefined ||
			this.hideButtonComponent === undefined
		) {
			return
		}

		// The modal is only opened once a run exists; a late tick after the
		// service dropped it has nothing left to show.
		const run = this.plugin.sync.progress.modalRun
		if (!run) return
		const { preparation, status: state } = run
		const preparationText = preparation
			? getSyncPreparationText(preparation)
			: null

		if (
			Platform.isMobile &&
			run.hasLargeUploads &&
			this.plugin.settings.skipLargeFiles.maxSize.trim() === ''
		) {
			this.largeUploadHint.show()
		} else {
			this.largeUploadHint.hide()
		}

		// Only a finished run carries scan issues; a new run starts with none.
		const scanIssueCount = run.scanIssues.length
		this.scanIssuesSummary.toggle(scanIssueCount > 0)
		if (scanIssueCount > 0) {
			this.scanIssuesText.setText(
				i18n.t('scanIssues.summary', { count: scanIssueCount }),
			)
			// Per update, so a language change while the view is open applies here too.
			this.scanIssuesButton.setButtonText(i18n.t('scanIssues.view'))
		}

		const conflictCopyCount = run.conflictCopyCount ?? 0
		this.conflictCopySummary.toggle(conflictCopyCount > 0)
		if (conflictCopyCount > 0) {
			this.conflictCopyText.setText(
				i18n.t('conflictResolver.syncNotice', { count: conflictCopyCount }),
			)
			this.conflictCopyButton.setButtonText(
				i18n.t('conflictResolver.syncNoticeAction'),
			)
		}

		this.updateHeader(run, preparationText?.operation)
		this.updateControls(state)
		this.modalEl.dataset.state = state
		this.progressCard.toggle(state !== 'error' || run.total > 0)
		this.modalEl.dataset.preparationPhase = preparation?.traversal?.phase ?? ''
		const retryRemainingMs =
			run.retryAt !== undefined ? run.retryAt - Date.now() : undefined
		const showRetryWait =
			isSyncRunActive(state) &&
			retryRemainingMs !== undefined &&
			retryRemainingMs > 0
		if (showRetryWait) {
			this.retryWaitHint.setText(
				i18n.t('sync.retryWait', { time: formatDuration(retryRemainingMs) }),
			)
			this.retryWaitHint.show()
		} else {
			this.retryWaitHint.hide()
		}
		this.syncRetryCountdown(showRetryWait)
		const hasStatusDetails =
			showRetryWait ||
			(state === 'preparing'
				? Boolean(
						preparation?.traversal?.currentPath ||
						(preparation?.traversal?.phase === 'incremental' &&
							preparationText?.detail),
					)
				: ((state === 'syncing' || state === 'cancelling') &&
						run.current !== null) ||
					(state === 'error' && run.error !== undefined))
		if (hasStatusDetails) {
			this.statusSection.show()
		} else {
			this.statusSection.hide()
		}

		if (state === 'preparing' && preparation && preparationText) {
			this.currentFile.setText(preparation.traversal?.currentPath ?? '')
			this.currentFile.title = preparation.traversal?.currentPath ?? ''
			if (
				preparationText.detail &&
				preparation.traversal?.phase === 'incremental'
			) {
				this.statusMessage.setText(preparationText.detail)
				this.statusMessage.show()
			} else {
				this.statusMessage.hide()
			}
			this.resetCacheProgress()
			this.updatePreparationProgress(preparation, preparationText.operation)
			this.filesSection.hide()
			return
		}

		this.progressBar.removeClass('nutstore-sync-progress-indeterminate')
		this.scanStats.hide()
		this.progressHint.hide()
		if (run.total === 0) {
			this.filesSection.hide()
		} else {
			this.filesSection.show()
		}

		const percent =
			state === 'complete' && run.total === 0
				? 100
				: Math.round((run.completed.length / run.total) * 100) || 0

		this.progressBar.setCssProps({ width: `${percent}%` })
		this.progressText.setText(
			i18n.t('sync.percentComplete', {
				percent,
			}),
		)

		this.progressLabel.setText(i18n.t('sync.progressLabel'))
		this.progressTrack.setAttribute('aria-valuenow', String(percent))
		this.progressTrack.setAttribute(
			'aria-valuetext',
			this.progressText.textContent ?? '',
		)

		if (state === 'error' && run.error) {
			this.statusMessage.setText(describeSyncRunError(run.error))
			this.statusMessage.show()
		} else {
			this.statusMessage.hide()
		}

		if ((state === 'syncing' || state === 'cancelling') && run.current) {
			const displayPath = formatTaskDisplayPath(run.current)
			this.currentFile.setText(
				i18n.t('sync.currentFile', {
					path: displayPath,
				}),
			)
			this.currentFile.title = displayPath
		} else {
			this.currentFile.setText('')
			this.currentFile.title = ''
		}

		this.renderFiles(run)
	}

	/**
	 * Newest first. Records only grow within a run, so each tick adds just the
	 * new rows; a different records array means a new run and a fresh list.
	 */
	private renderFiles({
		completed,
		current,
		currentInFlight,
		status,
		failedCount,
	}: SyncRunSnapshot) {
		const failuresFirst = !isSyncRunActive(status) && failedCount > 0
		if (
			completed !== this.renderedRecords ||
			failuresFirst !== this.failuresFirst
		) {
			this.failuresFirst = failuresFirst
			this.filesList.empty()
			this.renderedRecords = completed
			this.renderedCount = 0
			this.inFlightRow = null
			this.ignoreRows = []
		}
		this.inFlightRow?.remove()
		this.inFlightRow = null
		const records =
			failuresFirst && this.renderedCount === 0
				? [
						...completed.filter((record) => record.success),
						...completed.filter((record) => !record.success),
					]
				: completed
		for (; this.renderedCount < records.length; this.renderedCount++) {
			const record = records[this.renderedCount]
			this.renderTaskRow(record, record.success ? 'success' : 'failed')
		}
		if (this.ignoreRows.length > 0) {
			this.refreshIgnoreButtons()
		}
		// An ended run has no task in flight, even if one was the last to start.
		if (current && currentInFlight) {
			this.inFlightRow = this.renderTaskRow(current, 'in-progress')
		}
	}

	private updatePreparationProgress(
		preparation: SyncPreparationProgress,
		operation: string,
	): void {
		const traversal = preparation.traversal
		const isDirectoryScan =
			preparation.phase === 'traversingRemote' &&
			(traversal?.phase === 'scanning' ||
				(traversal?.phase === 'retrying' && traversal.queuedDirectories > 0))
		const label = isDirectoryScan
			? i18n.t('sync.preparation.progressLabel')
			: operation
		this.progressLabel.setText(label)
		// New directories can be discovered at any time. This ratio describes
		// known work, not a percentage of the entire remote tree or sync.
		this.progressTrack.removeAttribute('aria-valuenow')
		let percent: number | null = null
		if (isDirectoryScan && traversal) {
			const knownDirectories =
				traversal.processedDirectories + traversal.queuedDirectories
			if (knownDirectories > 0) {
				percent = (traversal.processedDirectories / knownDirectories) * 100
			}
			this.scannedCount.setText(String(traversal.processedDirectories))
			this.queuedCount.setText(String(traversal.queuedDirectories))
			this.discoveredCount.setText(String(traversal.discoveredItems))
			this.scanStats.show()
			this.progressHint.setText(i18n.t('sync.preparation.knownDirectoriesHint'))
			this.progressHint.show()
			this.progressText.setText(
				`${traversal.processedDirectories} / ${knownDirectories}`,
			)
			this.progressTrack.setAttribute(
				'aria-valuetext',
				i18n.t('sync.preparation.traversalStats', {
					processed: traversal.processedDirectories,
					queued: traversal.queuedDirectories,
					items: traversal.discoveredItems,
				}),
			)
		} else {
			this.scanStats.hide()
			this.progressHint.hide()
			this.progressText.setText('')
			this.progressTrack.setAttribute('aria-valuetext', operation)
		}
		const indeterminate = percent === null
		this.progressBar.classList.toggle(
			'nutstore-sync-progress-indeterminate',
			indeterminate,
		)
		this.progressBar.setCssProps({
			width: indeterminate ? '40%' : `${percent}%`,
		})
	}

	private updateHeader(run: SyncRunSnapshot, preparationOperation?: string) {
		const view = STATUS_VIEWS[run.status]
		removeClassTokens(
			this.statusIcon,
			...STATUS_TONES.map(
				(tone) => `nutstore-sync-progress__status-icon--${tone}`,
			),
		)
		addClassTokens(
			this.statusIcon,
			`nutstore-sync-progress__status-icon--${view.tone}`,
		)
		if (this.statusIcon.dataset.icon !== view.icon) {
			this.statusIcon.empty()
			setIcon(this.statusIcon, view.icon)
			this.statusIcon.dataset.icon = view.icon
		}
		this.statusIcon.classList.toggle(
			'nutstore-sync-spinning',
			isSyncRunActive(run.status),
		)
		this.progressTitle.setText(
			(run.status === 'preparing' ? preparationOperation : undefined) ||
				view.title(run),
		)
	}

	private updateControls(state: SyncRunStatus): void {
		const isTerminal = !isSyncRunActive(state)

		toggleClassTokens(
			this.stopButtonComponent.buttonEl,
			':uno: hidden',
			isTerminal,
		)
		this.stopButtonComponent.setButtonText(
			i18n.t(state === 'cancelling' ? 'sync.cancelling' : 'sync.stopButton'),
		)
		this.hideButtonComponent.setButtonText(
			i18n.t(isTerminal ? 'sync.closeButton' : 'sync.hideButton'),
		)
	}

	public refreshIgnoreButtons(): void {
		if (!this.isOpen || this.ignoreRows.length === 0) return
		const compiled = compileFilterRules(this.plugin.settings.filterRules.rules)
		for (const row of this.ignoreRows) {
			applyIgnoreButtonState(row.button, {
				ignored: areTargetsExcluded(row.targets, compiled),
				pending: row.pending,
				disabled: row.targets.length === 0,
			})
		}
	}

	private getFilterController(): SyncFilterRuleController {
		return {
			getRules: () => this.plugin.settings.filterRules.rules,
			ignoreTargets: (targets) =>
				this.plugin.settingsService.addExcludedFilterPaths(targets),
		}
	}

	private async handleIgnoreRow(
		displayPath: string,
		row: {
			targets: FilterPathTarget[]
			button: HTMLButtonElement
			pending: boolean
		},
	): Promise<void> {
		if (row.pending || row.button.disabled || row.targets.length === 0) {
			return
		}
		row.pending = true
		row.button.disabled = true
		try {
			await executeIgnoreTargets(
				this.getFilterController(),
				row.targets,
				displayPath,
			)
		} finally {
			row.pending = false
			this.refreshIgnoreButtons()
		}
	}

	private renderTaskRow(
		file: SyncTaskRef | SyncTaskRecord,
		status: 'in-progress' | 'success' | 'failed',
	): HTMLElement {
		const isSkip = file.kind === 'skip'
		const iconCls =
			status === 'in-progress'
				? ':uno: inline-flex items-center justify-center shrink-0 text-[var(--text-warning)] [&_svg]:size-3.5'
				: status === 'failed'
					? ':uno: inline-flex items-center justify-center shrink-0 text-[var(--text-error)] [&_svg]:size-3.5'
					: isSkip
						? ':uno: inline-flex items-center justify-center shrink-0 text-[var(--text-warning)] [&_svg]:size-3.5'
						: ':uno: inline-flex items-center justify-center shrink-0 text-[var(--text-muted)] [&_svg]:size-3.5'
		const labelCls =
			status === 'failed'
				? ':uno: nutstore-sync-progress__file-label shrink-0 w-[4.5rem] md:w-24 font-medium text-[var(--text-error)]'
				: ':uno: nutstore-sync-progress__file-label shrink-0 w-[4.5rem] md:w-24 font-medium text-[var(--text-normal)]'

		const item = this.filesList.createDiv({
			cls: ':uno: nutstore-sync-progress__file-row flex items-center gap-2 px-2 py-1.5 rounded-[var(--radius-s)] text-size-[var(--font-ui-smaller)] leading-[1.4] transition-colors duration-120 hover:bg-[var(--background-secondary)]',
		})

		const icon = item.createSpan({ cls: iconCls })
		setIcon(icon, TASK_ICONS[file.kind])

		const typeLabel = item.createSpan({ cls: labelCls })
		typeLabel.setText(isSkip ? i18n.t('sync.fileOp.skip') : getTaskLabel(file))

		const detail = item.createDiv({
			cls: ':uno: flex-auto min-w-0',
		})
		const displayPath = formatTaskDisplayPath(file)
		detail
			.createDiv({ cls: ':uno: text-[var(--text-normal)] break-words' })
			.setText(i18n.t('sync.filePath', { path: displayPath }))
		const error = 'error' in file ? file.error : undefined
		const note =
			status === 'failed'
				? error
				: isSkip
					? getSkipReasonText(file.skipReason)
					: undefined
		if (note) {
			detail
				.createDiv({
					cls: ':uno: nutstore-sync-progress__file-note mt-0.5 text-[var(--text-muted)] text-[0.92em] break-words',
				})
				.setText(note)
		}

		if (status === 'failed' || (status === 'success' && isSkip)) {
			const targets = getTaskIgnoreTargets(file)
			if (targets.length > 0) {
				const button = item.createEl('button', {
					cls: 'ns-sync-ignore-btn nutstore-sync-progress__ignore-btn',
					attr: { type: 'button' },
				})
				const rowState = { targets, button, pending: false }
				button.addEventListener('click', () => {
					void this.handleIgnoreRow(displayPath, rowState)
				})
				this.ignoreRows.push(rowState)
			}
		}

		this.filesList.prepend(item)
		return item
	}

	onOpen() {
		this.isOpen = true
		this.ignoreRows = []
		const { contentEl } = this
		contentEl.empty()
		this.modalEl.addClass('nutstore-sync-progress-modal')
		contentEl.addClass('nutstore-sync-progress-modal__content')

		const container = contentEl.createDiv({
			cls: ':uno: nutstore-sync-progress flex flex-col flex-auto min-h-0 gap-4 pb-4 overflow-y-auto',
		})

		const title = this.titleEl
		title.empty()
		title.addClass('nutstore-sync-progress__native-title')

		const heading = title.createDiv({
			cls: 'nutstore-sync-progress__heading',
		})
		const statusIcon = heading.createDiv({
			cls: 'nutstore-sync-progress__status-icon--preparing',
		})
		setIcon(statusIcon, 'loader-circle')
		const titleText = title.createSpan({
			cls: ':uno: nutstore-sync-progress__title-text flex-1 min-w-0 overflow-hidden m-0 text-[var(--text-normal)] text-size-[var(--font-ui-large)] leading-[1.3] break-words',
		})
		titleText.setText(i18n.t('sync.progressTitle'))

		const statusSection = container.createDiv({
			cls: ':uno: nutstore-sync-progress__status flex flex-col shrink-0 gap-1 mx-6',
		})

		const currentFile = statusSection.createDiv({
			cls: ':uno: nutstore-sync-progress__current-file truncate text-[var(--text-muted)] font-mono text-size-[var(--font-ui-small)] empty:hidden',
		})

		const statusMessage = statusSection.createDiv({
			cls: ':uno: nutstore-sync-progress__summary text-[var(--text-muted)] text-size-[var(--font-ui-small)] leading-[1.5]',
		})
		statusMessage.hide()
		const retryWaitHint = statusSection.createDiv({
			cls: ':uno: nutstore-sync-progress__summary text-[var(--text-warning)] text-size-[var(--font-ui-small)] font-medium leading-[1.5]',
		})
		retryWaitHint.hide()

		// The warning title stays short for narrow screens; this explanation owns
		// the count and the consequence for both devices.
		const scanIssuesSummary = container.createDiv({
			cls: ':uno: nutstore-sync-progress__scan-issues flex flex-wrap items-center justify-between gap-3 mx-6 px-4 py-3 border border-solid border-[var(--background-modifier-border)] rounded-[var(--radius-l)] text-[var(--text-muted)] text-size-[var(--font-ui-small)] leading-[1.5]',
		})
		scanIssuesSummary.hide()
		this.scanIssuesText = scanIssuesSummary.createSpan({
			cls: ':uno: flex-[1_1_14rem] min-w-0 break-words',
		})
		// The list is opened on demand while this modal is up, so it never stacks
		// on top of the progress the user is watching.
		this.scanIssuesButton = new ButtonComponent(scanIssuesSummary).onClick(() =>
			this.plugin.sync.progress.showScanIssues(
				this.plugin.sync.progress.modalRun?.scanIssues ?? [],
			),
		)

		const conflictCopySummary = container.createDiv({
			cls: ':uno: nutstore-sync-progress__scan-issues flex flex-wrap items-center justify-between gap-3 mx-6 px-4 py-3 border border-solid border-[var(--background-modifier-border)] rounded-[var(--radius-l)] text-[var(--text-muted)] text-size-[var(--font-ui-small)] leading-[1.5]',
		})
		conflictCopySummary.hide()
		this.conflictCopyText = conflictCopySummary.createSpan({
			cls: ':uno: flex-[1_1_14rem] min-w-0 break-words',
		})
		this.conflictCopyButton = new ButtonComponent(conflictCopySummary).onClick(
			() => {
				this.close()
				void this.plugin.sync.openConflictResolver()
			},
		)

		const progressCard = (this.progressCard = container.createDiv({
			cls: ':uno: nutstore-sync-progress__card flex flex-col shrink-0 gap-4 mx-6 p-4 rounded-[var(--radius-xl)]',
		}))
		const progressSection = progressCard.createDiv({
			cls: ':uno: nutstore-sync-progress__primary flex flex-col gap-2.5',
		})

		const progressMeta = progressSection.createDiv({
			cls: ':uno: nutstore-sync-progress__meta flex items-baseline justify-between gap-3',
		})
		const progressLabel = progressMeta.createDiv({
			cls: ':uno: nutstore-sync-progress__label font-semibold text-[var(--text-normal)] text-size-[var(--font-ui-small)]',
		})
		progressLabel.id = createId('accessible-label')
		progressLabel.setText(i18n.t('sync.progressLabel'))
		const progressText = progressMeta.createDiv({
			cls: ':uno: nutstore-sync-progress__bar-label shrink-0 text-[var(--nutstore-progress-accent)] text-size-[var(--font-ui-small)] font-semibold tabular-nums',
		})

		const progressBarContainer = progressSection.createDiv({
			cls: 'nutstore-sync-progress__bar-container',
			attr: {
				role: 'progressbar',
				'aria-valuemin': '0',
				'aria-valuemax': '100',
			},
		})

		const progressBar = progressBarContainer.createDiv({
			cls: 'nutstore-sync-progress__bar',
		})

		progressBarContainer.setAttribute('aria-labelledby', progressLabel.id)
		this.progressTrack = progressBarContainer
		this.progressHint = progressSection.createDiv({
			cls: ':uno: nutstore-sync-progress__hint text-[var(--text-muted)] text-size-[var(--font-ui-smaller)] leading-[1.5]',
		})
		this.largeUploadHint = progressSection.createDiv({
			cls: ':uno: nutstore-sync-progress__hint nutstore-sync-progress__large-upload-hint text-[var(--text-warning)] text-size-[var(--font-ui-smaller)] font-medium leading-[1.5]',
			text: i18n.t('sync.mobileLargeUploadHint', {
				setting: i18n.t('settings.skipLargeFiles.name'),
			}),
		})
		this.largeUploadHint.hide()
		this.scanStats = progressSection.createDiv({
			cls: ':uno: nutstore-sync-progress__stats grid grid-cols-3 gap-2 pt-2',
		})
		const createScanStat = (label: string): HTMLDivElement => {
			const stat = this.scanStats.createDiv({
				cls: 'nutstore-sync-progress__stat',
			})
			const count = stat.createDiv({
				cls: ':uno: nutstore-sync-progress__stat-count text-[var(--text-normal)] text-2xl font-semibold tabular-nums leading-[1.3] break-words',
			})
			stat.createDiv({
				cls: ':uno: nutstore-sync-progress__stat-label mt-1 text-[var(--text-muted)] text-size-[var(--font-ui-smaller)] leading-[1.4] break-words',
				text: label,
			})
			return count
		}
		this.scannedCount = createScanStat(
			i18n.t('sync.preparation.scannedDirectories'),
		)
		this.queuedCount = createScanStat(
			i18n.t('sync.preparation.queuedDirectories'),
		)
		this.discoveredCount = createScanStat(
			i18n.t('sync.preparation.discoveredItems'),
		)

		// Cache progress section
		const cacheProgressSection = progressCard.createDiv({
			cls: ':uno: nutstore-sync-progress__cache flex flex-col mt-0.5 pt-3.5 border-t border-t-solid border-[var(--background-modifier-border)] gap-2 text-[var(--text-muted)] text-size-[var(--font-ui-small)]',
		})
		this.cacheProgressSection = cacheProgressSection
		this.cacheProgressSection.hide()
		this.cacheCurrentOperation = cacheProgressSection.createDiv()
		this.cacheCurrentOperation.setText(i18n.t('sync.updatingCache'))
		this.cacheCurrentOperation.hide()

		const cacheProgressMeta = cacheProgressSection.createDiv({
			cls: ':uno: nutstore-sync-progress__meta flex items-baseline justify-between gap-3',
		})
		const cacheProgressLabel = cacheProgressMeta.createDiv({
			cls: ':uno: nutstore-sync-progress__label font-semibold text-[var(--text-normal)] text-size-[var(--font-ui-small)]',
		})
		cacheProgressLabel.setText(i18n.t('sync.cacheProgressLabel'))

		const cacheProgressBarContainer = cacheProgressSection.createDiv({
			cls: 'nutstore-sync-progress__bar-container',
		})
		cacheProgressBarContainer.hide()

		this.cacheProgressBar = cacheProgressBarContainer.createDiv({
			cls: 'nutstore-sync-progress__bar',
		})
		this.cacheProgressText = cacheProgressMeta.createDiv({
			cls: ':uno: nutstore-sync-progress__bar-label shrink-0 text-[var(--nutstore-progress-accent)] text-size-[var(--font-ui-small)] font-semibold tabular-nums',
		})

		const filesSection = container.createDiv({
			cls: ':uno: nutstore-sync-progress__files flex flex-auto flex-col gap-2 min-h-0 mx-6 overflow-hidden',
		})

		const filesList = filesSection.createDiv({
			cls: 'nutstore-sync-progress__files-list',
		})

		this.progressTitle = titleText
		this.statusIcon = statusIcon
		this.statusSection = statusSection
		this.statusMessage = statusMessage
		this.retryWaitHint = retryWaitHint
		this.scanIssuesSummary = scanIssuesSummary
		this.conflictCopySummary = conflictCopySummary
		this.progressBar = progressBar
		this.progressText = progressText
		this.progressLabel = progressLabel
		this.currentFile = currentFile
		this.filesList = filesList
		this.renderedRecords = undefined
		this.filesSection = filesSection

		const footerButtons = contentEl.createDiv({
			cls: ':uno: nutstore-sync-progress__footer flex justify-end gap-2 shrink-0 px-6 pt-4 pb-5 border-t border-t-solid border-[var(--background-modifier-border)]',
		})

		const stopButton = new ButtonComponent(footerButtons)
			.setButtonText(i18n.t('sync.stopButton'))
			.onClick(() => {
				const status = this.plugin.sync.progress.modalRun?.status
				if (!status || !isSyncRunActive(status)) return
				if (status === 'cancelling') {
					new Notice(i18n.t('sync.cancellingHint'), 3000)
					return
				}
				emitCancelSync()
			})
		stopButton.buttonEl.addClass('mod-warning')
		this.stopButtonComponent = stopButton

		this.hideButtonComponent = new ButtonComponent(footerButtons)
			.setButtonText(i18n.t('sync.hideButton'))
			.onClick(() => this.close())

		this.update()
	}

	onClose(): void {
		this.isOpen = false
		this.ignoreRows = []
		this.syncRetryCountdown(false)
		this.updateMtimeSubscription.unsubscribe()
		const { contentEl } = this
		contentEl.empty()
		contentEl.removeClass('nutstore-sync-progress-modal__content')
		this.titleEl.empty()
		this.titleEl.removeClass('nutstore-sync-progress__native-title')
		this.modalEl.removeClass('nutstore-sync-progress-modal')
		if (this.closeCallback) {
			this.closeCallback()
		}
	}

	private syncRetryCountdown(active: boolean): void {
		if (!active) {
			if (this.retryCountdownTimer !== undefined) {
				window.clearInterval(this.retryCountdownTimer)
				this.retryCountdownTimer = undefined
			}
			return
		}
		if (!this.isOpen || this.retryCountdownTimer !== undefined) return
		this.retryCountdownTimer = window.setInterval(() => this.update(), 1000)
	}

	private updateCacheProgress(total: number, completed: number): void {
		if (
			!this.cacheProgressBar ||
			!this.cacheProgressText ||
			!this.cacheCurrentOperation
		) {
			return
		}

		this.cacheCurrentOperation.show()
		this.cacheProgressSection.show()
		this.cacheProgressBar.parentElement?.show()

		const percent = Math.round((completed / total) * 100) || 0

		this.cacheProgressBar.setCssProps({ width: `${percent}%` })
		this.cacheProgressText.setText(
			i18n.t('sync.percentComplete', {
				percent,
			}),
		)

		if (completed === total) {
			this.cacheCurrentOperation.hide()
		}
	}

	private resetCacheProgress(): void {
		if (
			!this.cacheProgressBar ||
			!this.cacheProgressText ||
			!this.cacheCurrentOperation
		) {
			return
		}

		this.cacheCurrentOperation.hide()
		this.cacheProgressSection.hide()
		this.cacheProgressBar.parentElement?.hide()
		this.cacheProgressBar.setCssProps({ width: '0%' })
		this.cacheProgressText.setText('')
	}
}
