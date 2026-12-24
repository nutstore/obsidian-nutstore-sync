import { Vault } from 'obsidian'
import { SyncScope } from '~/sync/scope'
import type { EffectiveFilterRules } from '~/utils/config-dir-rules'
import {
	traverseLocalVault,
	type TraverseLocalVaultOptions,
} from '~/utils/traverse-local-vault'
import AbstractFileSystem from './fs.interface'
import completeLossDir from './utils/complete-loss-dir'

export class LocalVaultFileSystem implements AbstractFileSystem {
	scope = new SyncScope()
	constructor(
		private readonly options: {
			vault: Vault
			filterRules: EffectiveFilterRules
			traversal?: TraverseLocalVaultOptions
		},
	) {}

	async walk() {
		this.scope = new SyncScope(
			this.options.filterRules.rules,
			this.options.filterRules.configDir,
		)
		const snapshot = await traverseLocalVault(
			this.options.vault,
			this.options.vault.getRoot().path,
			this.scope,
			this.options.traversal,
		)
		const stats = snapshot.entries
		const includedStats = stats.filter((stat) =>
			this.scope.matchesRules(stat.path, stat.isDir),
		)
		const completeStats = completeLossDir(stats, includedStats)
		const completeStatPaths = new Set(completeStats.map((s) => s.path))
		return stats.map((stat) => ({
			stat,
			ignored: !completeStatPaths.has(stat.path),
		}))
	}
}
