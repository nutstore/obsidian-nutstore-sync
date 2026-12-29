import { defineMigration } from '@nutstore/lsm'
import type { Plugin } from 'obsidian'
import { asRecord } from '~/settings/normalize-local'
import { LocalObjectStorage } from '~/storage'
import { localJson, type LocalJsonStore } from '~/utils/local-json'
import { readDeviceSettingsFile } from './device-settings-file'
import { hasSyncV0Fields } from './synced-settings'
import { upgradeToV1 } from './upgrade-to-v1'
export interface SyncContext {
	plugin: Plugin
	device: LocalJsonStore<Record<string, unknown>>
	synced?: Record<string, unknown>
	deviceFile?: Awaited<ReturnType<typeof readDeviceSettingsFile>>
}
function createContext(plugin: Plugin): SyncContext {
	return {
		plugin,
		synced: undefined,
		device: localJson(
			new LocalObjectStorage(plugin.app).aead,
			'settings.json',
			(v): v is Record<string, unknown> => !!asRecord(v),
		),
	}
}
async function detect(ctx: SyncContext) {
	const loaded = await ctx.plugin.loadData()
	ctx.synced = asRecord(loaded)
	if (loaded != null && !ctx.synced)
		throw new Error('Could not detect the synced settings format')
	ctx.deviceFile = await readDeviceSettingsFile(ctx.plugin)
	if (ctx.deviceFile || (ctx.synced && hasSyncV0Fields(ctx.synced))) return 0
	if (ctx.synced) return 1
	const local = await ctx.device.read()
	if (local.damaged)
		throw new Error('Could not detect the device settings format')
	return local.value ? 1 : ('empty' as const)
}
const sync = defineMigration({
	detect,
	versions: [{ version: 0 }, { version: 1, upgrade: upgradeToV1 }],
})
export async function migrateSync(plugin: Plugin) {
	await sync.run(createContext(plugin))
}
