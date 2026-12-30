import { isEqual } from 'es-toolkit'
import { trackMigration } from '~/events/migration-progress'
import { asRecord, normalizeLocalSettings } from '~/settings/normalize-local'
import { deviceSettingsSchema } from '../../versioned-types/device-settings'
import type {
	ManualWebDavCredentials,
	WebDavCredentials,
} from '../../versioned-types/device-settings/v2'
import type { ModuleStateSeed } from '../../versioned-types/settings/v1'
import type { SyncContext } from './migration'
import { migrateManualWebDavCredentials } from './manual-webdav-credentials'

export async function migrateDeviceSettings(
	{ plugin, device, deviceFile }: SyncContext,
	seed: ModuleStateSeed,
	sync: Record<string, unknown>,
	manual: ManualWebDavCredentials | undefined,
	oauth: WebDavCredentials | undefined,
) {
	const target = await device.read()
	if (target.damaged) throw new Error('Could not read device settings')
	if (
		!target.value &&
		!deviceFile &&
		!Object.keys(sync).length &&
		!seed.syncModule &&
		!manual &&
		!oauth
	)
		return
	const local = normalizeLocalSettings({
		...sync,
		...(deviceFile?.settings.syncPolicy && {
			syncPolicy: deviceFile.settings.syncPolicy,
		}),
		...target.value,
		modules: { sync: seed.syncModule, ...asRecord(target.value?.modules) },
	})
	const persisted = deviceSettingsSchema.parse(
		migrateManualWebDavCredentials(
			local,
			manual,
			oauth,
			plugin.app.vault.getName(),
		),
	)
	const expected = JSON.parse(JSON.stringify(persisted)) as unknown
	if (isEqual(target.value, expected)) return
	await trackMigration('settings', 1, () => device.write(persisted))
	const copy = await device.read()
	if (copy.damaged || !isEqual(copy.value, expected))
		throw new Error('Device settings verification failed')
}
