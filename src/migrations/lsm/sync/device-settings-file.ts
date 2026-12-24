import type { Plugin } from 'obsidian'
import { join } from 'path-browserify'
import logger from '~/utils/logger'
import { deviceSettingsFileSchema } from '../../versioned-types/device-settings/v0'

/** Read the legacy file from the plugin directory used by 1.6.2. */
export async function readDeviceSettingsFile(plugin: Plugin) {
	const dir = plugin.manifest.dir
	if (!dir) return undefined
	const path = join(dir, 'data.local.json')
	const { adapter } = plugin.app.vault
	if (!(await adapter.exists(path))) return undefined
	const text = await adapter.read(path)
	let parsed: unknown
	try {
		parsed = JSON.parse(text)
	} catch (error) {
		if (!(error instanceof SyntaxError)) throw error
	}
	const { data: settings } = deviceSettingsFileSchema.safeParse(parsed)
	if (!settings) {
		logger.warn('Skipping invalid device settings file during migration', path)
		return undefined
	}
	return { path, text, settings }
}
