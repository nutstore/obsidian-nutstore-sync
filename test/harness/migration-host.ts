import { type App, Plugin } from 'obsidian'
import manifest from '../../manifest.json'
import type { MemoryVault } from './memory-vault'

class MigrationHost extends Plugin {
	private get path() {
		return `${this.manifest.dir}/data.json`
	}
	override async loadData() {
		const { adapter } = this.app.vault
		return (await adapter.exists(this.path))
			? (JSON.parse(await adapter.read(this.path)) as unknown)
			: null
	}
	override async saveData(value: unknown) {
		await this.app.vault.adapter.write(this.path, JSON.stringify(value))
	}
}

export function migrationHost(
	mem: MemoryVault,
	data?: Record<string, unknown>,
) {
	const dir = `${mem.vault.configDir}/plugins/nutstore-sync`
	if (data) mem.seedFile(`${dir}/data.json`, JSON.stringify(data))
	return new MigrationHost(mem.app as unknown as App, { ...manifest, dir })
}
