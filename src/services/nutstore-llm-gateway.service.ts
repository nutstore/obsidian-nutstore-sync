import type { ModuleScope } from '~/modules/lifecycle'
import { guardIO } from '~/modules/guard-io'
import {
	cancelDeviceAuthorization,
	createDeviceAuthorization,
	createVerificationUrl,
	exchangeDeviceToken,
	getLlmGatewayEndpoints,
	LlmGatewayRequestError,
	refreshToken,
	type GatewayTokenResponse,
} from '@nutstore/sso-js'
import { Notice } from 'obsidian'
import { Subscription, timer } from 'rxjs'
import {
	createModelConfig,
	getFirstModel,
	listProviders,
	sanitizeDefaultSelections,
} from '~/ai/catalog/config'
import { obsidianFetch } from '~/ai/transport/obsidian-fetch'
import type {
	AIModelConfig,
	AIModelInput,
	AIModelModality,
	AIProviderConfig,
	NutstoreLlmGatewayAuthSettings,
	NutstoreLlmGatewayPendingAuthorization,
} from '~/migrations/versioned-types'
import {
	LLM_GATEWAY_CLIENT_ID,
	NUTSTORE_LLM_GATEWAY_PROVIDER_ID,
} from '~/consts'
import { emitNutstoreLlmGatewayAuth } from '~/events/nutstore-llm-gateway-auth'
import i18n from '~/i18n'
import logger from '~/utils/logger'
import {
	monthlyClaimResult,
	parseMonthlyClaimHint,
	type MonthlyClaimHint,
	type MonthlyClaimResult,
} from './nutstore-llm-gateway-credits'
import { BaseService } from './service.interface'
import type NutstorePlugin from '..'

const TOKEN_REFRESH_SKEW_MS = 60 * 1000
const TOKEN_REFRESH_INTERVAL_MS = 60 * 1000
const MONTHLY_CLAIM_CHECK_INTERVAL_MS = 60 * 60 * 1000
const SHANGHAI_UTC_OFFSET_MS = 8 * 60 * 60 * 1000

interface MonthlyClaimSession {
	auth: NutstoreLlmGatewayAuthSettings
	inFlight: Map<string, Promise<MonthlyClaimResult>>
	lastResult?: MonthlyClaimResult
	blockedMonth?: string
	requiresReauthorization?: boolean
}

async function readCreditError(response: Response) {
	const data = (await response.json().catch(() => undefined)) as
		{ code?: unknown; retriable?: unknown } | undefined
	return new LlmGatewayRequestError(
		`Gateway request failed (${response.status})`,
		response.status,
		typeof data?.code === 'string' ? data.code : undefined,
		typeof data?.retriable === 'boolean' ? data.retriable : undefined,
	)
}

type NutstoreLlmGatewayModelApi = 'openai-completions'
type NutstoreLlmGatewayThinkingFormat = 'openrouter' | 'openai'

interface NutstoreLlmGatewayModelCost {
	input: number
	output: number
	cacheRead: number
	cacheWrite: number
}

type NutstoreLlmGatewayModelCompat = {
	thinkingFormat: NutstoreLlmGatewayThinkingFormat
	supportsReasoningEffort: boolean
}

interface NutstoreLlmGatewayModel {
	id: string
	name: string
	description: string
	api: NutstoreLlmGatewayModelApi
	reasoning: boolean
	input: AIModelModality[]
	cost: NutstoreLlmGatewayModelCost
	contextWindow: number
	maxTokens: number
	compat: NutstoreLlmGatewayModelCompat
}

interface ModelsResponse {
	object: 'list'
	data: NutstoreLlmGatewayModel[]
}

type OAuthTokenResponse = Pick<
	GatewayTokenResponse,
	'access_token' | 'refresh_token'
> &
	Partial<Pick<GatewayTokenResponse, 'expires_in' | 'refresh_expires_in'>>

function expiresAtFromNow(seconds: number | undefined) {
	return Date.now() + Math.max(0, seconds || 0) * 1000
}

function isAuthError(status: number) {
	return status === 401 || status === 403
}

function isTokenUsable(expiresAt?: number) {
	return !!expiresAt && expiresAt - Date.now() > TOKEN_REFRESH_SKEW_MS
}

function toModelConfig(model: NutstoreLlmGatewayModel): AIModelInput {
	return {
		id: model.id,
		name: model.name,
		attachment: false,
		reasoning: model.reasoning,
		tool_call: true,
		temperature: true,
		knowledge: model.description,
		release_date: '',
		last_updated: '',
		modalities: {
			input: model.input,
			output: ['text'],
		},
		open_weights: false,
		cost: {
			input: model.cost.input,
			output: model.cost.output,
			cache_read: model.cost.cacheRead,
			cache_write: model.cost.cacheWrite,
		},
		limit: {
			context: model.contextWindow,
			output: model.maxTokens,
		},
		provider: {
			shape: 'completions',
		},
		experimental: {
			nutstoreLlmGateway: {
				api: model.api,
				compat: model.compat,
			},
		},
	}
}

export default class NutstoreLlmGatewayService extends BaseService {
	private refreshSubscription: Subscription | null = null
	private authorizationPollingSubscription: Subscription | null = null
	private refreshRequest?: {
		token: string
		result: Promise<GatewayTokenResponse>
	}
	private monthlyClaims?: MonthlyClaimSession

	constructor(
		private plugin: NutstorePlugin,
		private readonly scope: ModuleScope,
	) {
		super()
	}

	private get gatewayOptions() {
		return {
			fetcher: this.fetch,
			signal: this.scope.signal,
		}
	}

	private fetch: typeof fetch = (input, init) => {
		this.scope.check()
		return this.scope
			.wait(obsidianFetch(input, { ...init, signal: this.scope.signal }))
			.then((response) => guardIO(response, this.scope.check))
	}

	isProviderId(providerId?: string) {
		return providerId === NUTSTORE_LLM_GATEWAY_PROVIDER_ID
	}

	isManagedProvider(provider?: Pick<AIProviderConfig, 'id'>) {
		return this.isProviderId(provider?.id)
	}

	isAuthorized() {
		return !!this.settings.accessToken && !!this.settings.refreshToken
	}

	listConfiguredProviders() {
		return listProviders(this.plugin.settings.ai.providers).filter(
			(provider) => !this.isManagedProvider(provider) || this.isAuthorized(),
		)
	}

	isAuthorizing() {
		return !!this.settings.pendingAuthorization
	}

	getPendingAuthorization() {
		return this.settings.pendingAuthorization
	}

	private emitAuthState() {
		emitNutstoreLlmGatewayAuth({
			status: this.isAuthorizing() ? 'authorizing' : 'idle',
		})
	}

	async startAuthorization() {
		this.scope.check()
		if (this.settings.pendingAuthorization) {
			this.resumeAuthorizationPolling()
			return this.settings.pendingAuthorization
		}

		const clientId = LLM_GATEWAY_CLIENT_ID?.trim()
		if (!clientId) {
			throw new Error(
				i18n.t('settings.ai.nutstoreLlmGateway.errors.missingClientId'),
			)
		}

		const deviceAuth = await this.scope.wait(
			createDeviceAuthorization({
				clientId,
				...this.gatewayOptions,
			}),
		)
		const pendingAuthorization: NutstoreLlmGatewayPendingAuthorization = {
			clientId,
			deviceCode: deviceAuth.device_code,
			userCode: deviceAuth.user_code,
			verificationUri: deviceAuth.verification_uri,
			verificationUrl: createVerificationUrl({
				verificationUri: deviceAuth.verification_uri,
				userCode: deviceAuth.user_code,
			}),
			intervalMs: deviceAuth.interval * 1000,
			expiresAt: Date.now() + deviceAuth.expires_in * 1000,
		}

		this.settings.pendingAuthorization = pendingAuthorization
		this.emitAuthState()
		await this.plugin.settingsService.saveAiSettings()
		this.resumeAuthorizationPolling()
		return pendingAuthorization
	}

	async openPendingAuthorizationPage() {
		this.scope.check()
		const pending = this.settings.pendingAuthorization
		if (!pending) {
			throw new Error(
				i18n.t('settings.ai.nutstoreLlmGateway.errors.authorizationRequired'),
			)
		}

		const anchor = createEl('a')
		anchor.href = pending.verificationUrl
		anchor.target = '_blank'
		document.body.appendChild(anchor)
		anchor.click()
		document.body.removeChild(anchor)
	}

	/** Stop device authorization without disconnecting an existing account. */
	async cancelAuthorization() {
		this.scope.check()
		const pending = this.settings.pendingAuthorization
		this.settings.pendingAuthorization = undefined
		this.stopAuthorizationPolling()
		this.emitAuthState()
		await this.cancelPendingAuthorization(pending)
		this.scope.check()
		await this.plugin.settingsService.saveAiSettings()
	}

	async refreshModels(options: { removeOnAuthError?: boolean } = {}) {
		this.scope.check()
		const token = await this.ensureAccessToken(options)
		if (!token) {
			return false
		}

		const endpoints = getLlmGatewayEndpoints()
		const response = await this.fetch(endpoints.models, {
			method: 'GET',
			headers: { Authorization: `Bearer ${token}` },
		})
		if (!response.ok) {
			if (isAuthError(response.status) && options.removeOnAuthError) {
				this.clearProviderAndAuth()
			}
			throw new Error(
				i18n.t('settings.ai.nutstoreLlmGateway.errors.modelsFailed', {
					status: response.status,
				}),
			)
		}

		const payload = (await response.json()) as ModelsResponse
		const models = Object.fromEntries(
			payload.data
				.map((model) => ({
					...model,
					id: model.id.trim(),
					name: model.name.trim(),
				}))
				.filter((model) => !!model.id)
				.map((model) => [model.id, createModelConfig(toModelConfig(model))]),
		)

		if (Object.keys(models).length === 0) {
			throw new Error(
				i18n.t('settings.ai.nutstoreLlmGateway.errors.emptyModels'),
			)
		}

		const provider = this.createProvider(token, models)
		this.plugin.settings.ai.providers = {
			...this.plugin.settings.ai.providers,
			[NUTSTORE_LLM_GATEWAY_PROVIDER_ID]: provider,
		}
		this.plugin.settings.ai.defaultModel = sanitizeDefaultSelections(
			this.plugin.settings.ai.providers,
			this.plugin.settings.ai.defaultModel,
		) ?? {
			providerId: provider.id,
			modelId: getFirstModel(provider).id,
		}
		return true
	}

	private async getCreditAccessToken(
		session: MonthlyClaimSession,
		removeOnAuthError: boolean,
		rejectedToken?: string,
	) {
		const hadAuthorization = this.isAuthorized()
		const previousAccessToken = this.settings.accessToken
		let token: string | undefined
		try {
			token = await this.ensureAccessToken({ removeOnAuthError }, rejectedToken)
		} catch (error) {
			this.scope.check()
			if (hadAuthorization && !this.isAuthorized()) {
				await this.plugin.settingsService.saveAiSettings()
			}
			throw error
		}

		if (!token) {
			if (hadAuthorization) {
				await this.plugin.settingsService.saveAiSettings()
			}
			throw new Error(
				i18n.t('settings.ai.nutstoreLlmGateway.errors.authorizationRequired'),
			)
		}

		this.checkCreditSession(session)
		if (token !== previousAccessToken) {
			this.updateProviderApiKey(token)
			await this.plugin.settingsService.saveAiSettings()
		}
		return token
	}

	private checkCreditSession(session: MonthlyClaimSession) {
		this.scope.check()
		if (this.creditSession !== session || !this.isAuthorized()) {
			throw new Error(
				i18n.t('settings.ai.nutstoreLlmGateway.errors.authorizationRequired'),
			)
		}
	}

	private async requestCredits(
		session: MonthlyClaimSession,
		url: string,
		init: RequestInit,
		removeOnAuthError: boolean,
	) {
		const send = async (token: string) => {
			this.checkCreditSession(session)
			const headers = new Headers(init.headers)
			headers.set('Authorization', `Bearer ${token}`)
			const response = await this.fetch(url, {
				...init,
				headers,
				cache: 'no-store',
			})
			if (!response.ok) throw await readCreditError(response)
			return response
		}
		const token = await this.getCreditAccessToken(session, removeOnAuthError)
		try {
			return await send(token)
		} catch (error) {
			if (
				!(error instanceof LlmGatewayRequestError) ||
				error.status !== 401 ||
				(error.code !== undefined && error.code !== 'unauthorized')
			)
				throw error
			this.checkCreditSession(session)
			return send(
				await this.getCreditAccessToken(session, removeOnAuthError, token),
			)
		}
	}

	async getUsage({
		background = false,
	} = {}): Promise<NutstoreLlmGatewayUsage> {
		const session = this.creditSession
		try {
			const response = await this.requestCredits(
				session,
				getLlmGatewayEndpoints().rateLimits,
				{ method: 'GET' },
				!background,
			)
			const { monthly_claim, ...usage } = (await response.json()) as Omit<
				NutstoreLlmGatewayUsage,
				'monthly_claim'
			> & { monthly_claim?: unknown }
			this.checkCreditSession(session)
			const hint = parseMonthlyClaimHint(monthly_claim)
			if (hint?.status === 'claimed') {
				await this.rememberClaimedMonth(session, hint.claim_month)
				this.checkCreditSession(session)
			}
			return {
				...usage,
				monthly_claim:
					hint && hint.claim_month === session.auth.lastClaimedMonth
						? { claim_month: hint.claim_month, status: 'claimed' }
						: hint,
			}
		} catch (error) {
			if (!(error instanceof LlmGatewayRequestError)) throw error
			if (
				!background &&
				this.creditSession === session &&
				isAuthError(error.status) &&
				error.code !== 'oidc_reauth_required'
			) {
				this.clearProviderAndAuth()
				await this.plugin.settingsService.saveAiSettings()
			}
			throw new Error(
				i18n.t('settings.ai.nutstoreLlmGateway.errors.usageFailed', {
					status: error.status,
				}),
				{ cause: error },
			)
		}
	}

	private async rememberClaimedMonth(
		session: MonthlyClaimSession,
		month: string,
	) {
		if (session.auth.lastClaimedMonth && session.auth.lastClaimedMonth >= month)
			return
		session.auth.lastClaimedMonth = month
		const save = this.plugin.settingsService.saveAiSettings()
		this.scope.track(save)
		try {
			await save
		} catch (error) {
			logger.error('Could not save monthly credit claim status', error)
		}
	}

	async claimMonthlyCredit(
		claim: Extract<MonthlyClaimHint, { status: 'not_claimed' }>,
	) {
		const session = this.creditSession
		this.checkCreditSession(session)
		const month = claim.claim_month
		if (session.lastResult?.receipt.claim_month === month)
			return session.lastResult
		const pending = session.inFlight.get(month)
		if (pending) return pending
		const request = this.submitMonthlyClaim(session, month)
		session.inFlight.set(month, request)
		try {
			return await request
		} finally {
			session.inFlight.delete(month)
		}
	}

	private async submitMonthlyClaim(
		session: MonthlyClaimSession,
		month: string,
	) {
		try {
			const response = await this.requestCredits(
				session,
				`${getLlmGatewayEndpoints().openaiCompatibleBaseUrl}/monthly-claim`,
				{
					method: 'POST',
					headers: { 'Content-Type': 'application/json' },
					body: JSON.stringify({ claim_month: month }),
				},
				false,
			)
			const { data } = monthlyClaimResult.safeParse(await response.json())
			this.checkCreditSession(session)
			if (!data || data.receipt.claim_month !== month) {
				throw new Error(
					i18n.t('settings.ai.nutstoreLlmGateway.errors.claimFailed'),
				)
			}
			if (
				!session.lastResult ||
				month >= session.lastResult.receipt.claim_month
			) {
				session.lastResult = data
			}
			session.requiresReauthorization = false
			await this.rememberClaimedMonth(session, month)
			this.checkCreditSession(session)
			return data
		} catch (error) {
			if (error instanceof LlmGatewayRequestError) {
				if (error.status === 401 && error.code === 'oidc_reauth_required') {
					session.requiresReauthorization = true
				}
				if (
					error.status === 400 ||
					(error.status === 403 && !error.retriable)
				) {
					session.blockedMonth = month
				}
			}
			throw error
		}
	}

	private async autoClaimMonthlyCredit() {
		const session = this.creditSession
		if (!this.isAuthorized() || session.requiresReauthorization) return
		// The device clock gates background checks. The gateway supplies every claim month.
		const currentMonth = new Date(Date.now() + SHANGHAI_UTC_OFFSET_MS)
			.toISOString()
			.slice(0, 7)
		if (
			session.auth.lastClaimedMonth === currentMonth ||
			session.blockedMonth === currentMonth
		)
			return
		let expiredMonth: string | undefined
		for (let attempt = 0; attempt < 2; attempt++) {
			const { monthly_claim: claim } = await this.getUsage({ background: true })
			if (
				claim?.status !== 'not_claimed' ||
				claim.claim_month === session.blockedMonth ||
				claim.claim_month === expiredMonth
			)
				return
			this.checkCreditSession(session)
			try {
				await this.claimMonthlyCredit(claim)
				return
			} catch (error) {
				if (!(error instanceof LlmGatewayRequestError)) throw error
				if (error.status !== 409 || error.code !== 'claim_month_expired') return
				expiredMonth = claim.claim_month
			}
		}
	}

	async ensureProviderReady(provider?: AIProviderConfig) {
		this.scope.check()
		if (!this.isProviderId(provider?.id)) {
			return
		}
		const previousAccessToken = this.settings.accessToken
		let token: string | undefined
		try {
			token = await this.ensureAccessToken({ removeOnAuthError: true })
		} catch (error) {
			if (!this.isAuthorized())
				await this.plugin.settingsService.saveAiSettings()
			throw error
		}
		if (!token) {
			await this.plugin.settingsService.saveAiSettings()
			throw new Error(
				i18n.t('settings.ai.nutstoreLlmGateway.errors.authorizationRequired'),
			)
		}
		this.updateProviderApiKey(token)
		if (provider) {
			provider.apiKey = token
		}
		if (token !== previousAccessToken) {
			await this.plugin.settingsService.saveAiSettings()
		}
	}

	async initializeProviderFromStoredAuth() {
		this.scope.check()
		if (this.settings.pendingAuthorization) {
			if (this.settings.pendingAuthorization.expiresAt <= Date.now()) {
				this.settings.pendingAuthorization = undefined
				await this.plugin.settingsService.saveAiSettings()
			} else {
				this.emitAuthState()
				this.resumeAuthorizationPolling()
			}
		}

		if (!this.isAuthorized()) {
			this.stopTokenRefreshTimer()
			return
		}
		try {
			const refreshed = await this.refreshModels({ removeOnAuthError: true })
			if (refreshed) {
				await this.plugin.settingsService.saveAiSettings()
			}
			this.startTokenRefreshTimer()
		} catch (error) {
			this.scope.check()
			this.noticeError(error)
			await this.plugin.settingsService.saveAiSettings()
			if (this.isAuthorized()) {
				this.startTokenRefreshTimer()
			} else {
				this.stopTokenRefreshTimer()
			}
		}
	}

	async disconnect() {
		this.scope.check()
		const pending = this.settings.pendingAuthorization
		this.clearProviderAndAuth()
		await this.cancelPendingAuthorization(pending)
		await this.plugin.settingsService.saveAiSettings()
		new Notice(i18n.t('settings.ai.nutstoreLlmGateway.disconnected'))
	}

	override onunload() {
		this.stopAuthorizationPolling()
		this.stopTokenRefreshTimer()
	}

	private async ensureAccessToken(
		options: { removeOnAuthError?: boolean },
		rejectedToken?: string,
	) {
		this.scope.check()
		const accessToken = this.settings.accessToken
		if (
			accessToken !== rejectedToken &&
			isTokenUsable(this.settings.accessTokenExpiresAt)
		) {
			return accessToken
		}
		const token = this.settings.refreshToken
		if (!token || !isTokenUsable(this.settings.refreshTokenExpiresAt)) {
			if (options.removeOnAuthError) {
				this.clearProviderAndAuth()
			}
			return undefined
		}

		const session = this.creditSession
		const request =
			this.refreshRequest?.token === token
				? this.refreshRequest
				: {
						token,
						result: this.scope.wait(
							refreshToken({ refreshToken: token, ...this.gatewayOptions }),
						),
					}
		this.refreshRequest = request
		try {
			const refreshed = await request.result
			if (session !== this.creditSession) return undefined
			if (this.settings.refreshToken === token) this.applyToken(refreshed)
			return this.settings.accessToken
		} catch (error) {
			this.scope.check()
			if (
				options.removeOnAuthError &&
				session === this.creditSession &&
				this.settings.refreshToken === token &&
				error instanceof LlmGatewayRequestError &&
				isAuthError(error.status)
			) {
				this.clearProviderAndAuth()
			}
			throw error
		} finally {
			if (this.refreshRequest === request) this.refreshRequest = undefined
		}
	}

	private applyToken(token: OAuthTokenResponse) {
		this.scope.check()
		this.settings.accessToken = token.access_token
		this.settings.refreshToken = token.refresh_token
		this.settings.accessTokenExpiresAt = expiresAtFromNow(token.expires_in)
		this.settings.refreshTokenExpiresAt = expiresAtFromNow(
			token.refresh_expires_in,
		)
	}

	private createProvider(
		accessToken: string,
		models: Record<string, AIModelConfig>,
	): AIProviderConfig {
		const endpoints = getLlmGatewayEndpoints()
		return {
			id: NUTSTORE_LLM_GATEWAY_PROVIDER_ID,
			env: [],
			npm: '@ai-sdk/openai-compatible',
			api: endpoints.openaiCompatibleBaseUrl,
			name: i18n.t('settings.ai.nutstoreLlmGateway.providerName'),
			doc: '',
			apiKey: accessToken,
			allowBrowserCors: true,
			models,
		}
	}

	private clearProviderAndAuth() {
		this.scope.check()
		this.monthlyClaims = undefined
		this.refreshRequest = undefined
		this.settings.accessToken = undefined
		this.settings.refreshToken = undefined
		this.settings.accessTokenExpiresAt = undefined
		this.settings.refreshTokenExpiresAt = undefined
		this.settings.pendingAuthorization = undefined
		this.settings.lastClaimedMonth = undefined
		this.disableProviderToken()
		this.stopAuthorizationPolling()
		this.stopTokenRefreshTimer()
		this.emitAuthState()
	}

	private disableProviderToken() {
		this.scope.check()
		const provider =
			this.plugin.settings.ai.providers[NUTSTORE_LLM_GATEWAY_PROVIDER_ID]
		if (provider) {
			provider.apiKey = ''
		}
	}

	private startTokenRefreshTimer() {
		if (this.scope.signal.aborted) return
		if (this.refreshSubscription) {
			return
		}
		this.refreshSubscription = timer(
			TOKEN_REFRESH_INTERVAL_MS,
			TOKEN_REFRESH_INTERVAL_MS,
		).subscribe(() => {
			void this.scope.background(
				() => this.refreshAccessTokenIfNeeded(),
				(error) => this.noticeError(error),
			)
		})
		this.refreshSubscription.add(
			timer(0, MONTHLY_CLAIM_CHECK_INTERVAL_MS).subscribe(() => {
				void this.scope.background(
					() => this.autoClaimMonthlyCredit(),
					(error) => logger.error(error),
				)
			}),
		)
	}

	private stopTokenRefreshTimer() {
		if (!this.refreshSubscription) {
			return
		}
		this.refreshSubscription.unsubscribe()
		this.refreshSubscription = null
	}

	private async refreshAccessTokenIfNeeded() {
		if (this.scope.signal.aborted) return
		if (
			!this.isAuthorized() ||
			isTokenUsable(this.settings.accessTokenExpiresAt)
		) {
			return
		}
		try {
			const token = await this.ensureAccessToken({ removeOnAuthError: true })
			if (!token) {
				await this.plugin.settingsService.saveAiSettings()
				return
			}
			this.updateProviderApiKey(token)
			await this.plugin.settingsService.saveAiSettings()
		} catch (error) {
			this.scope.check()
			this.noticeError(error)
			await this.plugin.settingsService.saveAiSettings()
		}
	}

	private resumeAuthorizationPolling() {
		if (this.scope.signal.aborted) return
		if (this.authorizationPollingSubscription) {
			return
		}

		const pending = this.settings.pendingAuthorization
		if (!pending) {
			this.emitAuthState()
			return
		}

		this.emitAuthState()
		this.scheduleDeviceTokenPoll(pending, pending.intervalMs)
	}

	private scheduleDeviceTokenPoll(
		pending: NutstoreLlmGatewayPendingAuthorization,
		pollIntervalMs: number,
	) {
		if (this.scope.signal.aborted) return
		this.authorizationPollingSubscription?.unsubscribe()
		this.authorizationPollingSubscription = timer(pollIntervalMs).subscribe(
			() => {
				void this.scope.background(
					() => this.pollDeviceTokenOnce(pending, pollIntervalMs),
					(error) => this.noticeError(error),
				)
			},
		)
	}

	private stopAuthorizationPolling() {
		if (!this.authorizationPollingSubscription) {
			return
		}
		this.authorizationPollingSubscription.unsubscribe()
		this.authorizationPollingSubscription = null
	}

	private async pollDeviceTokenOnce(
		pending: NutstoreLlmGatewayPendingAuthorization,
		pollIntervalMs: number,
	) {
		let finishingAuthorization = false
		try {
			if (Date.now() >= pending.expiresAt) {
				throw new Error(
					i18n.t('settings.ai.nutstoreLlmGateway.errors.authorizationExpired'),
				)
			}

			const currentPending = this.settings.pendingAuthorization
			if (!currentPending || currentPending.deviceCode !== pending.deviceCode) {
				return
			}

			const result = await this.scope.wait(
				exchangeDeviceToken({
					deviceCode: pending.deviceCode,
					userCode: pending.userCode,
					...this.gatewayOptions,
				}),
			)
			if (this.settings.pendingAuthorization?.deviceCode !== pending.deviceCode)
				return

			if (!result.ok) {
				if (result.error.code === 'authorization_pending') {
					this.scheduleDeviceTokenPoll(pending, pollIntervalMs)
					return
				}
				if (result.error.code === 'slow_down') {
					this.scheduleDeviceTokenPoll(
						pending,
						pollIntervalMs + pending.intervalMs,
					)
					return
				}
				throw new Error(
					i18n.t('settings.ai.nutstoreLlmGateway.errors.authorizationFailed', {
						code: result.error.code,
						message: result.error.message,
					}),
				)
			}

			this.stopAuthorizationPolling()
			finishingAuthorization = true
			await this.finishAuthorization(result.data)
			this.emitAuthState()
		} catch (error) {
			this.scope.check()
			if (!finishingAuthorization) {
				if (
					this.settings.pendingAuthorization?.deviceCode !== pending.deviceCode
				)
					return
				this.stopAuthorizationPolling()
				this.settings.pendingAuthorization = undefined
			}
			await this.plugin.settingsService.saveAiSettings()
			this.noticeError(error)
			this.emitAuthState()
		}
	}

	private async finishAuthorization(token: OAuthTokenResponse) {
		this.scope.check()
		this.monthlyClaims = undefined
		this.refreshRequest = undefined
		this.applyToken(token)
		this.settings.pendingAuthorization = undefined
		this.settings.lastClaimedMonth = undefined
		try {
			await this.refreshModels({ removeOnAuthError: true })
			new Notice(i18n.t('settings.ai.nutstoreLlmGateway.authorized'))
		} finally {
			await this.plugin.settingsService.saveAiSettings()
			if (this.isAuthorized()) this.startTokenRefreshTimer()
		}
	}

	private async cancelPendingAuthorization(
		pending = this.settings.pendingAuthorization,
	) {
		if (!pending) {
			return
		}

		try {
			await this.scope.wait(
				cancelDeviceAuthorization({
					deviceCode: pending.deviceCode,
					...this.gatewayOptions,
				}),
			)
		} catch (error) {
			this.scope.check()
			logger.error(error)
		}
	}

	private updateProviderApiKey(apiKey: string) {
		this.scope.check()
		const provider =
			this.plugin.settings.ai.providers[NUTSTORE_LLM_GATEWAY_PROVIDER_ID]
		if (provider) {
			provider.apiKey = apiKey
		}
	}

	private noticeError(error: unknown) {
		if (this.scope.signal.aborted) return
		logger.error(error)
		new Notice(
			error instanceof Error ? error.message : i18n.t('settings.login.failure'),
			10000,
		)
	}

	private get settings() {
		this.plugin.settings.ai.nutstoreLlmGateway ??= {}
		return this.plugin.settings.ai.nutstoreLlmGateway
	}

	private get creditSession() {
		this.scope.check()
		const auth = this.settings
		if (this.monthlyClaims?.auth !== auth) {
			this.monthlyClaims = { auth, inFlight: new Map() }
			this.refreshRequest = undefined
		}
		return this.monthlyClaims
	}
}

export interface NutstoreLlmGatewayUsageWindow {
	limit: number
	used: number
	remaining: number
	remaining_percentage: number
	next_reset_at: string | null
}

export interface NutstoreLlmGatewayCreditPackage {
	package_id: string
	source_type: string
	total_credit: number
	used_credit: number | null
	remaining_credit: number
	remaining_percentage: number
	expires_at: string
	status: string
}

export interface NutstoreLlmGatewayUsage {
	available_credit?: number
	monthly_claim?: MonthlyClaimHint
	unbilled_requests?: NutstoreLlmGatewayUsageWindow
	credit_usage?: {
		monthly?: NutstoreLlmGatewayCreditPackage
		grant_packages?: NutstoreLlmGatewayCreditPackage[]
		bonus_packages?: NutstoreLlmGatewayCreditPackage[]
		topup_packages?: NutstoreLlmGatewayCreditPackage[]
	}
}
