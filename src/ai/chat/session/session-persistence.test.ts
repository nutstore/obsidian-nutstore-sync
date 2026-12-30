import type { UserModelMessage } from 'ai'
import { describe, expect, it, vi } from 'vitest'
import type { ChatSubagentState, ChatSession } from '~/ai/chat/types'
import type { PersistedChatSession } from '~/migrations/versioned-types'
import { createEmptyMasterAgent } from '~/ai/chat/messages/ui-message'
import { getSessionActivityTime } from '~/ai/chat/session/session-schema'
import { isPersistedChatSession } from '~/migrations/versioned-types/chat-session'
import { normalizeRehydratedExecution } from '~/ai/chat/session/rehydration-execution'
import {
	migrateChatSession,
	normalizeFragmentSession,
	type FragmentSession,
} from '~/migrations/lsm/chat/session'
import {
	decodeChatSessionFromStorage,
	encodeChatSessionForStorage,
} from '~/ai/chat/session/session-persistence'
import { decodeStoredChatSession } from '~/migrations/lsm/chat/session-storage'
import { BASH_TMP_MOUNT_POINT } from '~/ai/tools/bash/mount-points'

describe('chat session persistence', () => {
	it('round-trips prototype-named keys in nested tool JSON without changing prototypes', async () => {
		const input = JSON.parse(
			'{"__proto__":{"text":"中性 Neutral 🌿"},"nested":{"__proto__":"记录 Record 🌿","constructor":"字段 Field 🌿","prototype":"值 Value 🌿"}}',
		)
		const session: ChatSession = {
			schemaVersion: 2,
			id: 'neutral-中性-🌿',
			createdAt: 1,
			updatedAt: 1,
			subagents: { master: createEmptyMasterAgent(1) },
		}
		session.subagents.master.timeline.push({
			id: 'tool-工具-🌿',
			role: 'assistant',
			parts: [
				{
					type: 'dynamic-tool',
					toolName: 'neutral',
					toolCallId: 'neutral-call',
					state: 'input-available',
					input,
				},
			],
		})
		const encoded = await encodeChatSessionForStorage(session)
		expect(JSON.stringify(encoded)).toBe(JSON.stringify(session))
		const decoded = decodeChatSessionFromStorage(
			JSON.parse(JSON.stringify(encoded)),
		) as ChatSession
		const part = decoded.subagents.master.timeline[0].parts[0]
		if (part.type !== 'dynamic-tool') throw new Error('Expected tool part')
		expect(part.input).toEqual(input)
		expect(Object.getPrototypeOf(part.input)).toBe(Object.prototype)
		expect(Object.keys(part.input as object)).toContain('__proto__')
	})

	it('persists only a workspace reference while App data stays independent', async () => {
		const session: ChatSession = {
			schemaVersion: 2,
			id: 'neutral-chat',
			appId: 'neutral-app',
			createdAt: 1,
			updatedAt: 1,
			subagents: { master: createEmptyMasterAgent(1) },
		}
		session.subagents.master.timeline.push({
			id: 'neutral-request',
			role: 'user',
			parts: [{ type: 'text', text: '调整布局 Update layout 中文 🌿' }],
		})
		const decoded = decodeChatSessionFromStorage(
			await encodeChatSessionForStorage(session),
		) as ChatSession
		expect(decoded.appId).toBe('neutral-app')
		expect(decoded.subagents.master.timeline[0].parts).toEqual(
			session.subagents.master.timeline[0].parts,
		)
		expect(Object.keys(decoded).sort()).toEqual(Object.keys(session).sort())
	})
	it('round-trips a subagent model snapshot and accepts v162 agents without one', async () => {
		const master = createEmptyMasterAgent(1)
		master.subagents['neutral-agent'] = {
			...createEmptyMasterAgent(2),
			id: 'neutral-agent',
			type: 'explorer',
			status: 'queued',
			model: { providerId: '中性-provider', modelId: 'model-🌿' },
		}
		const session: ChatSession = {
			schemaVersion: 2,
			id: 'neutral-session',
			createdAt: 1,
			updatedAt: 1,
			subagents: { master },
		}

		const decoded = decodeChatSessionFromStorage(
			await encodeChatSessionForStorage(session),
		) as ChatSession
		expect(decoded.subagents.master.subagents['neutral-agent'].model).toEqual({
			providerId: '中性-provider',
			modelId: 'model-🌿',
		})

		delete (
			decoded.subagents.master.subagents['neutral-agent'] as {
				model?: unknown
			}
		).model
		expect(
			migrateChatSession(decoded).session.subagents.master.subagents[
				'neutral-agent'
			].model,
		).toBeUndefined()
	})

	it('cleans incomplete execution state from every agent on rehydrate', () => {
		const master = createEmptyMasterAgent(1)
		master.timeline.push({
			id: 'incomplete-tool',
			role: 'assistant',
			metadata: { createdAt: 1 },
			parts: [
				{
					type: 'dynamic-tool',
					toolName: 'neutral-tool',
					toolCallId: 'neutral-call',
					state: 'input-available',
					input: { text: '中性 🌿' },
				},
			],
		})
		const idle = {
			...createEmptyMasterAgent(2),
			id: 'idle-child',
			type: 'subagent',
			status: 'idle' as const,
			pendingInputs: [
				{
					id: 'idle-input',
					role: 'user' as const,
					metadata: { createdAt: 1 },
					parts: [{ type: 'text' as const, text: '中性 input 🌿' }],
				},
			],
		}
		const queued = {
			...createEmptyMasterAgent(3),
			id: 'queued-child',
			type: 'subagent',
			status: 'queued' as const,
			pendingInputs: idle.pendingInputs.slice(),
		}
		const running = {
			...createEmptyMasterAgent(4),
			id: 'running-child',
			type: 'subagent',
			status: 'running' as const,
			pendingInputs: idle.pendingInputs.slice(),
		}
		const completed = {
			...createEmptyMasterAgent(5),
			id: 'completed-child',
			type: 'subagent',
			status: 'completed' as const,
			pendingInputs: idle.pendingInputs.slice(),
			timeline: [
				{
					id: 'completed-incomplete-tool',
					role: 'assistant' as const,
					metadata: { createdAt: 1 },
					parts: [
						{
							type: 'dynamic-tool' as const,
							toolName: 'neutral-child-tool',
							toolCallId: 'neutral-child-call',
							state: 'input-available' as const,
							input: { text: '中性子任务 🌿' },
						},
					],
				},
			],
		}
		master.subagents[idle.id] = idle
		master.subagents[queued.id] = queued
		master.subagents[running.id] = running
		master.subagents[completed.id] = completed
		const session: ChatSession = {
			schemaVersion: 2,
			id: 'rehydrated-session',
			createdAt: 1,
			updatedAt: 2,
			subagents: { master },
		}
		const changed = normalizeRehydratedExecution(session)
		const children = Object.values(session.subagents.master.subagents)

		expect(changed).toBe(true)
		expect(children.map((agent) => agent.status)).toEqual([
			'cancelled',
			'cancelled',
			'cancelled',
			'completed',
		])
		expect(children.map((agent) => agent.pendingInputs)).toEqual(
			Array.from({ length: 4 }, () => idle.pendingInputs),
		)
		expect(master.timeline).toEqual([])
		expect(completed.timeline).toEqual([])
	})

	it('captures an isolated V2 UIMessage snapshot', async () => {
		const master = createEmptyMasterAgent(1)
		const toolInput = { nested: { value: 'before' } }
		master.timeline.push({
			id: 'message',
			role: 'assistant',
			metadata: { createdAt: 1 },
			parts: [
				{
					type: 'dynamic-tool',
					toolName: 'demo',
					toolCallId: 'call',
					state: 'input-available',
					input: toolInput,
				},
			],
		})
		master.toolTimings.call = { startedAt: 10, finishedAt: 35 }
		const session: ChatSession = {
			schemaVersion: 2,
			id: 'session',
			createdAt: 1,
			updatedAt: 1,
			subagents: { master },
		}
		const encodedPromise = encodeChatSessionForStorage(session)
		toolInput.nested.value = 'after'
		const decoded = decodeChatSessionFromStorage(
			await encodedPromise,
		) as ChatSession
		const part = decoded.subagents.master.timeline[0].parts[0]
		expect(part).toMatchObject({
			type: 'dynamic-tool',
			input: { nested: { value: 'before' } },
		})
		expect(decoded.subagents.master.toolTimings.call).toEqual({
			startedAt: 10,
			finishedAt: 35,
		})
	})

	it('round-trips blobs nested in UI data parts', async () => {
		const master = createEmptyMasterAgent(1)
		master.timeline.push({
			id: 'message',
			role: 'user',
			parts: [
				{
					type: 'data-user-context',
					data: {
						items: [
							{
								type: 'image',
								hash: 'image',
								blob: new Blob(['image'], { type: 'image/png' }),
								mimeType: 'image/png',
								size: 5,
							},
						],
					},
				},
			],
		})
		const session: ChatSession = {
			schemaVersion: 2,
			id: 'session',
			createdAt: 1,
			updatedAt: 1,
			subagents: { master },
		}
		const decoded = decodeChatSessionFromStorage(
			await encodeChatSessionForStorage(session),
		) as ChatSession
		const data = decoded.subagents.master.timeline[0].parts[0]
		if (data.type !== 'data-user-context')
			throw new Error('Expected user context')
		const restored = (data.data as { items: Array<{ blob: Blob }> }).items[0]
			.blob
		expect(restored).toBeInstanceOf(Blob)
		expect(await restored.text()).toBe('image')
	})

	it('round-trips ArrayBuffer and Uint8Array binary values', async () => {
		const bytes = new TextEncoder().encode('中性 text 🙂')
		const arrayBuffer = bytes.slice().buffer
		const master = createEmptyMasterAgent(1)
		master.timeline.push({
			id: 'binary',
			role: 'assistant',
			parts: [
				{
					type: 'dynamic-tool',
					toolName: 'binary-test',
					toolCallId: 'binary-call',
					state: 'input-available',
					input: { arrayBuffer, uint8Array: bytes },
				},
			],
		})
		const session: ChatSession = {
			schemaVersion: 2,
			id: 'binary-session',
			createdAt: 1,
			updatedAt: 1,
			subagents: { master },
		}

		const decoded = decodeChatSessionFromStorage(
			await encodeChatSessionForStorage(session),
		) as ChatSession
		const part = decoded.subagents.master.timeline[0]?.parts[0]
		if (part?.type !== 'dynamic-tool') {
			throw new Error('Expected a dynamic tool part')
		}
		const input = part.input as {
			arrayBuffer: ArrayBuffer
			uint8Array: Uint8Array
		}
		expect(input.arrayBuffer).toBeInstanceOf(ArrayBuffer)
		expect(input.uint8Array).toBeInstanceOf(Uint8Array)
		expect(Array.from(new Uint8Array(input.arrayBuffer))).toEqual(
			Array.from(bytes),
		)
		expect(Array.from(input.uint8Array)).toEqual(Array.from(bytes))
	})

	it('round-trips binary payloads across base64 chunk boundaries', async () => {
		const bytes = new Uint8Array(100_000)
		for (let index = 0; index < bytes.length; index += 1) {
			bytes[index] = (index * 37 + 11) % 256
		}
		const master = createEmptyMasterAgent(1)
		master.timeline.push({
			id: 'binary-chunks-中性-🌿',
			role: 'assistant',
			metadata: { createdAt: 1 },
			parts: [
				{
					type: 'dynamic-tool',
					toolName: 'binary-test',
					toolCallId: 'binary-chunks-call',
					state: 'input-available',
					input: {
						blob: new Blob([bytes], { type: 'application/octet-stream' }),
						arrayBuffer: bytes.slice().buffer,
						uint8Array: bytes,
					},
				},
			],
		})
		const session: ChatSession = {
			schemaVersion: 2,
			id: 'binary-chunks-session',
			createdAt: 1,
			updatedAt: 1,
			subagents: { master },
		}

		const decoded = decodeChatSessionFromStorage(
			await encodeChatSessionForStorage(session),
		) as ChatSession
		const part = decoded.subagents.master.timeline[0]?.parts[0]
		if (part?.type !== 'dynamic-tool') {
			throw new Error('Expected a dynamic tool part')
		}
		const input = part.input as {
			blob: Blob
			arrayBuffer: ArrayBuffer
			uint8Array: Uint8Array
		}
		expect(new Uint8Array(await input.blob.arrayBuffer())).toEqual(bytes)
		expect(new Uint8Array(input.arrayBuffer)).toEqual(bytes)
		expect(input.uint8Array).toEqual(bytes)
	})

	it('rejects unsupported binary views', async () => {
		const bytes = new TextEncoder().encode('中性 text 🙂')
		const master = createEmptyMasterAgent(1)
		master.timeline.push({
			id: 'unsupported-binary',
			role: 'assistant',
			parts: [
				{
					type: 'dynamic-tool',
					toolName: 'binary-test',
					toolCallId: 'unsupported-binary-call',
					state: 'input-available',
					input: { dataView: new DataView(bytes.buffer) },
				},
			],
		})
		const session: ChatSession = {
			schemaVersion: 2,
			id: 'unsupported-binary-session',
			createdAt: 1,
			updatedAt: 1,
			subagents: { master },
		}

		await expect(encodeChatSessionForStorage(session)).rejects.toThrow(
			'Only ArrayBuffer and Uint8Array are supported',
		)
	})

	it('decodes typed-array kinds written by older V2 sessions', () => {
		const bareUint16Array = new Uint16Array([0x41, 0x7dfe])
		const stored = {
			schemaVersion: 2,
			id: 'v162-binary-session',
			createdAt: 1,
			updatedAt: 1,
			binary: {
				bareUint16Array,
				dataView: {
					__nutstore_chat_binary_v2: true,
					kind: 'dataview',
					data: 'QQD-fQ',
				},
				uint16Array: {
					__nutstore_chat_binary_v2: true,
					kind: 'Uint16Array',
					data: 'QQD-fQ',
				},
				buffer: {
					__nutstore_chat_binary_v2: true,
					kind: 'Buffer',
					data: 'QQD-fQ',
				},
			},
		}

		const decoded = decodeStoredChatSession(stored) as {
			binary: {
				bareUint16Array: Uint16Array
				dataView: DataView
				uint16Array: Uint16Array
				buffer: Uint8Array
			}
		}

		expect(decoded.binary.dataView).toBeInstanceOf(DataView)
		expect(decoded.binary.bareUint16Array).toBe(bareUint16Array)
		expect(Array.from(new Uint8Array(decoded.binary.dataView.buffer))).toEqual([
			65, 0, 254, 125,
		])
		expect(decoded.binary.uint16Array).toBeInstanceOf(Uint16Array)
		expect(
			Array.from(new Uint8Array(decoded.binary.uint16Array.buffer)),
		).toEqual([65, 0, 254, 125])
		expect(decoded.binary.buffer).toBeInstanceOf(Uint8Array)
		expect(Array.from(decoded.binary.buffer)).toEqual([65, 0, 254, 125])
	})

	it('restores a v162 V1 ArrayBuffer-backed blob record on decode', async () => {
		const artifact = {
			schemaVersion: 2,
			id: 'v162',
			createdAt: 1,
			updatedAt: 1,
			modelFile: {
				type: 'file',
				mimeType: 'text/plain',
				data: new Uint8Array([104, 105]).buffer,
			},
			blob: {
				__nutstore_chat_blob_v1: true,
				type: 'image/png',
				data: new Uint8Array([1, 2, 3]).buffer,
			},
		}
		const decoded = decodeStoredChatSession(artifact) as {
			blob: Blob
			modelFile: { data: ArrayBuffer }
		}
		expect(decoded.blob).toBeInstanceOf(Blob)
		expect(new Uint8Array(await decoded.blob.arrayBuffer())).toEqual(
			new Uint8Array([1, 2, 3]),
		)
		expect(decoded.modelFile.data).toBeInstanceOf(ArrayBuffer)
		expect(new Uint8Array(decoded.modelFile.data)).toEqual(
			new Uint8Array([104, 105]),
		)
	})

	it('derives history order from known times without migrating or mutating the session', () => {
		const master = createEmptyMasterAgent(10)
		const stored = {
			schemaVersion: 2,
			id: 'no-messages',
			subagents: { master },
		}
		const current = migrateChatSession(stored)
		expect(current.changed).toBe(false)
		expect(current.session).toEqual(stored)
		expect(getSessionActivityTime(current.session)).toBe(10)
		const session = { ...current.session, createdAt: 20 }
		expect(getSessionActivityTime(session)).toBe(20)
		master.timeline.push(
			{ id: 'dated', role: 'user', parts: [], metadata: { createdAt: 30 } },
			{ id: 'undated', role: 'assistant', parts: [] },
		)
		expect(getSessionActivityTime(session)).toBe(30)
		expect(getSessionActivityTime({ ...session, updatedAt: 0 })).toBe(0)
		expect(session).not.toHaveProperty('updatedAt')
	})

	it('accepts undated history but still validates child tasks and message metadata', () => {
		const master = { ...createEmptyMasterAgent(1), createdAt: null }
		const session = {
			schemaVersion: 2 as const,
			id: 'undated',
			updatedAt: null,
			subagents: { master },
		}
		expect(isPersistedChatSession(session)).toBe(true)
		expect(getSessionActivityTime(session)).toBeNull()
		expect(isPersistedChatSession({ ...session, createdAt: 'now' })).toBe(false)
		expect(
			isPersistedChatSession({
				...session,
				subagents: {
					master: {
						...master,
						subagents: {
							child: { ...master, id: 'child', createdAt: undefined },
						},
					},
				},
			}),
		).toBe(false)
		expect(
			isPersistedChatSession({
				...session,
				subagents: {
					master: {
						...master,
						timeline: [{ id: 'bad', role: 'user', parts: [], metadata: {} }],
					},
				},
			}),
		).toBe(false)
	})

	it('recovers the last message time across empty trailing fragments', () => {
		const { session } = migrateChatSession({
			id: 'fragments',
			createdAt: 10,
			activeFragmentId: 'empty',
			fragments: [
				{
					id: 'first',
					createdAt: 10,
					updatedAt: 20,
					messages: [
						{
							id: 'msg',
							createdAt: 20,
							message: { role: 'user', content: 'Hello' },
						},
					],
				},
				{ id: 'empty', createdAt: 30, updatedAt: 30, messages: [] },
			],
		})
		expect(session.updatedAt).toBe(20)
	})

	it('migrates unversioned fragments and is idempotent', () => {
		const v162: FragmentSession & {
			permissions: { allow: Array<{ operation: string; path: string }> }
		} = {
			id: 'v162',
			createdAt: 1,
			updatedAt: 2,
			permissions: {
				allow: [{ operation: 'write', path: 'v162.md' }],
			},
			activeFragmentId: 'f2',
			fragments: [
				{
					id: 'f1',
					createdAt: 1,
					updatedAt: 1,
					messages: [
						{
							id: 'u1',
							createdAt: 1,
							message: { role: 'user', content: 'hello' },
						},
					],
				},
				{
					id: 'f2',
					createdAt: 2,
					updatedAt: 2,
					summary: 'summary',
					messages: [
						{
							id: 'summary-copy',
							createdAt: 2,
							message: { role: 'user', content: 'summary' },
						},
					],
				},
			],
		}
		const first = migrateChatSession(v162)
		expect(first.changed).toBe(true)
		expect(first.session).not.toHaveProperty('permissions')
		expect(first.session.subagents.master).not.toHaveProperty('permissionMode')
		expect(first.session.subagents.master.timeline).toHaveLength(2)
		expect(first.session.subagents.master.timeline[1].parts[0]).toMatchObject({
			type: 'data-context-checkpoint',
			data: { mode: 'summary', summary: 'summary' },
		})
		const second = migrateChatSession(first.session)
		expect(second.changed).toBe(false)
		expect(second.session).toBe(first.session)
	})

	it('normalizes legacy virtual operation paths in v2 sessions and subagents', () => {
		const master = createEmptyMasterAgent(1)
		master.operations = {
			updated: [
				{
					vaultPath: '/vault/notes/示例.md',
					operation: 'update',
					before: { kind: 'file', contentBase64: 'YQo=' },
				},
			],
			created: [
				{
					vaultPath: '/tmp/session/result.txt',
					operation: 'create',
					before: { kind: 'file' },
				},
			],
		}
		const child: ChatSubagentState = {
			...createEmptyMasterAgent(2),
			id: 'neutral-child',
			type: 'explorer',
			operations: {
				created: [
					{
						vaultPath: '/vault/child/输出.md',
						operation: 'create',
						before: { kind: 'file' },
					},
				],
			},
		}
		master.subagents['neutral-child'] = child
		const session: ChatSession = {
			schemaVersion: 2,
			id: 'neutral-v2',
			createdAt: 1,
			updatedAt: 2,
			subagents: { master },
		}

		const first = migrateChatSession(session)
		expect(first.changed).toBe(true)
		expect(
			first.session.subagents.master.operations.updated.map(
				(op) => op.vaultPath,
			),
		).toEqual(['notes/示例.md'])
		expect(
			first.session.subagents.master.operations.created.map(
				(op) => op.vaultPath,
			),
		).toEqual([`${BASH_TMP_MOUNT_POINT}/session/result.txt`])
		expect(
			first.session.subagents.master.subagents[
				'neutral-child'
			].operations.created.map((op) => op.vaultPath),
		).toEqual(['child/输出.md'])

		const second = migrateChatSession(first.session)
		expect(second.changed).toBe(false)
		expect(second.session).toBe(first.session)
	})

	it('normalizes malformed v162 collections before migration', () => {
		const normalized = normalizeFragmentSession({
			id: 'v162',
			createdAt: 1,
			updatedAt: 0,
			activeFragmentId: 'fragment',
			fragments: [
				{
					id: 'fragment',
					createdAt: 1,
					updatedAt: 0,
					readVaultPaths: ['note.md', '', 1] as string[],
					messages: null as never,
				},
			],
		})

		expect(normalized.fragments?.[0]).toMatchObject({
			updatedAt: 1,
			readVaultPaths: ['note.md'],
			messages: [],
		})

		const migrated = migrateChatSession({
			id: 'v162',
			createdAt: 1,
			updatedAt: 0,
			activeFragmentId: 'fragment',
			fragments: [
				{
					id: 'fragment',
					createdAt: 1,
					updatedAt: 0,
					readVaultPaths: ['note.md', '', 1],
					messages: null,
				},
			],
		})
		expect(migrated.changed).toBe(true)
		expect(migrated.session.subagents.master.timeline).toEqual([])
		expect(migrated.session.subagents.master.readVaultPaths).toEqual([
			'note.md',
		])
	})

	it.each(['image', 'file'] as const)(
		'migrates a v162 session with a %s part and preserves multilingual text',
		(type) => {
			const data = 'data:image/png;base64,AA=='
			const text = '图像说明 🧩'
			const message: UserModelMessage = {
				role: 'user',
				content: [
					{ type: 'text', text },
					type === 'image'
						? { type, image: data, mediaType: 'image/png' }
						: { type, data, mediaType: 'image/png' },
				],
			}
			const v162: FragmentSession = {
				id: '会话 🌿',
				createdAt: 1,
				updatedAt: 1,
				activeFragmentId: '片段 📘',
				fragments: [
					{
						id: '片段 📘',
						createdAt: 1,
						updatedAt: 1,
						messages: [{ id: '消息 🧩', createdAt: 1, message }],
					},
				],
			}
			const { session } = migrateChatSession(v162)
			expect(session.subagents.master.timeline[0].parts).toEqual([
				{ type: 'text', text },
				{
					type: 'data-model-file',
					data: { file: { type: 'file', data, mediaType: 'image/png' } },
				},
			])
		},
	)

	it('attaches fragment tool-record metadata once when a message has multiple results', () => {
		const v162: FragmentSession = {
			id: 'v162-tools',
			createdAt: 1,
			updatedAt: 2,
			activeFragmentId: 'fragment',
			fragments: [
				{
					id: 'fragment',
					createdAt: 1,
					updatedAt: 2,
					messages: [
						{
							id: 'assistant',
							createdAt: 1,
							message: {
								role: 'assistant',
								content: ['one', 'two'].map((toolCallId) => ({
									type: 'tool-call' as const,
									toolCallId,
									toolName: 'read',
									input: {},
								})),
							},
						},
						{
							id: 'tools',
							createdAt: 2,
							message: {
								role: 'tool',
								content: ['one', 'two'].map((toolCallId) => ({
									type: 'tool-result' as const,
									toolCallId,
									toolName: 'read',
									output: { type: 'text' as const, value: toolCallId },
								})),
							},
							todos: [
								{ content: 'once', status: 'pending', priority: 'medium' },
							],
							reversibleOps: [
								{
									vaultPath: 'note.md',
									operation: 'create',
									before: { kind: 'file' },
								},
							],
						},
					],
				},
			],
		}

		const master = migrateChatSession(v162).session.subagents.master
		expect(master.timeline).toHaveLength(1)
		expect(
			master.timeline[0].parts.filter((part) => part.type === 'dynamic-tool'),
		).toHaveLength(2)
		expect(
			master.timeline[0].parts.filter((part) => part.type === 'data-todos'),
		).toHaveLength(1)
		expect(master.operations).toEqual({
			assistant: [
				{
					vaultPath: 'note.md',
					operation: 'create',
					before: { kind: 'file' },
				},
			],
		})
	})

	it('reuses cached base64url payloads for unchanged Blobs across repeated saves', async () => {
		const blob = new Blob([new TextEncoder().encode('中性快照内容 🌱')], {
			type: 'application/octet-stream',
		})
		const arrayBufferSpy = vi.spyOn(blob, 'arrayBuffer')
		const master = createEmptyMasterAgent(1)
		master.operations['msg-1'] = [
			{
				vaultPath: 'notes/快照🌱.md',
				operation: 'create',
				before: { kind: 'file' },
				after: {
					kind: 'file',
					contentCompressed: { compress: 'deflate', blob },
				},
			},
		]
		const session: ChatSession = {
			schemaVersion: 2,
			id: 'blob-cache-session',
			createdAt: 1,
			updatedAt: 1,
			subagents: { master },
		}

		const first = await encodeChatSessionForStorage(session)
		const second = await encodeChatSessionForStorage(session)
		expect(second).toEqual(first)
		expect(arrayBufferSpy).toHaveBeenCalledTimes(1)

		// Decoded blobs also seed the cache so re-saving loaded history avoids re-reading.
		const decoded = decodeChatSessionFromStorage(
			JSON.parse(JSON.stringify(first)) as PersistedChatSession,
		) as ChatSession
		const restoredBlob = (
			decoded.subagents.master.operations['msg-1'][0] as {
				after: { contentCompressed: { blob: Blob } }
			}
		).after.contentCompressed.blob
		const restoredSpy = vi.spyOn(restoredBlob, 'arrayBuffer')
		const third = await encodeChatSessionForStorage(decoded)
		expect(third).toEqual(first)
		expect(restoredSpy).not.toHaveBeenCalled()
	})
})
