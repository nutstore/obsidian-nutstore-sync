import { clamp } from 'es-toolkit/compat'
import { SyncStartMode } from '~/sync'
import type NutstorePlugin from '..'
import { BaseService } from './service.interface'
import type SyncExecutorService from './sync-executor.service'

type Schedule =
	| { kind: 'startup'; seconds: number; timer: number }
	| { kind: 'interval'; seconds: number; timer: number }
	| { kind: 'disabled' }

export default class ScheduledSyncService extends BaseService {
	private schedule?: Schedule

	constructor(
		private plugin: NutstorePlugin,
		private syncExecutor: SyncExecutorService,
	) {
		super()
	}

	override onload() {
		this.clearSchedule()
		const { signal } = this.plugin.sync.lifecycle.scope
		this.plugin.app.workspace.onLayoutReady(() => {
			if (!signal.aborted) this.scheduleNext(true)
		})
	}

	updateInterval() {
		// Before layout readiness and during startup sync, the next callback
		// reads the latest settings. There is no timer to reschedule yet.
		if (!this.schedule || !this.plugin.sync.lifecycle.active) return
		this.scheduleNext(this.schedule.kind === 'startup')
	}

	private scheduleNext(startup: boolean) {
		const { startupSyncDelaySeconds, autoSyncIntervalSeconds } =
			this.plugin.settings
		if (!this.plugin.isAccountConfigured() || !this.plugin.remoteBaseDir) {
			this.clearSchedule()
			this.schedule = { kind: 'disabled' }
			return
		}
		const kind = startup && startupSyncDelaySeconds > 0 ? 'startup' : 'interval'
		const seconds =
			kind === 'startup' ? startupSyncDelaySeconds : autoSyncIntervalSeconds
		if (this.schedule?.kind === kind && this.schedule.seconds === seconds)
			return
		this.clearSchedule()
		const delay = clamp(seconds * 1000, 0, 2 ** 31 - 1)
		const { signal } = this.plugin.sync.lifecycle.scope
		if (!(delay > 0)) {
			this.schedule = { kind: 'disabled' }
		} else if (kind === 'startup') {
			const timer = window.setTimeout(() => {
				if (signal.aborted) return
				this.schedule = undefined
				void this.syncExecutor
					.executeSync({ mode: SyncStartMode.AUTO_SYNC, scheduled: true })
					.finally(() => {
						if (!signal.aborted) this.scheduleNext(false)
					})
			}, delay)
			this.schedule = { kind, seconds, timer }
		} else {
			const timer = window.setInterval(() => {
				if (!signal.aborted)
					void this.syncExecutor.executeSync({
						mode: SyncStartMode.AUTO_SYNC,
						scheduled: true,
					})
			}, delay)
			this.schedule = { kind, seconds, timer }
		}
	}

	private clearSchedule() {
		if (this.schedule?.kind === 'startup')
			window.clearTimeout(this.schedule.timer)
		if (this.schedule?.kind === 'interval')
			window.clearInterval(this.schedule.timer)
		this.schedule = undefined
	}

	override onunload() {
		this.clearSchedule()
	}
}
