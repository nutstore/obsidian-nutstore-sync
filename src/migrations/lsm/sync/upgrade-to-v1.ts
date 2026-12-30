import { isEqual } from 'es-toolkit'
import { getRemoteBaseDir } from '~/utils/std-remote-path'
import { migrateIndexedDbBaseline } from './baseline'
import { readManualWebDavCredentials } from './manual-webdav-credentials'
import type { SyncContext } from './migration'
import { readOAuthCredentials } from './oauth-response'
import { migrateDeviceSettings } from './settings'
import { migrateSyncedSettings } from './synced-settings'

export async function upgradeToV1(ctx: SyncContext) {
	const { plugin, deviceFile } = ctx
	const raw = ctx.synced ?? {}
	const dir = typeof raw.remoteDir === 'string' ? raw.remoteDir : ''
	const remote = getRemoteBaseDir(dir)
	const vaultName = plugin.app.vault.getName()
	const manual = readManualWebDavCredentials({
		account: typeof raw.account === 'string' ? raw.account : '',
		credential: typeof raw.credential === 'string' ? raw.credential : '',
	})
	const oauth =
		raw.loginMode === 'manual'
			? undefined
			: await readOAuthCredentials(raw.oauthResponseText)
	if ('oauthResponseText' in raw || 'account' in raw || 'syncMode' in raw) {
		const account =
			raw.loginMode === 'manual' ? manual?.account : oauth?.username
		await migrateIndexedDbBaseline(
			plugin.app,
			raw,
			remote || getRemoteBaseDir(vaultName),
			account?.trim(),
		)
	}
	const { settings, moduleSeed, sync, changed } = migrateSyncedSettings(
		raw,
		deviceFile?.settings,
	)
	if (
		raw.loginMode === 'manual' &&
		manual?.account.trim() &&
		manual.password.trim() &&
		!remote
	) {
		sync.remoteDir = vaultName
	}
	await migrateDeviceSettings(ctx, moduleSeed, sync, manual, oauth)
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
