import { normalizePath, TFile, TFolder, Vault } from 'obsidian'
import { isAdapterPath } from './local-vault-io'
import type { LocalStabilityExpectedSource } from './local-stability'

/** Report which metadata source statVaultItem() uses for this path. */
export function getLocalStatSource(
	vault: Vault,
	path: string,
): LocalStabilityExpectedSource {
	const normalized = normalizePath(path)
	if (!isAdapterPath(vault, normalized)) {
		const file = vault.getAbstractFileByPath(normalized)
		if (file instanceof TFile || file instanceof TFolder) return 'vault'
	}
	return 'adapter'
}
