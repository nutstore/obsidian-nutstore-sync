import { normalizeMemoryNotePath } from '~/ai/memory/memory-note'
import { isEqual } from 'es-toolkit'
import { Notice } from 'obsidian'
import {
	sanitizeDefaultSelections,
	sanitizeProviders,
} from '~/ai/catalog/config'
import {
	applyNormalizedSettingsPatch,
	type NormalizedSettingsPatch,
} from '~/ai/tools/settings-whitelist'
import i18n from '~/i18n'
import type {
	FeatureModule,
	GlobFilterRule,
	Settings,
} from '~/migrations/versioned-types'
import { deviceSettingsSchema } from '~/migrations/versioned-types/device-settings'
import { syncedSettingsSchema } from '~/migrations/versioned-types/settings'
import { type ModuleState } from '~/modules/lifecycle'
import { DEFAULT_SETTINGS } from '~/settings'
import {
	asRecord,
	isRecord,
	normalizeLocalSettings,
	pickSyncSettings,
} from '~/settings/normalize-local'
import type { NutstoreSettings } from '~/settings/types'
import { isLocalStorageAvailable, LocalObjectStorage } from '~/storage'
import { AsyncMutex } from '~/utils/async-lock'
import type { FilterPathTarget } from '~/utils/filter-rules'
import {
	appendExcludePathRules,
	getExactPathExclusionRemoval,
} from '~/utils/glob-match'
import { localJson } from '~/utils/local-json'
import logger from '~/utils/logger'
import type NutstorePlugin from '..'
import { BaseService } from './service.interface'

export default class SettingsService extends BaseService {
	private invalidProviders?: {
		source: unknown
		fallback: NutstoreSettings['ai']['providers']
	}
	private deviceSettingsNotice?: Notice
	private readonly filterRulesMutex = new AsyncMutex()

	constructor(private plugin: NutstorePlugin) {
		super()
	}

	private get localState() {
		return localJson(
			new LocalObjectStorage(this.plugin.app).aead,
			'settings.json',
			isRecord,
		)
	}

	override async onload() {
		await this.loadSettings()
	}

	override onunload() {
		this.deviceSettingsNotice?.hide()
	}

	async loadSettings() {
		let stored: Settings
		try {
			stored = syncedSettingsSchema.parse((await this.plugin.loadData()) ?? {})
		} catch {
			logger.warn('Could not read synced settings, using defaults')
			stored = {}
		}
		this.plugin.settings = {
			...(JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as NutstoreSettings),
			ai: this.resolveAiSettings(stored.ai),
		}
		await this.loadLocalSettings()
	}

	async reloadAiSettings() {
		const stored = syncedSettingsSchema.parse(
			(await this.plugin.loadData()) ?? {},
		)
		const previousAuth = this.plugin.settings.ai.nutstoreLlmGateway
		const gateway = this.plugin.ai.gateway
		this.plugin.settings.ai = this.resolveAiSettings(stored.ai)
		this.copyAiPreferencesToRuntime()
		await this.plugin.applySettings()
		if (
			this.plugin.ai.lifecycle.active &&
			this.plugin.ai.gateway === gateway &&
			!isEqual(previousAuth, this.plugin.settings.ai.nutstoreLlmGateway)
		) {
			void this.plugin.ai.lifecycle.scope.background(
				() => gateway.initializeProviderFromStoredAuth(),
				(error) => logger.error(error),
			)
		}
		await this.plugin.settingTab?.rerenderIfVisible()
	}

	private resolveAiSettings(rawAi: Settings['ai']): NutstoreSettings['ai'] {
		this.invalidProviders = undefined
		const ai: NutstoreSettings['ai'] = {
			...DEFAULT_SETTINGS.ai,
			...rawAi,
			providers: {},
			subagents: {
				explorer: {
					...DEFAULT_SETTINGS.ai.subagents.explorer,
					...rawAi?.subagents?.explorer,
				},
			},
			memory: {
				enabled: rawAi?.memory?.enabled ?? DEFAULT_SETTINGS.ai.memory.enabled,
				path:
					normalizeMemoryNotePath(rawAi?.memory?.path ?? '') ??
					DEFAULT_SETTINGS.ai.memory.path,
			},
			chatboxLocation:
				rawAi?.chatboxLocation ?? DEFAULT_SETTINGS.ai.chatboxLocation,
			sessionAppOpenMode:
				rawAi?.sessionAppOpenMode ?? DEFAULT_SETTINGS.ai.sessionAppOpenMode,
			moduleState: rawAi?.moduleState ?? DEFAULT_SETTINGS.ai.moduleState,
			disabledSkills: [
				...new Set(rawAi?.disabledSkills?.filter(Boolean) ?? []),
			],
			nutstoreLlmGateway: { ...rawAi?.nutstoreLlmGateway },
		}
		try {
			ai.providers = sanitizeProviders(
				Array.isArray(rawAi?.providers) ? {} : (rawAi?.providers ?? {}),
			)
			ai.defaultModel = sanitizeDefaultSelections(ai.providers, ai.defaultModel)
			ai.subagents.explorer.model = sanitizeDefaultSelections(
				ai.providers,
				ai.subagents.explorer.model,
			)
		} catch (error) {
			const fallback = {}
			this.invalidProviders = { source: rawAi?.providers, fallback }
			ai.providers = fallback
			ai.defaultModel = undefined
			ai.subagents.explorer.model = undefined
			logger.error(error)
			new Notice(
				i18n.t('settings.ai.errors.invalidProvidersConfig', {
					reason:
						error instanceof Error ? error.message : 'Unknown validation error',
				}),
				10000,
			)
		}
		return ai
	}

	async saveSyncSettings() {
		this.copyRuntimeSyncToLocal()
		await this.persistLocalSettings()
	}

	async saveAiSettings() {
		this.copyAiPreferencesToRuntime()
		const applied = this.plugin.applySettings()
		await Promise.all([
			this.plugin.saveData(this.buildSyncedSettingsPayload()),
			applied,
		])
	}

	private copyRuntimeSyncToLocal() {
		Object.assign(
			this.plugin.localSettings,
			pickSyncSettings(this.plugin.settings),
		)
	}

	private copyLocalSyncToRuntime() {
		Object.assign(
			this.plugin.settings,
			pickSyncSettings(this.plugin.localSettings),
		)
	}

	private buildSyncedSettingsPayload(): Settings {
		const ai = JSON.parse(
			JSON.stringify(this.plugin.settings.ai),
		) as NutstoreSettings['ai']
		if (
			this.invalidProviders?.fallback === this.plugin.settings.ai.providers &&
			this.invalidProviders.source !== undefined
		)
			ai.providers = this.invalidProviders.source as never
		return syncedSettingsSchema.parse({ ai })
	}

	private copyAiPreferencesToRuntime() {
		const { chatboxLocation, sessionAppOpenMode, moduleState } =
			this.plugin.settings.ai
		this.plugin.localSettings.modules.ai =
			moduleState === 'disabled' ? 'disabled' : 'enabled'
		this.plugin.localSettings.ai = { chatboxLocation, sessionAppOpenMode }
	}

	async applySettingsPatch(patch: NormalizedSettingsPatch) {
		applyNormalizedSettingsPatch(this.plugin.settings, patch)
		await this.saveSyncSettings()
		await this.plugin.settingTab?.rerenderIfVisible()
	}

	/**
	 * Appends exact-path exclude rules for targets that are not yet excluded.
	 */
	async addExcludedFilterPaths(
		targets: readonly FilterPathTarget[],
	): Promise<GlobFilterRule[]> {
		const added = await this.updateFilterRules((current) => {
			const { rules, added } = appendExcludePathRules(current, targets)
			return added.length > 0 ? { rules, result: added } : undefined
		})
		return added ?? []
	}

	async removeExactPathExclusion(
		target: FilterPathTarget,
		expected: GlobFilterRule,
	) {
		return this.updateFilterRules((current) => {
			const removal = getExactPathExclusionRemoval(current, target)
			if (!removal || removal.rule !== expected) return undefined
			return {
				rules: removal.rules,
				result: { stillExcluded: removal.stillExcluded },
			}
		})
	}

	private updateFilterRules<T>(
		update: (
			rules: readonly GlobFilterRule[],
		) => { rules: GlobFilterRule[]; result: T } | undefined,
	): Promise<T | undefined> {
		return this.filterRulesMutex.runExclusive(async () => {
			const { settings, localSettings } = this.plugin
			const previous = settings.filterRules
			const previousLocal =
				'filterRules' in localSettings ? localSettings.filterRules : previous
			const change = update(previous.rules)
			if (!change) return undefined
			const next = { rules: change.rules }
			settings.filterRules = next
			try {
				await this.saveSyncSettings()
			} catch (error) {
				if (settings.filterRules === next) settings.filterRules = previous
				if (
					'filterRules' in localSettings &&
					localSettings.filterRules === next
				) {
					localSettings.filterRules = previousLocal
				}
				throw error
			}
			await this.plugin.settingTab?.rerenderIfVisible()
			return change.result
		})
	}

	private async readLocalSettings() {
		if (!isLocalStorageAvailable(this.plugin.app.vault)) return
		try {
			return await this.localState.read()
		} catch (error) {
			logger.error('Could not open device settings', error)
		}
	}

	async loadLocalSettings() {
		const snapshot = await this.readLocalSettings()
		this.plugin.localSettings = normalizeLocalSettings(
			!snapshot || snapshot.damaged
				? asRecord(this.plugin.localSettings)
				: snapshot.value,
		)
		this.copyLocalSyncToRuntime()
		this.copyAiPreferencesToRuntime()
		this.deviceSettingsNotice?.hide()
		this.deviceSettingsNotice = undefined
		if (!snapshot)
			this.deviceSettingsNotice = new Notice(
				i18n.t('settings.storageUnavailable'),
				0,
			)
		else if (snapshot.damaged) this.showDeviceSettingsReadFailure()
		return this.plugin.localSettings
	}

	async setModuleState(module: FeatureModule, state: ModuleState) {
		if (module === 'ai') {
			this.plugin.settings.ai.moduleState = state
			await this.saveAiSettings()
			return
		}
		this.plugin.localSettings.modules.sync = state
		await this.saveLocalSettings()
	}

	async saveLocalSettings() {
		this.copyLocalSyncToRuntime()
		await this.persistLocalSettings()
	}

	private async persistLocalSettings() {
		const applied = this.plugin.applySettings()
		await Promise.all([this.writeLocalSettings(), applied])
	}

	private showDeviceSettingsReadFailure() {
		const message = i18n.t('settings.deviceReadFailed')
		if (typeof createFragment !== 'function') {
			this.deviceSettingsNotice = new Notice(message)
			return
		}
		const fragment = createFragment((el) => {
			el.createDiv({ text: message })
			const button = el.createEl('button', {
				text: i18n.t('settings.saveCurrentDeviceSettings'),
				attr: { type: 'button' },
			})
			const save = async () => {
				button.disabled = true
				try {
					if (!(await this.localState.read()).value) {
						await this.writeLocalSettings()
						new Notice(i18n.t('settings.deviceSettingsSaved'))
					}
					notice.hide()
				} catch (error) {
					logger.error('Could not save current device settings', error)
					new Notice(i18n.t('settings.deviceSettingsSaveFailed'))
					button.disabled = false
				}
			}
			button.addEventListener('click', (event) => {
				event.stopPropagation()
				void save()
			})
		})
		const notice = new Notice(fragment, 0)
		this.deviceSettingsNotice = notice
	}

	private async writeLocalSettings(local = this.plugin.localSettings) {
		const parsed = deviceSettingsSchema.parse(local)
		await this.localState.write(parsed)
		this.deviceSettingsNotice?.hide()
		this.deviceSettingsNotice = undefined
	}
}
