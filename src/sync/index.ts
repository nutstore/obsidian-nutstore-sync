import { chunk } from 'es-toolkit/compat'
import { Notice, Platform, Vault, normalizePath } from 'obsidian'
import { dirname } from 'path-browserify'
import { WebDAVClient } from 'webdav'
import DeleteConfirmModal from '~/components/DeleteConfirmModal'
import TaskListConfirmModal from '~/components/TaskListConfirmModal'
import {
	emitEndSync,
	emitPreparingSync,
	emitStartSync,
	emitSyncCancelled,
	emitSyncError,
	emitSyncPreparationProgress,
	emitSyncProgress,
	emitSyncRetryWait,
	type SyncPreparationProgress,
} from '~/events'
import { LocalVaultFileSystem } from '~/fs/local-vault'
import { NutstoreFileSystem } from '~/fs/nutstore'
import i18n from '~/i18n'
import { closeModalOnAbort } from '~/modules/modal-lifetime'
import { SyncPolicy } from '~/settings'
import type { NutstoreSettings } from '~/settings/types'
import { SyncRecord } from '~/sync/record'
import { SyncLocalState } from '~/sync/local-state'
import {
	createSyncLogger,
	formatSyncLogPrefix,
	type SyncLogger,
} from '~/sync/log'
import { isAbortError, throwIfAborted } from '~/utils/abort'
import { computeEffectiveFilterRulesFromParts } from '~/utils/config-dir-rules'
import { describeSyncError } from '~/utils/describe-sync-error'
import getTaskName from '~/utils/get-task-name'
import { is503Error } from '~/utils/is-503-error'
import { isSub } from '~/utils/is-sub'
import {
	getNutstoreDavEndpoint,
	getNutstoreNsdavEndpoint,
} from '~/utils/nutstore-endpoints'
import { extractHttpStatus } from '~/utils/nutstore-dav-error'
import { retryWith503Backoff } from '~/utils/retry-503'
import { statVaultItem } from '~/utils/stat-vault-item'
import { getObsidianAppId } from '~/utils/local-vault-io'
import { stdRemotePath } from '~/utils/std-remote-path'
import type { TraverseLocalVaultOptions } from '~/utils/traverse-local-vault'
import NutstorePlugin from '..'
import { getPathCollisionKey } from './core/path-collisions'
import ReceiveOnlySyncDecider, {
	ReceiveOnlyRevertLocalChangesSyncDecider,
} from './decision/receive-only.decider'
import SendOnlySyncDecider, {
	SendOnlyOverrideChangesSyncDecider,
} from './decision/send-only.decider'
import {
	planReleases,
	releaseTasks,
	skipRelease,
	verifyRelease,
	type ReleaseConflict,
} from './decision/release-conflicts'
import TwoWaySyncDecider from './decision/two-way.decider'
import CleanRecordTask from './tasks/clean-record.task'
import ConflictResolveTask, {
	ConflictStrategy,
} from './tasks/conflict-resolve.task'
import MkdirLocalTask from './tasks/mkdir-local.task'
import MkdirRemoteTask from './tasks/mkdir-remote.task'
import MoveRemoteTask from './tasks/move-remote.task'
import NoopTask from './tasks/noop.task'
import PullTask from './tasks/pull.task'
import PushTask from './tasks/push.task'
import RemoveLocalTask from './tasks/remove-local.task'
import RemoveRemoteRecursivelyTask from './tasks/remove-remote-recursively.task'
import RemoveRemoteTask from './tasks/remove-remote.task'
import SkippedTask from './tasks/skipped.task'
import {
	BaseTask,
	TaskError,
	TaskResult,
	toTaskError,
} from './tasks/task.interface'
import { optimizeTasksForExecution } from './utils/optimize-tasks'
import {
	countRecordUpdateOperations,
	updateMtimeInRecord as updateMtimeInRecordUtil,
	type UpdateMtimeProgress,
} from './utils/update-records'

export enum SyncStartMode {
	MANUAL_SYNC = 'manual_sync',
	AUTO_SYNC = 'auto_sync',
}

export interface SyncStartResult {
	/** The scan reached a normal outcome, including a run with no tasks. */
	completed: boolean
	/** Tasks that failed to produce a witnessed, verified outcome. */
	failedCount: number
	/** Tasks intentionally left untouched and requiring a user decision. */
	pendingCount?: number
	/** At least one task was dispatched, even if all of them failed. */
	ranTasks: boolean
	/** This run received or removed the plugin's AI settings file. */
	shouldReloadSettings?: boolean
	/** Remote requests rejected by a rate limit may resume after this time. */
	rateLimitedUntil?: number
}

const REMOTE_RATE_LIMIT_COOLDOWN_MS = 60_000
const SYNC_503_RETRY_DELAY_MS = 60_000
/**
 * Intentional: Nutstore rate limits use a 30-minute sliding window, so a 503
 * can clear at an unpredictable time. Do not cap task-level 503 retries; keep
 * waiting and retrying until the request succeeds or the user cancels.
 */
const MAX_503_RETRIES = Number.POSITIVE_INFINITY

const LOCAL_TRAVERSAL_OPTIONS: Record<
	SyncStartMode,
	Pick<TraverseLocalVaultOptions, 'concurrency' | 'yieldEvery'>
> = {
	[SyncStartMode.AUTO_SYNC]: {
		concurrency: 4,
		yieldEvery: 64,
	},
	[SyncStartMode.MANUAL_SYNC]: {
		concurrency: 32,
		yieldEvery: 256,
	},
}

const MOBILE_LARGE_UPLOAD_WARNING_BYTES = 20 * 1024 * 1024

export class NutstoreSync {
	readonly remoteFs: NutstoreFileSystem
	private readonly localFS: LocalVaultFileSystem
	get scope() {
		return this.localFS.scope
	}
	readonly localState: SyncLocalState
	private readonly syncRecord: SyncRecord
	private readonly releaseGroups = new Map<
		BaseTask,
		{ conflict: ReleaseConflict; state: 'pending' | 'verified' | 'failed' }
	>()
	private readonly publishedCopies = new Set<string>()
	private shouldReloadSettings = false
	readonly logger: SyncLogger
	readonly settings: NutstoreSettings
	remoteRootExists?: boolean
	get stateVault() {
		return this.options.stateVault
	}
	get signal() {
		return this.options.signal
	}
	private get isCancelled() {
		return this.options.signal.aborted
	}

	private emitPreparationProgress(progress: SyncPreparationProgress): void {
		if (this.options.mode === SyncStartMode.MANUAL_SYNC && !this.isCancelled) {
			emitSyncPreparationProgress(progress)
		}
	}

	throwIfCancelled(): void {
		throwIfAborted(this.options.signal)
	}

	constructor(
		private plugin: NutstorePlugin,
		private options: {
			vault: Vault
			/** Local checkpoints can finish after cancellation of an individual run. */
			stateVault: Vault
			token: string
			remoteAccountId: string
			remoteBaseDir: string
			webdav: WebDAVClient
			settings?: NutstoreSettings
			signal: AbortSignal
			mode: SyncStartMode
			scheduled?: boolean
			syncPolicy: SyncPolicy
			/** Per-run selection, never written to plugin settings. */
			conflictStrategy?: ConflictStrategy
		},
	) {
		this.options = Object.freeze(this.options)
		this.logger = createSyncLogger(
			formatSyncLogPrefix({ mode: options.mode, policy: options.syncPolicy }),
		)
		this.settings = options.settings ?? plugin.settings
		this.localState = new SyncLocalState(
			{
				vault: options.stateVault,
				secretStorage: plugin.app.secretStorage,
				appId: getObsidianAppId(plugin.app),
			},
			options.remoteAccountId,
			getNutstoreDavEndpoint(this.settings),
			options.remoteBaseDir,
		)
		this.syncRecord = new SyncRecord(this.localState)
		const filterRules = computeEffectiveFilterRulesFromParts(
			options.vault.configDir,
			this.settings.configDirSyncMode,
			this.settings.filterRules,
		)
		this.remoteFs = new NutstoreFileSystem({
			...this.options,
			settings: this.settings,
			localState: this.localState,
			filterRules,
			onTraversalProgress: (traversal) => {
				this.emitPreparationProgress({
					phase:
						traversal.phase === 'complete' ? 'analyzing' : 'traversingRemote',
					traversal,
				})
			},
			throwIfCancelled: () => this.throwIfCancelled(),
		})
		this.localFS = new LocalVaultFileSystem({
			vault: this.options.vault,
			filterRules,
			traversal: {
				...LOCAL_TRAVERSAL_OPTIONS[options.mode],
				signal: options.signal,
			},
		})
	}

	async start(): Promise<SyncStartResult> {
		const showNotice = this.options.mode === SyncStartMode.MANUAL_SYNC
		// Every run starts here, so each later outcome event closes a started run.
		emitPreparingSync({ showNotice })
		try {
			const retry = { remaining: 2, changedPullTargets: new Set<string>() }
			for (;;) {
				const result = await this.runPlan(retry)
				if (result)
					return { ...result, shouldReloadSettings: this.shouldReloadSettings }
				this.throwIfCancelled()
				if (showNotice) this.plugin.sync.progress.showProgressModal()
			}
		} catch (error) {
			const rateLimitedUntil = is503Error(error)
				? Date.now() + REMOTE_RATE_LIMIT_COOLDOWN_MS
				: undefined
			if (this.isCancelled || isAbortError(error)) {
				emitSyncCancelled()
				this.logger.info('Sync cancelled')
			} else {
				emitSyncError(error as Error)
				this.logger.error('Sync error:', error)
			}
			return {
				completed: false,
				failedCount: 0,
				pendingCount: 0,
				ranTasks: false,
				shouldReloadSettings: this.shouldReloadSettings,
				rateLimitedUntil,
			}
		}
	}

	/** An undefined result requests a fresh scan and plan. */
	private async runPlan(retry: {
		changedPullTargets: Set<string>
		remaining: number
	}): Promise<SyncStartResult | undefined> {
		const { mode, syncPolicy } = this.options
		const showNotice = mode === SyncStartMode.MANUAL_SYNC
		const settings = this.settings
		const webdav = this.webdav
		const remoteBaseDir = stdRemotePath(this.options.remoteBaseDir)
		this.logger.info('[Sync] Endpoint:', {
			loginMode: settings.loginMode,
			dav: getNutstoreDavEndpoint(settings),
			nsdav: getNutstoreNsdavEndpoint(settings),
			remoteBaseDir,
		})
		const syncRecord = this.syncRecord
		// The probe is read-only, so an unavailable remote can fail before
		// spending time on the local snapshot.
		this.throwIfCancelled()
		this.emitPreparationProgress({ phase: 'checkingRemote' })
		this.remoteRootExists = await webdav.exists(remoteBaseDir)
		if (!this.remoteRootExists) await this.localState.traversal.clear()

		// Validate the entire local snapshot before creating directories or resetting records.
		const localStats = await this.localFS.walk()
		this.scope.observe(localStats)
		for (const issue of this.scope.issues) {
			this.logger.warn(
				'Subtree unavailable:',
				issue.path,
				issue.operation,
				issue.cause,
			)
		}
		this.throwIfCancelled()

		this.emitPreparationProgress({ phase: 'loadingState' })
		const decider = (() => {
			switch (syncPolicy) {
				case SyncPolicy.SendOnly:
					return new SendOnlySyncDecider(this, syncRecord, localStats)
				case SyncPolicy.SendOnlyOverrideChanges:
					return new SendOnlyOverrideChangesSyncDecider(
						this,
						syncRecord,
						localStats,
					)
				case SyncPolicy.ReceiveOnly:
					return new ReceiveOnlySyncDecider(
						this,
						syncRecord,
						localStats,
						retry.changedPullTargets,
					)
				case SyncPolicy.ReceiveOnlyRevertLocalChanges:
					return new ReceiveOnlyRevertLocalChangesSyncDecider(
						this,
						syncRecord,
						localStats,
					)
				case SyncPolicy.TwoWay:
				default:
					return new TwoWaySyncDecider(
						this,
						syncRecord,
						localStats,
						retry.changedPullTargets,
					)
			}
		})()
		this.emitPreparationProgress({ phase: 'analyzing' })
		const planned = (await decider.decide()).filter((task) =>
			this.scope.allowsTask(task),
		)
		this.throwIfCancelled()

		const { ordinary: tasks, conflicts } =
			syncPolicy === SyncPolicy.TwoWay &&
			settings.configDirSyncMode === 'all' &&
			this.conflictStrategy === ConflictStrategy.NSConflict
				? await planReleases(
						planned,
						this.vault.configDir,
						localStats,
						this.remoteFs.scanned,
						this.scope,
						showNotice,
					)
				: { ordinary: planned, conflicts: [] }
		this.throwIfCancelled()
		if (!showNotice && conflicts.length) {
			for (const conflict of conflicts)
				tasks.push(skipRelease(conflict.dir, conflict.changes[0]))
			if (this.options.scheduled)
				new Notice(i18n.t('release.pending', { count: conflicts.length }))
		}

		this.logger.info('[Sync] Decision:', {
			releaseConflicts: conflicts.length,
			push: tasks.filter((t) => t instanceof PushTask).length,
			pull: tasks.filter((t) => t instanceof PullTask).length,
			moveRemote: tasks.filter((t) => t instanceof MoveRemoteTask).length,
			conflict: tasks.filter((t) => t instanceof ConflictResolveTask).length,
			mkdirRemote: tasks.filter((t) => t instanceof MkdirRemoteTask).length,
			mkdirLocal: tasks.filter((t) => t instanceof MkdirLocalTask).length,
			removeLocal: tasks.filter((t) => t instanceof RemoveLocalTask).length,
			removeRemote: tasks.filter((t) => t instanceof RemoveRemoteTask).length,
			noop: tasks.filter((t) => t instanceof NoopTask).length,
			skipped: tasks.filter((t) => t instanceof SkippedTask).length,
			total: tasks.length,
		})

		if (tasks.length === 0 && !conflicts.length) {
			if (!(await this.validateRemoteRoot(false))) return undefined
			emitEndSync({
				showNotice,
				failedCount: 0,
				scanIssues: this.scope.issues,
			})
			return {
				completed: true,
				failedCount: 0,
				pendingCount: 0,
				ranTasks: false,
			}
		}

		const noopTasks = tasks.filter((t) => t instanceof NoopTask)
		const skippedTasks = tasks.filter((t) => t instanceof SkippedTask)
		let confirmedTasks = tasks.filter(
			(t) => !(t instanceof NoopTask || t instanceof SkippedTask),
		)

		const firstTaskIdxNeedingConfirmation = confirmedTasks.findIndex(
			(t) => !(t instanceof CleanRecordTask),
		)

		if (this.isCancelled) {
			emitSyncCancelled()
			return {
				completed: false,
				failedCount: 0,
				pendingCount: 0,
				ranTasks: false,
			}
		}

		let cancelledMoveSources = new Set<string>()
		const cancelledLocalDeletes = new Set<string>()
		const chosen: BaseTask[] = []
		const confirmTasks =
			this.settings.confirmBeforeSync && firstTaskIdxNeedingConfirmation > -1
		if (showNotice && (confirmTasks || conflicts.length)) {
			const initialMoveTasks = confirmedTasks.filter(
				(t): t is MoveRemoteTask => t instanceof MoveRemoteTask,
			)
			const initialRemoveLocalTasks = confirmedTasks.filter(
				(t): t is RemoveLocalTask => t instanceof RemoveLocalTask,
			)
			this.plugin.sync.progress.closeProgressModal()
			const confirmExec = await closeModalOnAbort(
				new TaskListConfirmModal(
					this.app,
					confirmTasks ? confirmedTasks : [],
					conflicts,
				),
				this.options.signal,
			).openAndWait()
			if (confirmExec.confirm) {
				this.throwIfCancelled()
				if (confirmTasks) confirmedTasks = confirmExec.tasks
				const exclude: { path: string; isDir: true }[] = []
				for (const conflict of conflicts) {
					const choice = confirmExec.choices.get(conflict.dir) ?? 'skip'
					if (choice === 'exclude') {
						exclude.push({ path: conflict.dir, isDir: true })
					} else if (choice === 'skip') {
						skippedTasks.push(skipRelease(conflict.dir, conflict.changes[0]))
					} else {
						const group = { conflict, state: 'pending' as const }
						for (const task of releaseTasks(
							conflict,
							choice,
							this.app.fileManager,
							settings.mobileAppDownloadFileChunkSize,
						)) {
							this.releaseGroups.set(task, group)
							chosen.push(task)
						}
					}
				}
				if (exclude.length) {
					await this.plugin.settingsService.addExcludedFilterPaths(exclude)
					for (const { path } of exclude) this.scope.protect(path)
					confirmedTasks = confirmedTasks.filter((t) =>
						this.scope.allowsTask(t),
					)
				}
				const retainedTasks = new Set(confirmedTasks)
				cancelledMoveSources = new Set(
					initialMoveTasks
						.filter((task) => !retainedTasks.has(task))
						.map((task) => task.fromLocalPath),
				)
				for (const task of initialRemoveLocalTasks) {
					if (!retainedTasks.has(task)) {
						cancelledLocalDeletes.add(task.localPath)
					}
				}
				this.plugin.sync.progress.showProgressModal()
			} else {
				emitSyncCancelled()
				return {
					completed: false,
					failedCount: 0,
					pendingCount: 0,
					ranTasks: false,
				}
			}
		}

		// Check for RemoveLocalTask during auto-sync and ask for confirmation
		if (
			mode === SyncStartMode.AUTO_SYNC &&
			this.settings.confirmBeforeDeleteInAutoSync
		) {
			const removeLocalTasks = confirmedTasks.filter(
				(t) => t instanceof RemoveLocalTask,
			)
			if (removeLocalTasks.length > 0) {
				new Notice(i18n.t('deleteConfirm.warningNotice'), 3000)
				const { tasksToDelete, tasksToReupload } = await closeModalOnAbort(
					new DeleteConfirmModal(this.app, removeLocalTasks),
					this.options.signal,
				).openAndWait()

				// Create corresponding Push/Mkdir tasks for each task to reupload
				const mkdirTasksMap = new Map<string, MkdirRemoteTask>()
				const pushTasks: PushTask[] = []
				// Cache paths that we've confirmed exist remotely
				const remoteExistsCache = new Set<string>()

				/**
				 * Helper function to mark a path and all its parents as existing
				 */
				const markPathAndParentsAsExisting = (remotePath: string) => {
					let current = remotePath
					while (
						current &&
						current !== '.' &&
						current !== '' &&
						current !== '/'
					) {
						if (remoteExistsCache.has(current)) {
							break // Already marked, all parents must be marked too
						}
						remoteExistsCache.add(current)
						current = stdRemotePath(dirname(current))
					}
				}

				/**
				 * Helper function to ensure parent directory exists or create mkdir task
				 */
				const ensureParentDir = async (
					localPath: string,
					remotePath: string,
				) => {
					const parentLocalPath = normalizePath(dirname(localPath))
					const parentRemotePath = stdRemotePath(dirname(remotePath))

					// Root path or vault root, no need to check
					if (
						parentLocalPath === '.' ||
						parentLocalPath === '' ||
						parentLocalPath === '/'
					) {
						return
					}

					// Already collected in new tasks, no need to check remote
					if (mkdirTasksMap.has(parentRemotePath)) {
						return
					}

					// Already exists in confirmed tasks, no need to check remote
					const existsInConfirmedTasks = confirmedTasks.some(
						(t) =>
							t instanceof MkdirRemoteTask &&
							stdRemotePath(t.remotePath) === parentRemotePath,
					)
					if (existsInConfirmedTasks) {
						return
					}

					// Already confirmed to exist remotely
					if (remoteExistsCache.has(parentRemotePath)) {
						return
					}

					// Check if parent directory exists remotely using webdav.stat
					try {
						await webdav.stat(parentRemotePath)
						// Directory exists, mark it and all parents as existing
						markPathAndParentsAsExisting(parentRemotePath)
					} catch (e) {
						this.logger.error(e)
						// Directory doesn't exist, create mkdir task
						// No need to check parent's parent since createDirectory uses recursive: true
						const mkdirTask = new MkdirRemoteTask({
							vault: this.vault,
							webdav: webdav,
							remoteBaseDir: this.remoteBaseDir,
							remotePath: parentRemotePath,
							localPath: parentLocalPath,
							syncRecord: syncRecord,
							logger: this.logger,
						})
						mkdirTasksMap.set(parentRemotePath, mkdirTask)
					}
				}

				const isReceiveOnly =
					syncPolicy === SyncPolicy.ReceiveOnly ||
					syncPolicy === SyncPolicy.ReceiveOnlyRevertLocalChanges

				if (!isReceiveOnly) {
					for (const task of tasksToReupload) {
						const stat = await statVaultItem(this.vault, task.localPath)
						if (!stat) {
							// File doesn't exist, skip
							continue
						}

						// Ensure parent directory exists
						await ensureParentDir(task.localPath, task.remotePath)

						if (stat.isDir) {
							// Directory → MkdirRemoteTask
							const mkdirTask = new MkdirRemoteTask(task.options)
							mkdirTasksMap.set(stdRemotePath(task.remotePath), mkdirTask)
						} else {
							// File → PushTask
							const pushTask = new PushTask(task.options)
							pushTasks.push(pushTask)
						}
					}
				}

				const mkdirTasks = Array.from(mkdirTasksMap.values())

				// Create set of tasks to delete
				const deleteTaskSet = new Set(tasksToDelete)

				// Remove parent directory delete tasks for reupload files
				// If we reupload /a/b/c/file.png, we shouldn't delete /a, /a/b, or /a/b/c
				for (const reuploadTask of tasksToReupload) {
					let currentPath = normalizePath(reuploadTask.localPath)
					// Check all parent paths
					while (
						currentPath &&
						currentPath !== '.' &&
						currentPath !== '' &&
						currentPath !== '/'
					) {
						currentPath = normalizePath(dirname(currentPath))
						if (
							currentPath === '.' ||
							currentPath === '' ||
							currentPath === '/'
						) {
							break
						}
						// Find and remove parent directory delete tasks
						for (const deleteTask of deleteTaskSet) {
							if (deleteTask.localPath === currentPath) {
								deleteTaskSet.delete(deleteTask)
								break
							}
						}
					}
				}

				// Replace task list, putting mkdir tasks first
				for (const removeTask of removeLocalTasks) {
					if (!deleteTaskSet.has(removeTask)) {
						cancelledLocalDeletes.add(removeTask.localPath)
					}
				}

				const otherTasks: BaseTask[] = []
				const deleteTasks: RemoveLocalTask[] = []

				for (const t of confirmedTasks) {
					if (!(t instanceof RemoveLocalTask)) {
						otherTasks.push(t)
						continue
					}
					// If in delete list, keep RemoveLocalTask
					if (deleteTaskSet.has(t)) {
						deleteTasks.push(t)
						continue
					}
					// If in reupload list, already in mkdirTasks/pushTasks
					// If not in any list (user cancelled), skip
				}

				// Reassemble task list: mkdir → other tasks → push → delete
				confirmedTasks = [
					...mkdirTasks,
					...otherTasks,
					...pushTasks,
					...deleteTasks,
				]
			}
		}

		const confirmedTasksUniq = Array.from(
			new Set([...confirmedTasks, ...noopTasks, ...skippedTasks]),
		)

		// Both release folders already exist. Keep their files together and manifest last.
		const optimizedTasks = [
			...chosen,
			...optimizeTasksForExecution(confirmedTasksUniq, {
				cancelledMoveSources,
				cancelledLocalDeletes,
			}),
		].filter((task) => this.scope.allowsTask(task))

		const totalDisplayableTasks = optimizedTasks.filter(
			(t) => !(t instanceof NoopTask || t instanceof CleanRecordTask),
		)
		this.throwIfCancelled()
		const hasMutations = optimizedTasks.some(
			(task) =>
				!(
					task instanceof NoopTask ||
					task instanceof SkippedTask ||
					task instanceof CleanRecordTask
				),
		)
		if (!(await this.validateRemoteRoot(hasMutations))) return undefined
		this.throwIfCancelled()

		// Use scan metadata without reading file contents into mobile memory.
		const largeLocalPaths = new Set(
			Platform.isMobile
				? localStats
						.filter(
							({ stat }) =>
								!stat.isDir &&
								(stat.size ?? 0) > MOBILE_LARGE_UPLOAD_WARNING_BYTES,
						)
						.map(({ stat }) => stat.path)
				: [],
		)

		// Emit start sync event after all confirmations are done
		emitStartSync({ showNotice })
		const progress = {
			total: totalDisplayableTasks.length,
			completedCount: 0,
		}
		if (progress.total > 0) {
			emitSyncProgress({
				...progress,
				running: null,
				hasLargeUploads: totalDisplayableTasks.some(
					(task) =>
						task instanceof PushTask && largeLocalPaths.has(task.localPath),
				),
			})
		}
		const chunkSize = 200
		const taskChunks = chunk(optimizedTasks, chunkSize)
		const allTasksResult: TaskResult[] = []
		let rateLimited = false
		const updateMtimeProgress: UpdateMtimeProgress = {
			total: countRecordUpdateOperations(optimizedTasks),
			completed: 0,
		}
		const failedMoveSources = new Set<string>()
		const failedLocalDeleteCollisionKeys = new Set<string>()

		for (const taskChunk of taskChunks) {
			const chunkResult = await this.execTasks(
				taskChunk,
				progress,
				failedMoveSources,
				failedLocalDeleteCollisionKeys,
			)
			allTasksResult.push(...chunkResult)
			await this.updateMtimeInRecord(
				taskChunk,
				chunkResult,
				updateMtimeProgress,
			)

			if (this.isCancelled) {
				break
			}
			if (
				chunkResult.some(
					(result) => !result.success && is503Error(result.error),
				)
			) {
				rateLimited = true
				break
			}
		}

		// An automatic retry must not authorize overwriting the newly observed edit.
		const canReplanLocalEdit =
			syncPolicy === SyncPolicy.ReceiveOnly ||
			(syncPolicy === SyncPolicy.TwoWay &&
				this.conflictStrategy !== ConflictStrategy.ServerPriority)
		if (
			retry.remaining > 0 &&
			!this.isCancelled &&
			!rateLimited &&
			allTasksResult.some((result) => !result.success) &&
			allTasksResult.every(
				(result, index) =>
					result.success ||
					optimizedTasks[index].versionChanged === 'remote' ||
					(canReplanLocalEdit &&
						optimizedTasks[index].versionChanged === 'local'),
			)
		) {
			retry.changedPullTargets.clear()
			for (const task of optimizedTasks) {
				if (task.versionChanged === 'local')
					retry.changedPullTargets.add(task.localPath)
			}
			retry.remaining--
			await this.localState.traversal.clear()
			return undefined
		}

		const failedCount = allTasksResult.filter((r) => !r.success).length
		const pendingCount = allTasksResult.reduce((count, result, index) => {
			if (!result.success || !result.skipRecord) return count
			const task = optimizedTasks[index]
			return (
				count +
				(task instanceof SkippedTask || task instanceof ConflictResolveTask
					? 1
					: 0)
			)
		}, 0)
		const has503Failure =
			rateLimited ||
			allTasksResult.some((r) => !r.success && is503Error(r.error))
		const rateLimitedUntil = has503Failure
			? Date.now() + REMOTE_RATE_LIMIT_COOLDOWN_MS
			: undefined

		if (this.isCancelled) {
			emitSyncCancelled()
			return {
				completed: false,
				failedCount,
				pendingCount,
				ranTasks: allTasksResult.length > 0,
				rateLimitedUntil,
			}
		}

		const conflictCopyCount = optimizedTasks.reduce(
			(total, task, index) =>
				total +
				(allTasksResult[index]?.success && task instanceof ConflictResolveTask
					? task.conflictCopyCount
					: 0),
			0,
		)
		this.logger.info(
			`[Sync] Completed: ${allTasksResult.length - failedCount} success, ${failedCount} failed`,
		)
		if (failedCount > 0) {
			this.logger.debug(
				'[Sync] Failed tasks',
				allTasksResult.flatMap((result, index) =>
					result.success
						? []
						: [
								{
									path: optimizedTasks[index].localPath,
									error: describeSyncError(result.error),
								},
							],
				),
			)
		}

		emitEndSync({
			failedCount,
			pendingCount,
			showNotice,
			scanIssues: this.scope.issues,
			conflictCopyCount,
		})
		return {
			completed: !rateLimited,
			failedCount,
			pendingCount,
			ranTasks: true,
			rateLimitedUntil,
		}
	}

	private async validateRemoteRoot(hasMutations: boolean): Promise<boolean> {
		if (this.remoteRootExists) return true
		this.throwIfCancelled()
		const webdav = this.webdav
		const root = stdRemotePath(this.remoteBaseDir)
		if (await webdav.exists(root)) return false
		if (hasMutations) {
			const parent = dirname(root)
			if (parent !== '/')
				await webdav.createDirectory(stdRemotePath(parent), { recursive: true })
			try {
				// A non-recursive MKCOL must fail if the root already exists.
				await webdav.createDirectory(root)
			} catch (error) {
				if (extractHttpStatus(error) === 405 && (await webdav.exists(root)))
					return false
				throw error
			}
		}
		this.throwIfCancelled()
		// This plan was made against an empty remote. Retire only the records
		// it had authority over, once its missing-root assumption is verified.
		const records = await this.syncRecord.getRecords()
		const retained = new Map(
			[...records].filter(
				([path, record]) => !this.scope.allowsRecord(path, record),
			),
		)
		if (retained.size !== records.size)
			await this.syncRecord.setRecords(retained)
		return true
	}

	/** `progress` counts displayable tasks across chunks; advanced in place. */
	private async execTasks(
		tasks: BaseTask[],
		progress: { total: number; completedCount: number },
		failedMoveSources: Set<string>,
		failedLocalDeleteCollisionKeys: Set<string>,
	) {
		const res: TaskResult[] = []
		// Filter out NoopTask and CleanRecordTask from total count for progress display
		const tasksToDisplay = tasks.filter(
			(t) => !(t instanceof NoopTask || t instanceof CleanRecordTask),
		)

		this.logger.debug(`Starting to execute sync tasks`, {
			totalTasks: tasks.length,
			displayedTasks: tasksToDisplay.length,
			totalDisplayableTasks: progress.total,
			alreadyCompleted: progress.completedCount,
		})

		for (let i = 0; i < tasks.length; ++i) {
			const task = tasks[i]
			if (this.isCancelled) {
				break
			}

			const isDisplayable = !(
				task instanceof NoopTask || task instanceof CleanRecordTask
			)

			this.logger.debug(
				`Executing task [${i + 1}/${tasks.length}] ${task.localPath}`,
				{
					taskName: getTaskName(task),
					taskPath: task.localPath,
				},
			)

			if (isDisplayable) emitSyncProgress({ ...progress, running: task })

			let taskResult: TaskResult
			if (
				(task instanceof PullTask || task instanceof PushTask) &&
				this.publishedCopies.has(task.localPath)
			) {
				taskResult = { success: true, skipRecord: true }
			} else if (
				(task instanceof RemoveRemoteTask ||
					task instanceof RemoveRemoteRecursivelyTask) &&
				[...failedMoveSources].some(
					(src) => src === task.localPath || isSub(task.localPath, src),
				)
			) {
				this.logger.warn(
					`[Sync] Skipping remote removal of ${task.localPath} because a preceding move from this path failed`,
				)
				taskResult = {
					success: false,
					skipRecord: true,
					error: new TaskError(
						i18n.t('sync.error.skippedRemoteRemovalAfterFailedMove'),
						task,
					),
				}
			} else if (
				task instanceof PullTask &&
				failedLocalDeleteCollisionKeys.has(getPathCollisionKey(task.localPath))
			) {
				this.logger.warn(
					`[Sync] Skipping pull of ${task.localPath} because a preceding case-colliding local removal failed`,
				)
				taskResult = {
					success: false,
					skipRecord: true,
					error: new TaskError(
						i18n.t('sync.skipReason.path-case-conflict'),
						task,
					),
				}
			} else {
				const group = this.releaseGroups.get(task)
				taskResult = await this.executeWithRetry(task)
				if (group && !taskResult.success) group.state = 'failed'
				if (taskResult.success && task instanceof ConflictResolveTask) {
					for (const path of task.getAdditionalRecordPaths())
						this.publishedCopies.add(path)
				}
				if (task instanceof MoveRemoteTask && !taskResult.success) {
					failedMoveSources.add(task.fromLocalPath)
				}
				if (task instanceof RemoveLocalTask && !taskResult.success) {
					failedLocalDeleteCollisionKeys.add(
						getPathCollisionKey(task.localPath),
					)
				}
			}

			this.logger.debug(
				`Task completed [${i + 1}/${tasks.length}] ${task.localPath}`,
				{
					taskName: getTaskName(task),
					taskPath: task.localPath,
					result: taskResult,
				},
			)

			res[i] = taskResult
			this.shouldReloadSettings ||= this.didUpdateAiSettings(task, taskResult)
			if (isDisplayable) {
				progress.completedCount++
				emitSyncProgress({
					...progress,
					running: null,
					finished: {
						task,
						success: taskResult.success,
						error: taskResult.success
							? undefined
							: describeSyncError(taskResult.error),
					},
				})
			}
		}

		const successCount = res.filter((r) => r.success).length
		this.logger.debug(`All tasks execution completed`, {
			totalTasks: tasks.length,
			successCount: successCount,
			failedCount: tasks.length - successCount,
		})

		return res
	}

	private didUpdateAiSettings(task: BaseTask, result: TaskResult) {
		const removed = result.success && task instanceof RemoveLocalTask
		const received =
			task instanceof ConflictResolveTask
				? task.didWriteLocalFile
				: result.success && !result.skipRecord && task instanceof PullTask
		const dir = this.plugin.manifest?.dir
		if (!dir || (!removed && !received)) return false
		const settingsPath = getPathCollisionKey(`${dir}/data.json`)
		const path = getPathCollisionKey(task.localPath)
		return path === settingsPath || (removed && isSub(path, settingsPath))
	}

	/**
	 * Retries transient 503 task failures with the shared backoff policy.
	 * 503 retries are intentionally unbounded because Nutstore's 30-minute
	 * sliding-window rate limit can recover at any time. A server-provided
	 * Retry-After wins; otherwise retry once per minute.
	 */
	private async executeWithRetry(task: BaseTask): Promise<TaskResult> {
		try {
			let retryWaitShown = false
			try {
				return await retryWith503Backoff(
					async () => {
						const group = this.releaseGroups.get(task)
						if (group) {
							try {
								if (
									group.state === 'failed' ||
									(group.state === 'pending' &&
										!(await verifyRelease(group.conflict)))
								) {
									throw new Error(i18n.t('release.changed'))
								}
								group.state = 'verified'
							} catch (error) {
								return {
									success: false,
									error: toTaskError(error, task),
								} as const
							}
						}
						return task.exec()
					},
					{
						is503Result: (result) =>
							!result.success && is503Error(result.error),
						getResultError: (result) =>
							result.success ? undefined : result.error,
						signal: this.signal,
						initialDelayMs: SYNC_503_RETRY_DELAY_MS,
						maxDelayMs: SYNC_503_RETRY_DELAY_MS,
						maxAttempts: MAX_503_RETRIES,
						onRetry: (attempt, delayMs, source) => {
							const retryAt =
								source === 'retry-after' ? Date.now() + delayMs : null
							retryWaitShown = retryAt !== null
							emitSyncRetryWait(retryAt)
							this.logger.warn(
								`[Sync] 503 on ${task.localPath}, retry #${attempt} in ${delayMs / 1000}s`,
							)
						},
					},
				)
			} finally {
				if (retryWaitShown) emitSyncRetryWait(null)
			}
		} catch (error) {
			if (this.isCancelled || isAbortError(error)) {
				return {
					success: false,
					error: new TaskError(i18n.t('sync.cancelled'), task),
				}
			}
			throw error
		}
	}

	async updateMtimeInRecord(
		tasks: BaseTask[],
		results: TaskResult[],
		progress: UpdateMtimeProgress,
	) {
		return updateMtimeInRecordUtil({
			vault: this.options.stateVault,
			syncRecord: this.syncRecord,
			remoteFs: this.remoteFs,
			tasks,
			results,
			batch_size: 10,
			logger: this.logger,
			progress,
			scope: this.scope,
		})
	}

	get app() {
		return this.plugin.app
	}

	get webdav() {
		return this.options.webdav
	}

	get vault() {
		return this.options.vault
	}

	get remoteBaseDir() {
		return this.options.remoteBaseDir
	}

	get conflictStrategy() {
		return this.options.conflictStrategy ?? this.settings.conflictStrategy
	}
}
