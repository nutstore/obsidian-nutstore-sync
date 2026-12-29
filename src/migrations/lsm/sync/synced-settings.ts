import { isEqual, isPlainObject } from 'es-toolkit'
import type { DeviceSettingsFile } from '../../versioned-types/device-settings/v0'
import type {
	ConflictStrategyValue,
	FilterRules,
	GlobFilterRule,
	Settings,
} from '../../versioned-types/settings/v3'
import { syncedSettingsSchema } from '../../versioned-types/settings/v3'
import type {
	ModuleStateSeed,
	SplitFilters,
} from '../../versioned-types/settings/v1'

type FilterRulesInput = FilterRules | SplitFilters
type SyncProjection = Record<string, unknown>
export type SyncedSettingsMigration = {
	settings: Settings
	moduleSeed: ModuleStateSeed
	sync: SyncProjection
	changed: boolean
}

function normalizeConflictStrategy(
	value: unknown,
): ConflictStrategyValue | undefined {
	switch (value) {
		case 'diff3':
		case 'no-conflict-merge':
			return 'ns-conflict'
		case 'ns-conflict':
		case 'local-priority':
		case 'server-priority':
			return value
		default:
			return undefined
	}
}
export function migrateSplitFilterRules(
	filterRules: FilterRulesInput | undefined,
): { rules: GlobFilterRule[]; migrated: boolean } {
	const source = filterRules ?? {}
	if ('rules' in source && Array.isArray(source.rules))
		return { rules: [...source.rules], migrated: false }
	const hasSplitKeys =
		('exclusionRules' in source && Array.isArray(source.exclusionRules)) ||
		('inclusionRules' in source && Array.isArray(source.inclusionRules))
	const exclusions = (
		'exclusionRules' in source && Array.isArray(source.exclusionRules)
			? source.exclusionRules
			: []
	).map((rule) => ({ ...rule, type: 'exclude' as const }))
	const inclusions = (
		'inclusionRules' in source && Array.isArray(source.inclusionRules)
			? source.inclusionRules
			: []
	).map((rule) => ({ ...rule, type: 'include' as const }))
	return { rules: [...exclusions, ...inclusions], migrated: hasSplitKeys }
}
const syncKeys = [
	'nutstoreEnterpriseBaseUrl',
	'remoteDir',
	'conflictStrategy',
	'loginMode',
	'confirmBeforeSync',
	'confirmBeforeDeleteInAutoSync',
	'filterRules',
	'skipLargeFiles',
	'mobileAppDownloadFileChunkSize',
	'realtimeSync',
	'startupSyncDelaySeconds',
	'autoSyncIntervalSeconds',
	'language',
	'configDirSyncMode',
	'syncPolicy',
] as const
export function hasSyncV0Fields(data: Record<string, unknown>) {
	const filters = data.filterRules
	return (
		[
			'syncModule',
			'aiModule',
			'oauthResponseText',
			'accountId',
			'syncMode',
			'account',
			'credential',
			'downloadChunkSize',
			'ssoCredentials',
			'manualWebDavCredentials',
			...syncKeys,
		].some((key) => key in data) ||
		data.conflictStrategy === 'diff3' ||
		data.conflictStrategy === 'no-conflict-merge' ||
		(isPlainObject(filters) &&
			('exclusionRules' in filters || 'inclusionRules' in filters))
	)
}
function extractSync(data: Record<string, unknown>) {
	const sync: Record<string, unknown> = {}
	for (const key of syncKeys) if (key in data) sync[key] = data[key]
	if (
		!('mobileAppDownloadFileChunkSize' in sync) &&
		typeof data.downloadChunkSize === 'string' &&
		data.downloadChunkSize
	)
		sync.mobileAppDownloadFileChunkSize = data.downloadChunkSize
	if (typeof sync.conflictStrategy !== 'undefined')
		sync.conflictStrategy = normalizeConflictStrategy(sync.conflictStrategy)
	if (isPlainObject(sync.filterRules)) {
		const source = sync.filterRules
		if (
			Array.isArray(source.rules) ||
			Array.isArray(source.exclusionRules) ||
			Array.isArray(source.inclusionRules)
		)
			sync.filterRules = {
				rules: migrateSplitFilterRules(source as FilterRulesInput).rules,
			}
	}
	if (typeof data.syncPolicy === 'undefined') delete sync.syncPolicy
	return sync
}
export function migrateSyncedSettings(
	data: Record<string, unknown>,
	device?: DeviceSettingsFile,
): SyncedSettingsMigration {
	const {
		syncModule,
		aiModule,
		oauthResponseText: _oauthResponseText,
		accountId: _accountId,
		syncMode: _syncMode,
		account: _account,
		credential: _credential,
		downloadChunkSize: _downloadChunkSize,
		ssoCredentials: _sso,
		manualWebDavCredentials: _manual,
		...rest
	} = data
	const sync = extractSync(data)
	const syncedAi = isPlainObject(rest.ai) ? rest.ai : undefined
	const moduleState =
		device?.modules?.ai ??
		(aiModule === 'enabled' || aiModule === 'disabled' ? aiModule : undefined)
	const { chatboxLocation, sessionAppOpenMode } = device?.ai ?? {}
	const ai = {
		...(chatboxLocation && { chatboxLocation }),
		...(sessionAppOpenMode && { sessionAppOpenMode }),
		...(moduleState && { moduleState }),
		...syncedAi,
	}
	const hasAi = syncedAi !== undefined || Object.keys(ai).length > 0
	const settings = syncedSettingsSchema.parse(hasAi ? { ai } : {})
	const syncState =
		device?.modules?.sync ??
		(syncModule === 'enabled' || syncModule === 'disabled'
			? syncModule
			: undefined)
	const moduleSeed: ModuleStateSeed = syncState ? { syncModule: syncState } : {}
	const changed =
		hasSyncV0Fields(data) ||
		(device !== undefined && !isEqual(settings.ai, syncedAi))
	return { settings, moduleSeed, sync, changed }
}
