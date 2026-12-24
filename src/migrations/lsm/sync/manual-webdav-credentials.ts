import type {
	DeviceSettings,
	ManualWebDavCredentials,
} from '../../versioned-types/device-settings/v2'
import type { ManualLogin } from '../../versioned-types/settings/v1'
export function readManualWebDavCredentials(
	settings: ManualLogin,
): ManualWebDavCredentials | undefined {
	if (!settings.account && !settings.credential) return undefined
	return { account: settings.account, password: settings.credential }
}
export function migrateManualWebDavCredentials(
	local: DeviceSettings,
	source: ManualWebDavCredentials | undefined,
): DeviceSettings {
	if (local.manualWebDavCredentials || !source) return local
	return { ...local, manualWebDavCredentials: source }
}
