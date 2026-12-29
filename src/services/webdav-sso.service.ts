import { webDavCredentialsSchema } from '~/migrations/versioned-types/device-settings'
import {
	createAuthSession,
	exchangeAuthToken,
	extractCallbackToken,
	type CallbackInput,
	type WebDavCredentials,
} from '@nutstore/sso-js'
import { obsidianFetch } from '~/ai/transport/obsidian-fetch'
import { DEFAULT_NS_SSO_ENDPOINT } from '~/consts'
import { emitSsoReceive } from '~/events/sso-receive'
import { guardIO } from '~/modules/guard-io'
import type { ModuleScope } from '~/modules/lifecycle'
import { AsyncMutex } from '~/utils/async-lock'
import { BaseService } from './service.interface'
import type NutstorePlugin from '..'

const WEBDAV_SSO_APP = 'obsidian'

export function normalizeWebDavCredentials(
	value: unknown,
): WebDavCredentials | undefined {
	return webDavCredentialsSchema.safeParse(value).data
}

export default class WebDavSsoService extends BaseService {
	private readonly callbackMutex = new AsyncMutex()
	private pendingVerifier?: string

	constructor(private readonly plugin: NutstorePlugin) {
		super()
	}

	async startLogin(scope: ModuleScope): Promise<string> {
		scope.check()
		const session = await scope.wait(
			createAuthSession({
				app: WEBDAV_SSO_APP,
				endpoint: DEFAULT_NS_SSO_ENDPOINT,
			}),
		)
		scope.check()
		this.pendingVerifier = session.verifier
		return session.url
	}

	async completeCallback(
		input: CallbackInput,
		scope: ModuleScope,
	): Promise<WebDavCredentials> {
		return this.callbackMutex.runExclusive(async () => {
			scope.check()
			const token = extractCallbackToken(input)
			if (!token) {
				throw new Error('Missing SSO callback token.')
			}

			const verifier = this.pendingVerifier
			if (!verifier) {
				throw new Error('Missing pending SSO session verifier.')
			}

			const credentials = await scope.wait(
				exchangeAuthToken({
					token,
					verifier,
					endpoint: DEFAULT_NS_SSO_ENDPOINT,
					fetcher: this.createFetcher(scope),
					signal: scope.signal,
				}),
			)
			const normalized = normalizeWebDavCredentials(credentials)
			if (!normalized) {
				throw new Error('Invalid SSO exchange response.')
			}

			scope.check()
			this.plugin.localSettings.ssoCredentials = normalized
			await this.plugin.settingsService.saveLocalSettings()

			if (this.pendingVerifier === verifier) {
				this.pendingVerifier = undefined
			}
			if (!scope.signal.aborted) {
				emitSsoReceive()
			}
			return normalized
		})
	}

	async logout(scope?: ModuleScope): Promise<void> {
		scope?.check()
		delete this.plugin.localSettings.ssoCredentials
		await this.plugin.settingsService.saveLocalSettings()
		this.pendingVerifier = undefined
	}

	private createFetcher(scope: ModuleScope): typeof fetch {
		return (input, init) => {
			scope.check()
			return scope
				.wait(obsidianFetch(input, { ...init, signal: scope.signal }))
				.then((response) => guardIO(response, scope.check))
		}
	}
}
