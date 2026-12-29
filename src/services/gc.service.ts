import { Notice } from 'obsidian'
import { IN_DEV } from '~/consts'
import { emitGcProgress } from '~/events/gc-progress'
import i18n from '~/i18n'
import { SyncLocalState } from '~/sync/local-state'
import { guardVault } from '~/modules/guard-io'
import { isAbortError } from '~/utils/abort'
import { AsyncMutex } from '~/utils/async-lock'
import logger from '~/utils/logger'
import { BaseService } from './service.interface'
import type NutstorePlugin from '..'

export type GcRunResult =
	| {
			ok: true
			deletedCount: number
	  }
	| {
			ok: false
			reason: 'sync' | 'gc' | 'cancelled'
	  }

export default class GcService extends BaseService {
	private readonly lock = new AsyncMutex()

	constructor(private plugin: NutstorePlugin) {
		super()
	}

	isRunningNow() {
		return this.lock.isLocked()
	}

	async waitUntilIdle(): Promise<void> {
		await this.lock.waitForUnlock()
	}

	async runCacheMaintenance<T>(maintain: () => Promise<T>): Promise<T> {
		if (this.lock.isLocked())
			throw new Error(i18n.t('settings.cache.gcBlockedByGc'))
		if (this.plugin.sync.executor.isRunning())
			throw new Error(i18n.t('settings.cache.gcBlockedBySync'))
		return this.lock.runExclusive(maintain)
	}

	async runBlobGc(): Promise<GcRunResult> {
		if (!this.plugin.sync.lifecycle.active)
			return { ok: false, reason: 'cancelled' }
		const scope = this.plugin.sync.lifecycle.scope
		if (this.plugin.sync.executor.isRunning()) {
			if (IN_DEV) {
				new Notice(i18n.t('settings.cache.gcBlockedBySync'))
			}
			return { ok: false, reason: 'sync' }
		}

		if (this.lock.isLocked()) {
			if (IN_DEV) {
				new Notice(i18n.t('settings.cache.gcBlockedByGc'))
			}
			return { ok: false, reason: 'gc' }
		}

		const release = await this.lock.acquire()
		// A sync owns the executor until GC releases the lock. This also
		// covers a sync requested while acquire() was still resolving.
		const shouldStop = () =>
			scope.signal.aborted || this.plugin.sync.executor.isRunning()
		try {
			if (shouldStop()) return { ok: false, reason: 'cancelled' }
			const start = window.performance?.now?.() ?? Date.now()
			const storage = await scope.wait(
				SyncLocalState.forPlugin(
					this.plugin,
					guardVault(this.plugin.app.vault, scope.check, scope.track),
				),
			)
			const deletedCount = await scope.wait(
				storage.collectBases(emitGcProgress, shouldStop),
			)
			const durationMs = (window.performance?.now?.() ?? Date.now()) - start
			logger.debug('Blob GC completed', {
				deletedCount,
				durationMs: Number(durationMs.toFixed(2)),
			})
			if (shouldStop()) {
				return {
					ok: false,
					reason: 'cancelled',
				}
			}
			return {
				ok: true,
				deletedCount,
			}
		} catch (error) {
			if (scope.signal.aborted || isAbortError(error)) {
				return {
					ok: false,
					reason: 'cancelled',
				}
			}
			throw error
		} finally {
			release()
		}
	}
}
