import { describe, expect, it } from 'vitest'
import type {
	ChatMetaFile,
	ChatSessionFilePayload,
	PersistedChatSession,
} from '~/migrations/versioned-types'
import type {
	ChatSession,
	AppUIMessage,
	ChatSubagentState,
} from '~/ai/chat/types'
import { UnsupportedChatSchemaVersionError } from '~/ai/chat/session/session-schema'
import { migrateChatSession } from '~/migrations/lsm/chat/session'
import { canvasMergeEngine } from './canvas-merge'
import {
	chatMetaMergeEngine,
	chatSessionMergeEngine,
	isChatMetaPath,
	isChatSessionPath,
} from './chat-merge'
import { communityPluginsMergeEngine } from './community-plugins-merge'
import { cleanTextMergeEngine } from './diff3-merge'
import { jsonMergeEngine } from './json-merge'
import {
	MERGE_ENGINES,
	matchMergeEngine,
	resolveWithMergeRouter,
} from './router'
import { resolveAutoMerge } from '../merge-utils'

function makeMessage(
	id: string,
	role: 'user' | 'assistant',
	text: string,
	createdAt: number,
): AppUIMessage {
	return {
		id,
		role,
		parts: [{ type: 'text', text }],
		metadata: { createdAt },
	}
}

function makeAgent(
	id = 'master',
	overrides: Partial<ChatSubagentState> = {},
): ChatSubagentState {
	return {
		id,
		type: id === 'master' ? 'master' : 'subagent',
		status: 'idle',
		createdAt: 100,
		timeline: [],
		pendingInputs: [],
		operations: {},
		toolTimings: {},
		subagents: {},
		...overrides,
	}
}

function makeSessionPayload(
	overrides: Partial<ChatSession> = {},
	title?: string,
): ChatSessionFilePayload {
	const session: ChatSession = {
		schemaVersion: 2,
		id: 'session-1',
		createdAt: 100,
		updatedAt: 100,
		subagents: {
			master: makeAgent('master'),
		},
		...overrides,
	}
	const persisted = session as unknown as PersistedChatSession
	return title === undefined
		? { session: persisted }
		: { session: persisted, title }
}

function compact(value: unknown): string {
	return `${JSON.stringify(value)}\n`
}

function pretty(value: unknown): string {
	return `${JSON.stringify(value, null, 2)}\n`
}

describe('merge router & pure path matchers', () => {
	it('matches chat session paths across separators and casing', () => {
		expect(isChatSessionPath('.agents/nutstore-sync/sessions/s1.json')).toBe(
			true,
		)
		expect(isChatSessionPath('/.agents/nutstore-sync/sessions/S-1.JSON')).toBe(
			true,
		)
		expect(
			isChatSessionPath('  .agents\\nutstore-sync\\sessions\\abc_123.json  '),
		).toBe(true)

		expect(
			isChatSessionPath('.agents/nutstore-sync/sessions/nested/s1.json'),
		).toBe(false)
		expect(isChatSessionPath('.agents/nutstore-sync/sessions/.json')).toBe(
			false,
		)
		expect(isChatSessionPath('.agents/nutstore-sync/chat-meta.json')).toBe(
			false,
		)
		expect(isChatSessionPath('settings/example.json')).toBe(false)
	})

	it('matches chat meta path across separators and casing', () => {
		expect(isChatMetaPath('.agents/nutstore-sync/chat-meta.json')).toBe(true)
		expect(isChatMetaPath('/.agents\\nutstore-sync\\CHAT-META.JSON')).toBe(true)
		expect(isChatMetaPath('.agents/nutstore-sync/sessions/meta.json')).toBe(
			false,
		)
	})

	it('routes paths by priority across the unified MERGE_ENGINES pipeline', () => {
		expect(
			matchMergeEngine(
				'.agents/nutstore-sync/sessions/abc.json',
				'.obsidian',
				MERGE_ENGINES,
			)?.id,
		).toBe(chatSessionMergeEngine.id)
		expect(
			matchMergeEngine(
				'.agents/nutstore-sync/chat-meta.json',
				'.obsidian',
				MERGE_ENGINES,
			)?.id,
		).toBe(chatMetaMergeEngine.id)
		expect(
			matchMergeEngine('.obsidian/community-plugins.json', '.obsidian')?.id,
		).toBe(communityPluginsMergeEngine.id)
		expect(matchMergeEngine('画布/草图-🎨.canvas', '.obsidian')?.id).toBe(
			canvasMergeEngine.id,
		)
		expect(matchMergeEngine('settings/example.json', '.obsidian')?.id).toBe(
			jsonMergeEngine.id,
		)
		expect(matchMergeEngine('notes/daily.md', '.obsidian')?.id).toBe(
			cleanTextMergeEngine.id,
		)
		expect(
			matchMergeEngine('.obsidian/snippets/custom.css', '.obsidian')?.id,
		).toBe(cleanTextMergeEngine.id)
		expect(matchMergeEngine(undefined, '.obsidian')).toBeUndefined()
		expect(
			matchMergeEngine('.obsidian/plugins/ext/main.js', '.obsidian'),
		).toBeUndefined()
		expect(
			matchMergeEngine('.obsidian/plugins/ext/manifest.json', '.obsidian'),
		).toBeUndefined()

		const customResult = resolveWithMergeRouter(
			{
				filePath: 'custom/special.txt',
				baseContentText: 'a',
				localContentText: 'b',
				remoteContentText: 'c',
			},
			[
				{
					id: 'custom-first',
					match: (path) => path.endsWith('.txt'),
					merge: () => ({ success: true, mergedText: 'first-matched' }),
				},
				{
					id: 'custom-second',
					match: () => true,
					merge: () => ({ success: true, mergedText: 'second-matched' }),
				},
			],
		)
		expect(customResult).toEqual({
			success: true,
			mergedText: 'first-matched',
		})

		const unmatched = resolveWithMergeRouter(
			{
				filePath: 'notes/daily.md',
				baseContentText: 'a',
				localContentText: 'b',
				remoteContentText: 'c',
			},
			[],
		)
		expect(unmatched.success).toBe(false)
	})
})

describe('chat session merge engine', () => {
	const sessionPath = '.agents/nutstore-sync/sessions/session-1.json'

	it.each(['local', 'remote'])(
		'uses the last %s message time to resolve conflicting titles',
		(side) => {
			const older = makeSessionPayload(
				{
					subagents: {
						master: makeAgent('master', {
							timeline: [makeMessage('u1', 'user', 'Earlier', 150)],
						}),
					},
				},
				'Older title',
			)
			const incomplete = compact({
				...older,
				session: { ...older.session, updatedAt: undefined },
			})
			const newer = compact(
				makeSessionPayload({ updatedAt: 200 }, 'Newer title'),
			)
			const result = resolveAutoMerge({
				filePath: sessionPath,
				hasBase: true,
				baseContentText: compact(makeSessionPayload({}, 'Original')),
				localContentText: side === 'local' ? incomplete : newer,
				remoteContentText: side === 'remote' ? incomplete : newer,
			})
			expect(result.success).toBe(true)
			expect(JSON.parse(result.mergedText!)).toMatchObject({
				title: 'Newer title',
				session: {
					updatedAt: 200,
					subagents: { master: { timeline: [{ id: 'u1' }] } },
				},
			})
		},
	)

	it('preserves the exact bytes of the only readable side, even with missing times', () => {
		const remoteContentText = pretty(
			makeSessionPayload({ createdAt: 101, updatedAt: undefined }),
		)
		expect(
			resolveAutoMerge({
				filePath: sessionPath,
				hasBase: false,
				baseContentText: '',
				localContentText: '{',
				remoteContentText,
			}),
		).toMatchObject({ success: true, mergedText: remoteContentText })
	})

	it('uses only recorded times when merging undated sessions', () => {
		const master = { ...makeAgent(), createdAt: undefined }
		const undated = makeSessionPayload({
			createdAt: undefined,
			updatedAt: undefined,
			subagents: { master },
		})
		const merge = (remote: ChatSessionFilePayload) =>
			resolveAutoMerge({
				filePath: sessionPath,
				hasBase: false,
				baseContentText: '',
				localContentText: compact(undated),
				remoteContentText: pretty(remote),
			})
		expect(merge(undated)).toMatchObject({
			success: true,
			mergedText: pretty(undated),
		})
		const dated = makeSessionPayload({ createdAt: 0, updatedAt: 200 })
		expect(merge(dated)).toMatchObject({
			success: true,
			mergedText: pretty(dated),
		})
		const partial = {
			session: { ...undated.session, updatedAt: null },
			title: 'Remote',
		}
		expect(merge(partial)).toMatchObject({
			success: true,
			mergedText: pretty(partial),
		})
		expect(merge(makeSessionPayload({ id: 'wrong' }))).toMatchObject({
			success: false,
			conflictReason: 'unsupported-schema',
		})
	})

	it('merges compact single-line JSON under Diff3 without conflict markers', () => {
		const m1 = makeMessage('u1', 'user', 'Hello', 100)
		const m2 = makeMessage('a1', 'assistant', 'Hi!', 110)
		const localMsg = makeMessage('u2', 'user', 'Local question', 200)
		const remoteMsg = makeMessage('u3', 'user', 'Remote question', 300)

		const base = makeSessionPayload(
			{
				updatedAt: 110,
				subagents: { master: makeAgent('master', { timeline: [m1, m2] }) },
			},
			'Original Title',
		)
		const local = makeSessionPayload(
			{
				updatedAt: 200,
				subagents: {
					master: makeAgent('master', { timeline: [m1, m2, localMsg] }),
				},
			},
			'Renamed Locally',
		)
		const remote = makeSessionPayload(
			{
				updatedAt: 300,
				subagents: {
					master: makeAgent('master', { timeline: [m1, m2, remoteMsg] }),
				},
			},
			'Original Title',
		)

		const result = resolveAutoMerge({
			filePath: sessionPath,
			hasBase: true,
			baseContentText: compact(base),
			localContentText: compact(local),
			remoteContentText: compact(remote),
		})

		expect(result.success).toBe(true)
		expect(result.mergedText).not.toContain('<<<<<<<')
		expect(result.mergedText!.trimEnd().includes('\n')).toBe(false)

		const parsed = JSON.parse(result.mergedText!) as ChatSessionFilePayload
		expect(parsed.title).toBe('Renamed Locally')
		expect(parsed.session.updatedAt).toBe(300)
		expect(
			(parsed.session as ChatSession).subagents.master.timeline.map(
				(m) => m.id,
			),
		).toEqual(['u1', 'a1', 'u2', 'u3'])
	})

	it('rejects a pre-current session schema at the sync boundary', () => {
		const current = makeSessionPayload()
		const released = {
			session: {
				id: 'session-1',
				createdAt: 100,
				updatedAt: 100,
				fragments: [],
				activeFragmentId: 'fragment-1',
			},
		}

		const result = resolveAutoMerge({
			filePath: sessionPath,
			hasBase: false,
			baseContentText: '',
			localContentText: compact(released),
			remoteContentText: compact(current),
		})

		expect(result).toEqual({
			success: false,
			conflictReason: 'unsupported-schema',
			error: 'Local chat session is not in the current schema',
		})
	})

	it('preserves concurrent timeline appends as intact turns', () => {
		const m1 = makeMessage('u1', 'user', 'Base', 100)
		const localTurn = [
			makeMessage('u2', 'user', 'Local prompt', 200),
			makeMessage('a2', 'assistant', 'Local reply', 250),
		]
		const remoteTurn = [
			makeMessage('u3', 'user', 'Remote prompt', 210),
			makeMessage('a3', 'assistant', 'Remote reply', 220),
		]

		const base = makeSessionPayload({
			updatedAt: 100,
			subagents: { master: makeAgent('master', { timeline: [m1] }) },
		})
		const local = makeSessionPayload({
			updatedAt: 250,
			subagents: {
				master: makeAgent('master', { timeline: [m1, ...localTurn] }),
			},
		})
		const remote = makeSessionPayload({
			updatedAt: 220,
			subagents: {
				master: makeAgent('master', { timeline: [m1, ...remoteTurn] }),
			},
		})

		const result = resolveAutoMerge({
			filePath: sessionPath,
			hasBase: true,
			baseContentText: compact(base),
			localContentText: compact(local),
			remoteContentText: compact(remote),
		})

		expect(result.success).toBe(true)
		const parsed = JSON.parse(result.mergedText!) as ChatSessionFilePayload
		// Turn groups stay intact (u2->a2 not interleaved with u3->a3).
		expect(
			(parsed.session as ChatSession).subagents.master.timeline.map(
				(m) => m.id,
			),
		).toEqual(['u1', 'u2', 'a2', 'u3', 'a3'])
	})

	it('respects deletions/recalls and prunes deleted message operations', () => {
		const m1 = makeMessage('u1', 'user', 'Keep', 100)
		const m2 = makeMessage('a1', 'assistant', 'Delete me', 110)
		const m3 = makeMessage('u2', 'user', 'New remote', 200)

		const opKeep = {
			vaultPath: 'a.md',
			operation: 'create' as const,
			before: { kind: 'file' as const },
		}
		const opDelete = {
			vaultPath: 'b.md',
			operation: 'create' as const,
			before: { kind: 'file' as const },
		}
		const opNew = {
			vaultPath: 'c.md',
			operation: 'create' as const,
			before: { kind: 'file' as const },
		}

		const base = makeSessionPayload({
			updatedAt: 110,
			subagents: {
				master: makeAgent('master', {
					timeline: [m1, m2],
					operations: { u1: [opKeep], a1: [opDelete] },
					toolTimings: { t1: { startedAt: 100, finishedAt: 105 } },
					readVaultPaths: ['a.md', 'b.md'],
				}),
			},
		})
		const local = makeSessionPayload({
			updatedAt: 150,
			subagents: {
				master: makeAgent('master', {
					timeline: [m1],
					operations: { u1: [opKeep] },
					toolTimings: { t1: { startedAt: 100, finishedAt: 105 } },
					readVaultPaths: ['a.md'],
				}),
			},
		})
		const remote = makeSessionPayload({
			updatedAt: 200,
			subagents: {
				master: makeAgent('master', {
					timeline: [m1, m2, m3],
					operations: { u1: [opKeep], a1: [opDelete], u2: [opNew] },
					toolTimings: {
						t1: { startedAt: 100, finishedAt: 105 },
						t2: { startedAt: 190, finishedAt: 195 },
					},
					readVaultPaths: ['a.md', 'b.md', 'c.md'],
				}),
			},
		})

		const result = resolveAutoMerge({
			filePath: sessionPath,
			hasBase: true,
			baseContentText: compact(base),
			localContentText: compact(local),
			remoteContentText: compact(remote),
		})

		expect(result.success).toBe(true)
		const master = (
			JSON.parse(result.mergedText!) as ChatSessionFilePayload & {
				session: ChatSession
			}
		).session.subagents.master
		expect(master.timeline.map((m) => m.id)).toEqual(['u1', 'u2'])
		expect(Object.keys(master.operations)).toEqual(['u1', 'u2'])
		expect(Object.keys(master.toolTimings)).toEqual(['t1', 't2'])
		expect(master.readVaultPaths).toEqual(['a.md', 'c.md'])
	})

	it('merges without base by anchoring on shared messages', () => {
		const m1 = makeMessage('u1', 'user', 'Shared', 100)
		const localMsg = makeMessage('u2', 'user', 'Local', 300)
		const remoteMsg = makeMessage('u3', 'user', 'Remote', 200)

		const local = makeSessionPayload({
			updatedAt: 300,
			subagents: {
				master: makeAgent('master', { timeline: [m1, localMsg] }),
			},
		})
		const remote = makeSessionPayload({
			updatedAt: 200,
			subagents: {
				master: makeAgent('master', { timeline: [m1, remoteMsg] }),
			},
		})

		const result = resolveAutoMerge({
			filePath: sessionPath,
			hasBase: false,
			baseContentText: '',
			localContentText: compact(local),
			remoteContentText: compact(remote),
		})

		expect(result.success).toBe(true)
		const master = (
			JSON.parse(result.mergedText!) as ChatSessionFilePayload & {
				session: ChatSession
			}
		).session.subagents.master
		expect(master.timeline.map((m) => m.id)).toEqual(['u1', 'u3', 'u2'])
	})

	it.each([
		{ hasBase: false, consumedLocally: true },
		{ hasBase: false, consumedLocally: false },
		{ hasBase: true, consumedLocally: true },
		{ hasBase: true, consumedLocally: false },
	])(
		'keeps consumed messages out of pending inputs (base: $hasBase, local: $consumedLocally)',
		({ hasBase, consumedLocally }) => {
			const input = makeMessage('通知-🌱', 'user', '任务已完成 🌱', 100)
			const updatedInput = makeMessage(
				'通知-🌱',
				'user',
				'任务完成通知 🌱',
				100,
			)
			const firstPending = makeMessage('待处理-一', 'user', '继续整理 📚', 200)
			const secondPending = makeMessage('待处理-二', 'user', '检查结果 ✅', 300)
			const operation = {
				vaultPath: '笔记🌱.md',
				operation: 'create' as const,
				before: { kind: 'file' as const },
			}
			const base = makeSessionPayload({
				subagents: {
					master: makeAgent('master', { pendingInputs: [input] }),
				},
			})
			const consumed = makeSessionPayload({
				updatedAt: 200,
				subagents: {
					master: makeAgent('master', {
						timeline: [input],
						pendingInputs: [firstPending],
						operations: { [input.id]: [operation] },
					}),
				},
			})
			const stale = makeSessionPayload({
				updatedAt: 300,
				subagents: {
					master: makeAgent('master', {
						pendingInputs: [hasBase ? updatedInput : input, secondPending],
					}),
				},
			})
			const result = chatSessionMergeEngine.merge({
				hasBase,
				baseContentText: hasBase ? compact(base) : '',
				localContentText: compact(consumedLocally ? consumed : stale),
				remoteContentText: compact(consumedLocally ? stale : consumed),
			})

			expect(result.success).toBe(true)
			const master = (
				JSON.parse(result.mergedText!) as { session: ChatSession }
			).session.subagents.master
			const expectedPending = hasBase
				? [firstPending, secondPending]
				: [secondPending, firstPending]
			expect(master.timeline).toEqual([input])
			expect(master.pendingInputs).toEqual(expectedPending)
			expect(master.operations[input.id]).toEqual([operation])

			// Re-merging an out-of-date device must not requeue the notification.
			const repeated = chatSessionMergeEngine.merge({
				hasBase: false,
				baseContentText: '',
				localContentText: result.mergedText!,
				remoteContentText: compact(stale),
			})
			expect(repeated.success).toBe(true)
			const repeatedMaster = (
				JSON.parse(repeated.mergedText!) as { session: ChatSession }
			).session.subagents.master
			expect(repeatedMaster.timeline).toEqual([input])
			expect(repeatedMaster.pendingInputs).toEqual(expectedPending)
		},
	)

	it('reconciles pending inputs within each subagent, not across agents', () => {
		const sharedId = makeMessage('消息-🌏', 'user', '整理内容 🌏', 100)
		const childInput = makeMessage('通知-✅', 'user', '子任务完成 ✅', 200)
		const local = makeSessionPayload({
			subagents: {
				master: makeAgent('master', {
					timeline: [sharedId],
					subagents: {
						child: makeAgent('child', { timeline: [childInput] }),
					},
				}),
			},
		})
		const remote = makeSessionPayload({
			subagents: {
				master: makeAgent('master', {
					subagents: {
						child: makeAgent('child', {
							pendingInputs: [sharedId, childInput],
						}),
					},
				}),
			},
		})

		const result = chatSessionMergeEngine.merge({
			hasBase: false,
			baseContentText: '',
			localContentText: compact(local),
			remoteContentText: compact(remote),
		})
		expect(result.success).toBe(true)
		const master = (JSON.parse(result.mergedText!) as { session: ChatSession })
			.session.subagents.master
		expect(master.timeline).toEqual([sharedId])
		expect(master.subagents.child.timeline).toEqual([childInput])
		expect(master.subagents.child.pendingInputs).toEqual([sharedId])
	})

	it('merges subagent trees recursively and handles __proto__ keys safely', () => {
		const baseSub = makeAgent('sub-1', {
			status: 'running',
			timeline: [makeMessage('s1', 'user', 'Task', 100)],
		})
		const localSub = makeAgent('sub-1', {
			status: 'completed',
			finishedAt: 200,
			timeline: [
				makeMessage('s1', 'user', 'Task', 100),
				makeMessage('s2', 'assistant', 'Done', 200),
			],
			operations: Object.fromEntries([['__proto__', []]]),
		})
		const remoteSub = makeAgent('sub-1', {
			status: 'running',
			timeline: [makeMessage('s1', 'user', 'Task', 100)],
		})
		const remoteOnlySub = makeAgent('sub-2', {
			status: 'completed',
			finishedAt: 250,
			timeline: [makeMessage('s3', 'user', 'Second task', 220)],
		})

		const base = makeSessionPayload({
			updatedAt: 100,
			subagents: {
				master: makeAgent('master', { subagents: { 'sub-1': baseSub } }),
			},
		})
		const local = makeSessionPayload({
			updatedAt: 200,
			subagents: {
				master: makeAgent('master', { subagents: { 'sub-1': localSub } }),
			},
		})
		const remote = makeSessionPayload({
			updatedAt: 250,
			subagents: {
				master: makeAgent('master', {
					subagents: { 'sub-1': remoteSub, 'sub-2': remoteOnlySub },
				}),
			},
		})

		const result = resolveAutoMerge({
			filePath: sessionPath,
			hasBase: true,
			baseContentText: compact(base),
			localContentText: compact(local),
			remoteContentText: compact(remote),
		})

		expect(result.success).toBe(true)
		const parsed = JSON.parse(result.mergedText!) as ChatSessionFilePayload & {
			session: ChatSession
		}
		const master = parsed.session.subagents.master
		expect(Object.keys(master.subagents)).toEqual(['sub-1', 'sub-2'])
		expect(master.subagents['sub-1'].status).toBe('completed')
		expect(master.subagents['sub-1'].timeline.map((m) => m.id)).toEqual([
			's1',
			's2',
		])
		expect(
			Object.hasOwn(master.subagents['sub-1'].operations, '__proto__'),
		).toBe(true)
	})

	it('recovers when one side is corrupted and fails cleanly when both are corrupted', () => {
		const valid = compact(makeSessionPayload({ updatedAt: 200 }, 'Valid'))

		const localValid = resolveAutoMerge({
			filePath: sessionPath,
			hasBase: false,
			baseContentText: '',
			localContentText: valid,
			remoteContentText: '<<<<<<< corrupt',
		})
		expect(localValid).toEqual({ success: true, mergedText: valid })

		const remoteValid = resolveAutoMerge({
			filePath: sessionPath,
			hasBase: false,
			baseContentText: '',
			localContentText: '{bad json',
			remoteContentText: valid,
		})
		expect(remoteValid).toEqual({ success: true, mergedText: valid })

		const bothInvalid = resolveAutoMerge({
			filePath: sessionPath,
			hasBase: false,
			baseContentText: '',
			localContentText: '{bad local',
			remoteContentText: '{bad remote',
		})
		expect(bothInvalid.success).toBe(false)
	})
})

describe('chat meta merge engine', () => {
	const metaPath = '.agents/nutstore-sync/chat-meta.json'

	it('merges concurrent new sessions and preserves pretty formatting under Diff3', () => {
		const base: ChatMetaFile = {
			activeSessionId: 's1',
			orderedSessionIds: ['s1'],
			sessions: {
				s1: { title: 'First', createdAt: 100, updatedAt: 100 },
			},
		}
		const local: ChatMetaFile = {
			activeSessionId: 's2',
			orderedSessionIds: ['s2', 's1'],
			sessions: {
				s1: { title: 'First', createdAt: 100, updatedAt: 100 },
				s2: { title: 'Local Chat', createdAt: 200, updatedAt: 200 },
			},
		}
		const remote: ChatMetaFile = {
			activeSessionId: 's3',
			orderedSessionIds: ['s3', 's1'],
			sessions: {
				s1: { title: 'First Updated', createdAt: 100, updatedAt: 150 },
				s3: { title: 'Remote Chat', createdAt: 300, updatedAt: 300 },
			},
		}

		const result = resolveAutoMerge({
			filePath: metaPath,
			hasBase: true,
			baseContentText: pretty(base),
			localContentText: pretty(local),
			remoteContentText: pretty(remote),
		})

		expect(result.success).toBe(true)
		expect(result.mergedText).not.toContain('<<<<<<<')
		expect(result.mergedText).toContain('\n  "orderedSessionIds"')

		const parsed = JSON.parse(result.mergedText!) as ChatMetaFile
		expect(parsed.orderedSessionIds).toEqual(['s3', 's2', 's1'])
		expect(parsed.sessions.s1.title).toBe('First Updated')
		expect(parsed.sessions.s2.title).toBe('Local Chat')
		expect(parsed.sessions.s3.title).toBe('Remote Chat')
		expect(parsed.activeSessionId).toBe('s3')
	})

	it('removes deleted session from orderedSessionIds and updates activeSessionId fallback', () => {
		const base: ChatMetaFile = {
			activeSessionId: 's1',
			orderedSessionIds: ['s1', 's2'],
			sessions: {
				s1: { title: 'One', createdAt: 100, updatedAt: 100 },
				s2: { title: 'Two', createdAt: 150, updatedAt: 150 },
			},
		}
		const local: ChatMetaFile = {
			activeSessionId: 's2',
			orderedSessionIds: ['s2'],
			sessions: {
				s2: { title: 'Two', createdAt: 150, updatedAt: 150 },
			},
		}
		const remote: ChatMetaFile = {
			activeSessionId: 's1',
			orderedSessionIds: ['s1', 's2', 's3'],
			sessions: {
				s1: { title: 'One', createdAt: 100, updatedAt: 100 },
				s2: { title: 'Two', createdAt: 150, updatedAt: 150 },
				s3: { title: 'Three', createdAt: 300, updatedAt: 300 },
			},
		}

		const result = resolveAutoMerge({
			filePath: metaPath,
			hasBase: true,
			baseContentText: pretty(base),
			localContentText: pretty(local),
			remoteContentText: pretty(remote),
		})

		expect(result.success).toBe(true)
		const parsed = JSON.parse(result.mergedText!) as ChatMetaFile
		expect(parsed.orderedSessionIds).toEqual(['s2', 's3'])
		expect(parsed.sessions.s1).toBeUndefined()
		expect(parsed.activeSessionId).toBe('s2')
	})

	it('refuses to overwrite future chat session or meta schema versions on merge or migration', () => {
		const futureSessionPath = '.agents/nutstore-sync/sessions/s-future.json'
		const validV2 = pretty(makeSessionPayload())
		const futureSessionWrapped = pretty({
			title: '未来会话 🚀',
			session: { schemaVersion: 3, id: 's-future', data: '中性内容' },
		})
		const futureSessionEnvelope = pretty({
			schemaVersion: 3,
			title: '新封装格式 🌟',
			nodes: [],
		})

		for (const futureText of [futureSessionWrapped, futureSessionEnvelope]) {
			const remoteFuture = resolveAutoMerge({
				filePath: futureSessionPath,
				hasBase: false,
				baseContentText: '',
				localContentText: validV2,
				remoteContentText: futureText,
			})
			expect(remoteFuture.success).toBe(false)

			const localFuture = resolveAutoMerge({
				filePath: futureSessionPath,
				hasBase: false,
				baseContentText: '',
				localContentText: futureText,
				remoteContentText: validV2,
			})
			expect(localFuture.success).toBe(false)
		}

		const validMeta = pretty({
			activeSessionId: 's1',
			orderedSessionIds: ['s1'],
			sessions: { s1: { title: '当前索引 🌱', createdAt: 1, updatedAt: 2 } },
		})
		const futureMeta = pretty({
			schemaVersion: 2,
			orderedSessionIds: ['s1'],
			sessions: {},
		})
		expect(
			resolveAutoMerge({
				filePath: metaPath,
				hasBase: false,
				baseContentText: '',
				localContentText: validMeta,
				remoteContentText: futureMeta,
			}).success,
		).toBe(false)

		expect(() =>
			migrateChatSession({
				schemaVersion: 3,
				id: 'future-session-🚀',
				updatedAt: 100,
			}),
		).toThrow(UnsupportedChatSchemaVersionError)
	})
})
