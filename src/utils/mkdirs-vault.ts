import { Vault } from 'obsidian'
import { dirname, normalize } from 'path-browserify'
import { existsLocalPath, isAdapterPath } from './local-vault-io'

export async function mkdirsVault(vault: Vault, path: string) {
	const stack: string[] = []
	let currentPath = normalize(path)
	while (
		currentPath !== '' &&
		currentPath !== '/' &&
		currentPath !== '.' &&
		!(await existsLocalPath(vault, currentPath))
	) {
		stack.push(currentPath)
		currentPath = dirname(currentPath)
	}
	for (const directory of stack.reverse()) {
		try {
			if (isAdapterPath(vault, directory)) {
				await vault.adapter.mkdir(directory)
			} else {
				await vault.createFolder(directory)
			}
		} catch (error) {
			// Another writer may have created this directory since the lookup.
			if ((await vault.adapter.stat(directory))?.type !== 'folder') throw error
		}
	}
}
