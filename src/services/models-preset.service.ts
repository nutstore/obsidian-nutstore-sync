import type { Vault } from 'obsidian'
import {
	getPresetProviders,
	resetPresetProvidersSource,
	sanitizePresetProviders,
	setPresetProvidersSource,
} from '~/ai/catalog/config'
import { obsidianFetch } from '~/ai/transport/obsidian-fetch'
import { guardVault } from '~/modules/guard-io'
import { localJson } from '~/utils/local-json'
import { LocalObjectStorage } from '~/storage'
import { getObsidianAppId } from '~/utils/local-vault-io'
import logger from '~/utils/logger'
import { BaseService } from './service.interface'
import type NutstorePlugin from '..'

const MODELS_API_URL = 'https://models.dev/api.json'
const MODELS_CACHE_KEY = 'models.dev.json'

export interface ModelsPresetRefreshResult {
	success: boolean
	providersDelta: number
	modelsDelta: number
	errorMessage?: string
}

function countProvidersAndModels(
	providers: Record<string, { models: Record<string, unknown> }>,
) {
	const providersCount = Object.keys(providers).length
	const modelsCount = Object.values(providers).reduce(
		(count, provider) => count + Object.keys(provider.models || {}).length,
		0,
	)
	return { modelsCount, providersCount }
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export default class ModelsPresetService extends BaseService {
	private initialization?: Promise<void>

	constructor(private plugin: NutstorePlugin) {
		super()
	}

	private createLocalState(vault: Vault = this.plugin.app.vault) {
		return localJson(
			new LocalObjectStorage({
				vault,
				secretStorage: this.plugin.app.secretStorage,
				appId: getObsidianAppId(this.plugin.app),
			}).plain,
			MODELS_CACHE_KEY,
			isRecord,
		)
	}

	/**
	 * Loads the cached catalog at most once. Full schema validation happens in
	 * `setPresetProvidersSource`, so the localJson guard stays structural
	 * and avoids parsing the same payload twice.
	 */
	ensureInitialized(): Promise<void> {
		this.initialization ??= this.loadFromCache()
		return this.initialization
	}

	private async loadFromCache() {
		try {
			const { value } = await this.createLocalState().read()
			if (value && setPresetProvidersSource(value)) return
		} catch (error) {
			logger.warn('Could not load models.dev cache', error)
		}
		resetPresetProvidersSource()
	}

	async refreshFromRemote(): Promise<ModelsPresetRefreshResult> {
		const scope = this.plugin.ai.lifecycle.scope
		try {
			await this.ensureInitialized()
			scope.check()
			const currentCounts = countProvidersAndModels(getPresetProviders())
			const response = await obsidianFetch(MODELS_API_URL, {
				method: 'GET',
				signal: scope.signal,
			})
			if (!response.ok) {
				return {
					success: false,
					providersDelta: 0,
					modelsDelta: 0,
					errorMessage: `HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ''}`,
				}
			}
			const payload = (await response.json()) as unknown
			scope.check()
			const providers = sanitizePresetProviders(payload)
			if (!providers) {
				return {
					success: false,
					providersDelta: 0,
					modelsDelta: 0,
					errorMessage: 'Invalid models payload',
				}
			}
			const nextCounts = countProvidersAndModels(providers)
			const guardedState = this.createLocalState(
				guardVault(this.plugin.app.vault, scope.check, scope.track),
			)
			await guardedState.write(providers)
			scope.check()
			setPresetProvidersSource(providers)
			return {
				success: true,
				providersDelta:
					nextCounts.providersCount - currentCounts.providersCount,
				modelsDelta: nextCounts.modelsCount - currentCounts.modelsCount,
			}
		} catch (error) {
			scope.check()
			logger.error(error)
			return {
				success: false,
				providersDelta: 0,
				modelsDelta: 0,
				errorMessage: error instanceof Error ? error.message : String(error),
			}
		}
	}
}
