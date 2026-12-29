import * as z from 'zod/mini'
import { monthlyClaimMonthSchema } from '~/migrations/versioned-types/settings'

const monthlyClaimHint = z.object({
	claim_month: monthlyClaimMonthSchema,
	status: z.enum(['not_claimed', 'claimed', 'unknown']),
	claimable_credit: z.catch(z.nullish(z.int().check(z.positive())), undefined),
})

export type MonthlyClaimHint =
	| {
			status: 'not_claimed'
			claim_month: string
			claimable_credit: number | null
	  }
	| { status: 'claimed' | 'unknown'; claim_month: string }

export function parseMonthlyClaimHint(
	value: unknown,
): MonthlyClaimHint | undefined {
	const { data } = monthlyClaimHint.safeParse(value)
	if (!data) return undefined
	const { status, claim_month, claimable_credit } = data
	return status === 'not_claimed'
		? { status, claim_month, claimable_credit: claimable_credit ?? null }
		: { status, claim_month }
}

export const monthlyClaimResult = z.object({
	receipt: z.object({
		claim_month: monthlyClaimMonthSchema,
		granted_credit: z.int().check(z.nonnegative()),
		debt_repaid_credit: z.int().check(z.nonnegative()),
		credited_credit: z.int().check(z.nonnegative()),
		lot_id: z.string(),
		claimed_at: z.string(),
		expires_at: z.string(),
	}),
	available_credit: z.number(),
	bonus_credit: z.number(),
})

export type MonthlyClaimResult = z.infer<typeof monthlyClaimResult>
