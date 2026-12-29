import type { AppUIMessage, ChatSubmission } from '~/ai/chat/types'
import { copyUserContextItems } from '~/ai/chat/context/user-context'
import createId from '~/utils/create-id'
import type { SessionRuntimeState } from '~/ai/chat/runtime/chat-state'

export interface TaskOrigin {
	turnId: string
	signal: AbortSignal
}

export type MasterTurn =
	| {
			turnId: string
			kind: 'user-submission'
			submission: ChatSubmission
	  }
	| {
			turnId: string
			kind: 'agent-input'
			inputId: string
			origin: TaskOrigin
	  }
	| {
			turnId: string
			kind: 'regenerate'
			targetMessageId: string
	  }

export interface ActiveMasterTurn {
	/** Inputs admitted as one batch. The first entry owns the active turn. */
	inputs: MasterTurn[]
	phase: 'thinking' | 'waiting_for_tools' | 'compressing'
	abortController: AbortController
}

function isCancelledAgentInput(turn: MasterTurn) {
	return turn.kind === 'agent-input' && turn.origin.signal.aborted
}

export interface MasterTurnScheduler {
	queued: MasterTurn[]
	active?: ActiveMasterTurn
}

export function createMasterTurnScheduler(): MasterTurnScheduler {
	return { queued: [] }
}

export function enqueueUserSubmission(
	runtime: SessionRuntimeState,
	submission: ChatSubmission,
) {
	const turnId = createId('turn')
	runtime.scheduler.queued.push({
		turnId,
		kind: 'user-submission',
		submission: {
			text: submission.text,
			userContext: copyUserContextItems(submission.userContext),
		},
	})
	return turnId
}

export function enqueueAgentInput(
	runtime: SessionRuntimeState,
	input: AppUIMessage,
	origin: TaskOrigin,
) {
	if (origin.signal.aborted) return undefined
	const turnId = createId('turn')
	runtime.scheduler.queued.push({
		turnId,
		kind: 'agent-input',
		inputId: input.id,
		origin,
	})
	return turnId
}

export function enqueueRegenerate(
	runtime: SessionRuntimeState,
	targetMessageId: string,
) {
	const turnId = createId('turn')
	runtime.scheduler.queued.push({
		turnId,
		kind: 'regenerate',
		targetMessageId,
	})
	return turnId
}

export function claimNextTurn(runtime: SessionRuntimeState) {
	if (runtime.scheduler.active) return undefined
	while (runtime.scheduler.queued.length > 0) {
		const turn = runtime.scheduler.queued.shift()!
		if (isCancelledAgentInput(turn)) continue
		// Claim the current input batch atomically. Regeneration changes the
		// timeline and therefore forms a boundary between input batches.
		const inputs = [turn]
		if (turn.kind !== 'regenerate') {
			while (
				runtime.scheduler.queued.length > 0 &&
				runtime.scheduler.queued[0].kind !== 'regenerate'
			) {
				const input = runtime.scheduler.queued.shift()!
				if (isCancelledAgentInput(input)) continue
				inputs.push(input)
			}
		}
		const active: ActiveMasterTurn = {
			inputs,
			phase: 'thinking',
			abortController: new AbortController(),
		}
		runtime.scheduler.active = active
		return active
	}
	return undefined
}

export function ownsActiveTurn(
	runtime: SessionRuntimeState,
	turnId: string,
	signal: AbortSignal,
) {
	const active = runtime.scheduler.active
	return (
		active?.inputs[0].turnId === turnId &&
		active.abortController.signal === signal
	)
}

export function isTurnAlive(
	runtime: SessionRuntimeState,
	sessionId: string,
	turnId: string,
	signal: AbortSignal,
	isDeleted: (sessionId: string) => boolean,
) {
	return (
		!isDeleted(sessionId) &&
		!signal.aborted &&
		ownsActiveTurn(runtime, turnId, signal)
	)
}

export function completeActiveTurn(
	runtime: SessionRuntimeState,
	turnId: string,
	signal: AbortSignal,
) {
	if (!ownsActiveTurn(runtime, turnId, signal)) return false
	runtime.scheduler.active = undefined
	return true
}

export function failActiveTurn(
	runtime: SessionRuntimeState,
	turnId: string,
	signal: AbortSignal,
) {
	return completeActiveTurn(runtime, turnId, signal)
}

export function cancelActiveTurn(
	runtime: SessionRuntimeState,
	turnId: string,
	signal: AbortSignal,
) {
	return completeActiveTurn(runtime, turnId, signal)
}

export function discardQueuedTurns(
	runtime: SessionRuntimeState,
	shouldDiscard: (turn: MasterTurn) => boolean,
) {
	runtime.scheduler.queued = runtime.scheduler.queued.filter(
		(turn) => !shouldDiscard(turn),
	)
}

export function discardCancelledAgentInputs(runtime: SessionRuntimeState) {
	discardQueuedTurns(runtime, isCancelledAgentInput)
}

export function hasQueuedTurns(runtime: SessionRuntimeState) {
	return runtime.scheduler.queued.some((turn) => !isCancelledAgentInput(turn))
}

export function getQueuedUserSubmissions(runtime: SessionRuntimeState) {
	return runtime.scheduler.queued.flatMap((turn) =>
		turn.kind === 'user-submission' ? [turn.submission] : [],
	)
}
