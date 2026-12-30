import type {
	DeviceSettings,
	ManualWebDavCredentials,
	WebDavCredentials,
} from '../../versioned-types/device-settings/v2'
import type { ManualLogin } from '../../versioned-types/settings/v1'
import { getRemoteBaseDir } from '~/utils/std-remote-path'

export function readManualWebDavCredentials(
	settings: ManualLogin,
): ManualWebDavCredentials | undefined {
	if (!settings.account.trim() && !settings.credential.trim()) return undefined
	return { account: settings.account, password: settings.credential }
}

export function migrateManualWebDavCredentials(
	local: DeviceSettings,
	manual: ManualWebDavCredentials | undefined,
	oauth: WebDavCredentials | undefined,
	vaultName: string,
): DeviceSettings {
	const current = local.manualWebDavCredentials
	if (current?.account.trim() || current?.password.trim()) return local
	if (manual) return { ...local, manualWebDavCredentials: manual }
	// Manual mode can use a different server when an enterprise URL is set.
	if (
		!oauth ||
		local.loginMode !== 'sso' ||
		local.ssoCredentials ||
		local.nutstoreEnterpriseBaseUrl.trim()
	) {
		return local
	}
	return {
		...local,
		loginMode: 'manual',
		remoteDir: getRemoteBaseDir(local.remoteDir) ? local.remoteDir : vaultName,
		manualWebDavCredentials: {
			account: oauth.username,
			password: oauth.access_token,
		},
	}
}
