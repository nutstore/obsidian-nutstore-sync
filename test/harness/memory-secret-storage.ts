import type { SecretStorage } from 'obsidian'

export class MemorySecretStorage {
	readonly values = new Map<string, string>()

	getSecret(id: string) {
		return this.values.get(id) ?? null
	}

	setSecret(id: string, secret: string) {
		this.values.set(id, secret)
	}

	listSecrets() {
		return [...this.values.keys()]
	}
}

export function asSecretStorage(store: MemorySecretStorage): SecretStorage {
	return store as unknown as SecretStorage
}
