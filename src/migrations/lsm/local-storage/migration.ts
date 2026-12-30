import { defineMigration } from '@nutstore/lsm'
import type { App, DataAdapter } from 'obsidian'
import { join } from 'path-browserify'
import {
	getLocalObjectStorageDir,
	getLocalStateDir,
	getObsidianAppId,
} from '~/utils/local-vault-io'

// Only this single-segment format could have been stored by the old writer.
const rawDirectory = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

interface DirectoryContext {
	adapter: DataAdapter
	source: string
	target: string
}

const directories = defineMigration({
	async detect({ adapter, source, target }: DirectoryContext) {
		const current = await adapter.stat(target)
		if (current?.type === 'folder') return 1
		if (current) throw new Error('Local storage path is occupied')
		const previous = await adapter.stat(source)
		if (!previous) return 'empty'
		if (previous.type !== 'folder')
			throw new Error('Expected a local storage directory')
		// The shared staging folder (.local/tmp) may also match an app ID.
		if (
			!(await adapter.exists(join(source, 'plain'))) &&
			!(await adapter.exists(join(source, 'aead')))
		)
			return 'empty'
		return 0
	},
	versions: [
		{ version: 0 },
		{
			version: 1,
			async upgrade({ adapter, source, target }) {
				await adapter.rename(source, target)
			},
		},
	],
})

export async function migrateLocalStorage(app: App) {
	const appId = getObsidianAppId(app)
	if (!rawDirectory.test(appId)) return
	const { adapter, configDir } = app.vault
	await directories.run({
		adapter,
		source: join(getLocalStateDir(configDir), appId),
		target: getLocalObjectStorageDir(configDir, appId),
	})
}
