import { normalizeModuleState } from '~/modules/lifecycle'
import { deviceSettingsSchema } from '~/migrations/versioned-types/device-settings'
import { DEFAULT_LOCAL_SETTINGS } from '~/settings'
import type { NutstoreLocalSettings, NutstoreSettings } from '~/settings/types'

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}
export function asRecord(value: unknown): Record<string, unknown> | undefined {
	return isRecord(value) ? value : undefined
}

export function normalizeLocalSettings(
	stored: Record<string, unknown> | undefined,
): NutstoreLocalSettings {
	const modules = asRecord(stored?.modules)
	const schema = deviceSettingsSchema.shape
	const d = DEFAULT_LOCAL_SETTINGS
	const parse = <T>(key: keyof typeof schema, value: unknown, fallback: T): T =>
		(schema[key] as { safeParse: (v: unknown) => { data?: T } }).safeParse(
			value,
		).data ?? fallback
	const ssoCredentials = schema.ssoCredentials.safeParse(
		stored?.ssoCredentials,
	).data
	const manualWebDavCredentials = schema.manualWebDavCredentials.safeParse(
		stored?.manualWebDavCredentials,
	).data
	return {
		nutstoreEnterpriseBaseUrl: parse(
			'nutstoreEnterpriseBaseUrl',
			stored?.nutstoreEnterpriseBaseUrl,
			d.nutstoreEnterpriseBaseUrl,
		),
		remoteDir: parse('remoteDir', stored?.remoteDir, d.remoteDir),
		conflictStrategy: parse(
			'conflictStrategy',
			stored?.conflictStrategy,
			d.conflictStrategy,
		),
		loginMode: parse('loginMode', stored?.loginMode, d.loginMode),
		confirmBeforeSync: parse(
			'confirmBeforeSync',
			stored?.confirmBeforeSync,
			d.confirmBeforeSync,
		),
		confirmBeforeDeleteInAutoSync: parse(
			'confirmBeforeDeleteInAutoSync',
			stored?.confirmBeforeDeleteInAutoSync,
			d.confirmBeforeDeleteInAutoSync,
		),
		filterRules: parse('filterRules', stored?.filterRules, d.filterRules),
		skipLargeFiles: parse(
			'skipLargeFiles',
			stored?.skipLargeFiles,
			d.skipLargeFiles,
		),
		mobileAppDownloadFileChunkSize: parse(
			'mobileAppDownloadFileChunkSize',
			stored?.mobileAppDownloadFileChunkSize,
			d.mobileAppDownloadFileChunkSize,
		),
		realtimeSync: parse('realtimeSync', stored?.realtimeSync, d.realtimeSync),
		startupSyncDelaySeconds: parse(
			'startupSyncDelaySeconds',
			stored?.startupSyncDelaySeconds,
			d.startupSyncDelaySeconds,
		),
		autoSyncIntervalSeconds: parse(
			'autoSyncIntervalSeconds',
			stored?.autoSyncIntervalSeconds,
			d.autoSyncIntervalSeconds,
		),
		language: parse('language', stored?.language, d.language),
		configDirSyncMode: parse(
			'configDirSyncMode',
			stored?.configDirSyncMode,
			d.configDirSyncMode,
		),
		syncPolicy: parse('syncPolicy', stored?.syncPolicy, d.syncPolicy),
		modules: {
			sync: normalizeModuleState(modules?.sync),
			ai: normalizeModuleState(modules?.ai),
		},
		ai: {
			chatboxLocation:
				stored?.ai &&
				isRecord(stored.ai) &&
				stored.ai.chatboxLocation === 'editor'
					? 'editor'
					: 'sidebar',
			sessionAppOpenMode:
				stored?.ai &&
				isRecord(stored.ai) &&
				stored.ai.sessionAppOpenMode === 'manual'
					? 'manual'
					: 'automatic',
		},
		...(ssoCredentials ? { ssoCredentials } : {}),
		...(manualWebDavCredentials ? { manualWebDavCredentials } : {}),
	}
}

type SharedSyncSettings = Omit<NutstoreSettings, 'ai'>

export function pickSyncSettings(
	settings: SharedSyncSettings,
): SharedSyncSettings {
	return {
		nutstoreEnterpriseBaseUrl: settings.nutstoreEnterpriseBaseUrl,
		remoteDir: settings.remoteDir,
		conflictStrategy: settings.conflictStrategy,
		loginMode: settings.loginMode,
		confirmBeforeSync: settings.confirmBeforeSync,
		confirmBeforeDeleteInAutoSync: settings.confirmBeforeDeleteInAutoSync,
		filterRules: settings.filterRules,
		skipLargeFiles: settings.skipLargeFiles,
		mobileAppDownloadFileChunkSize: settings.mobileAppDownloadFileChunkSize,
		realtimeSync: settings.realtimeSync,
		startupSyncDelaySeconds: settings.startupSyncDelaySeconds,
		autoSyncIntervalSeconds: settings.autoSyncIntervalSeconds,
		language: settings.language,
		configDirSyncMode: settings.configDirSyncMode,
	}
}
