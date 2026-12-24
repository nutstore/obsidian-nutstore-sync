import type { AIProviderConfig } from '~/migrations/versioned-types'
import i18n from '~/i18n'
import { obsidianFetch } from './obsidian-fetch'

function isBrowserCorsFailure(error: unknown) {
	return error instanceof TypeError
}

function isNetworkDisconnected(error: unknown) {
	return (
		(typeof navigator !== 'undefined' && navigator.onLine === false) ||
		(error instanceof Error &&
			error.message.includes('ERR_INTERNET_DISCONNECTED'))
	)
}

function buildDisableCorsLink(providerId: string) {
	return `obsidian://nutstore-sync/modal/provider-edit?providerId=${encodeURIComponent(providerId)}`
}

export function createProviderFetch(provider: AIProviderConfig): typeof fetch {
	// This explicit user choice requires native streaming and browser CORS.
	const baseFetch: typeof fetch = provider.allowBrowserCors
		? // Native fetch needs the window receiver, and `window` is the host
			// reference the Obsidian rules ask for instead of a bare global.
			(input, init) => window.fetch(input, init)
		: obsidianFetch

	if (!provider.allowBrowserCors) {
		return baseFetch
	}

	return async (input, init) => {
		try {
			return await baseFetch(input, init)
		} catch (error) {
			if (isNetworkDisconnected(error)) {
				throw new Error(i18n.t('settings.ai.errors.networkDisconnected'), {
					cause: error,
				})
			}
			if (!isBrowserCorsFailure(error)) {
				throw error
			}
			throw new Error(
				i18n.t('settings.ai.errors.browserCorsFailedWithDisableLink', {
					link: buildDisableCorsLink(provider.id),
				}),
				{ cause: error },
			)
		}
	}
}
