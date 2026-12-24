import { Notice, TFolder } from 'obsidian'
import type NutstorePlugin from '~/index'
import i18n from '~/i18n'
import { emitCancelSync } from '~/events'
import type { GlobFilterRule } from '~/migrations/versioned-types'
import { SyncStartMode } from '~/sync'
import SyncExecutorService from '~/services/sync-executor.service'
import WebDavSsoService from '~/services/webdav-sso.service'
import { WebDAVService } from '~/services/webdav.service'
import GcService from '~/services/gc.service'
import ScheduledSyncService from '~/services/scheduled-sync.service'
import RealtimeSyncService from '~/services/realtime-sync.service'
import EventsService from '~/services/events.service'
import ConflictActionService from '~/services/conflict-action.service'
import { ProgressService } from '~/services/progress.service'
import { StatusService } from '~/services/status.service'
import { SyncRibbonManager } from '~/components/SyncRibbonManager'
import SelectRemoteBaseDirModal from '~/components/SelectRemoteBaseDirModal'
import SyncConfirmModal from '~/components/SyncConfirmModal'
import { executeIgnoreTargets } from '~/components/sync-filter-ignore'
import type { SyncSelection } from '~/settings/types'
import {
	compileFilterRules,
	getExactPathExclusionRemoval,
	isFilterPathExcluded,
	type FilterPathTarget,
} from '~/utils/glob-match'
import logger from '~/utils/logger'
import ConflictResolverView, {
	clearConflictResolverOpen,
	CONFLICT_RESOLVER_VIEW_TYPE,
	prepareConflictResolverOpen,
} from '~/views/conflict-resolver.view'
import { ModuleLifecycle, type ModuleScope } from './lifecycle'

/** Owns synchronization, its triggers and its presentation for one plugin. */
export class SyncModule {
	readonly executor: SyncExecutorService
	readonly webdav: WebDAVService
	readonly sso: WebDavSsoService
	readonly gc: GcService
	readonly scheduled: ScheduledSyncService
	readonly realtime: RealtimeSyncService
	readonly events: EventsService
	readonly progress: ProgressService
	readonly status: StatusService
	readonly ribbon: SyncRibbonManager
	readonly conflictActions: ConflictActionService
	readonly lifecycle = new ModuleLifecycle(
		(scope) => this.start(scope),
		() => this.stop(),
	)

	constructor(private readonly plugin: NutstorePlugin) {
		this.executor = new SyncExecutorService(plugin)
		this.webdav = new WebDAVService(plugin)
		this.sso = new WebDavSsoService(plugin)
		this.gc = new GcService(plugin)
		this.scheduled = new ScheduledSyncService(plugin, this.executor)
		this.realtime = new RealtimeSyncService(plugin, this.executor)
		this.events = new EventsService(plugin)
		this.progress = new ProgressService(plugin)
		this.status = new StatusService(plugin)
		this.ribbon = new SyncRibbonManager(plugin)
		this.conflictActions = new ConflictActionService(plugin)
	}

	registerViews() {
		this.plugin.registerView(
			CONFLICT_RESOLVER_VIEW_TYPE,
			(leaf) => new ConflictResolverView(leaf, this.plugin),
		)
	}

	private start(scope: ModuleScope) {
		for (const service of [
			this.events,
			this.progress,
			this.status,
			this.ribbon,
			this.realtime,
			this.scheduled,
			this.conflictActions,
		]) {
			service.onload()
			scope.register(() => service.onunload())
		}
		this.registerFileIgnoreMenu(scope)
		this.plugin.addCommand({
			id: 'start-sync',
			name: i18n.t('sync.startButton'),
			icon: 'refresh-cw',
			checkCallback: (checking) => {
				if (scope.signal.aborted || this.executor.isRunning()) return false
				if (!checking) this.requestSync()
				return true
			},
		})
		this.plugin.addCommand({
			id: 'sync-with-options',
			name: i18n.t('sync.options'),
			checkCallback: (checking) => {
				if (scope.signal.aborted || this.executor.isRunning()) return false
				if (!checking) this.requestSync(true)
				return true
			},
		})
		this.plugin.addCommand({
			id: 'stop-sync',
			name: i18n.t('sync.stopButton'),
			icon: 'x-circle',
			checkCallback: (checking) => {
				if (scope.signal.aborted || !this.executor.isRunning()) return false
				if (!checking) emitCancelSync()
				return true
			},
		})
		this.plugin.addCommand({
			id: 'show-sync-progress',
			name: i18n.t('sync.showProgressButton'),
			icon: 'activity',
			checkCallback: (checking) => {
				if (scope.signal.aborted) return false
				if (!checking) this.progress.showProgressModal()
				return true
			},
		})
		this.plugin.addCommand({
			id: 'open-conflict-resolver',
			name: i18n.t('conflictResolver.openCommand'),
			icon: 'git-merge',
			checkCallback: (checking) => {
				if (scope.signal.aborted) return false
				if (!checking) void this.openConflictResolver()
				return true
			},
		})
		scope.register(() => {
			for (const id of [
				'start-sync',
				'sync-with-options',
				'stop-sync',
				'show-sync-progress',
				'open-conflict-resolver',
			])
				this.plugin.removeCommand(id)
		})
	}

	private registerFileIgnoreMenu(scope: ModuleScope) {
		const workspace = this.plugin.app.workspace
		const ref = workspace.on('file-menu', (menu, file, source) => {
			if (
				source !== 'file-explorer-context-menu' &&
				source !== 'file-explorer'
			) {
				return
			}
			const isDir = file instanceof TFolder
			if (isDir && file.isRoot()) return
			const target = { path: file.path, isDir }
			const rules = this.plugin.settings.filterRules.rules
			const excluded = isFilterPathExcluded(target, compileFilterRules(rules))
			const removal = excluded
				? getExactPathExclusionRemoval(rules, target)
				: undefined
			const disabled = excluded && !removal
			let action = i18n.t(isDir ? 'sync.ignoreFolder' : 'sync.ignoreFile')
			if (disabled) action = i18n.t('sync.excludedByOtherRules')
			if (removal) {
				action = i18n.t(
					removal.stillExcluded
						? 'sync.removePathExclusion'
						: 'sync.restoreSync',
				)
			}

			menu.addItem((item) => {
				const title = i18n.t('sync.menuTitle')
				const runAction = () => {
					if (scope.signal.aborted || disabled || file.path !== target.path) {
						return
					}
					if (removal) {
						void this.restoreFileSync(target, removal.rule)
						return
					}
					void executeIgnoreTargets(
						{
							ignoreTargets: (targets) =>
								this.plugin.settingsService.addExcludedFilterPaths(targets),
						},
						[target],
						target.path,
					)
				}
				item.setTitle(title).setIcon('cloud')
				const submenu = item.setSubmenu?.()
				if (submenu) {
					submenu.addItem((subItem) => {
						subItem
							.setTitle(action)
							.setIcon(removal ? 'cloud' : 'cloud-off')
							.setDisabled(disabled)
							.onClick(runAction)
					})
				} else {
					item
						.setTitle(`${title} · ${action}`)
						.setDisabled(disabled)
						.onClick(runAction)
				}
			})
		})
		scope.register(() => workspace.offref(ref))
	}

	private async restoreFileSync(
		target: FilterPathTarget,
		rule: GlobFilterRule,
	) {
		try {
			const result = await this.plugin.settingsService.removeExactPathExclusion(
				target,
				rule,
			)
			if (!result) return
			new Notice(
				i18n.t(
					result.stillExcluded
						? 'sync.stillExcludedNotice'
						: 'sync.restoredSyncNotice',
					{ path: target.path },
				),
			)
		} catch (error) {
			logger.error('Failed to remove path exclusion', error)
			new Notice(i18n.t('sync.removePathExclusionFailed'))
		}
	}

	private async stop() {
		for (const leaf of this.plugin.app.workspace.getLeavesOfType(
			CONFLICT_RESOLVER_VIEW_TYPE,
		)) {
			leaf.detach()
		}
		await this.executor.stop()
		await this.gc.waitUntilIdle()
	}

	async openConflictResolver(targetPath?: string) {
		if (!this.lifecycle.active) return
		const scope = this.lifecycle.scope
		const workspace = this.plugin.app.workspace
		const existing = workspace.getLeavesOfType(CONFLICT_RESOLVER_VIEW_TYPE)
		const leaf = existing[0] ?? workspace.getLeaf('tab')
		if (!leaf) return
		for (const previous of existing) {
			if (previous !== leaf) previous.detach()
		}
		if (targetPath && !(leaf.view instanceof ConflictResolverView)) {
			// A new view cannot read this intent from `setState` before its first
			// render, so hand it over for `onOpen` to consume.
			prepareConflictResolverOpen(leaf, targetPath)
		}
		try {
			await leaf.setViewState({
				type: CONFLICT_RESOLVER_VIEW_TYPE,
				// `reveal` tells the view this is an explicit request to show a
				// conflict, unlike persisted layout state.
				state: targetPath ? { targetPath, reveal: true } : {},
				active: true,
			})
		} finally {
			clearConflictResolverOpen(leaf)
		}
		if (scope.signal.aborted) {
			leaf.detach()
			return
		}
		void workspace.revealLeaf(leaf)
	}

	/** Commands and ribbon share confirmation, account checks and execution. */
	chooseFolder(after?: () => void) {
		if (!this.lifecycle.active || !this.plugin.isAccountConfigured()) return
		const scope = this.lifecycle.scope
		new SelectRemoteBaseDirModal(this.plugin.app, this.plugin, async (path) => {
			scope.check()
			const previous = this.plugin.settings.remoteDir
			this.plugin.settings.remoteDir = path
			try {
				await this.plugin.settingsService.saveSyncSettings()
			} catch (error) {
				this.plugin.settings.remoteDir = previous
				throw error
			}
			await this.plugin.settingTab.rerenderIfVisible()
			if (!scope.signal.aborted) after?.()
		}).open()
	}

	requestSync(advanced = false) {
		if (!this.lifecycle.active) return
		if (this.executor.isRunning()) {
			this.progress.showProgressModal()
			return
		}
		const scope = this.lifecycle.scope
		if (!this.plugin.isAccountConfigured()) {
			new Notice(i18n.t('sync.error.accountNotConfigured'))
			this.plugin.app.setting?.open()
			this.plugin.app.setting?.openTabById(this.plugin.manifest.id)
			return
		}
		if (!this.plugin.remoteBaseDir) {
			this.chooseFolder(() => this.requestSync(advanced))
			return
		}
		const run = (selection: Partial<SyncSelection> = {}) => {
			if (!scope.signal.aborted)
				void this.executor.executeSync({
					mode: SyncStartMode.MANUAL_SYNC,
					...selection,
				})
		}
		if (advanced || this.plugin.settings.confirmBeforeSync) {
			scope
				.ownModal(
					new SyncConfirmModal(
						this.plugin.app,
						{ ...this.plugin.settings, remoteDir: this.plugin.remoteBaseDir },
						this.plugin.localSettings,
						run,
					),
				)
				.open()
		} else run()
	}
}
