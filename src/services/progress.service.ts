import type { ScanIssue } from '~/sync/scope'
import { throttle } from 'es-toolkit/compat'
import { Notice } from 'obsidian'
import ScanIssuesModal from '../components/ScanIssuesModal'
import SyncProgressModal from '../components/SyncProgressModal'
import type { SyncFilterRuleController } from '../components/sync-filter-ignore'
import {
	onEndSync,
	onCancelSync,
	onPreparingSync,
	onStartSync,
	onSyncCancelled,
	onSyncError,
	onSyncPreparationProgress,
	onSyncProgress,
	onSyncRetryWait,
	type SyncPreparationProgress,
} from '../events'
import i18n from '../i18n'
import NutstorePlugin from '../index'
import { describeTask, type TaskDescriptor } from '../utils/get-task-name'
import { BaseService } from './service.interface'
import MoveRemoteTask from '~/sync/tasks/move-remote.task'
import type { BaseTask } from '~/sync/tasks/task.interface'

/**
 * Where a sync run is, or how it ended. The only place that decides this, so
 * the progress modal, and anything else that reports on a run, read one answer.
 */
export type SyncRunStatus =
	| 'preparing'
	| 'syncing'
	| 'cancelling'
	| 'complete'
	/** Some in-scope paths could not be read, so they were left untouched. */
	| 'partialScan'
	/** Everything was scanned, but some tasks failed. */
	| 'failedTasks'
	/** The run completed while some paths were deliberately left untouched. */
	| 'needsAttention'
	| 'error'
	| 'cancelled'

export const isSyncRunActive = (status: SyncRunStatus) =>
	status === 'preparing' || status === 'syncing' || status === 'cancelling'

/** A task as the user saw it, without the machinery needed to run it. */
export interface SyncTaskRef extends TaskDescriptor {
	localPath: string
	fromLocalPath?: string
}

export interface SyncTaskRecord extends SyncTaskRef {
	success: boolean
	/** Why the task failed; absent for successful tasks. */
	error?: string
}

/**
 * One sync run from its first preparation step to its outcome. It stays in
 * memory after the run ends, so the progress view can be reopened to see how
 * the last run went. The next run replaces it.
 */
export interface SyncRunSnapshot {
	status: SyncRunStatus
	startedAt: number
	/** Set once the run reaches a terminal status. */
	endedAt?: number
	preparation: SyncPreparationProgress | null
	total: number
	completed: readonly SyncTaskRecord[]
	/** The task most recently started; kept between tasks so the header holds still. */
	current: SyncTaskRef | null
	currentInFlight: boolean
	hasLargeUploads?: boolean
	/** Absolute deadline while waiting for a server-provided Retry-After. */
	retryAt?: number
	failedCount: number
	pendingCount?: number
	scanIssues: readonly ScanIssue[]
	conflictCopyCount?: number
	/** The failure that stopped the run, when its status is `error`. */
	error?: Error
}

const emptyRun = (startedAt = Date.now()) =>
	({
		startedAt,
		total: 0,
		completed: [],
		current: null,
		currentInFlight: false,
		failedCount: 0,
		pendingCount: 0,
		scanIssues: [],
	}) satisfies Omit<SyncRunSnapshot, 'status' | 'preparation'>

const toRef = (task: BaseTask): SyncTaskRef => ({
	...describeTask(task),
	localPath: task.localPath,
	...(task instanceof MoveRemoteTask
		? { fromLocalPath: task.fromLocalPath }
		: {}),
})

export class ProgressService extends BaseService {
	private progressModal: SyncProgressModal | null = null
	private retainedModalRun: SyncRunSnapshot | null = null

	public get modalRun() {
		return this.retainedModalRun ?? this.run
	}
	private scanIssuesModal: ScanIssuesModal | null = null

	/** `null` until the first run of this session starts. */
	public run: SyncRunSnapshot | null = null
	/** Backs `run.completed`; appended in place so large runs stay linear. */
	private records: SyncTaskRecord[] = []

	private subscriptions: { unsubscribe: () => void }[] = []

	constructor(private plugin: NutstorePlugin) {
		super()
	}

	override onload() {
		this.onunload()
		this.subscriptions = [
			onCancelSync().subscribe(() => {
				const status = this.run?.status
				if (
					!this.plugin.sync.executor.isRunning() ||
					(status !== 'preparing' && status !== 'syncing')
				)
					return
				this.patch({ status: 'cancelling' })
			}),
			onPreparingSync().subscribe(({ showNotice }) => {
				if (!showNotice && this.progressModal) {
					this.retainedModalRun ??= this.run
				}
				this.records = []
				this.run = {
					...emptyRun(),
					status: 'preparing',
					preparation: { phase: 'checkingRemote' },
					completed: this.records,
				}
				if (showNotice) this.showProgressModal()
				else this.updateModal()
			}),
			onSyncPreparationProgress().subscribe((preparation) => {
				if (this.run && isSyncRunActive(this.run.status)) {
					const retryAt =
						preparation.traversal?.phase === 'retrying'
							? preparation.traversal.retryAt
							: undefined
					this.patch({ preparation, retryAt })
				}
			}),
			onSyncRetryWait().subscribe(({ retryAt }) => {
				if (this.run && isSyncRunActive(this.run.status)) {
					this.patch({ retryAt: retryAt ?? undefined })
				}
			}),
			onStartSync().subscribe(() => {
				if (!this.run || !isSyncRunActive(this.run.status)) return
				this.patch({
					preparation: null,
					status: this.run.status === 'cancelling' ? 'cancelling' : 'syncing',
				})
			}),
			onEndSync().subscribe(
				({
					failedCount,
					pendingCount = 0,
					showNotice,
					scanIssues = [],
					conflictCopyCount = 0,
				}) => {
					const ended = this.finish({
						// An unread subtree outranks failed tasks: it may hide more work.
						status:
							scanIssues.length > 0
								? 'partialScan'
								: failedCount > 0
									? 'failedTasks'
									: pendingCount > 0
										? 'needsAttention'
										: 'complete',
						failedCount,
						pendingCount,
						scanIssues,
						conflictCopyCount,
					})
					if (ended) this.presentOutcome(showNotice)
				},
			),
			onSyncError().subscribe(({ error, phase }) => {
				if (
					phase === 'beforeRun' &&
					(!this.run || !isSyncRunActive(this.run.status))
				) {
					const now = Date.now()
					if (this.progressModal) this.retainedModalRun ??= this.run
					this.run = {
						...emptyRun(now),
						status: 'error',
						preparation: null,
						endedAt: now,
						error,
					}
					this.updateModal()
				} else this.finish({ status: 'error', error })
			}),
			onSyncCancelled().subscribe(() => {
				this.finish({ status: 'cancelled' })
			}),
			onSyncProgress().subscribe((p) => {
				const run = this.run
				if (!run || !isSyncRunActive(run.status)) return
				if (p.finished) {
					const { task, success, error } = p.finished
					this.records.push({ ...toRef(task), success, error })
				}
				this.patch({
					total: p.total,
					completed: this.records,
					current: p.running ? toRef(p.running) : run.current,
					currentInFlight: p.running !== null,
					hasLargeUploads: p.hasLargeUploads ?? run.hasLargeUploads,
					...(p.finished ? { retryAt: undefined } : {}),
				})
			}),
		]
	}

	/**
	 * Closes the run in progress. Every run opens with a preparing event, so an
	 * run outcome without an active run is a duplicate; it never replaces the
	 * latest run. Explicit preflight errors are recorded separately above.
	 */
	private finish(
		outcome: Pick<SyncRunSnapshot, 'status'> & Partial<SyncRunSnapshot>,
	): boolean {
		if (!this.run || !isSyncRunActive(this.run.status)) return false
		this.patch({
			...outcome,
			preparation: null,
			currentInFlight: false,
			retryAt: undefined,
			endedAt: Date.now(),
		})
		return true
	}

	/**
	 * The one rule for interrupting the user once a run ends. An open progress
	 * view already shows the outcome. Otherwise unread paths always surface,
	 * since they mean both devices were left untouched there; anything else is
	 * reported only for runs the user started.
	 */
	private presentOutcome(showNotice: boolean) {
		if ((this.progressModal && !this.retainedModalRun) || !this.run) return
		const conflictCopyCount = this.run.conflictCopyCount ?? 0
		if (conflictCopyCount > 0) {
			this.showConflictCopyNotice(conflictCopyCount)
		}
		if (this.run.status === 'partialScan') this.showScanIssues()
		else if (!showNotice) return
		else if (
			this.run.status === 'failedTasks' ||
			this.run.status === 'needsAttention'
		)
			this.showProgressModal()
		else if (conflictCopyCount === 0) new Notice(i18n.t('sync.complete'))
	}

	private showConflictCopyNotice(count: number) {
		const summary = i18n.t('conflictResolver.syncNotice', { count })
		if (typeof createFragment !== 'function') {
			new Notice(summary, 10_000)
			return
		}
		let notice: Notice | undefined
		const fragment = createFragment((el) => {
			el.createSpan({ text: `${summary} ` })
			const action = el.createEl('a', {
				text: i18n.t('conflictResolver.syncNoticeAction'),
				href: '#',
			})
			action.addEventListener('click', (event) => {
				event.preventDefault()
				notice?.hide()
				void this.plugin.sync.openConflictResolver()
			})
		})
		notice = new Notice(fragment, 10_000)
	}

	private createFilterController(): SyncFilterRuleController {
		return {
			getRules: () => this.plugin.settings.filterRules.rules,
			ignoreTargets: async (targets) => {
				const added =
					await this.plugin.settingsService.addExcludedFilterPaths(targets)
				this.progressModal?.refreshIgnoreButtons()
				return added
			},
		}
	}

	/** One list at a time: a later run refreshes the open list instead of stacking. */
	public showScanIssues(issues = this.run?.scanIssues ?? []) {
		if (this.scanIssuesModal?.modalEl.isConnected) {
			this.scanIssuesModal.update(issues)
			return
		}
		this.scanIssuesModal = new ScanIssuesModal(
			this.plugin.app,
			issues,
			this.createFilterController(),
		)
		this.scanIssuesModal.open()
	}

	private patch(changes: Partial<SyncRunSnapshot>) {
		if (!this.run) return
		this.run = { ...this.run, ...changes }
		this.updateModal()
	}

	updateModal = throttle(() => {
		if (this.progressModal) {
			this.progressModal.update()
		}
	}, 200)

	/** Opens the live progress, or the outcome of the latest run once it ended. */
	public showProgressModal() {
		if (!this.plugin.sync.lifecycle.active) return
		if (!this.run) {
			new Notice(i18n.t('sync.noRunYet'))
			return
		}
		this.retainedModalRun = null
		if (this.progressModal) {
			this.updateModal()
			return
		}
		this.progressModal = new SyncProgressModal(this.plugin, () => {
			this.progressModal = null
			this.retainedModalRun = null
		})
		this.progressModal.open()
	}

	public hasVisibleSyncModal(): boolean {
		return this.progressModal !== null
	}

	public isShowingRetainedRun(): boolean {
		return this.retainedModalRun !== null
	}

	public closeProgressModal() {
		if (this.progressModal) {
			this.progressModal.close()
			this.progressModal = null
		}
	}

	override onunload() {
		this.subscriptions.forEach((sub) => sub.unsubscribe())
		this.subscriptions = []
		this.closeProgressModal()
		this.scanIssuesModal?.close()
		this.scanIssuesModal = null
		this.updateModal.cancel()
	}
}
