import {
	App,
	Platform,
	PluginSettingTab,
	requireApiVersion,
	type SettingDefinitionItem,
	type SettingDefinitionRender,
} from 'obsidian'
import { Subscription } from 'rxjs'
import { DEFAULT_MEMORY_NOTE_PATH } from '~/ai/memory/memory-note'
import { onNutstoreLlmGatewayAuth } from '~/events/nutstore-llm-gateway-auth'
import { onSsoReceive } from '~/events/sso-receive'
import i18n from '~/i18n'
import type NutstorePlugin from '~/index'
import { ModuleState } from '~/modules/lifecycle'
import { ConflictStrategy } from '~/sync/tasks/conflict-resolve.task'
import { toggleClassTokens } from '~/utils/class-tokens'
import { CONFLICT_STAGING_GLOB } from '~/utils/config-dir-rules'
import { DEFAULT_MOBILE_APP_DOWNLOAD_FILE_CHUNK_SIZE } from '~/utils/download-chunk-size'
import type {
	GlobFilterRule,
	DeviceSettings,
} from '~/migrations/versioned-types'
import type { NutstoreSettings, NutstoreLocalSettings } from '~/settings/types'
import MemorySettingsSection from './ai/memory'
import AIPreferencesSettings from './ai/preferences'
import AISettings from './ai/settings'
import SkillsSettingsSection from './ai/skills'
import SubagentSettingsSection from './ai/subagents'
import MigrationProgressSettings from './migration-progress'
import ModuleSettings from './module'
import BaseSettings from './settings.base'
import AccountSettings from './sync/account'
import AutomationSettings from './sync/automation'
import SyncBackupReminderSettings from './sync/backup-reminder'
import FilterSettings from './sync/filter'
import InterfaceSettings from './sync/interface'
import SynchronizationSettings from './sync/synchronization'
import TransferSettings from './sync/transfer'
import { SETTINGS_TABS, SettingsTabKey } from './tabs'
import PluginRuntimeInfoSettings from './troubleshooting/plugin-runtime-info'
import TroubleshootingSettings from './troubleshooting/settings'

export const ChatboxLocation = {
	Sidebar: 'sidebar',
	Editor: 'editor',
} as const
export type ChatboxLocation = NutstoreSettings['ai']['chatboxLocation']

export const SessionAppOpenMode = {
	Automatic: 'automatic',
	Manual: 'manual',
} as const
export type SessionAppOpenMode = NutstoreSettings['ai']['sessionAppOpenMode']

export const SyncPolicy = {
	TwoWay: 'two-way',
	SendOnly: 'send-only',
	SendOnlyOverrideChanges: 'send-only-override-changes',
	ReceiveOnly: 'receive-only',
	ReceiveOnlyRevertLocalChanges: 'receive-only-revert-local-changes',
} as const
export type SyncPolicy = DeviceSettings['syncPolicy']

export type SyncPolicyI18nKey =
	| 'twoWay'
	| 'sendOnly'
	| 'sendOnlyOverrideChanges'
	| 'receiveOnly'
	| 'receiveOnlyRevertLocalChanges'

export type SyncPolicyNameI18nKey =
	| 'settings.syncPolicy.twoWay'
	| 'settings.syncPolicy.sendOnly'
	| 'settings.syncPolicy.sendOnlyOverrideChanges'
	| 'settings.syncPolicy.receiveOnly'
	| 'settings.syncPolicy.receiveOnlyRevertLocalChanges'

export type ConflictStrategyI18nKey =
	'nsConflict' | 'localPriority' | 'serverPriority'

export function getConflictStrategyI18nKey(
	strategy: ConflictStrategy,
): ConflictStrategyI18nKey {
	switch (strategy) {
		case ConflictStrategy.LocalPriority:
			return 'localPriority'
		case ConflictStrategy.ServerPriority:
			return 'serverPriority'
		case ConflictStrategy.NSConflict:
		default:
			return 'nsConflict'
	}
}

export function getSyncPolicyI18nKey(policy: SyncPolicy): SyncPolicyI18nKey {
	switch (policy) {
		case SyncPolicy.SendOnly:
			return 'sendOnly'
		case SyncPolicy.SendOnlyOverrideChanges:
			return 'sendOnlyOverrideChanges'
		case SyncPolicy.ReceiveOnly:
			return 'receiveOnly'
		case SyncPolicy.ReceiveOnlyRevertLocalChanges:
			return 'receiveOnlyRevertLocalChanges'
		case SyncPolicy.TwoWay:
		default:
			return 'twoWay'
	}
}

export function getSyncPolicyNameI18nKey(
	policy: SyncPolicy,
): SyncPolicyNameI18nKey {
	switch (policy) {
		case SyncPolicy.SendOnly:
			return 'settings.syncPolicy.sendOnly'
		case SyncPolicy.SendOnlyOverrideChanges:
			return 'settings.syncPolicy.sendOnlyOverrideChanges'
		case SyncPolicy.ReceiveOnly:
			return 'settings.syncPolicy.receiveOnly'
		case SyncPolicy.ReceiveOnlyRevertLocalChanges:
			return 'settings.syncPolicy.receiveOnlyRevertLocalChanges'
		case SyncPolicy.TwoWay:
		default:
			return 'settings.syncPolicy.twoWay'
	}
}

function exclude(expr: string): GlobFilterRule {
	return {
		expr,
		options: {
			caseSensitive: false,
		},
		type: 'exclude',
	}
}

const DEFAULT_FILTER_RULES: GlobFilterRule[] = [
	CONFLICT_STAGING_GLOB,
	'**/__MACOSX',
	'**/.DS_Store',
	'**/.env',
	'**/.nomedia',
	'**/.env.*',
	'**/.git',
	'**/.github',
	'**/.gitlab',
	'**/.idea',
	'**/.svn',
	'**/.trash',
	'**/.vscode',
	'**/.codex',
	'**/.opencode',
	'**/.claude',
	'**/.cursor',
	'**/~$*.doc',
	'**/~$*.docx',
	'**/~$*.ppt',
	'**/~$*.pptx',
	'**/~$*.xls',
	'**/~$*.xlsx',
	'**/desktop.ini',
	'**/node_modules',
	'**/Thumbs.db',
].map(exclude)

export const DEFAULT_SETTINGS: NutstoreSettings = {
	nutstoreEnterpriseBaseUrl: '',
	remoteDir: '',
	conflictStrategy: ConflictStrategy.NSConflict,
	loginMode: 'sso',
	confirmBeforeSync: false,
	confirmBeforeDeleteInAutoSync: true,
	filterRules: { rules: DEFAULT_FILTER_RULES },
	skipLargeFiles: { maxSize: '30 MB' },
	mobileAppDownloadFileChunkSize: DEFAULT_MOBILE_APP_DOWNLOAD_FILE_CHUNK_SIZE,
	realtimeSync: false,
	startupSyncDelaySeconds: 0,
	autoSyncIntervalSeconds: 300,
	language: undefined,
	configDirSyncMode: 'none',
	ai: {
		providers: {},
		defaultModel: undefined,
		yolo: false,
		subagents: { explorer: { enabled: false } },
		memory: { enabled: true, path: DEFAULT_MEMORY_NOTE_PATH },
		disabledSkills: [],
		nutstoreLlmGateway: {},
		chatboxLocation: ChatboxLocation.Sidebar,
		sessionAppOpenMode: SessionAppOpenMode.Automatic,
		moduleState: ModuleState.Enabled,
	},
}

/** Sync-tab state is device-local. AI-tab state remains in data.json. */
export const DEFAULT_LOCAL_SETTINGS: NutstoreLocalSettings = {
	nutstoreEnterpriseBaseUrl: '',
	remoteDir: '',
	conflictStrategy: ConflictStrategy.NSConflict,
	loginMode: 'sso',
	confirmBeforeSync: false,
	confirmBeforeDeleteInAutoSync: true,
	filterRules: { rules: DEFAULT_FILTER_RULES },
	skipLargeFiles: { maxSize: '30 MB' },
	mobileAppDownloadFileChunkSize: DEFAULT_MOBILE_APP_DOWNLOAD_FILE_CHUNK_SIZE,
	realtimeSync: false,
	startupSyncDelaySeconds: 0,
	autoSyncIntervalSeconds: 300,
	language: undefined,
	configDirSyncMode: 'none',
	syncPolicy: SyncPolicy.TwoWay,
	modules: { sync: ModuleState.Enabled, ai: ModuleState.Enabled },
	ai: {
		chatboxLocation: ChatboxLocation.Sidebar,
		sessionAppOpenMode: SessionAppOpenMode.Automatic,
	},
}

export class NutstoreSettingTab extends PluginSettingTab {
	plugin: NutstorePlugin
	accountSettings: AccountSettings
	synchronizationSettings: SynchronizationSettings
	automationSettings: AutomationSettings
	transferSettings: TransferSettings
	interfaceSettings: InterfaceSettings
	filterSettings: FilterSettings
	troubleshootingSettings: TroubleshootingSettings
	pluginRuntimeInfoSettings: PluginRuntimeInfoSettings
	aiSettings: AISettings
	aiPreferencesSettings: AIPreferencesSettings
	memorySettings: MemorySettingsSection
	subagentSettings: SubagentSettingsSection
	skillSettings: SkillsSettingsSection
	syncBackupReminderSettings: SyncBackupReminderSettings
	private readonly migrationProgress: MigrationProgressSettings
	private tabBarEl: HTMLElement
	private activeTab: SettingsTabKey = 'sync'
	private readonly tabSections: Record<SettingsTabKey, BaseSettings[]>

	private readonly definitionTargets = new Map<
		SettingDefinitionItem,
		{
			tab: SettingsTabKey
			element?: HTMLElement
			groupEl?: HTMLElement
		}
	>()

	private readonly subscriptions: Subscription[] = [
		onSsoReceive().subscribe(() => {
			void this.rerenderIfVisible()
		}),
		onNutstoreLlmGatewayAuth().subscribe(() => {
			void this.rerenderIfVisible()
		}),
	]

	constructor(app: App, plugin: NutstorePlugin) {
		super(app, plugin)
		this.plugin = plugin
		this.tabBarEl = this.containerEl.createDiv()
		this.migrationProgress = new MigrationProgressSettings(
			this.containerEl.createDiv(),
		)
		this.migrationProgress.containerEl.hide()
		const syncBackupReminderContainerEl = this.containerEl.createDiv()
		this.syncBackupReminderSettings = new SyncBackupReminderSettings(
			this.app,
			this.plugin,
			this,
			syncBackupReminderContainerEl,
		)
		const accountContainerEl = this.containerEl.createDiv()
		this.accountSettings = new AccountSettings(
			this.app,
			this.plugin,
			this,
			accountContainerEl,
		)
		const synchronizationContainerEl = this.containerEl.createDiv()
		this.synchronizationSettings = new SynchronizationSettings(
			this.app,
			this.plugin,
			this,
			synchronizationContainerEl,
		)
		const automationContainerEl = this.containerEl.createDiv()
		this.automationSettings = new AutomationSettings(
			this.app,
			this.plugin,
			this,
			automationContainerEl,
		)
		const transferContainerEl = this.containerEl.createDiv()
		this.transferSettings = new TransferSettings(
			this.app,
			this.plugin,
			this,
			transferContainerEl,
		)
		const interfaceContainerEl = this.containerEl.createDiv()
		this.interfaceSettings = new InterfaceSettings(
			this.app,
			this.plugin,
			this,
			interfaceContainerEl,
		)
		const filterContainerEl = this.containerEl.createDiv()
		this.filterSettings = new FilterSettings(
			this.app,
			this.plugin,
			this,
			filterContainerEl,
		)
		const aiContainerEl = this.containerEl.createDiv()
		this.aiSettings = new AISettings(this.app, this.plugin, this, aiContainerEl)
		this.aiPreferencesSettings = new AIPreferencesSettings(
			this.app,
			this.plugin,
			this,
			this.containerEl.createDiv(),
		)
		const memoryContainerEl = this.containerEl.createDiv()
		this.memorySettings = new MemorySettingsSection(
			this.app,
			this.plugin,
			this,
			memoryContainerEl,
		)
		const subagentsContainerEl = this.containerEl.createDiv()
		this.subagentSettings = new SubagentSettingsSection(
			this.app,
			this.plugin,
			this,
			subagentsContainerEl,
		)
		const skillsContainerEl = this.containerEl.createDiv()
		this.skillSettings = new SkillsSettingsSection(
			this.app,
			this.plugin,
			this,
			skillsContainerEl,
		)
		const troubleshootingContainerEl = this.containerEl.createDiv()
		const pluginRuntimeInfoContainerEl = this.containerEl.createDiv()
		this.pluginRuntimeInfoSettings = new PluginRuntimeInfoSettings(
			this.app,
			this.plugin,
			this,
			pluginRuntimeInfoContainerEl,
		)
		this.troubleshootingSettings = new TroubleshootingSettings(
			this.app,
			this.plugin,
			this,
			troubleshootingContainerEl,
		)
		const syncModuleSettings = new ModuleSettings(
			app,
			plugin,
			this,
			this.containerEl.createDiv(),
		)
		syncModuleSettings.module = 'sync'
		const aiModuleSettings = new ModuleSettings(
			app,
			plugin,
			this,
			this.containerEl.createDiv(),
		)
		aiModuleSettings.module = 'ai'
		this.tabSections = {
			sync: [
				this.syncBackupReminderSettings,
				this.accountSettings,
				this.synchronizationSettings,
				this.automationSettings,
				this.transferSettings,
				this.interfaceSettings,
				this.filterSettings,
				syncModuleSettings,
			],
			ai: [
				this.aiSettings,
				this.memorySettings,
				this.subagentSettings,
				this.skillSettings,
				this.aiPreferencesSettings,
				aiModuleSettings,
			],
			troubleshooting: [
				this.pluginRuntimeInfoSettings,
				this.troubleshootingSettings,
			],
		}
	}

	// Keep every section searchable, including inactive tabs. Visual visibility
	// belongs to our panels; definition.visible would also remove search entries.
	getSettingDefinitions(): SettingDefinitionItem[] {
		if (!this.plugin.isReady) {
			this.definitionTargets.clear()
			this.showMigrationProgress()
			return [
				this.createNavDefinition(),
				{
					type: 'group',
					id: 'ns-settings-migration',
					cls: 'ns-settings-section',
					items: [
						{
							name: i18n.t('migration.title'),
							searchable: false,
							aliases: [],
							render: (setting) => {
								setting.settingEl.empty()
								setting.settingEl.removeClass('setting-item')
								setting.settingEl.appendChild(
									this.migrationProgress.containerEl,
								)
							},
						},
					],
				},
			]
		}
		this.hideMigrationProgress()
		this.definitionTargets.clear()
		this.renderTabBar()
		// Host reconciles group siblings; keep tab navigation in its own stable
		// group so toggling modules never tears down or reorders the tab bar.
		const definitions: SettingDefinitionItem[] = [this.createNavDefinition()]
		for (const tab of SETTINGS_TABS) {
			const visibleSections = this.visibleSections(tab.key)
			for (const section of visibleSections) {
				const { name, containerEl, searchable, showGroupHeading } = section
				const target: {
					tab: SettingsTabKey
					element?: HTMLElement
					groupEl?: HTMLElement
				} = {
					tab: tab.key,
				}
				const definition: SettingDefinitionRender = {
					name: name(),
					searchable,
					aliases: searchable
						? [i18n.t(tab.i18nKey), ...section.getSearchTerms()]
						: [],
					render: (setting, group) => {
						if (requireApiVersion('1.13.0')) {
							const groupEl = group.listEl.closest<HTMLElement>(
								'.ns-settings-section',
							)
							if (groupEl) {
								target.groupEl = groupEl
								this.setSectionVisibility(groupEl, tab.key === this.activeTab)
							}
						}
						setting.settingEl.empty()
						setting.settingEl.removeClass('setting-item')
						setting.settingEl.appendChild(containerEl)
						target.element = setting.settingEl
						containerEl.show()
						void section.display()
						return () => {
							target.element = undefined
							if (section === this.troubleshootingSettings)
								this.troubleshootingSettings.hide()
						}
					},
				}
				this.definitionTargets.set(definition, target)
				definitions.push({
					type: 'group',
					heading: showGroupHeading ? name() : undefined,
					cls:
						section === visibleSections[0]
							? 'ns-settings-section ns-settings-first-section'
							: 'ns-settings-section',
					items: [definition],
				})
			}
		}
		return definitions
	}

	private createNavDefinition(): SettingDefinitionItem {
		return {
			type: 'group',
			id: 'ns-settings-nav',
			cls: 'ns-settings-nav',
			items: [
				{
					name: '',
					searchable: false,
					aliases: [],
					render: (setting, group) => {
						if (requireApiVersion('1.13.0')) {
							const groupEl =
								group.listEl.closest<HTMLElement>('.ns-settings-nav')
							if (groupEl) {
								group.listEl.hide()
								if (groupEl.firstElementChild !== this.tabBarEl) {
									groupEl.prepend(this.tabBarEl)
								}
								if (this.plugin.isReady) this.renderTabBar()
							}
						}
						setting.settingEl.empty()
						setting.settingEl.removeClass('setting-item')
					},
				},
			],
		}
	}

	// Obsidian 1.13 calls this host hook before scrolling to a search result,
	// including on touch devices where no focus event follows. It is not yet
	// declared in the public typings; keep the integration confined here.
	getElementForDefinition(
		definition: SettingDefinitionItem,
	): HTMLElement | undefined {
		const target = this.definitionTargets.get(definition)
		if (!target?.element) return undefined
		this.activeTab = target.tab
		this.renderTabBar()
		this.updatePanelVisibility()
		for (const section of this.visibleSections(target.tab))
			section.containerEl.show()
		return target.element
	}

	private updatePanelVisibility() {
		for (const { tab, groupEl } of this.definitionTargets.values()) {
			if (groupEl) this.setSectionVisibility(groupEl, tab === this.activeTab)
		}
	}

	private setSectionVisibility(groupEl: HTMLElement, visible: boolean) {
		toggleClassTokens(groupEl, ':uno: hidden', !visible)
	}

	display() {
		if (!this.plugin.isReady) {
			this.showMigrationProgress()
			return
		}
		this.hideMigrationProgress()
		this.renderTabBar()
		void this.renderActiveTabContent()
	}

	private showMigrationProgress() {
		this.tabBarEl.hide()
		for (const sections of Object.values(this.tabSections)) {
			for (const section of sections) section.containerEl.hide()
		}
		this.migrationProgress.containerEl.show()
	}

	private hideMigrationProgress() {
		this.migrationProgress.containerEl.hide()
		this.tabBarEl.show()
	}

	private visibleSections(tab: SettingsTabKey) {
		const disabled =
			(tab === 'sync' || tab === 'ai') &&
			this.plugin.localSettings.modules[tab] === ModuleState.Disabled
		// The module switch is the last section and stays reachable when disabled.
		return disabled ? this.tabSections[tab].slice(-1) : this.tabSections[tab]
	}

	private async renderActiveTabContent() {
		this.updatePanelVisibility()
		for (const tab of SETTINGS_TABS) {
			const isActive = tab.key === this.activeTab
			for (const section of this.tabSections[tab.key]) {
				if (isActive && this.visibleSections(tab.key).includes(section))
					section.containerEl.show()
				else section.containerEl.hide()
			}
		}
		for (const section of this.visibleSections(this.activeTab)) {
			await section.display()
		}
	}

	private renderTabBar() {
		this.tabBarEl.empty()
		const barEl = this.tabBarEl.createDiv({ cls: 'ns-settings-tabs' })
		barEl.setAttribute('role', 'tablist')
		// Settings may live in a host shadow root, outside body platform classes.
		barEl.toggleClass('is-mobile', Platform.isMobile)
		const buttonEls = new Map<SettingsTabKey, HTMLElement>()
		for (const tab of SETTINGS_TABS) {
			const buttonEl = barEl.createEl('button', {
				cls: 'ns-settings-tab',
				text: i18n.t(tab.i18nKey),
			})
			buttonEl.setAttribute('type', 'button')
			buttonEl.setAttribute('role', 'tab')
			buttonEl.tabIndex = tab.key === this.activeTab ? 0 : -1
			buttonEl.setAttribute('aria-selected', String(tab.key === this.activeTab))
			buttonEl.classList.toggle('is-active', tab.key === this.activeTab)
			buttonEl.addEventListener('click', () => {
				if (this.activeTab !== tab.key) {
					this.activeTab = tab.key
					for (const [key, el] of buttonEls) {
						el.classList.toggle('is-active', key === this.activeTab)
						el.setAttribute('aria-selected', String(key === this.activeTab))
						el.tabIndex = key === this.activeTab ? 0 : -1
					}
					void this.renderActiveTabContent()
				}
			})
			buttonEl.addEventListener('keydown', (event) => {
				const index = SETTINGS_TABS.findIndex((entry) => entry.key === tab.key)
				const next =
					event.key === 'Home'
						? 0
						: event.key === 'End'
							? SETTINGS_TABS.length - 1
							: event.key === 'ArrowRight'
								? (index + 1) % SETTINGS_TABS.length
								: event.key === 'ArrowLeft'
									? (index + SETTINGS_TABS.length - 1) % SETTINGS_TABS.length
									: undefined
				if (next === undefined) return
				event.preventDefault()
				const button = buttonEls.get(SETTINGS_TABS[next].key)
				button?.click()
				button?.focus()
			})
			buttonEls.set(tab.key, buttonEl)
		}
	}

	get isSSO() {
		return this.plugin.settings.loginMode === 'sso'
	}

	isVisible() {
		if (
			this.migrationProgress.containerEl.isConnected &&
			this.migrationProgress.containerEl.offsetParent !== null
		)
			return true
		return Object.values(this.tabSections)
			.flat()
			.some(
				(section) =>
					section.containerEl.isConnected &&
					section.containerEl.offsetParent !== null,
			)
	}

	async rerenderIfVisible() {
		// Obsidian 1.13+ caches translated definitions for both pages and search.
		if (requireApiVersion('1.13.0')) {
			this.update()
			return
		}
		if (this.isVisible()) {
			if (!this.plugin.isReady) {
				this.showMigrationProgress()
				return
			}
			this.hideMigrationProgress()
			this.renderTabBar()
			await this.renderActiveTabContent()
		}
	}

	onClose() {
		this.troubleshootingSettings.hide()
	}

	unload() {
		this.migrationProgress.dispose()
		for (const subscription of this.subscriptions) {
			subscription.unsubscribe()
		}
	}
}
