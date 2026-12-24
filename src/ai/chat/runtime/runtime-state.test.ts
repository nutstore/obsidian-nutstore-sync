import { describe, expect, it } from 'vitest'
import { ChatState } from '~/ai/chat/runtime/chat-state'
import {
	claimNextTurn,
	enqueueUserSubmission,
} from '~/ai/chat/runtime/master-turn-scheduler'
import {
	getSessionRunState,
	isSessionExecutionPending,
	RuntimeStates,
} from '~/ai/chat/runtime/runtime-state'

describe('RuntimeStates', () => {
	it('uses execution ownership rather than UI state to gate work', () => {
		const state = new ChatState()
		const runtime = new RuntimeStates(state).get('neutral-session-🌿')
		expect(isSessionExecutionPending(runtime)).toBe(false)

		runtime.worker = { kind: 'turn', work: Promise.resolve() }
		expect(isSessionExecutionPending(runtime)).toBe(true)
		expect(getSessionRunState(runtime)).toBe('idle')
		runtime.worker = undefined

		enqueueUserSubmission(runtime, {
			text: '中性内容 🌿',
			userContext: [],
		})
		expect(isSessionExecutionPending(runtime)).toBe(true)
		expect(getSessionRunState(runtime)).toBe('idle')
		claimNextTurn(runtime)
		expect(isSessionExecutionPending(runtime)).toBe(true)
		expect(getSessionRunState(runtime)).toBe('thinking')
	})

	it('aborts manual compression and clears its UI phase on rehydration', () => {
		const states = new RuntimeStates(new ChatState())
		const id = '会话 🌿'
		const runtime = states.get(id)
		const controller = new AbortController()
		runtime.worker = {
			kind: 'compression',
			work: Promise.resolve(),
			controller,
		}
		expect(isSessionExecutionPending(runtime)).toBe(true)
		expect(getSessionRunState(runtime)).toBe('compressing')

		states.resetExecution(id)
		expect(controller.signal.aborted).toBe(true)
		expect(isSessionExecutionPending(states.get(id))).toBe(false)
		expect(getSessionRunState(states.get(id))).toBe('idle')
	})

	it('replaces execution while preserving the draft when a session is rehydrated', () => {
		const state = new ChatState()
		const runtimeStates = new RuntimeStates(state)
		const runtime = runtimeStates.get('neutral-session')
		enqueueUserSubmission(runtime, {
			text: 'Hello 你好 🌿',
			userContext: [],
		})
		const active = claimNextTurn(runtime)!
		runtime.draft = {
			text: '中性草稿 Hello 🌿',
			userContext: [
				{
					type: 'vault-path',
					hash: 'neutral-context',
					kind: 'file',
					path: '中性 🌿.md',
				},
			],
		}

		runtimeStates.resetExecution('neutral-session')
		const replacement = runtimeStates.get('neutral-session')

		expect(active.abortController.signal.aborted).toBe(true)
		expect(state.runtimeBySessionId.get('neutral-session')).toBe(replacement)
		expect(replacement).not.toBe(runtime)
		expect(replacement.scheduler.active).toBeUndefined()
		expect(replacement.draft).toEqual({
			text: '中性草稿 Hello 🌿',
			userContext: [
				{
					type: 'vault-path',
					hash: 'neutral-context',
					kind: 'file',
					path: '中性 🌿.md',
				},
			],
		})
	})
})
