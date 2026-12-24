import { isEqual } from 'es-toolkit'
import { trackMigration } from '~/events/migration-progress'
import { asRecord, normalizeLocalSettings } from '~/settings/normalize-local'
import { deviceSettingsSchema } from '../../versioned-types/device-settings'
import type { ModuleStateSeed } from '../../versioned-types/settings/v1'
import type { SyncContext } from './migration'
import {
	migrateManualWebDavCredentials,
	readManualWebDavCredentials,
} from './manual-webdav-credentials'

export async function migrateDeviceSettings(
	{ device, deviceFile }: SyncContext,
	raw: Record<string, unknown>,
	seed: ModuleStateSeed,
	sync: Record<string, unknown>,
) {
	const manual = readManualWebDavCredentials({
		account: typeof raw.account === 'string' ? raw.account : '',
		credential: typeof raw.credential === 'string' ? raw.credential : '',
	})
	const target = await device.read()
	if (target.damaged) throw new Error('Could not read device settings')
	if (
		!target.value &&
		!deviceFile &&
		!Object.keys(sync).length &&
		!seed.syncModule &&
		!manual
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
		migrateManualWebDavCredentials(local, manual),
	)
	const expected = JSON.parse(JSON.stringify(persisted)) as unknown
	if (isEqual(target.value, expected)) return
	await trackMigration('settings', 1, () => device.write(persisted))
	const copy = await device.read()
	if (copy.damaged || !isEqual(copy.value, expected))
		throw new Error('Device settings verification failed')
}
