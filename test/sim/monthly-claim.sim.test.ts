import { createDeferred } from '@test/harness/async-scheduler'
import { MemoryVault } from '@test/harness/memory-vault'
import { migrationHost } from '@test/harness/migration-host'
import { obsidianRuntime } from '@test/obsidian-runtime'
import type { RequestUrlParam, RequestUrlResponse } from 'obsidian'
import { afterEach, expect, it, vi } from 'vitest'
import type NutstorePlugin from '~/index'
import { ModuleScope } from '~/modules/lifecycle'
import NutstoreLlmGatewayService from '~/services/nutstore-llm-gateway.service'
import SettingsService from '~/services/settings.service'

const currentMonth = '2026-12'
const previousMonth = '2026-11'
const hour = 60 * 60 * 1000
const receipt = {
	claim_month: currentMonth,
	granted_credit: 100,
	debt_repaid_credit: 100,
	credited_credit: 0,
	lot_id: '',
	claimed_at: '2026-12-01T01:00:00+08:00',
	expires_at: '2027-01-01T00:00:00+08:00',
}

const scope = new Set<ModuleScope>()
afterEach(() => {
	for (const active of scope) active.close()
	scope.clear()
	obsidianRuntime.reset()
	vi.useRealTimers()
})

function json(data: unknown, status = 200): RequestUrlResponse {
	const text = JSON.stringify(data)
	return {
		status,
		headers: { 'content-type': 'application/json' },
		text,
		arrayBuffer: new TextEncoder().encode(text).buffer,
		json: data,
	}
}

function usage(claim_month = currentMonth) {
	return json({
		available_credit: 0,
		monthly_claim: { claim_month, status: 'not_claimed' },
	})
}

function authorizedHost() {
	return migrationHost(new MemoryVault(), {
		ai: {
			nutstoreLlmGateway: {
				accessToken: 'access',
				refreshToken: 'refresh',
				accessTokenExpiresAt: Date.now() + 24 * hour,
				refreshTokenExpiresAt: Date.now() + 48 * hour,
			},
		},
	})
}

async function startGateway(
	handle: (
		path: string,
		request: RequestUrlParam,
	) => Promise<RequestUrlResponse>,
	host = authorizedHost(),
) {
	obsidianRuntime.requestUrlHandler = async (request) => {
		if (typeof request === 'string')
			throw new Error(`Unexpected URL: ${request}`)
		const path = new URL(request.url).pathname
		if (path === '/v1/models') {
			return json({
				data: [
					{ id: 'sim', name: 'Sim', input: ['text'], cost: {}, compat: {} },
				],
			})
		}
		return handle(path, request)
	}
	const plugin = Object.assign(host, {
		applySettings: async () => {},
	}) as unknown as NutstorePlugin
	const settingsService = new SettingsService(plugin)
	Object.assign(plugin, { settingsService })
	await settingsService.onload()
	const active = new ModuleScope()
	scope.add(active)
	const gateway = new NutstoreLlmGatewayService(plugin, active)
	active.register(() => gateway.onunload())
	await gateway.initializeProviderFromStoredAuth()
	return gateway
}

it('rolls over to the gateway month and shares an automatic claim with a manual click', async () => {
	const reply = createDeferred<void>()
	const submissions: unknown[] = []
	let month = previousMonth
	const gateway = await startGateway(async (path, request) => {
		if (path === '/v1/rate-limits') return usage(month)
		expect(path).toBe('/v1/monthly-claim')
		expect(request.method).toBe('POST')
		const body = JSON.parse(
			new TextDecoder().decode(request.body as ArrayBuffer),
		)
		submissions.push(body)
		if (month === previousMonth) {
			month = currentMonth
			return json({ code: 'claim_month_expired', retriable: false }, 409)
		}
		await reply.promise
		return json({ receipt, available_credit: 0, bonus_credit: 0 })
	})

	await vi.waitFor(() => expect(submissions).toHaveLength(2))
	const { monthly_claim: hint } = await gateway.getUsage()
	if (hint?.status !== 'not_claimed') throw new Error('Missing claim hint')
	const manual = gateway.claimMonthlyCredit(hint)
	reply.resolve()
	expect((await manual).receipt).toEqual(receipt)
	expect(await gateway.claimMonthlyCredit(hint)).toEqual(await manual)
	expect(submissions).toEqual([
		{ claim_month: previousMonth },
		{ claim_month: currentMonth },
	])
	expect((await gateway.getUsage()).monthly_claim?.status).toBe('claimed')
})

it('allows a manual retry after an automatic failure and refreshes a rejected token once', async () => {
	const authorization: string[] = []
	let refreshes = 0
	const gateway = await startGateway(async (path, request) => {
		if (path === '/v1/rate-limits') return usage()
		if (path === '/v1/auth/refresh') {
			refreshes++
			return json({
				access_token: 'renewed',
				refresh_token: 'rotated',
				expires_in: 3600,
				refresh_expires_in: 7200,
			})
		}
		expect(path).toBe('/v1/monthly-claim')
		authorization.push(request.headers?.authorization ?? '')
		if (authorization.length === 1)
			return json({ code: 'billing_unavailable', retriable: true }, 503)
		if (authorization.length === 2)
			return json({ code: 'unauthorized', retriable: false }, 401)
		return json({ receipt, available_credit: 0, bonus_credit: 0 })
	})

	await vi.waitFor(() => expect(authorization).toHaveLength(1))
	const { monthly_claim: hint } = await gateway.getUsage()
	if (hint?.status !== 'not_claimed') throw new Error('Missing claim hint')
	expect(hint.claimable_credit).toBeNull()
	expect((await gateway.claimMonthlyCredit(hint)).receipt).toEqual(receipt)
	expect(authorization).toEqual([
		'Bearer access',
		'Bearer access',
		'Bearer renewed',
	])
	expect(refreshes).toBe(1)
})

it('stops background requests for a confirmed claim across restart until the next Shanghai month', async () => {
	vi.useFakeTimers({ now: new Date('2026-12-31T14:00:00Z') })
	const host = authorizedHost()
	const requests: string[] = []
	let month = currentMonth
	const handle = async (path: string) => {
		requests.push(path)
		if (path === '/v1/rate-limits') {
			return month === currentMonth
				? usage()
				: json({ monthly_claim: { claim_month: month, status: 'claimed' } })
		}
		expect(path).toBe('/v1/monthly-claim')
		return json({ receipt, available_credit: 0, bonus_credit: 0 })
	}
	const first = await startGateway(handle, host)
	await vi.advanceTimersByTimeAsync(0)
	expect(await host.loadData()).toMatchObject({
		ai: { nutstoreLlmGateway: { lastClaimedMonth: currentMonth } },
	})
	expect(requests).toEqual(['/v1/rate-limits', '/v1/monthly-claim'])
	await vi.advanceTimersByTimeAsync(hour)
	expect(requests).toHaveLength(2)

	first.onunload()
	await startGateway(handle, host)
	await vi.advanceTimersByTimeAsync(0)
	expect(requests).toHaveLength(2)

	month = '2027-01'
	await vi.advanceTimersByTimeAsync(hour)
	expect(requests).toEqual([
		'/v1/rate-limits',
		'/v1/monthly-claim',
		'/v1/rate-limits',
	])
	await vi.advanceTimersByTimeAsync(hour)
	expect(requests).toHaveLength(3)
})
