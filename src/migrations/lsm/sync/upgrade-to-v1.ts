import { isEqual } from 'es-toolkit'
import { getRemoteBaseDir } from '~/utils/std-remote-path'
import { migrateIndexedDbBaseline } from './baseline'
import type { SyncContext } from './migration'
import { migrateDeviceSettings } from './settings'
import { migrateSyncedSettings } from './synced-settings'

export async function upgradeToV1(ctx: SyncContext) {
	const { plugin, deviceFile } = ctx
	const raw = ctx.synced ?? {}
	const dir = typeof raw.remoteDir === 'string' ? raw.remoteDir : ''
	const remote = getRemoteBaseDir(dir)
	const vaultName = plugin.app.vault.getName()
	if ('oauthResponseText' in raw || 'account' in raw || 'syncMode' in raw) {
		await migrateIndexedDbBaseline(
			plugin.app,
			raw,
			remote || getRemoteBaseDir(vaultName),
		)
	}
	const { settings, moduleSeed, sync, changed } = migrateSyncedSettings(
		raw,
		deviceFile?.settings,
	)
	if (
		raw.loginMode === 'manual' &&
		typeof raw.account === 'string' &&
		raw.account.trim() &&
		typeof raw.credential === 'string' &&
		raw.credential.trim() &&
		!remote
	) {
		sync.remoteDir = vaultName
	}
	await migrateDeviceSettings(ctx, raw, moduleSeed, sync)
	if (changed) {
		if (!isEqual((await plugin.loadData()) ?? undefined, ctx.synced))
			throw new Error('Synced settings changed during migration')
		await plugin.saveData(settings)
		if (!isEqual(await plugin.loadData(), JSON.parse(JSON.stringify(settings))))
			throw new Error('Synced settings verification failed')
	}
	if (deviceFile) {
		const { adapter } = plugin.app.vault
		if ((await adapter.read(deviceFile.path)) !== deviceFile.text)
			throw new Error('Device settings changed during migration')
		await adapter.remove(deviceFile.path)
	}
}
