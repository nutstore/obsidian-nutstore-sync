import type { ModuleScope } from '~/modules/lifecycle'
import { guardVault } from '~/modules/guard-io'
import { isAbortError, throwIfAborted } from '~/utils/abort'
import { NutstoreSync, SyncStartMode } from '~/sync'
import { Notice } from 'obsidian'
import { IN_DEV } from '~/consts'
import { emitSyncError, emitSyncCancelled, onCancelSync } from '~/events'
import i18n from '~/i18n'
import type { SyncStartResult } from '~/sync'
import { getConfigDirPruningRule } from '~/utils/config-dir-rules'
import { getSyncPolicyLabel, getSyncTriggerLabel } from '~/sync/log'
import type { SyncSelection } from '~/settings/types'
import logger from '~/utils/logger'
import { BaseService } from './service.interface'
import type NutstorePlugin from '..'

export interface SyncOptions extends Partial<SyncSelection> {
	mode: SyncStartMode
	scheduled?: boolean
}

export default class SyncExecutorService extends BaseService {
	private active?: { work: Promise<boolean>; pendingAutoSync: boolean }
	private remoteRateLimitedUntil = 0

	constructor(private plugin: NutstorePlugin) {
		super()
	}

	isRunning() {
		return !!this.active
	}

	executeSync(options: SyncOptions): Promise<boolean> {
		if (!this.plugin.sync.lifecycle.active) return Promise.resolve(false)
		// Every trigger shares the host readiness boundary, including manual requests.
		if (!this.plugin.app.workspace.layoutReady) return Promise.resolve(false)
		if (
			!this.plugin.remoteBaseDir ||
			(options.mode === SyncStartMode.AUTO_SYNC &&
				!this.plugin.isAccountConfigured())
		)
			return Promise.resolve(false)
		if (this.active) {
			if (options.mode === SyncStartMode.AUTO_SYNC)
				this.active.pendingAutoSync = true
			else new Notice(i18n.t('sync.blockedBySync'))
			return Promise.resolve(false)
		}
		if (this.isRemoteRateLimited()) {
			logger.debug('Sync skipped while remote rate limit cooldown is active:', {
				mode: options.mode,
				remainingMs: this.remoteRateLimitedUntil - Date.now(),
			})
			if (options.mode === SyncStartMode.MANUAL_SYNC)
				new Notice(i18n.t('sync.error.requestsTooFrequent'))
			return Promise.resolve(false)
		}
		const scope = this.plugin.sync.lifecycle.scope
		const cancellation = new AbortController()
		const cancel = () => cancellation.abort()
		const subscription = onCancelSync().subscribe(cancel)
		scope.signal.addEventListener('abort', cancel, { once: true })
		// Publish ownership before any preparation callback can re-enter or
		// finish synchronously. Cancellation is already listening at this point.
		const work = Promise.resolve()
			.then(() => this.performSync(options, scope, cancellation.signal))
			.finally(() => {
				subscription.unsubscribe()
				scope.signal.removeEventListener('abort', cancel)
			})
		this.active = { work, pendingAutoSync: false }
		this.plugin.sync.ribbon.update()
		return work
	}

	async stop() {
		if (!this.active) return
		this.active.pendingAutoSync = false
		await this.active.work
	}

	private async performSync(
		options: SyncOptions,
		scope: ModuleScope,
		signal: AbortSignal,
	) {
		const check = () => {
			scope.check()
			throwIfAborted(signal)
		}
		let result: SyncStartResult | undefined
		try {
			check()
			if (this.plugin.sync.gc.isRunningNow()) {
				if (IN_DEV && options.mode === SyncStartMode.MANUAL_SYNC) {
					new Notice(i18n.t('sync.stoppingGcForSync'))
				}
				await scope.wait(this.plugin.sync.gc.waitUntilIdle())
				check()
			}

			const syncPolicy =
				options.syncPolicy ?? this.plugin.localSettings.syncPolicy
			const conflictStrategy =
				options.conflictStrategy ?? this.plugin.settings.conflictStrategy

			if (!this.plugin.isAccountConfigured()) {
				new Notice(i18n.t('sync.error.accountNotConfigured'))
				return false
			}

			if (
				options.mode === SyncStartMode.MANUAL_SYNC &&
				this.plugin.settings.configDirSyncMode === 'all'
			) {
				const configDir = this.plugin.app.vault.configDir
				const pruningRule = getConfigDirPruningRule(
					configDir,
					this.plugin.settings.filterRules.rules,
				)
				if (pruningRule) {
					new Notice(
						i18n.t('settings.configDirSync.syncNotice', {
							configDir,
							rule: pruningRule.expr,
						}),
					)
				}
			}

			logger.info('Sync starting with settings:', {
				triggerMode: getSyncTriggerLabel(options.mode),
				syncPolicy: getSyncPolicyLabel(syncPolicy),
				conflictStrategy,
				loginMode: this.plugin.settings.loginMode,
				remoteBaseDir: this.plugin.remoteBaseDir,
				realtimeSync: this.plugin.settings.realtimeSync,
				autoSyncIntervalSeconds: this.plugin.settings.autoSyncIntervalSeconds,
				startupSyncDelaySeconds: this.plugin.settings.startupSyncDelaySeconds,
				confirmBeforeSync: this.plugin.settings.confirmBeforeSync,
				confirmBeforeDeleteInAutoSync:
					this.plugin.settings.confirmBeforeDeleteInAutoSync,
				configDirSyncMode: this.plugin.settings.configDirSyncMode,
			})

			const settings = { ...this.plugin.settings }
			const connection = this.plugin.getConnectionSnapshot(settings)
			const remoteBaseDir = this.plugin.remoteBaseDir
			const token = await scope.wait(this.plugin.getToken(connection))
			check()
			const remoteAccountId = await scope.wait(
				this.plugin.getRemoteAccountId(connection),
			)
			check()
			const webdav = await this.plugin.sync.webdav.createWebDAVClient(
				check,
				connection,
			)
			check()
			const sync = new NutstoreSync(this.plugin, {
				conflictStrategy,
				vault: guardVault(this.plugin.app.vault, check, scope.track),
				stateVault: guardVault(this.plugin.app.vault, scope.check, scope.track),
				signal,
				mode: options.mode,
				scheduled: options.scheduled,
				syncPolicy,
				token,
				remoteAccountId,
				remoteBaseDir,
				settings,
				webdav,
			})

			result = await sync.start()
			if (result.rateLimitedUntil) {
				this.applyRemoteRateLimit(result.rateLimitedUntil, options.mode)
			}

			return (
				result.completed &&
				result.failedCount === 0 &&
				!scope.signal.aborted &&
				!signal.aborted
			)
		} catch (error) {
			if (signal.aborted) {
				emitSyncCancelled()
				return false
			}
			if (scope.signal.aborted || isAbortError(error)) return false
			emitSyncError(error as Error, 'beforeRun')
			logger.error('Sync error:', error)
			return false
		} finally {
			const pendingAutoSync = this.active?.pendingAutoSync
			this.active = undefined
			this.plugin.sync.ribbon.update()
			if (!scope.signal.aborted) {
				if (result?.shouldReloadSettings) {
					await this.plugin.settingsService
						.reloadAiSettings()
						.catch((error) => {
							logger.error('Could not apply synchronized AI settings', error)
						})
				}
				if (result?.ranTasks) {
					await this.plugin.sync.gc.runBlobGc().catch((error) => {
						logger.error('Error running auto GC after sync end:', error)
					})
				}
			}
			// Failed preparation waits for a new trigger instead of draining stale requests.
			if (
				result?.completed &&
				!scope.signal.aborted &&
				!signal.aborted &&
				pendingAutoSync &&
				!this.active
			) {
				void this.executeSync({ mode: SyncStartMode.AUTO_SYNC })
			}
		}
	}

	private isRemoteRateLimited(): boolean {
		if (Date.now() < this.remoteRateLimitedUntil) return true
		if (this.remoteRateLimitedUntil > 0) {
			logger.info('Remote rate limit cooldown expired:', {
				until: new Date(this.remoteRateLimitedUntil).toISOString(),
			})
		}
		this.remoteRateLimitedUntil = 0
		return false
	}

	private applyRemoteRateLimit(until: number, mode: SyncStartMode) {
		const now = Date.now()
		const extended = now < this.remoteRateLimitedUntil
		const deadline = Math.max(this.remoteRateLimitedUntil, until)
		if (deadline <= this.remoteRateLimitedUntil) return

		this.remoteRateLimitedUntil = deadline
		logger.warn('Remote rate limit cooldown active:', {
			mode,
			until: new Date(deadline).toISOString(),
			remainingMs: deadline - now,
			extended,
		})
	}
}
