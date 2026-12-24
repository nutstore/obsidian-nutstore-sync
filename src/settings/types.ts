import type {
	DeviceSettings,
	ResolvedSettings,
	WebDavCredentials,
} from '~/migrations/versioned-types'
import type { ModuleState } from '~/modules/lifecycle'

export type NutstoreSettings = ResolvedSettings
export type NutstoreLocalSettings = DeviceSettings & {
	modules: DeviceSettings['modules'] & { ai: ModuleState }
	ai: {
		chatboxLocation: 'sidebar' | 'editor'
		sessionAppOpenMode: 'automatic' | 'manual'
	}
}
export type SyncSelection = Pick<DeviceSettings, 'syncPolicy'> &
	Pick<NutstoreSettings, 'conflictStrategy'>
export type NutstoreSyncSettings = Pick<
	NutstoreSettings,
	| 'loginMode'
	| 'nutstoreEnterpriseBaseUrl'
	| 'remoteDir'
	| 'conflictStrategy'
	| 'configDirSyncMode'
>
export type NutstoreConnection = Pick<
	NutstoreSettings,
	'loginMode' | 'nutstoreEnterpriseBaseUrl'
> & {
	account: string
	credential: string
	ssoCredentials?: WebDavCredentials
}
export type AiModelSettings = Pick<
	NutstoreSettings['ai'],
	'providers' | 'defaultModel'
>
