import { createEmptyMasterAgent } from '~/ai/chat/messages/ui-message'
import { ChatState } from '~/ai/chat/runtime/chat-state'
import {
	claimNextTurn,
	completeActiveTurn,
	enqueueUserSubmission,
} from '~/ai/chat/runtime/master-turn-scheduler'
import { RuntimeStates } from '~/ai/chat/runtime/runtime-state'
import { Selection } from '~/ai/chat/runtime/selection'
import {
	SessionsFileBackend,
	getChatSessionPath,
} from '~/ai/chat/session/session-files'
import { SessionStore } from '~/ai/chat/session/session-store'
import type { AppUIMessage } from '~/ai/chat/types'
import { isSessionFilePayload } from '~/migrations/versioned-types/chat-session'
import { LocalObjectStorage } from '~/storage'
import { migrationHost } from '@test/harness/migration-host'
import { migrateSync } from '~/migrations/lsm/sync/migration'
import * as fc from 'fast-check'
import { objectHash } from 'ohash'
import { join } from 'path-browserify'
import {
	afterEach,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from 'vitest'
import { statRemotePath } from '~/api/webdav'
import {
	onEndSync,
	onStartSync,
	onSyncError,
	onSyncPreparationProgress,
} from '~/events'
import type NutstorePlugin from '~/index'
import { baseBlobKV, syncRecordKV } from '~/migrations/lsm/sync/baseline'
import type { GlobFilterRule } from '~/migrations/versioned-types'
import { guardVault } from '~/modules/guard-io'
import {
	DEFAULT_LOCAL_SETTINGS,
	DEFAULT_SETTINGS,
	SyncPolicy,
} from '~/settings'
import type { NutstoreLocalSettings, NutstoreSettings } from '~/settings/types'
import { NutstoreSync, SyncStartMode } from '~/sync'
import { buildConflictCopyPath } from '~/sync/core/conflict-copy'
import { SyncLocalState } from '~/sync/local-state'
import { SyncRecord } from '~/sync/record'
import { ConflictStrategy } from '~/sync/tasks/conflict-resolve.task'
import MoveRemoteTask from '~/sync/tasks/move-remote.task'
import RemoveRemoteTask from '~/sync/tasks/remove-remote.task'
import { optimizeTasksForExecution } from '~/sync/utils/optimize-tasks'
import { throwIfAborted } from '~/utils/abort'
import { apiLimiter } from '~/utils/api-limiter'
import { compileFilterRules, isPathIncluded } from '~/utils/glob-match'
import {
	getLocalObjectStorageDir,
	getLocalStateDir,
	isLocalStatePath,
} from '~/utils/local-vault-io'
import { getNutstoreDavEndpoint } from '~/utils/nutstore-endpoints'
import { sha256Base64, sha256Hex } from '~/utils/sha256'
import { statVaultItem } from '~/utils/stat-vault-item'
import { createMemoryClock, MemoryVault } from '../harness/memory-vault'
import { MemoryWebDAV } from '../harness/memory-webdav'
import { simParams } from '../harness/sim-config'
import { obsidianRuntime } from '../obsidian-runtime'

const REMOTE_BASE_DIR = '/SyncVault/'
const decoder = new TextDecoder('utf-8')
const encoder = new TextEncoder()

const SIM_PATHS = [
	'notes/alpha.md',
	'notes/beta.md',
	'notes/笔记🌱.md',
	'notes/sub/深度文档📘.md',
	'archive/报告 #1 & 50%.md',
	'archive/记录 [draft]+v2.md',
	'data/settings.json',
	'workspace/条目👨‍👩‍👧‍👦.md',
	'same-size.md',
]

const SIM_CONTENTS = [
	'alpha content v1\nline two\n',
	'beta 中性内容 🌱\n第二行\n',
	'shared duplicate payload 相同内容 🔁\n',
	'{"title":"中性配置","count":1}\n',
	'{"title":"中性配置","count":2,"extra":"🌿"}\n',
	'emoji surrogate 👨‍👩‍👧‍👦 🏳️‍🌈 🛠️\n',
	'updated revision 修订版 ✨\nline b\nline c\n',
]

type WorldOp =
	| { kind: 'localWrite'; path: string; content: string }
	| { kind: 'remoteWrite'; path: string; content: string }
	| { kind: 'localDelete'; path: string }
	| { kind: 'remoteDelete'; path: string }
	| { kind: 'localMove'; from: string; to: string }
	| { kind: 'localDir'; path: string }
	| { kind: 'remoteDir'; path: string }

interface SyncWorld {
	clock: ReturnType<typeof createMemoryClock>
	vault: MemoryVault
	remote: MemoryWebDAV
	settings: NutstoreSettings
	localSettings: NutstoreLocalSettings
	plugin: NutstorePlugin
	syncRecord: SyncRecord
	storage: SyncLocalState
	files(): Map<string, Uint8Array>
	userMutations(): MemoryVault['mutations']
}

function createSyncWorld(options?: {
	policy?: SyncPolicy
	conflictStrategy?: ConflictStrategy
	enterpriseBaseUrl?: string
	filterRules?: GlobFilterRule[]
	clockSkewMs?: number
	deltaModifiedOffsetMs?: number
}): SyncWorld {
	const clock = createMemoryClock(1_730_000_000_000)
	const vault = new MemoryVault({ name: 'SimVault', clock })
	vault.seedFolder(getLocalStateDir(vault.vault.configDir))
	const remote = new MemoryWebDAV({
		clock,
		clockSkewMs: options?.clockSkewMs ?? 0,
		deltaModifiedOffsetMs: options?.deltaModifiedOffsetMs ?? 0,
	})
	remote.seedDir(REMOTE_BASE_DIR)

	const settings: NutstoreSettings = {
		...DEFAULT_SETTINGS,
		filterRules: { rules: options?.filterRules ?? [] },
		loginMode: 'manual',
		nutstoreEnterpriseBaseUrl: options?.enterpriseBaseUrl ?? '',
		configDirSyncMode: 'none',
		conflictStrategy: options?.conflictStrategy ?? ConflictStrategy.NSConflict,
		confirmBeforeSync: false,
		confirmBeforeDeleteInAutoSync: false,
	}
	const localSettings: NutstoreLocalSettings = {
		...DEFAULT_LOCAL_SETTINGS,
		syncPolicy: options?.policy ?? SyncPolicy.TwoWay,
	}

	const plugin = {
		app: vault.app,
		settings,
		localSettings,
		manifest: { id: 'nutstore-sync' },
		remoteBaseDir: REMOTE_BASE_DIR,
		getToken: async () => 'sim-token',
		getRemoteAccountId: async () => 'sim-account',
		sync: {
			webdav: {
				createWebDAVClient: async () => remote.client,
			},
			progress: {
				closeProgressModal() {},
				showProgressModal() {},
			},
		},
	} as unknown as NutstorePlugin

	const storage = new SyncLocalState(
		vault.app,
		'sim-account',
		getNutstoreDavEndpoint(settings),
		REMOTE_BASE_DIR,
	)

	obsidianRuntime.requestUrlHandler = (req) => remote.handleRequestUrl(req)

	return {
		clock,
		vault,
		remote,
		settings,
		localSettings,
		plugin,
		storage,
		get syncRecord() {
			return new SyncRecord(storage)
		},
		files: () =>
			new Map(
				[...vault.snapshotFiles()].filter(
					([path]) => !isLocalStatePath(path, vault.vault.configDir),
				),
			),
		userMutations: () =>
			vault.mutations.filter(
				({ path }) => !isLocalStatePath(path, vault.vault.configDir),
			),
	}
}

async function runSync(
	world: SyncWorld,
	options?: {
		policy?: SyncPolicy
		mode?: SyncStartMode
		signal?: AbortSignal
		conflictStrategy?: ConflictStrategy
		requestUrlHandler?: typeof obsidianRuntime.requestUrlHandler
	},
) {
	obsidianRuntime.requestUrlHandler =
		options?.requestUrlHandler ?? ((req) => world.remote.handleRequestUrl(req))
	let syncError: Error | undefined
	const sub = onSyncError().subscribe(({ error }) => {
		syncError = error
	})
	const vault = world.vault.vault
	const signal = options?.signal
	const sync = new NutstoreSync(world.plugin, {
		vault: signal ? guardVault(vault, () => throwIfAborted(signal)) : vault,
		stateVault: vault,
		token: 'sim-token',
		remoteAccountId: 'sim-account',
		remoteBaseDir: REMOTE_BASE_DIR,
		webdav: world.remote.client,
		signal: signal ?? new AbortController().signal,
		mode: options?.mode ?? SyncStartMode.AUTO_SYNC,
		syncPolicy: options?.policy ?? world.localSettings.syncPolicy,
		conflictStrategy: options?.conflictStrategy,
	})
	try {
		const res = await sync.start()
		return { ...res, error: syncError }
	} finally {
		sub.unsubscribe()
	}
}

function toTextSnapshot(
	files: Map<string, Uint8Array>,
): Record<string, string> {
	const out: Record<string, string> = {}
	for (const key of [...files.keys()].sort()) {
		out[key] = decoder.decode(files.get(key)!)
	}
	return out
}

function applyWorldOp(world: SyncWorld, op: WorldOp): void {
	// Advance clock past WebDAV 1-second timestamp truncation boundary so edits
	// represent distinct logical modifications.
	world.clock.advance(2_000)

	switch (op.kind) {
		case 'localWrite': {
			const existing = world.vault.nodes.get(op.path)
			if (existing?.kind === 'folder') return
			// Avoid writing under an existing file parent
			if (hasFileAncestor(world.vault.nodes, op.path)) return
			world.vault.seedFile(op.path, op.content)
			break
		}
		case 'remoteWrite': {
			const abs = `${REMOTE_BASE_DIR}${op.path}`
			const existing = world.remote.nodes.get(abs)
			if (existing?.kind === 'dir') return
			if (hasRemoteFileAncestor(world.remote.nodes, abs)) return
			world.remote.seedFile(abs, op.content)
			break
		}
		case 'localDelete': {
			world.vault.removeDirect(op.path, true)
			break
		}
		case 'remoteDelete': {
			world.remote.deleteDirect(`${REMOTE_BASE_DIR}${op.path}`)
			break
		}
		case 'localMove': {
			if (op.from === op.to) return
			const src = world.vault.nodes.get(op.from)
			if (!src || src.kind !== 'file') return
			if (world.vault.nodes.has(op.to)) return
			if (hasFileAncestor(world.vault.nodes, op.to)) return
			world.vault.moveDirect(op.from, op.to, true)
			break
		}
		case 'localDir': {
			if (world.vault.nodes.has(op.path)) return
			if (hasFileAncestor(world.vault.nodes, op.path)) return
			world.vault.seedFolder(op.path)
			break
		}
		case 'remoteDir': {
			const abs = `${REMOTE_BASE_DIR}${op.path}`
			if (world.remote.nodes.has(abs)) return
			if (hasRemoteFileAncestor(world.remote.nodes, abs)) return
			world.remote.seedDir(abs)
			break
		}
	}
}

function hasFileAncestor(
	nodes: Map<string, { kind: 'file' | 'folder' }>,
	relPath: string,
): boolean {
	const parts = relPath.split('/')
	parts.pop()
	let cur = ''
	for (const part of parts) {
		cur = cur ? `${cur}/${part}` : part
		if (nodes.get(cur)?.kind === 'file') return true
	}
	return false
}

function hasRemoteFileAncestor(
	nodes: Map<string, { kind: 'file' | 'dir' }>,
	absPath: string,
): boolean {
	const parts = absPath.split('/').filter(Boolean)
	parts.pop()
	let cur = ''
	for (const part of parts) {
		cur = `${cur}/${part}`
		if (nodes.get(cur)?.kind === 'file') return true
	}
	return false
}

async function assertRecordsHonest(
	world: SyncWorld,
	rules: GlobFilterRule[] = [],
): Promise<void> {
	const compiled = compileFilterRules(rules)
	const records = await world.syncRecord.getRecords()
	const localFiles = world.files()
	const remoteFiles = world.remote.snapshotFiles(REMOTE_BASE_DIR)

	for (const [path, record] of records) {
		if (!isPathIncluded(path, compiled, record.local.isDir)) continue
		if (record.local.isDir) {
			expect(world.vault.nodes.get(path)?.kind).toBe('folder')
			expect(world.remote.nodes.get(`${REMOTE_BASE_DIR}${path}`)?.kind).toBe(
				'dir',
			)
			continue
		}
		const localBytes = localFiles.get(path)
		const remoteBytes = remoteFiles.get(path)
		expect(
			localBytes,
			`Record exists for missing local file: ${path}`,
		).toBeDefined()
		expect(
			remoteBytes,
			`Record exists for missing remote file: ${path}`,
		).toBeDefined()
		expect(localBytes).toEqual(remoteBytes)
		const remoteNode = world.remote.nodes.get(`${REMOTE_BASE_DIR}${path}`)
		if (!record.remote.isDir && remoteNode?.kind === 'file') {
			expect(
				record.remote.etag,
				`Record remote.etag mismatch for ${path}`,
			).toBe(remoteNode.etag)
		}
		const copy = new Uint8Array(localBytes!.byteLength)
		copy.set(localBytes!)
		const expectedHash = await sha256Hex(copy.buffer)
		expect(record.base?.key).toBe(expectedHash)
	}
}

const worldOpArb: fc.Arbitrary<WorldOp> = fc.oneof(
	{
		weight: 4,
		arbitrary: fc.record({
			kind: fc.constant('localWrite' as const),
			path: fc.constantFrom(...SIM_PATHS),
			content: fc.constantFrom(...SIM_CONTENTS),
		}),
	},
	{
		weight: 3,
		arbitrary: fc.record({
			kind: fc.constant('remoteWrite' as const),
			path: fc.constantFrom(...SIM_PATHS),
			content: fc.constantFrom(...SIM_CONTENTS),
		}),
	},
	{
		weight: 2,
		arbitrary: fc.record({
			kind: fc.constant('localDelete' as const),
			path: fc.constantFrom(...SIM_PATHS),
		}),
	},
	{
		weight: 2,
		arbitrary: fc.record({
			kind: fc.constant('remoteDelete' as const),
			path: fc.constantFrom(...SIM_PATHS),
		}),
	},
	{
		weight: 3,
		arbitrary: fc.record({
			kind: fc.constant('localMove' as const),
			from: fc.constantFrom(...SIM_PATHS),
			to: fc.constantFrom(...SIM_PATHS),
		}),
	},
	{
		weight: 1,
		arbitrary: fc.record({
			kind: fc.constant('localDir' as const),
			path: fc.constantFrom('empty-a', 'empty-中文🌱', 'nested/empty-dir'),
		}),
	},
	{
		weight: 1,
		arbitrary: fc.record({
			kind: fc.constant('remoteDir' as const),
			path: fc.constantFrom('remote-dir', '远端目录📘', 'nested/remote-empty'),
		}),
	},
)

describe('Sync engine deterministic simulation (DST)', () => {
	beforeAll(() => {
		apiLimiter.updateSettings({ minTime: 0, maxConcurrent: 16 })
	})

	beforeEach(() => {
		obsidianRuntime.reset()
	})

	afterEach(() => {
		vi.restoreAllMocks()
		obsidianRuntime.reset()
	})

	describe('Chat session sync', () => {
		const id = 'session-chat-sync'
		const path = getChatSessionPath(id)
		const remotePath = REMOTE_BASE_DIR + path
		function message(key: string, createdAt?: number): AppUIMessage {
			return {
				id: key,
				role: 'user',
				parts: [{ type: 'text', text: key }],
				metadata: createdAt === undefined ? undefined : { createdAt },
			}
		}
		function snapshot(
			times: 'complete' | 'missingUpdate' | 'undated',
			title = 'Original',
			remoteEdit = false,
		) {
			const master = createEmptyMasterAgent(1)
			master.timeline.push(
				message('first', times === 'undated' ? undefined : 2),
			)
			if (remoteEdit) master.timeline.push(message('remote', 4))
			const createdAt = times === 'undated' ? undefined : 1
			return (
				JSON.stringify({
					title,
					session: {
						schemaVersion: 2,
						id,
						createdAt,
						updatedAt: times === 'complete' ? (remoteEdit ? 4 : 3) : undefined,
						subagents: { master: { ...master, createdAt } },
					},
				}) + '\n'
			)
		}
		async function download(content: string) {
			const world = createSyncWorld()
			world.remote.seedFile(remotePath, content)
			expect((await runSync(world)).completed).toBe(true)
			expect(world.vault.readTextDirect(path)).toBe(content)
			world.remote.clearOps()
			world.vault.clearMutations()
			world.clock.advance(2000)
			const state = new ChatState()
			const selection: Selection = new Selection(
				() => world.settings.ai,
				state,
				() => {},
				(session) => store.persistSession(session),
			)
			const runtimes = new RuntimeStates(state)
			const store = new SessionStore(
				state,
				selection,
				new SessionsFileBackend(world.vault.app),
				(id) => runtimes.resetExecution(id),
			)
			return { world, state, store, runtimes }
		}
		it('leaves a downloaded conversation untouched when only scanning history', async () => {
			const original = snapshot('missingUpdate')
			const { world, state, store } = await download(original)
			await store.refreshSessionIds()
			expect(state.loadedSessions.size).toBe(0)
			expect((await runSync(world)).completed).toBe(true)
			expect({
				writes: world.userMutations().filter((m) => m.path === path).length,
				uploads: world.remote.ops.filter(
					(op) => op.op === 'put' && op.path === remotePath,
				).length,
			}).toEqual({ writes: 0, uploads: 0 })
			expect(world.vault.readTextDirect(path)).toBe(original)
		})
		it('accepts a remote title edit after scanning an undated conversation', async () => {
			const { world, store } = await download(snapshot('undated'))
			await store.refreshSessionIds()
			world.clock.advance(2000)
			const renamed = snapshot('undated', 'Remote title')
			world.remote.seedFile(remotePath, renamed)
			const result = await runSync(world)
			expect(result).toMatchObject({
				completed: true,
				failedCount: 0,
				pendingCount: 0,
			})
			expect(world.vault.readTextDirect(path)).toBe(renamed)
		})
		it('keeps both messages when continuing an active conversation after sync', async () => {
			const { world, state, store } = await download(snapshot('complete'))
			const stop = store.watchSessionFiles(() => {})
			try {
				expect((await store.loadInitialSession())?.id).toBe(id)
				const incoming = snapshot('complete', 'Original', true)
				world.remote.seedFile(remotePath, incoming)
				expect((await runSync(world)).completed).toBe(true)
				expect(world.vault.readTextDirect(path)).toBe(incoming)
				// The file change should refresh the active chat without opening history.
				const current = state.loadedActiveSession
				if (!current) throw new Error('Expected the active conversation')
				expect(current.subagents.master.timeline.map((m) => m.id)).toEqual([
					'first',
					'remote',
				])
				current.subagents.master.timeline.push(message('local', 5))
				current.updatedAt = 5
				world.clock.advance(2000)
				await store.persistSession(current)
				expect((await runSync(world)).completed).toBe(true)
				const server: unknown = JSON.parse(
					decoder.decode(world.remote.readBytesDirect(remotePath)),
				)
				if (!isSessionFilePayload(server))
					throw new Error('Invalid remote conversation')
				expect(
					server.session.subagents.master.timeline.map((item) => item.id),
				).toEqual(['first', 'remote', 'local'])
			} finally {
				stop()
			}
		})
		it.each(['before', 'after'])(
			'keeps a live turn intact when local edits are saved %s receiving a remote message',
			async (saveOrder) => {
				const { world, state, store, runtimes } = await download(
					snapshot('missingUpdate'),
				)
				const stop = store.watchSessionFiles(() => {})
				try {
					const session = await store.loadInitialSession()
					if (!session) throw new Error('Expected the active conversation')
					const master = session.subagents.master
					const runtime = runtimes.get(id)
					runtime.draft.text = '下一条消息'
					const turnId = enqueueUserSubmission(runtime, {
						text: 'local',
						userContext: [],
					})
					const active = claimNextTurn(runtime)
					if (!active) throw new Error('Expected an active turn')
					const { signal } = active.abortController
					master.timeline.push(message('local', 5))
					session.updatedAt = 5
					if (saveOrder === 'before') await store.persistSession(session)
					world.remote.seedFile(
						remotePath,
						snapshot('missingUpdate', 'Remote title', true),
					)
					expect(await runSync(world)).toMatchObject({
						completed: true,
						pendingCount: 0,
						failedCount: 0,
					})
					await store.refreshSessionIds()
					expect(state.loadedActiveSession).toBe(session)
					if (saveOrder === 'after') await store.persistSession(session)
					const reply: AppUIMessage = {
						...message('reply', 6),
						role: 'assistant',
					}
					master.timeline.push(reply)
					session.updatedAt = 6
					await store.persistSession(session)
					reply.parts = [{ type: 'text', text: '完整回复' }]
					await store.persistSession(session)
					expect(state.loadedActiveSession?.subagents.master).toBe(master)
					expect(runtimes.get(id).scheduler.active).toBe(active)
					expect(signal.aborted).toBe(false)
					expect(completeActiveTurn(runtime, turnId, signal)).toBe(true)
					await store.refreshActiveSession()
					const expected = [
						message('first', 2),
						message('remote', 4),
						message('local', 5),
						reply,
					]
					expect(state.loadedActiveSession?.subagents.master.timeline).toEqual(
						expected,
					)
					expect(state.sessionIndex.get(id)?.title).toBe('Remote title')
					expect(runtimes.get(id).draft.text).toBe('下一条消息')
					expect((await runSync(world)).completed).toBe(true)
					const server: unknown = JSON.parse(
						decoder.decode(world.remote.readBytesDirect(remotePath)),
					)
					if (!isSessionFilePayload(server))
						throw new Error('Invalid remote conversation')
					expect(server.session.subagents.master.timeline).toEqual(expected)
					expect(server.title).toBe('Remote title')
					world.remote.clearOps()
					expect((await runSync(world)).completed).toBe(true)
					expect(
						world.remote.ops.filter(
							(op) => op.op === 'put' && op.path === remotePath,
						),
					).toEqual([])
				} finally {
					stop()
				}
			},
		)
	})

	it.each([
		'delete',
		'rename',
		'unchanged',
		'verified-delete',
		'verified-rename',
		'edit',
	])('guards legacy records during %s', async (action) => {
		const world = createSyncWorld()
		const path = 'legacy/file.md'
		const abs = REMOTE_BASE_DIR + path
		const time = 1700000000000
		world.vault.seedFile(path, 'BBBB')
		world.remote.seedFile(abs, 'BBBB', time)
		await runSync(world)
		const records = await world.syncRecord.getRecords()
		const record = records.get(path)!
		if (record.remote.isDir) throw new Error('Expected file')
		delete record.remote.etag
		await world.syncRecord.setRecords(records)
		if (!action.startsWith('verified')) world.remote.seedFile(abs, 'CCCC', time)
		if (action === 'edit') world.vault.seedFile(path, 'local edit')
		else if (action !== 'unchanged') world.vault.removeDirect('legacy', true)
		if (action.endsWith('rename')) world.vault.seedFile('new.md', 'BBBB')
		world.remote.clearOps()
		expect(await runSync(world)).toMatchObject({
			completed: true,
			failedCount: 0,
		})
		const gets = world.remote.ops.filter(
			(op) => op.path === abs && op.op === 'get',
		)
		if (action === 'unchanged') {
			expect(gets).toHaveLength(0)
			expect((await world.syncRecord.getRecord(path))?.remote).toEqual(
				record.remote,
			)
		} else if (action.startsWith('verified')) {
			expect(gets).toHaveLength(1)
			expect(world.remote.nodes.has(abs)).toBe(false)
			if (action.endsWith('rename'))
				expect(world.remote.ops.some((op) => op.op === 'move')).toBe(true)
		} else {
			expect(gets.length).toBeGreaterThan(0)
			expect(world.remote.readBytesDirect(abs)).toEqual(encoder.encode('CCCC'))
			if (action !== 'edit')
				expect(world.vault.readBytesDirect(path)).toEqual(
					encoder.encode('CCCC'),
				)
		}
	})

	it.each(
		[
			SyncPolicy.TwoWay,
			SyncPolicy.SendOnly,
			SyncPolicy.SendOnlyOverrideChanges,
			SyncPolicy.ReceiveOnly,
			SyncPolicy.ReceiveOnlyRevertLocalChanges,
		].flatMap((policy) =>
			['', 'https://enterprise.sim.test'].map(
				(endpoint) => [policy, endpoint] as const,
			),
		),
	)(
		'%s at endpoint %s verifies nonempty same-size first-bind files once',
		async (policy, enterpriseBaseUrl) => {
			const world = createSyncWorld({ policy, enterpriseBaseUrl })
			const path = '图形🎨/条目🌱.md'
			const absPath = `${REMOTE_BASE_DIR}${path}`
			const text = '圆形 🟢'
			world.vault.seedFile(path, text)
			world.remote.seedFile(absPath, text)
			expect(await runSync(world)).toMatchObject({
				completed: true,
				failedCount: 0,
			})
			expect(world.userMutations()).toHaveLength(0)
			expect(world.remote.mutatingOps).toHaveLength(0)
			expect(
				world.remote.ops.filter(
					(op) =>
						op.path === absPath && (op.op === 'get' || op.op === 'rangeGet'),
				),
			).toHaveLength(1)
			expect(await world.syncRecord.getRecord(path)).toMatchObject({
				base: { key: await sha256Hex(encoder.encode(text)) },
			})
			await assertRecordsHonest(world)
			world.remote.clearOps()
			const resourceReads = world.vault.resourceReads.length
			expect(await runSync(world)).toMatchObject({
				completed: true,
				failedCount: 0,
			})
			expect(world.remote.ops.some((op) => op.path === absPath)).toBe(false)
			expect(world.vault.resourceReads).toHaveLength(resourceReads)
		},
	)

	it.each([
		SyncPolicy.TwoWay,
		SyncPolicy.SendOnly,
		SyncPolicy.SendOnlyOverrideChanges,
		SyncPolicy.ReceiveOnly,
		SyncPolicy.ReceiveOnlyRevertLocalChanges,
	])(
		'%s compares same-length divergent first-bind files before deciding',
		async (policy) => {
			const world = createSyncWorld({ policy })
			const path = '图形🎨/条目🌱.md'
			const absPath = `${REMOTE_BASE_DIR}${path}`
			const local = '圆形 🟢'
			const remote = '方形 🟩'
			expect(encoder.encode(local)).toHaveLength(encoder.encode(remote).length)
			world.vault.seedFile(path, local)
			world.remote.seedFile(absPath, remote)
			world.remote.clearOps()

			for (let run = 0; run < 2; run++) {
				expect(await runSync(world)).toMatchObject({
					completed: true,
					failedCount: 0,
				})
				const expectedLocal =
					policy === SyncPolicy.ReceiveOnlyRevertLocalChanges ||
					policy === SyncPolicy.TwoWay
						? remote
						: local
				const expectedRemote =
					policy === SyncPolicy.SendOnlyOverrideChanges ? local : remote
				expect(world.vault.readTextDirect(path)).toBe(expectedLocal)
				expect(world.remote.readBytesDirect(absPath)).toEqual(
					encoder.encode(expectedRemote),
				)
				const writesLocal =
					policy === SyncPolicy.TwoWay ||
					policy === SyncPolicy.ReceiveOnlyRevertLocalChanges
				const writesRemote =
					policy === SyncPolicy.TwoWay ||
					policy === SyncPolicy.SendOnlyOverrideChanges
				expect(world.userMutations()).toHaveLength(
					policy === SyncPolicy.TwoWay ? 2 : writesLocal ? 1 : 0,
				)
				expect(world.remote.mutatingOps).toHaveLength(writesRemote ? 1 : 0)
				expect(
					world.remote.ops.filter(
						(op) =>
							op.path === absPath && (op.op === 'get' || op.op === 'rangeGet'),
					),
				).toHaveLength(1)
				if (policy === SyncPolicy.SendOnly || policy === SyncPolicy.ReceiveOnly)
					expect(await world.syncRecord.getRecord(path)).toBeUndefined()
				else expect(await world.syncRecord.getRecord(path)).toBeDefined()
			}
		},
	)

	it.each(['"opaque-validator"', undefined])(
		'records same-size first-bind files with opaque validators: %s',
		async (etag) => {
			const world = createSyncWorld({
				policy: SyncPolicy.ReceiveOnly,
				enterpriseBaseUrl: 'https://enterprise.sim.test',
			})
			const path = 'opaque 🌱.md'
			const absPath = `${REMOTE_BASE_DIR}${path}`
			world.vault.seedFile(path, '相同内容 🌱')
			world.remote.seedFile(absPath, '相同内容 🌱')
			const node = world.remote.nodes.get(absPath)
			if (node?.kind !== 'file') throw new Error('missing remote fixture')
			node.etag = etag ?? ''
			world.remote.clearOps()
			expect(await runSync(world)).toMatchObject({
				completed: true,
				failedCount: 0,
			})
			expect(await world.syncRecord.getRecord(path)).toBeDefined()
			expect(world.userMutations()).toEqual([])
			expect(world.remote.mutatingOps).toEqual([])
			expect(
				world.remote.ops.filter(
					(op) =>
						op.path === absPath && (op.op === 'get' || op.op === 'rangeGet'),
				),
			).toHaveLength(1)
		},
	)

	it('records equally empty first-bind files as matching without reading remote bytes', async () => {
		const world = createSyncWorld()
		const path = '空 🌱.bin'
		const absPath = `${REMOTE_BASE_DIR}${path}`
		world.vault.seedFile(path, '')
		world.remote.seedFile(absPath, '')
		world.remote.clearOps()
		expect(await runSync(world)).toMatchObject({
			completed: true,
			failedCount: 0,
		})
		expect(
			world.remote.ops.filter(
				(op) =>
					op.path === absPath && (op.op === 'get' || op.op === 'rangeGet'),
			),
		).toHaveLength(0)
		expect(await world.syncRecord.getRecord(path)).toMatchObject({
			base: { key: await sha256Hex(encoder.encode('')) },
		})
	})

	it.each([SyncPolicy.TwoWay, SyncPolicy.SendOnly, SyncPolicy.ReceiveOnly])(
		'%s skips oversized files before equality hashing and never records them',
		async (policy) => {
			const world = createSyncWorld({ policy })
			world.settings.skipLargeFiles = { maxSize: '1KB' }
			const largeData = 'A'.repeat(2048)
			const otherData = 'B'.repeat(2048)
			const equalPath = '大附件/相同🌱.bin'
			const divergentPath = '大附件/不同📘.bin'
			world.vault.seedFile(equalPath, largeData)
			world.remote.seedFile(`${REMOTE_BASE_DIR}${equalPath}`, largeData)
			world.vault.seedFile(divergentPath, largeData)
			world.remote.seedFile(`${REMOTE_BASE_DIR}${divergentPath}`, otherData)
			world.remote.clearOps()

			for (let run = 0; run < 2; run++) {
				expect(await runSync(world)).toMatchObject({
					completed: true,
					ranTasks: true,
					failedCount: 0,
				})
				expect(world.userMutations()).toEqual([])
				expect(world.remote.mutatingOps).toEqual([])
				expect(
					world.vault.resourceReads.filter(
						(op) => op.path === equalPath || op.path === divergentPath,
					),
				).toEqual([])
				expect(await world.syncRecord.getRecord(equalPath)).toBeUndefined()
				expect(await world.syncRecord.getRecord(divergentPath)).toBeUndefined()
			}
			expect(world.vault.readTextDirect(equalPath)).toBe(largeData)
			expect(world.vault.readTextDirect(divergentPath)).toBe(largeData)
			expect(
				world.remote.readBytesDirect(`${REMOTE_BASE_DIR}${equalPath}`),
			).toEqual(encoder.encode(largeData))
			expect(
				world.remote.readBytesDirect(`${REMOTE_BASE_DIR}${divergentPath}`),
			).toEqual(encoder.encode(otherData))
		},
	)

	it.each([
		SyncPolicy.TwoWay,
		SyncPolicy.SendOnly,
		SyncPolicy.ReceiveOnly,
		SyncPolicy.SendOnlyOverrideChanges,
		SyncPolicy.ReceiveOnlyRevertLocalChanges,
	])(
		'%s preserves ancestors of oversized files during deletion',
		async (policy) => {
			const world = createSyncWorld({ policy })
			const path = 'folder/nested/large.bin'
			const remote = REMOTE_BASE_DIR + path
			const sibling = 'folder/nested/small.txt'
			const content = 'x'.repeat(2048)
			const send =
				policy === SyncPolicy.SendOnly ||
				policy === SyncPolicy.SendOnlyOverrideChanges

			if (policy === SyncPolicy.SendOnlyOverrideChanges) {
				world.remote.seedFile(remote, content)
				world.remote.seedFile(REMOTE_BASE_DIR + sibling, 'small')
			} else if (policy === SyncPolicy.ReceiveOnlyRevertLocalChanges) {
				world.vault.seedFile(path, content)
				world.vault.seedFile(sibling, 'small')
			} else {
				world.vault.seedFile(path, content)
				world.vault.seedFile(sibling, 'small')
				world.remote.seedFile(remote, content)
				world.remote.seedFile(REMOTE_BASE_DIR + sibling, 'small')
				expect(
					await runSync(world, { policy: SyncPolicy.TwoWay }),
				).toMatchObject({
					completed: true,
					failedCount: 0,
				})
				expect(await world.syncRecord.getRecord('folder')).toBeDefined()
				world.clock.advance(2_000)
				if (send) world.vault.removeDirect('folder', true)
				else world.remote.deleteDirect(REMOTE_BASE_DIR + 'folder')
			}

			world.settings.skipLargeFiles = { maxSize: '1KB' }
			expect(await runSync(world)).toMatchObject({
				completed: true,
				failedCount: 0,
			})
			if (send) {
				expect(
					world.remote.readBytesDirect(REMOTE_BASE_DIR + sibling),
				).toBeUndefined()
				expect(world.remote.readBytesDirect(remote)).toEqual(
					encoder.encode(content),
				)
			} else {
				expect(world.vault.readTextDirect(sibling)).toBeUndefined()
				expect(world.vault.readTextDirect(path)).toBe(content)
			}
		},
	)

	it.each([
		SyncPolicy.SendOnlyOverrideChanges,
		SyncPolicy.ReceiveOnlyRevertLocalChanges,
	])(
		'%s protects oversized files on both sides of file/folder replacements',
		async (policy) => {
			const world = createSyncWorld({ policy })
			world.settings.skipLargeFiles = { maxSize: '1KB' }
			const large = 'x'.repeat(2048)
			const send = policy === SyncPolicy.SendOnlyOverrideChanges
			const source = send ? world.vault : world.remote
			const target = send ? world.remote : world.vault
			const from = send ? '' : REMOTE_BASE_DIR
			const to = send ? REMOTE_BASE_DIR : ''
			target.seedFile(to + 'folder/large.bin', large)
			source.seedFile(from + 'folder', 'small')
			target.seedFile(to + 'large.bin', large)
			source.seedFile(from + 'large.bin/child', 'small')
			target.seedFile(to + 'existing/child', 'small')
			source.seedFile(from + 'existing', large)
			world.remote.clearOps()

			expect(await runSync(world)).toMatchObject({
				completed: true,
				failedCount: 0,
			})
			expect(world.userMutations()).toEqual([])
			expect(world.remote.mutatingOps).toEqual([])
		},
	)

	it.each([SyncPolicy.TwoWay, SyncPolicy.SendOnly])(
		'%s rejects invalid filenames before equality hashing and never records them',
		async (policy) => {
			const world = createSyncWorld({ policy })
			const path = '非法:名称.md'
			const text = '相同内容 🌱'
			world.vault.seedFile(path, text)
			world.remote.seedFile(`${REMOTE_BASE_DIR}${path}`, text)
			world.remote.clearOps()

			expect(await runSync(world)).toMatchObject({
				completed: true,
				ranTasks: true,
				failedCount: 1,
			})
			expect(world.userMutations()).toEqual([])
			expect(world.remote.mutatingOps).toEqual([])
			expect(
				world.vault.resourceReads.filter((op) => op.path === path),
			).toEqual([])
			expect(await world.syncRecord.getRecord(path)).toBeUndefined()
		},
	)

	it('verifies equal conflict content through the conflict task without creating a conflict copy', async () => {
		const world = createSyncWorld()
		const path = '冲突相同🔍.bin'
		const absPath = `${REMOTE_BASE_DIR}${path}`
		const data = '相同内容 🌿'.repeat(140000)
		world.vault.seedFile(path, data)
		expect(await runSync(world)).toMatchObject({
			completed: true,
			failedCount: 0,
		})
		const baseline = await world.syncRecord.getRecord(path)
		expect(baseline?.base?.key).toBe(await sha256Hex(encoder.encode(data)))
		world.clock.advance(2_000)
		world.vault.seedFile(path, data)
		world.remote.seedFile(absPath, data)
		const node = world.remote.nodes.get(absPath)
		if (node?.kind !== 'file') throw new Error('missing remote fixture')
		node.etag = '"changed-remote-version"'
		world.remote.clearOps()
		world.vault.clearMutations()
		expect(await runSync(world)).toMatchObject({
			completed: true,
			failedCount: 0,
		})
		expect(
			world.remote.ops.filter((op) => op.op === 'get' && op.path === absPath),
		).toHaveLength(1)
		expect(world.userMutations()).toEqual([])
		expect(world.remote.mutatingOps).toEqual([])
		const record = await world.syncRecord.getRecord(path)
		expect(record?.base?.key).toBe(await sha256Hex(encoder.encode(data)))
		if (record?.remote.isDir === false) {
			expect(record.remote.etag).toBe(node.etag)
		}
	})

	it('hard-excludes device state even when the filter explicitly includes it', async () => {
		const world = createSyncWorld({
			filterRules: [
				{ type: 'include', expr: '**/*', options: { caseSensitive: false } },
			],
		})
		world.settings.configDirSyncMode = 'all'
		const path = `${getLocalStateDir(world.vault.vault.configDir)}/隔离🌱/缓存📘.json`
		world.vault.seedFile(path, '本地缓存 🌱')
		world.remote.seedFile(`${REMOTE_BASE_DIR}${path}`, '云端副本 📘')
		world.vault.seedFile('条目📘.md', '普通文件 🌿')
		expect((await runSync(world)).completed).toBe(true)
		expect(world.vault.readTextDirect(path)).toBe('本地缓存 🌱')
		expect(world.remote.mutatingOps.map((op) => op.path)).toEqual([
			`${REMOTE_BASE_DIR}条目📘.md`,
		])
		expect(await world.syncRecord.getRecord(path)).toBeUndefined()
	})

	it('retries an unwritten download and recovers from a damaged baseline automatically', async () => {
		const world = createSyncWorld()
		const path = '样式🌱.md'
		world.remote.seedFile(`${REMOTE_BASE_DIR}${path}`, '下载版本 📘')
		const originalWrite = world.vault.adapter.writeBinary.bind(
			world.vault.adapter,
		)
		const write = vi
			.spyOn(world.vault.adapter, 'writeBinary')
			.mockImplementation(async (target, data, options) => {
				if (target === path) return
				await originalWrite(target, data, options)
			})
		await runSync(world)
		expect(world.vault.readTextDirect(path)).toBeUndefined()
		expect(await world.syncRecord.getRecord(path)).toBeUndefined()
		write.mockRestore()
		expect((await runSync(world)).completed).toBe(true)
		expect(world.vault.readTextDirect(path)).toBe('下载版本 📘')
		const { records } = await world.storage.baseline.read()
		expect(records.has(path)).toBe(true)
		await world.vault.adapter.write(
			join(
				getLocalObjectStorageDir(world.vault.configDir, world.vault.app.appId),
				'plain/data',
				world.storage.baseline.bucketKeyFor(path),
			),
			'{"半截 🧩',
		)
		expect(await world.storage.baseline.read()).toMatchObject({ damaged: true })
		world.remote.clearOps()
		const before = world.files()
		expect((await runSync(world)).completed).toBe(true)
		expect(world.files()).toEqual(before)
	})

	it.each([SyncStartMode.AUTO_SYNC, SyncStartMode.MANUAL_SYNC])(
		'converges overlapping Markdown and binary conflicts in one %s run without ping-pong',
		async (mode) => {
			const world = createSyncWorld()
			const encode = (text: string) => new TextEncoder().encode(text)
			const cases = [
				{
					path: '图形🎨/样式🌿.md',
					base: encode('示例 🌱\n共同段落\n'),
					local: encode('方形 🟩\n共同段落\n'),
					remote: encode('圆形 🔵\n共同段落\n'),
				},
				{
					path: '图形🎨/图标📘.png',
					base: new Uint8Array([137, 80, 78, 71, 0]),
					local: new Uint8Array([137, 80, 78, 71, 1]),
					remote: new Uint8Array([137, 80, 78, 71, 2]),
				},
			]
			for (const { path, base } of cases) world.vault.seedFile(path, base)
			expect((await runSync(world, { mode })).completed).toBe(true)
			world.clock.advance(2_000)
			for (const { path, local, remote } of cases) {
				world.vault.seedFile(path, local)
				world.remote.seedFile(`${REMOTE_BASE_DIR}${path}`, remote)
			}
			world.remote.clearOps()
			expect((await runSync(world, { mode })).completed).toBe(true)
			const localFiles = world.vault.snapshotFiles()
			const remoteFiles = world.remote.snapshotFiles(REMOTE_BASE_DIR)
			await world.storage.collectBases()
			for (const { path, base, local, remote } of cases) {
				const copy = buildConflictCopyPath(path, await sha256Hex(local))
				expect(localFiles.get(path)).toEqual(remote)
				expect(remoteFiles.get(path)).toEqual(remote)
				expect(localFiles.get(copy)).toEqual(local)
				expect(remoteFiles.get(copy)).toEqual(local)
				const copyRecord = await world.syncRecord.getRecord(copy)
				expect(copyRecord).toBeDefined()
				expect(copyRecord?.base?.key).toBe(await sha256Hex(local))
				if (path.endsWith('.md')) {
					const remoteHash = await sha256Hex(remote)
					const baseKey = await sha256Hex(base)
					expect(
						await (await world.storage.getBase(remoteHash))?.arrayBuffer(),
					).toEqual(remote.buffer)
					expect(await world.storage.getBase(baseKey)).toBeNull()
				}
				expect(
					world.remote.ops.filter(
						(op) => op.op === 'get' && op.path === `${REMOTE_BASE_DIR}${path}`,
					),
				).toHaveLength(1)
			}
			await assertRecordsHonest(world)
			world.vault.clearMutations()
			world.remote.clearOps()
			expect((await runSync(world, { mode })).completed).toBe(true)
			expect(world.userMutations()).toEqual([])
			expect(world.remote.mutatingOps).toEqual([])
		},
	)

	it('reports unmergeable configuration files without touching files or their records', async () => {
		const world = createSyncWorld()
		world.settings.configDirSyncMode = 'all'
		const config = world.vault.vault.configDir
		const paths = [`${config}/app.json`, `${config}/plugins/图形🎨/main.js`]
		for (const path of paths) world.vault.seedFile(path, '{"色调":"标准 🌱"}')
		expect((await runSync(world)).completed).toBe(true)
		const records = await world.syncRecord.getRecords()
		for (const path of paths) {
			applyWorldOp(world, {
				kind: 'localWrite',
				path,
				content: '{"色调":"暖色 🟠"',
			})
			applyWorldOp(world, {
				kind: 'remoteWrite',
				path,
				content: '{"色调":"冷色 🔵"}',
			})
		}
		world.vault.clearMutations()
		world.remote.clearOps()
		const failureCounts: number[] = []
		const subscription = onEndSync().subscribe(({ failedCount }) =>
			failureCounts.push(failedCount),
		)
		try {
			expect((await runSync(world)).completed).toBe(true)
		} finally {
			subscription.unsubscribe()
		}
		expect(failureCounts).toEqual([0])
		expect(world.userMutations()).toEqual([])
		expect(world.remote.mutatingOps).toEqual([])
		expect(await world.syncRecord.getRecords()).toEqual(records)
	})

	it.each(['a.bin', 'a.unknown', 'attachment'])(
		'preserves distinct bytes when %s differs only by a BOM prefix',
		async (path) => {
			const world = createSyncWorld()
			const local = new Uint8Array([0xef, 0xbb, 0xbf, 1, 2, 3])
			const remote = new Uint8Array([1, 2, 3])
			world.vault.seedFile(path, local)
			world.remote.seedFile(REMOTE_BASE_DIR + path, remote)
			expect((await runSync(world)).failedCount).toBe(0)
			const copy = buildConflictCopyPath(path, await sha256Hex(local))
			const expected = new Map([
				[path, remote],
				[copy, local],
			])
			expect(world.files()).toEqual(expected)
			expect(world.remote.snapshotFiles(REMOTE_BASE_DIR)).toEqual(expected)
			await assertRecordsHonest(world)
		},
	)

	it.each(['md', 'csv', 'svg', 'xml', 'html', 'yaml', 'yml'])(
		'converges .%s files with only a BOM difference without a conflict copy',
		async (ext) => {
			const world = createSyncWorld()
			const path = 'text.' + ext
			const text = '名称,数量\n苹果,2\n'
			world.vault.seedFile(path, '\uFEFF' + text)
			world.remote.seedFile(REMOTE_BASE_DIR + path, text)
			expect((await runSync(world)).failedCount).toBe(0)
			const expected = new Map([[path, encoder.encode(text)]])
			expect(world.files()).toEqual(expected)
			expect(world.remote.snapshotFiles(REMOTE_BASE_DIR)).toEqual(expected)
			await assertRecordsHonest(world)
		},
	)

	it('preserves both CSV versions when the rows differ', async () => {
		const world = createSyncWorld()
		const path = 'items.csv'
		const local = encoder.encode('\uFEFFname,count\napple,1\n')
		const remote = encoder.encode('name,count\napple,2\n')
		world.vault.seedFile(path, local)
		world.remote.seedFile(REMOTE_BASE_DIR + path, remote)
		expect((await runSync(world)).failedCount).toBe(0)
		const copy = buildConflictCopyPath(path, await sha256Hex(local))
		expect(world.files().get(copy)).toEqual(local)
		expect(world.files().get(path)).toEqual(remote)
		await assertRecordsHonest(world)
	})

	it.each([
		{ path: 'merge.md', remoteHasBom: true },
		{ path: 'merge.js', remoteHasBom: false },
	])(
		'preserves the remote BOM choice in newly merged $path',
		async ({ path, remoteHasBom }) => {
			const world = createSyncWorld()
			const localPrefix = remoteHasBom ? '' : '\uFEFF'
			const remotePrefix = remoteHasBom ? '\uFEFF' : ''
			world.vault.seedFile(path, 'first\ncommon\nlast\n')
			expect((await runSync(world)).completed).toBe(true)
			world.clock.advance(2000)
			world.vault.seedFile(path, localPrefix + 'local\ncommon\nlast\n')
			world.remote.seedFile(
				REMOTE_BASE_DIR + path,
				remotePrefix + 'first\ncommon\nremote\n',
			)

			expect((await runSync(world)).completed).toBe(true)
			const bytes = encoder.encode(remotePrefix + 'local\ncommon\nremote\n')
			const expected = new Map([[path, bytes]])
			expect(world.files()).toEqual(expected)
			expect(world.remote.snapshotFiles(REMOTE_BASE_DIR)).toEqual(expected)
			await assertRecordsHonest(world)
		},
	)

	it.each([false, true])(
		'replans after a concurrent PUT (merge=%s)',
		async (merge) => {
			const world = createSyncWorld()
			const path = 'race.md'
			const absolute = REMOTE_BASE_DIR + path
			const note = (x: number, y: number) =>
				'x=' + x + '\nunchanged\ny=' + y + '\n'
			world.vault.seedFile(path, note(0, 0))
			expect((await runSync(world)).completed).toBe(true)
			world.clock.advance(2000)
			world.vault.seedFile(path, note(1, 0))
			if (merge) world.remote.seedFile(absolute, note(0, 1))
			let raced = false
			world.remote.onBeforePut = (target) => {
				if (target !== absolute || raced) return
				raced = true
				world.clock.advance(2000)
				world.remote.seedFile(absolute, note(0, 2))
			}
			const result = await runSync(world)
			expect(raced).toBe(true)
			expect(result.completed).toBe(true)
			expect(decoder.decode(world.remote.readBytesDirect(absolute))).toBe(
				note(1, 2),
			)
			expect(world.files().get(path)).toEqual(
				world.remote.readBytesDirect(absolute),
			)
		},
	)

	it('does not rely on a conflict copy that the same plan will delete', async () => {
		const world = createSyncWorld()
		const path = '图形🎨/样式🌿.md'
		const localText = '方形 🟩'
		const remoteText = '圆形 🔵'
		const copy = buildConflictCopyPath(
			path,
			await sha256Hex(new TextEncoder().encode(localText)),
		)
		world.vault.seedFile(path, '示例 🌱')
		world.vault.seedFile(copy, localText)
		expect((await runSync(world)).completed).toBe(true)
		applyWorldOp(world, { kind: 'localDelete', path: copy })
		applyWorldOp(world, { kind: 'localWrite', path, content: localText })
		applyWorldOp(world, { kind: 'remoteWrite', path, content: remoteText })
		expect((await runSync(world)).completed).toBe(true)
		expect(world.vault.readTextDirect(path)).toBe(remoteText)
		expect(world.remote.readBytesDirect(`${REMOTE_BASE_DIR}${copy}`)).toEqual(
			undefined,
		)
		expect(await world.syncRecord.getRecord(path)).toBeDefined()
		expect((await runSync(world)).completed).toBe(true)
		expect(world.vault.readTextDirect(path)).toBe(remoteText)
		expect(world.vault.readTextDirect(copy)).toBeUndefined()
		await assertRecordsHonest(world)
	})

	it('reuses an existing remote conflict copy while resolving the original conflict', async () => {
		const world = createSyncWorld({
			policy: SyncPolicy.TwoWay,
			conflictStrategy: ConflictStrategy.NSConflict,
		})
		const path = '冲突已有副本 🌱.md'
		const localText = '本地版本 🌿'
		const remoteText = '云端版本 📘 更长内容'
		const copy = buildConflictCopyPath(
			path,
			await sha256Hex(encoder.encode(localText)),
		)
		world.vault.seedFile(path, localText)
		world.remote.seedFile(`${REMOTE_BASE_DIR}${path}`, remoteText)
		world.remote.seedFile(`${REMOTE_BASE_DIR}${copy}`, localText)
		world.remote.clearOps()

		const result = await runSync(world)
		expect(result).toMatchObject({ completed: true, failedCount: 0 })
		expect(world.vault.readTextDirect(path)).toBe(remoteText)
		expect(world.vault.readTextDirect(copy)).toBe(localText)
		expect(
			decoder.decode(world.remote.readBytesDirect(`${REMOTE_BASE_DIR}${copy}`)),
		).toBe(localText)
		expect(
			world.remote.mutatingOps
				.filter((op) => op.op === 'put')
				.map((op) => op.path),
		).toEqual([])
		await assertRecordsHonest(world)

		world.vault.clearMutations()
		world.remote.clearOps()
		expect(await runSync(world)).toMatchObject({
			completed: true,
			failedCount: 0,
		})
		expect(world.userMutations()).toEqual([])
		expect(world.remote.mutatingOps).toEqual([])
	})

	it('reuses an existing local conflict copy without failing or duplicating it', async () => {
		const world = createSyncWorld({
			policy: SyncPolicy.TwoWay,
			conflictStrategy: ConflictStrategy.NSConflict,
		})
		const path = '冲突本地副本 🌱.md'
		const localText = '本地版本 🌿'
		const remoteText = '云端版本 📘 更长内容'
		const copy = buildConflictCopyPath(
			path,
			await sha256Hex(encoder.encode(localText)),
		)
		world.vault.seedFile(path, localText)
		world.vault.seedFile(copy, localText)
		world.remote.seedFile(`${REMOTE_BASE_DIR}${path}`, remoteText)
		world.remote.clearOps()

		const result = await runSync(world)
		expect(result).toMatchObject({ completed: true, failedCount: 0 })
		expect(world.vault.readTextDirect(path)).toBe(remoteText)
		expect(world.vault.readTextDirect(copy)).toBe(localText)
		expect(
			decoder.decode(world.remote.readBytesDirect(`${REMOTE_BASE_DIR}${copy}`)),
		).toBe(localText)
		expect(
			new Set(
				world.remote.mutatingOps
					.filter((op) => op.op === 'put')
					.map((op) => op.path),
			),
		).toEqual(new Set([`${REMOTE_BASE_DIR}${copy}`]))
		await assertRecordsHonest(world)

		world.vault.clearMutations()
		world.remote.clearOps()
		expect(await runSync(world)).toMatchObject({
			completed: true,
			failedCount: 0,
		})
		expect(world.userMutations()).toEqual([])
		expect(world.remote.mutatingOps).toEqual([])
	})

	it('converges, stays idempotent, and keeps records honest across randomized multi-round TwoWay histories', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.array(fc.array(worldOpArb, { minLength: 1, maxLength: 6 }), {
					minLength: 2,
					maxLength: 4,
				}),
				fc.constantFrom(
					ConflictStrategy.NSConflict,
					ConflictStrategy.LocalPriority,
					ConflictStrategy.ServerPriority,
				),
				async (rounds, conflictStrategy) => {
					const world = createSyncWorld({
						policy: SyncPolicy.TwoWay,
						conflictStrategy,
					})

					for (const ops of rounds) {
						for (const op of ops) {
							applyWorldOp(world, op)
						}
						world.clock.advance(2_000)

						const first = await runSync(world)
						expect(first.completed).toBe(true)

						// Oracle 1: Local and remote file trees must converge byte-for-byte
						const localSnap = toTextSnapshot(world.files())
						const remoteSnap = toTextSnapshot(
							world.remote.snapshotFiles(REMOTE_BASE_DIR),
						)
						expect(localSnap).toEqual(remoteSnap)

						// Oracle 3: SyncRecord must faithfully reflect both sides + SHA-256 digests
						await assertRecordsHonest(world)

						// Oracle 2: Immediate follow-up sync with no new edits must be a strict no-op
						world.vault.clearMutations()
						world.remote.clearOps()
						const second = await runSync(world)
						expect(second.completed).toBe(true)
						expect(world.userMutations()).toHaveLength(0)
						expect(world.remote.mutatingOps).toHaveLength(0)
					}
				},
			),
			simParams(8, 401),
		)
	})

	it('preserves byte-identical state and honest records across randomized MOVE scenarios including chains, swaps, and duplicates', async () => {
		const moveScenarioArb = fc.record({
			initialFiles: fc.array(
				fc.tuple(
					fc.constantFrom(...SIM_PATHS),
					fc.constantFrom(...SIM_CONTENTS),
				),
				{ minLength: 2, maxLength: 6 },
			),
			mutations: fc.array(
				fc.oneof(
					fc.record({
						kind: fc.constant('localMove' as const),
						from: fc.constantFrom(...SIM_PATHS),
						to: fc.constantFrom(...SIM_PATHS),
					}),
					fc.record({
						kind: fc.constant('localDelete' as const),
						path: fc.constantFrom(...SIM_PATHS),
					}),
					fc.record({
						kind: fc.constant('localWrite' as const),
						path: fc.constantFrom(...SIM_PATHS),
						content: fc.constantFrom(...SIM_CONTENTS),
					}),
				),
				{ minLength: 1, maxLength: 6 },
			),
		})

		await fc.assert(
			fc.asyncProperty(moveScenarioArb, async (scenario) => {
				const world = createSyncWorld({
					policy: SyncPolicy.TwoWay,
				})
				for (const [path, content] of scenario.initialFiles) {
					applyWorldOp(world, { kind: 'localWrite', path, content })
				}
				const baseline = await runSync(world)
				expect(baseline.completed).toBe(true)

				for (const op of scenario.mutations) {
					applyWorldOp(world, op)
				}
				world.clock.advance(2_000)

				const synced = await runSync(world)
				expect(synced.completed).toBe(true)

				expect(toTextSnapshot(world.files())).toEqual(
					toTextSnapshot(world.remote.snapshotFiles(REMOTE_BASE_DIR)),
				)
				await assertRecordsHonest(world)
			}),
			simParams(6, 402),
		)

		// Targeted adversarial MOVE patterns: chain A→B, B→C; cyclic swap A↔B; duplicate-hash fan-out
		for (const pattern of ['chain', 'swap', 'duplicates'] as const) {
			const world = createSyncWorld()
			if (pattern === 'chain') {
				world.vault.seedFile('dir-a/one.md', 'content-one 中文 🌱')
				world.vault.seedFile('dir-b/two.md', 'content-two 📘')
				await runSync(world)
				world.clock.advance(2_000)
				world.vault.moveDirect('dir-b/two.md', 'dir-c/three.md')
				world.vault.moveDirect('dir-a/one.md', 'dir-b/two.md')
			} else if (pattern === 'swap') {
				world.vault.seedFile('swap/a🌱.md', 'payload-A')
				world.clock.advance(2_000)
				world.vault.seedFile('swap/b📘.md', 'payload-B-longer')
				await runSync(world)
				world.clock.advance(2_000)
				world.vault.moveDirect('swap/a🌱.md', 'swap/tmp.md')
				world.vault.moveDirect('swap/b📘.md', 'swap/a🌱.md')
				world.vault.moveDirect('swap/tmp.md', 'swap/b📘.md')
			} else {
				const dup = 'identical-bytes 相同字节 🔁'
				world.vault.seedFile('dup/orig-1.md', dup)
				world.vault.seedFile('dup/orig-2.md', dup)
				await runSync(world)
				world.clock.advance(2_000)
				world.vault.removeDirect('dup/orig-1.md')
				world.vault.seedFile('dup/copy-a.md', dup)
				world.vault.seedFile('dup/copy-b.md', dup)
			}
			world.clock.advance(2_000)
			const res = await runSync(world)
			expect(res.completed).toBe(true)
			await assertRecordsHonest(world)
			expect(toTextSnapshot(world.files())).toEqual(
				toTextSnapshot(world.remote.snapshotFiles(REMOTE_BASE_DIR)),
			)
		}
	})

	it('guarantees strict policy monotonicity: ReceiveOnly never writes remote, SendOnly never writes local', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.array(worldOpArb, { minLength: 2, maxLength: 8 }),
				fc.constantFrom(
					SyncPolicy.ReceiveOnly,
					SyncPolicy.ReceiveOnlyRevertLocalChanges,
					SyncPolicy.SendOnly,
					SyncPolicy.SendOnlyOverrideChanges,
				),
				async (ops, policy) => {
					const world = createSyncWorld({ policy })
					// Seed baseline
					world.vault.seedFile('shared/base🌱.md', 'baseline')
					await runSync(world, { policy: SyncPolicy.TwoWay })

					for (const op of ops) {
						applyWorldOp(world, op)
					}
					world.clock.advance(2_000)
					world.vault.clearMutations()
					world.remote.clearOps()

					const res = await runSync(world, { policy })
					expect(res.completed).toBe(true)

					if (
						policy === SyncPolicy.ReceiveOnly ||
						policy === SyncPolicy.ReceiveOnlyRevertLocalChanges
					) {
						expect(world.remote.mutatingOps).toHaveLength(0)
					} else {
						expect(world.userMutations()).toHaveLength(0)
					}
				},
			),
			simParams(8, 403),
		)
	})

	it('self-heals after mid-sync faults and AbortController cancellation without losing data or poisoning records', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.integer({ min: 1, max: 4 }),
				fc.constantFrom(500, 429, 'abort' as const),
				async (failAtCall, faultKind) => {
					const world = createSyncWorld({ policy: SyncPolicy.TwoWay })
					world.vault.seedFile('keep/a🌱.md', 'important-a 内容')
					world.vault.seedFile('keep/b📘.md', 'important-b 内容')
					await runSync(world)

					world.clock.advance(2_000)
					world.vault.moveDirect('keep/a🌱.md', 'moved/a🌱.md')
					world.vault.seedFile('keep/c🛠️.md', 'brand-new-c 内容')
					world.remote.seedFile(
						`${REMOTE_BASE_DIR}remote-new.md`,
						'from-remote',
					)

					const expectedFiles = {
						'moved/a🌱.md': 'important-a 内容',
						'keep/b📘.md': 'important-b 内容',
						'keep/c🛠️.md': 'brand-new-c 内容',
						'remote-new.md': 'from-remote',
					}

					const controller = new AbortController()
					if (faultKind === 'abort') {
						let seenOps = 0
						world.remote.onAfterOp = () => {
							seenOps += 1
							if (seenOps === failAtCall) {
								controller.abort()
							}
						}
						const aborted = await runSync(world, { signal: controller.signal })
						world.remote.onAfterOp = undefined
						expect(seenOps > 0 || aborted.completed).toBe(true)
						if (seenOps >= failAtCall) {
							expect(controller.signal.aborted).toBe(true)
						}
					} else {
						world.remote.addFault({
							op: 'put',
							onCall: 1,
							error: { status: faultKind, message: `Transient ${faultKind}` },
						})
						await runSync(world)
					}

					// Clear transient fault and heal with a clean retry
					world.remote.clearFaults()
					world.clock.advance(2_000)
					const healed = await runSync(world)
					expect(healed.completed).toBe(true)

					expect(toTextSnapshot(world.files())).toEqual(expectedFiles)
					expect(
						toTextSnapshot(world.remote.snapshotFiles(REMOTE_BASE_DIR)),
					).toEqual(expectedFiles)
					await assertRecordsHonest(world)
				},
			),
			simParams(6, 404),
		)
	})

	it('strictly isolates ignored paths and unavailable local subtrees with zero mutations and full recovery', async () => {
		const rules: GlobFilterRule[] = [
			{
				expr: 'ignored-私有🌱/**',
				type: 'exclude',
				options: { caseSensitive: true },
			},
		]
		const world = createSyncWorld({
			policy: SyncPolicy.TwoWay,
			filterRules: rules,
		})

		world.vault.seedFile('healthy/note.md', 'healthy-v1')
		world.vault.seedFile('blocked-封锁📘/secret.md', 'protected-local')
		world.vault.seedFile('ignored-私有🌱/local-only.md', 'ignored-local')
		world.remote.seedFile(
			`${REMOTE_BASE_DIR}ignored-私有🌱/remote-only.md`,
			'ignored-remote',
		)
		await runSync(world)

		// Now make `blocked-封锁📘` unreadable on list(), while editing healthy sibling
		world.clock.advance(2_000)
		world.vault.seedFile('healthy/note.md', 'healthy-v2')
		world.vault.faults.onList = (path) =>
			path === 'blocked-封锁📘'
				? new Error('EACCES: unreadable subtree')
				: undefined

		world.vault.clearMutations()
		world.remote.clearOps()
		const partial = await runSync(world)
		expect(partial.error).toBeUndefined()
		expect(partial.completed).toBe(true)

		// Healthy sibling synced cleanly
		expect(
			decoder.decode(
				world.remote.readBytesDirect(`${REMOTE_BASE_DIR}healthy/note.md`)!,
			),
		).toBe('healthy-v2')

		// Zero mutations touched ignored or blocked subtrees
		expect(
			world.vault.mutations.some(
				(m) =>
					m.path.startsWith('ignored-私有🌱') ||
					m.path.startsWith('blocked-封锁📘'),
			),
		).toBe(false)
		expect(
			world.remote.mutatingOps.some(
				(op) =>
					op.path.includes('ignored-私有🌱') ||
					op.path.includes('blocked-封锁📘'),
			),
		).toBe(false)

		// Protected file and its sync record survived intact
		expect(world.vault.readTextDirect('blocked-封锁📘/secret.md')).toBe(
			'protected-local',
		)
		expect(
			decoder.decode(
				world.remote.readBytesDirect(
					`${REMOTE_BASE_DIR}blocked-封锁📘/secret.md`,
				)!,
			),
		).toBe('protected-local')
		expect(
			await world.syncRecord.getRecord('blocked-封锁📘/secret.md'),
		).toBeDefined()

		// Clear fault: recovery must proceed seamlessly
		world.vault.faults.onList = undefined
		world.clock.advance(2_000)
		world.vault.seedFile('blocked-封锁📘/secret.md', 'protected-local-v2')
		const recovered = await runSync(world)
		expect(recovered.completed).toBe(true)
		expect(
			decoder.decode(
				world.remote.readBytesDirect(
					`${REMOTE_BASE_DIR}blocked-封锁📘/secret.md`,
				)!,
			),
		).toBe('protected-local-v2')
	})

	it.each(['queued', 'downloading', 'created'] as const)(
		'replans a pull without losing a local edit (%s)',
		async (phase) => {
			const world = createSyncWorld()
			const path = 'race.md'
			const absolute = REMOTE_BASE_DIR + path
			const mtime = 1700000000000
			if (phase !== 'created') {
				world.vault.seedFile(path, 'AAAA', mtime)
				expect((await runSync(world)).failedCount).toBe(0)
			}
			world.remote.seedFile(absolute, 'BBBB', mtime)
			world.remote.clearOps()
			let plans = 0
			const edit = () => world.vault.seedFile(path, 'CCCC', mtime)
			const sub = onStartSync().subscribe(() => {
				plans++
				if (plans === 1 && phase !== 'downloading') edit()
			})
			world.remote.onAfterOp = (op) => {
				if (op.op === 'get' && op.path === absolute && plans === 1) {
					expect(phase).toBe('downloading')
					edit()
				}
			}
			try {
				expect((await runSync(world)).failedCount).toBe(0)
			} finally {
				sub.unsubscribe()
				world.remote.onAfterOp = undefined
			}
			expect(plans).toBe(2)
			const copy = buildConflictCopyPath(
				path,
				await sha256Hex(encoder.encode('CCCC')),
			)
			expect(world.vault.readTextDirect(path)).toBe('BBBB')
			expect(world.vault.readTextDirect(copy)).toBe('CCCC')
			await assertRecordsHonest(world)
		},
	)

	it.each([SyncPolicy.ReceiveOnly, SyncPolicy.ReceiveOnlyRevertLocalChanges])(
		'protects a queued local edit under %s',
		async (policy) => {
			const world = createSyncWorld()
			const path = 'receive.md'
			const mtime = 1700000000000
			world.vault.seedFile(path, 'AAAA', mtime)
			expect((await runSync(world)).failedCount).toBe(0)
			const record = await world.syncRecord.getRecord(path)
			world.remote.seedFile(REMOTE_BASE_DIR + path, 'BBBB', mtime)
			world.remote.clearOps()
			const sub = onStartSync().subscribe(() => {
				world.vault.seedFile(path, 'CCCC', mtime)
			})
			try {
				const result = await runSync(world, { policy })
				expect(result.failedCount).toBe(
					policy === SyncPolicy.ReceiveOnly ? 0 : 1,
				)
			} finally {
				sub.unsubscribe()
			}
			expect(world.vault.readTextDirect(path)).toBe('CCCC')
			expect(world.remote.ops.some((op) => op.op === 'get')).toBe(false)
			expect(await world.syncRecord.getRecord(path)).toEqual(record)
		},
	)

	it('recompares a moved file when the remote source changed after planning', async () => {
		const world = createSyncWorld()
		world.vault.seedFile('old.md', 'local')
		await runSync(world)
		expect(await world.syncRecord.getRecord('old.md')).toBeDefined()
		world.vault.moveDirect('old.md', 'new.md')
		const sub = onStartSync().subscribe(() => {
			world.remote.seedFile(REMOTE_BASE_DIR + 'old.md', 'cloud')
		})
		try {
			expect((await runSync(world)).failedCount).toBe(0)
		} finally {
			sub.unsubscribe()
		}
		expect(world.remote.mutatingOps.some((op) => op.op === 'move')).toBe(true)
		expect(await world.syncRecord.getRecord('old.md')).toBeUndefined()
		expect(await world.syncRecord.getRecord('new.md')).toBeUndefined()
		expect(world.vault.readTextDirect('new.md')).toBe('local')
		expect(
			decoder.decode(world.remote.readBytesDirect(REMOTE_BASE_DIR + 'new.md')),
		).toBe('cloud')

		expect((await runSync(world)).failedCount).toBe(0)
		expect(world.vault.readTextDirect('new.md')).toBe('cloud')
		expect(Object.values(toTextSnapshot(world.files()))).toContain('local')
		expect(await world.syncRecord.getRecord('new.md')).toBeDefined()
	})

	it.each([405, 501])(
		'keeps the source and retries MOVE after HTTP %i',
		async (status) => {
			const world = createSyncWorld()
			world.vault.seedFile('old.md', 'original')
			await runSync(world)
			const before = await world.syncRecord.getRecord('old.md')
			expect(before).toBeDefined()
			world.vault.moveDirect('old.md', 'new.md')
			const start = world.remote.mutatingOps.length
			world.remote.addFault({
				op: 'move',
				error: { status, message: 'MOVE rejected' },
			})

			expect((await runSync(world)).failedCount).toBe(1)
			expect(world.remote.mutatingOps.slice(start).map(({ op }) => op)).toEqual(
				['move'],
			)
			expect(await world.syncRecord.getRecord('old.md')).toEqual(before)
			expect(await world.syncRecord.getRecord('new.md')).toBeUndefined()

			world.remote.clearFaults()
			expect((await runSync(world)).failedCount).toBe(0)
			expect(world.remote.mutatingOps.slice(start).map(({ op }) => op)).toEqual(
				['move', 'move'],
			)
			expect(await world.syncRecord.getRecord('old.md')).toBeUndefined()
			expect(await world.syncRecord.getRecord('new.md')).toBeDefined()
		},
	)

	it('never deletes a source folder when a MoveRemoteTask is cancelled by user selection or fails at runtime', async () => {
		const world = createSyncWorld({ policy: SyncPolicy.TwoWay })
		world.vault.seedFile('old-dir🌱/note.md', 'precious-content')
		await runSync(world)

		// 1. User unchecks MoveRemoteTask in confirmation modal -> cancelledMoveSources must drop parent RemoveRemoteTask
		const common = {
			vault: world.vault.vault,
			webdav: world.remote.client,
			syncRecord: world.syncRecord,
			logger: { info() {}, debug() {}, warn() {}, error() {} },
			remoteBaseDir: REMOTE_BASE_DIR,
		}
		const removeOldDir = new RemoveRemoteTask({
			...common,
			localPath: 'old-dir🌱',
			remotePath: `${REMOTE_BASE_DIR}old-dir🌱`,
		})
		const optimized = optimizeTasksForExecution([removeOldDir], {
			cancelledMoveSources: new Set(['old-dir🌱/note.md']),
		})
		expect(optimized).toHaveLength(0)

		// 2. Runtime failure of MoveRemoteTask must block subsequent RemoveRemoteTask covering the source folder
		world.clock.advance(2_000)
		world.vault.moveDirect('old-dir🌱/note.md', 'new-dir📘/note.md')
		world.vault.removeDirect('old-dir🌱', true)

		// Fail the MOVE RPC with a 500 so MoveRemoteTask fails
		world.remote.addFault({
			op: 'move',
			error: { status: 500, message: 'Injected MOVE server error' },
		})

		const failedRun = await runSync(world)
		expect(failedRun.completed).toBe(true)
		// The remote source file MUST still exist (old-dir🌱 removal must have been skipped!)
		expect(
			decoder.decode(
				world.remote.readBytesDirect(`${REMOTE_BASE_DIR}old-dir🌱/note.md`)!,
			),
		).toBe('precious-content')

		// Clear fault and verify MoveRemoteTask succeeds + cleans up old-dir🌱 on retry
		world.remote.clearFaults()
		world.clock.advance(2_000)
		const retryRun = await runSync(world)
		expect(retryRun.completed).toBe(true)
		expect(
			world.remote.readBytesDirect(`${REMOTE_BASE_DIR}old-dir🌱/note.md`),
		).toBeUndefined()
		expect(
			decoder.decode(
				world.remote.readBytesDirect(`${REMOTE_BASE_DIR}new-dir📘/note.md`)!,
			),
		).toBe('precious-content')
		// Sanity check MoveRemoteTask class reference
		expect(MoveRemoteTask).toBeDefined()
	})

	it.each(['get', 'put'] as const)(
		'keeps both same-size edits after a failed %s and a fresh sync instance',
		async (operation) => {
			const world = createSyncWorld()
			const path = '重启🌱/版本.md'
			const absPath = `${REMOTE_BASE_DIR}${path}`
			const original = '版本-AAAA🌱'
			const draft = '版本-BBBB🌱'
			const peer = '版本-CCCC🌱'

			// Every runSync creates a new NutstoreSync and loads the persisted baseline.
			world.vault.seedFile(path, original)
			expect(await runSync(world)).toMatchObject({
				completed: true,
				failedCount: 0,
			})
			const baseline = await world.syncRecord.getRecord(path)
			expect(baseline?.base?.key).toBe(
				await sha256Hex(encoder.encode(original)),
			)

			world.clock.advance(2_000)
			if (operation === 'get') world.remote.seedFile(absPath, draft)
			else world.vault.seedFile(path, draft)
			world.remote.addFault({ op: operation, error: { status: 500 } })
			expect(await runSync(world)).toMatchObject({
				completed: true,
				failedCount: 1,
			})
			world.remote.clearFaults()
			expect(await world.syncRecord.getRecord(path)).toEqual(baseline)
			expect(world.vault.readTextDirect(path)).toBe(
				operation === 'get' ? original : draft,
			)
			expect(world.remote.readBytesDirect(absPath)).toEqual(
				encoder.encode(operation === 'get' ? draft : original),
			)

			world.clock.advance(2_000)
			const localFinal = operation === 'get' ? '版本-DDDD🌱' : draft
			if (operation === 'get') world.vault.seedFile(path, localFinal)
			world.remote.seedFile(absPath, peer)
			expect(await runSync(world)).toMatchObject({
				completed: true,
				failedCount: 0,
			})
			const copy = buildConflictCopyPath(
				path,
				await sha256Hex(encoder.encode(localFinal)),
			)
			expect(world.vault.readTextDirect(path)).toBe(peer)
			expect(world.vault.readTextDirect(copy)).toBe(localFinal)
			expect(world.remote.readBytesDirect(absPath)).toEqual(
				encoder.encode(peer),
			)
			expect(world.remote.readBytesDirect(`${REMOTE_BASE_DIR}${copy}`)).toEqual(
				encoder.encode(localFinal),
			)
			await assertRecordsHonest(world)

			world.remote.clearOps()
			const localMutations = world.userMutations().length
			expect(await runSync(world)).toMatchObject({
				completed: true,
				failedCount: 0,
			})
			expect(world.remote.mutatingOps).toEqual([])
			expect(world.userMutations()).toHaveLength(localMutations)
			await assertRecordsHonest(world)
		},
	)
	it('counterexample #3: purges stale mirror children on in-place directory DELETE then ADD within one delta window', async () => {
		const world = createSyncWorld({ policy: SyncPolicy.TwoWay })
		const dirRel = '文件夹 Dir 📁'
		const oldFileRel = `${dirRel}/旧笔记 old & 100%.md`
		const deepOldRel = `${dirRel}/sub/深层 #1.md`
		const newFileRel = `${dirRel}/新笔记 new 🌱.md`

		world.vault.seedFile(oldFileRel, 'old-content-1')
		world.vault.seedFile(deepOldRel, 'deep-old-content')
		expect((await runSync(world)).completed).toBe(true)

		// In-place directory DELETE -> ADD on remote before next sync
		world.clock.advance(2_000)
		world.remote.deleteDirect(`${REMOTE_BASE_DIR}${dirRel}`)
		world.clock.advance(2_000)
		world.remote.seedFile(`${REMOTE_BASE_DIR}${newFileRel}`, 'new-content-2 🌟')

		expect((await runSync(world)).completed).toBe(true)

		expect(world.vault.readTextDirect(oldFileRel)).toBeUndefined()
		expect(world.vault.readTextDirect(deepOldRel)).toBeUndefined()
		expect(world.vault.readTextDirect(newFileRel)).toBe('new-content-2 🌟')

		const { value: cachedMirror } = await world.storage.traversal.read()
		const cachedPaths = Object.values(cachedMirror?.nodes ?? {})
			.flat()
			.map((item) => item.path)
		expect(cachedPaths).not.toContain(`${REMOTE_BASE_DIR}${oldFileRel}`)
		expect(cachedPaths).not.toContain(`${REMOTE_BASE_DIR}${deepOldRel}`)
		expect(cachedPaths).toContain(`${REMOTE_BASE_DIR}${newFileRel}`)
		await assertRecordsHonest(world)
	})

	it('avoids redundant file transfers when delta.modified and PROPFIND.getlastmodified diverge while ETag matches', async () => {
		const world = createSyncWorld({
			policy: SyncPolicy.TwoWay,
			deltaModifiedOffsetMs: 3_600_000,
		})
		const relPath = 'notes/偏移 测试 100% #1 🌱.md'
		const absPath = `${REMOTE_BASE_DIR}${relPath}`
		const content = 'immutable content 内容不变 📘\n'

		world.vault.seedFile(relPath, content)
		expect((await runSync(world)).completed).toBe(true)

		// Touch remote with identical bytes at a shifted mtime + 1h delta offset: ETag stays identical
		world.clock.advance(5_000)
		world.remote.seedFile(absPath, content)
		world.remote.clearOps()

		const followUp = await runSync(world)
		expect(followUp.completed).toBe(true)
		const transferOps = world.remote.ops.filter(
			(op) =>
				op.op === 'get' ||
				op.op === 'rangeGet' ||
				op.op === 'put' ||
				op.op === 'delete',
		)
		expect(transferOps).toHaveLength(0)
		expect(world.vault.readTextDirect(relPath)).toBe(content)
		await assertRecordsHonest(world)
	})

	it.each([
		'complete',
		'omitted',
		'unreadable',
		'incomplete',
		'paginated',
		'denied',
	] as const)(
		'uses directory metadata for sibling delta updates with a %s listing',
		async (listing) => {
			const world = createSyncWorld({ deltaModifiedOffsetMs: 3_600_000 })
			const folder = '参考资料 📚/'
			const names = ['摘要 ✨.md', '进度 #1 & 50% 🌱.md']
			const paths = names.map((name) => `${folder}${name}`)
			const parent = `${REMOTE_BASE_DIR}${folder}`
			const remotePaths = paths.map((path) => `${REMOTE_BASE_DIR}${path}`)
			for (const path of remotePaths) world.remote.seedFile(path, '初稿 📝')
			expect((await runSync(world)).completed).toBe(true)

			world.clock.advance(2_000)
			const content = '更新后的示例内容 📄'
			for (const path of remotePaths) world.remote.seedFile(path, content)
			world.remote.clearOps()
			const encodedTarget = encodeURIComponent(names[1])
			const result = await runSync(world, {
				requestUrlHandler: async (request) => {
					const response = await world.remote.handleRequestUrl(request)
					if (
						typeof request === 'string' ||
						request.method !== 'PROPFIND' ||
						request.headers?.Depth !== '1'
					) {
						return response
					}
					if (listing === 'denied') return { ...response, status: 403 }
					if (listing === 'paginated') {
						return {
							...response,
							headers: { ...response.headers, Link: '<?page=2>; rel="next"' },
						}
					}
					if (listing === 'complete') return response
					return {
						...response,
						text: response.text.replace(
							/<D:response>[\s\S]*?<\/D:response>/g,
							(row) => {
								if (!row.includes(encodedTarget)) return row
								if (listing === 'omitted') return ''
								if (listing === 'incomplete') {
									return row.replace(/<D:getetag>[^<]*<\/D:getetag>/, '')
								}
								return row.replace('HTTP/1.1 200 OK', 'HTTP/1.1 403 Forbidden')
							},
						),
					}
				},
			})
			expect(result).toMatchObject({ completed: true, failedCount: 0 })
			const fallback =
				listing === 'denied' || listing === 'paginated'
					? remotePaths
					: listing === 'complete'
						? []
						: [remotePaths[1]]
			expect(
				world.remote.ops
					.filter((op) => op.op === 'propfind')
					.map((op) => op.path),
			).toEqual([parent.slice(0, -1), ...fallback])

			const { value: scan } = await world.storage.traversal.read()
			for (const path of paths) {
				expect(world.vault.readTextDirect(path)).toBe(content)
				const remotePath = `${REMOTE_BASE_DIR}${path}`
				const single = await statRemotePath(
					world.settings,
					'sim-token',
					remotePath,
				)
				if (single.status !== 'ok') {
					throw new Error('Expected readable fixture')
				}
				expect(
					scan?.nodes[parent]?.find((item) => item.path === remotePath),
				).toMatchObject(single.stat)
			}
		},
	)

	it('preserves a local note when a missing remote root is recreated empty', async () => {
		const world = createSyncWorld({ policy: SyncPolicy.ReceiveOnly })
		const path = '笔记 🌱.md'
		world.remote.seedFile(`${REMOTE_BASE_DIR}${path}`, '中性笔记 📘')
		expect((await runSync(world)).completed).toBe(true)

		world.remote.deleteDirect(REMOTE_BASE_DIR)
		expect(await runSync(world)).toMatchObject({
			completed: true,
			ranTasks: false,
		})
		expect(await world.syncRecord.getRecord(path)).toBeUndefined()

		world.remote.seedDir(REMOTE_BASE_DIR)
		expect((await runSync(world)).completed).toBe(true)
		expect(toTextSnapshot(world.files())).toEqual({ [path]: '中性笔记 📘' })
	})

	it('replans when a peer creates the root between the last probe and MKCOL', async () => {
		const world = createSyncWorld({
			conflictStrategy: ConflictStrategy.ServerPriority,
		})
		const path = '样例笔记 📘.md'
		const peerContent = '另一设备的版本 🧩'
		world.vault.seedFile(path, '本地版本 🌱')
		world.remote.deleteDirect(REMOTE_BASE_DIR)
		const createDirectory = world.remote.client.createDirectory
		vi.spyOn(world.remote.client, 'createDirectory').mockImplementationOnce(
			async (dir, options) => {
				world.remote.seedFile(`${REMOTE_BASE_DIR}${path}`, peerContent)
				return createDirectory(dir, options)
			},
		)

		expect(await runSync(world)).toMatchObject({
			completed: true,
			failedCount: 0,
		})
		expect(world.vault.readTextDirect(path)).toBe(peerContent)
		expect(toTextSnapshot(world.remote.snapshotFiles(REMOTE_BASE_DIR))).toEqual(
			{
				[path]: peerContent,
			},
		)
		expect(world.remote.mutatingOps.some((op) => op.op === 'put')).toBe(false)
	})

	it('resumes migration after a process interruption and preserves equal-size edits and pending deletions', async () => {
		const world = createSyncWorld()
		const edited = '修改笔记 🌱.md'
		const removed = '移除笔记 📘.md'
		const original = '初始 ✨'
		const updated = '修改 ✨'
		const blob = new Blob([original])
		const baseKey = await sha256Base64(await blob.arrayBuffer())
		const hexKey = await sha256Hex(await blob.arrayBuffer())
		const namespace = objectHash({
			vaultName: world.vault.vault.getName(),
			remoteBaseDir: REMOTE_BASE_DIR,
		})
		const records = new Map<string, unknown>()
		for (const path of [edited, removed]) {
			world.vault.seedFile(path, original)
			world.remote.seedFile(`${REMOTE_BASE_DIR}${path}`, original)
			const local = await statVaultItem(world.vault.vault, path)
			const remote = await statRemotePath(
				world.settings,
				'sim-token',
				`${REMOTE_BASE_DIR}${path}`,
			)
			if (!local || remote.status !== 'ok')
				throw new Error('Missing fixture stat')
			records.set(path, {
				local,
				remote: { ...remote.stat, path },
				base: { key: baseKey },
			})
		}
		await syncRecordKV.set(namespace, records)
		await baseBlobKV.set(baseKey, blob)
		try {
			applyWorldOp(world, {
				kind: 'localWrite',
				path: edited,
				content: updated,
			})
			applyWorldOp(world, { kind: 'localDelete', path: removed })
			const kv = new LocalObjectStorage(world.vault.app).plain
			const marker = `${world.storage.baseline.prefix}/import-pending`
			expect((await kv.put(marker, new Uint8Array())).ok).toBe(true)
			expect(world.remote.mutatingOps).toEqual([])
			await migrateSync(
				migrationHost(world.vault, {
					loginMode: 'manual',
					account: 'sim-account',
					credential: 'sim-token',
					remoteDir: REMOTE_BASE_DIR,
				}),
			)
			expect(await runSync(world)).toMatchObject({
				completed: true,
				failedCount: 0,
			})
			expect(
				toTextSnapshot(world.remote.snapshotFiles(REMOTE_BASE_DIR)),
			).toEqual({ [edited]: updated })
			expect(world.vault.nodes.has(removed)).toBe(false)
			expect(await (await world.storage.getBase(hexKey))?.text()).toBe(original)

			await world.storage.baseline.clear()
			expect(await world.syncRecord.getRecords()).toEqual(new Map())
		} finally {
			await syncRecordKV.unset(namespace)
			await baseBlobKV.unset(baseKey)
		}
	})

	it('reuses the delta cursor with an old scan timestamp and after the timestamp is dropped', async () => {
		const world = createSyncWorld()
		const path = 'notes/nested/file.md'
		const remotePath = REMOTE_BASE_DIR + path
		world.remote.seedFile(remotePath, 'original')
		expect((await runSync(world)).completed).toBe(true)

		const { value } = await world.storage.traversal.read()
		const legacyCache = {
			...value!,
			lastFullScanAt: Date.now() - 30 * 24 * 60 * 60 * 1000,
		}
		await world.storage.traversal.write(legacyCache)

		for (const content of ['updated', 'updated again']) {
			world.clock.advance(2_000)
			world.remote.seedFile(remotePath, content)
			world.remote.clearOps()
			expect(await runSync(world)).toMatchObject({
				completed: true,
				failedCount: 0,
			})
			expect(world.vault.readTextDirect(path)).toBe(content)
			const ops = world.remote.ops
			expect(ops.some(({ op }) => op === 'delta')).toBe(true)
			expect(ops.some(({ op }) => op === 'latestDeltaCursor')).toBe(false)
			expect(
				ops.filter(({ op, path }) => op === 'propfind' && path !== remotePath),
			).toEqual([])
			expect((await world.storage.traversal.read()).value).not.toHaveProperty(
				'lastFullScanAt',
			)
		}
	})

	it('resumes the saved remote scan after a manual cancellation before the first periodic checkpoint', async () => {
		const world = createSyncWorld()
		const folder = '归档 📘'
		const path = `${folder}/中性笔记 🌱.md`
		world.remote.seedFile(`${REMOTE_BASE_DIR}${path}`, '扫描内容 🧩')
		const controller = new AbortController()
		const subscription = onSyncPreparationProgress().subscribe(
			({ traversal }) => {
				if (traversal?.processedDirectories === 1) controller.abort()
			},
		)

		try {
			expect(
				await runSync(world, {
					mode: SyncStartMode.MANUAL_SYNC,
					signal: controller.signal,
				}),
			).toMatchObject({ completed: false })
		} finally {
			subscription.unsubscribe()
		}
		const { value } = await world.storage.traversal.read()
		expect(value?.nodes).toHaveProperty([REMOTE_BASE_DIR])
		expect(value?.queue).toEqual([`${REMOTE_BASE_DIR}${folder}`])
		world.remote.clearOps()
		expect((await runSync(world)).completed).toBe(true)
		expect(
			world.remote.ops.some(
				(op) =>
					op.op === 'propfind' && op.path === REMOTE_BASE_DIR.slice(0, -1),
			),
		).toBe(false)
		expect(world.vault.readTextDirect(path)).toBe('扫描内容 🧩')
	})

	it('retries a missing root on the next auto run after directory creation returns 503', async () => {
		const world = createSyncWorld({ policy: SyncPolicy.TwoWay })
		const path = '笔记 🌱.md'
		world.vault.seedFile(path, '中性笔记 📘')
		expect((await runSync(world)).completed).toBe(true)

		world.remote.deleteDirect(REMOTE_BASE_DIR)
		world.remote.addFault({ op: 'mkdir', onCall: 1, error: { status: 503 } })
		expect(await runSync(world)).toMatchObject({
			completed: false,
			rateLimitedUntil: expect.any(Number),
		})
		expect(await world.syncRecord.getRecord(path)).toBeDefined()

		expect((await runSync(world)).completed).toBe(true)
		expect(toTextSnapshot(world.remote.snapshotFiles(REMOTE_BASE_DIR))).toEqual(
			{
				[path]: '中性笔记 📘',
			},
		)
	})

	it('protects per-item PROPFIND 403 subtrees via SyncScope across full and incremental runs without deleting local files', async () => {
		const world = createSyncWorld({ policy: SyncPolicy.TwoWay })
		const protectedRel = 'notes/受限文档 & 权限 🔒.md'
		const healthyRel = 'notes/正常笔记 🌱.md'
		const protectedAbs = `${REMOTE_BASE_DIR}${protectedRel}`
		const healthyAbs = `${REMOTE_BASE_DIR}${healthyRel}`

		world.vault.seedFile(protectedRel, 'protected content 受限内容 🔒')
		world.vault.seedFile(healthyRel, 'healthy v1 正常内容 🌱')
		expect((await runSync(world)).completed).toBe(true)

		// Force a full rescan where the 207 Multi-Status returns a per-item 403 for `protectedRel`
		await world.storage.traversal.clear()

		let injected403Count = 0
		const encodedProtected = encodeURIComponent('受限文档 & 权限 🔒.md')
		const propfind403Handler: typeof obsidianRuntime.requestUrlHandler = async (
			req,
		) => {
			const res = await world.remote.handleRequestUrl(req)
			const param = typeof req === 'string' ? { url: req } : req
			if (
				(param.method ?? 'GET').toUpperCase() === 'PROPFIND' &&
				res.status === 207 &&
				res.text.includes(encodedProtected)
			) {
				injected403Count++
				const replaced = res.text.replace(
					new RegExp(
						`<D:response><D:href>[^<]*${encodedProtected.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}</D:href>[\\s\\S]*?</D:response>`,
					),
					`<D:response><D:href>/dav${REMOTE_BASE_DIR}notes/${encodedProtected}</D:href><D:propstat><D:prop><D:getetag/></D:prop><D:status>HTTP/1.1 403 Forbidden</D:status></D:propstat></D:response>`,
				)
				return { ...res, text: replaced }
			}
			return res
		}

		// Round 1 (full scan): protected file stays intact; healthy file updates sync normally
		world.clock.advance(2_000)
		world.vault.seedFile(healthyRel, 'healthy v2 正常更新 🌱')
		expect(
			(await runSync(world, { requestUrlHandler: propfind403Handler }))
				.completed,
		).toBe(true)
		expect(injected403Count).toBe(1)
		expect(world.vault.readTextDirect(protectedRel)).toBe(
			'protected content 受限内容 🔒',
		)
		expect(decoder.decode(world.remote.readBytesDirect(healthyAbs)!)).toBe(
			'healthy v2 正常更新 🌱',
		)
		expect(await world.syncRecord.getRecord(protectedRel)).toBeDefined()
		const { value: cachedAfterRound1 } = await world.storage.traversal.read()
		expect(cachedAfterRound1?.unreadablePaths).toEqual([
			{
				path: protectedAbs,
				operation: 'stat',
				status: 'HTTP/1.1 403 Forbidden',
			},
		])

		// Round 2 (incremental delta scan): persisted unreadablePaths MUST keep protecting local file
		world.clock.advance(2_000)
		world.remote.seedFile(healthyAbs, 'healthy v3 远端更新 📘')
		expect(
			(await runSync(world, { requestUrlHandler: propfind403Handler }))
				.completed,
		).toBe(true)
		expect(world.vault.readTextDirect(protectedRel)).toBe(
			'protected content 受限内容 🔒',
		)
		expect(world.vault.readTextDirect(healthyRel)).toBe(
			'healthy v3 远端更新 📘',
		)
		expect(await world.syncRecord.getRecord(protectedRel)).toBeDefined()
		expect(injected403Count).toBe(2)

		// A delta for the protected path already probes it. Don't retry the 403 in this run.
		world.clock.advance(2_000)
		world.remote.seedFile(protectedAbs, 'remote edit while locked 🔒')
		world.remote.clearOps()
		world.remote.addFault({ op: 'propfind', onCall: 1, error: { status: 403 } })
		expect((await runSync(world)).completed).toBe(true)
		expect(world.remote.ops.filter(({ op }) => op === 'propfind')).toHaveLength(
			1,
		)
		expect(world.vault.readTextDirect(protectedRel)).toBe(
			'protected content 受限内容 🔒',
		)
		expect(
			(await world.storage.traversal.read()).value?.unreadablePaths,
		).toMatchObject([{ path: protectedAbs, operation: 'stat' }])

		// Restoring permissions alone does not generate a delta event.
		world.remote.clearOps()
		expect((await runSync(world)).completed).toBe(true)
		expect(world.vault.readTextDirect(protectedRel)).toBe(
			'remote edit while locked 🔒',
		)
		expect(
			world.remote.ops
				.filter(({ op }) => op === 'propfind')
				.map(({ path }) => path),
		).toEqual([protectedAbs])
		expect(world.remote.ops.some(({ op }) => op === 'latestDeltaCursor')).toBe(
			false,
		)
		expect(
			(await world.storage.traversal.read()).value?.unreadablePaths,
		).toBeUndefined()
		await assertRecordsHonest(world)

		world.remote.clearOps()
		expect((await runSync(world)).completed).toBe(true)
		expect(world.remote.ops.some(({ op }) => op === 'propfind')).toBe(false)
	})

	it('aborts instead of authorizing remote deletion when /delta returns an HTTP 200 HTML error page', async () => {
		const world = createSyncWorld({ policy: SyncPolicy.TwoWay })
		const relPath = 'notes/关键档案 100% 📘.md'
		const absPath = `${REMOTE_BASE_DIR}${relPath}`

		world.vault.seedFile(relPath, 'version A 初始版本')
		expect((await runSync(world)).completed).toBe(true)

		// Local deletes A while remote updates to B
		world.clock.advance(2_000)
		world.vault.removeDirect(relPath)
		world.remote.seedFile(absPath, 'version B 远端新版本 🌟')

		let interceptedDelta = false
		const htmlDeltaHandler: typeof obsidianRuntime.requestUrlHandler = async (
			req,
		) => {
			const param = typeof req === 'string' ? { url: req } : req
			if (param.url.endsWith('/delta')) {
				interceptedDelta = true
				return {
					status: 200,
					headers: { 'content-type': 'text/html; charset=utf-8' },
					text: '<html><body>临时维护页 🚧</body></html>',
					arrayBuffer: new ArrayBuffer(0),
					json: null,
				} as never
			}
			return world.remote.handleRequestUrl(req)
		}

		// Sync MUST fail rather than falling back to stale mirror and deleting remote B
		const failedRun = await runSync(world, {
			requestUrlHandler: htmlDeltaHandler,
		})
		expect(interceptedDelta).toBe(true)
		expect(failedRun.completed).toBe(false)
		expect(failedRun.error?.message).toContain('missing <response>')
		expect(decoder.decode(world.remote.readBytesDirect(absPath)!)).toBe(
			'version B 远端新版本 🌟',
		)

		// Once delta recovers, remote B is pulled to local
		expect((await runSync(world)).completed).toBe(true)
		expect(world.vault.readTextDirect(relPath)).toBe('version B 远端新版本 🌟')
		await assertRecordsHonest(world)
	})

	it('protects a previously cached subdirectory that returns per-item PROPFIND 403 during parent reconciliation without deleting local files', async () => {
		const world = createSyncWorld({ policy: SyncPolicy.TwoWay })
		const lockedDirRel = 'notes/受限目录 🔒'
		const lockedFileRel = `${lockedDirRel}/受限子笔记 📘.md`
		const triggerRel = 'notes/触发核验 🌱.md'
		const triggerAbs = `${REMOTE_BASE_DIR}${triggerRel}`

		world.vault.seedFile(lockedFileRel, 'protected subtree content 🔒')
		world.vault.seedFile(triggerRel, 'trigger v1 🌱')
		expect((await runSync(world)).completed).toBe(true)
		// Second sync ensures `notes/` and `notes/受限目录 🔒/` are cached in the remote mirror
		expect((await runSync(world)).completed).toBe(true)

		world.clock.advance(2_000)
		world.remote.seedFile(triggerAbs, 'trigger v2 🌱')

		const encodedTrigger = encodeURIComponent('触发核验 🌱.md')
		const encodedLockedDir = encodeURIComponent('受限目录 🔒')
		let injected404 = false
		let injected403 = false

		const handler: typeof obsidianRuntime.requestUrlHandler = async (req) => {
			const param = typeof req === 'string' ? { url: req } : req
			const method = (param.method ?? 'GET').toUpperCase()
			const depth = param.headers?.Depth ?? param.headers?.depth ?? ''
			if (
				method === 'PROPFIND' &&
				depth === '0' &&
				param.url.includes(encodedTrigger) &&
				!injected404
			) {
				injected404 = true
				return {
					status: 404,
					headers: {},
					text: 'Not Found',
					arrayBuffer: new ArrayBuffer(0),
					json: null,
				} as never
			}
			const res = await world.remote.handleRequestUrl(req)
			if (
				method === 'PROPFIND' &&
				depth === '1' &&
				res.status === 207 &&
				res.text.includes(encodedLockedDir)
			) {
				injected403 = true
				const replaced = res.text.replace(
					new RegExp(
						`<D:response><D:href>[^<]*${encodedLockedDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}</D:href>[\\s\\S]*?</D:response>`,
					),
					`<D:response><D:href>/dav${REMOTE_BASE_DIR}notes/${encodedLockedDir}</D:href><D:propstat><D:prop><D:getetag/></D:prop><D:status>HTTP/1.1 403 Forbidden</D:status></D:propstat></D:response>`,
				)
				return { ...res, text: replaced }
			}
			return res
		}

		expect(
			(await runSync(world, { requestUrlHandler: handler })).completed,
		).toBe(true)
		expect(injected404).toBe(true)
		expect(injected403).toBe(true)

		// Local files inside the 403 directory MUST survive and stay protected across runs
		expect(world.vault.readTextDirect(lockedFileRel)).toBe(
			'protected subtree content 🔒',
		)
		expect(world.vault.readTextDirect(triggerRel)).toBe('trigger v2 🌱')
		const { value: cached } = await world.storage.traversal.read()
		expect(cached?.unreadablePaths).toEqual([
			{
				path: `${REMOTE_BASE_DIR}${lockedDirRel}`,
				operation: 'stat',
				status: 'HTTP/1.1 403 Forbidden',
			},
		])

		// A successful stat alone cannot establish that a directory can be listed.
		world.remote.addFault({ op: 'propfind', onCall: 2, error: { status: 403 } })
		expect((await runSync(world)).completed).toBe(true)
		expect(world.vault.readTextDirect(lockedFileRel)).toBe(
			'protected subtree content 🔒',
		)
		expect(
			(await world.storage.traversal.read()).value?.unreadablePaths,
		).toMatchObject([
			{ path: `${REMOTE_BASE_DIR}${lockedDirRel}`, operation: 'list' },
		])

		expect((await runSync(world)).completed).toBe(true)
		const { value: restored } = await world.storage.traversal.read()
		expect(restored?.unreadablePaths).toBeUndefined()
		expect(restored?.nodes[`${REMOTE_BASE_DIR}${lockedDirRel}/`]).toMatchObject(
			[{ path: `${REMOTE_BASE_DIR}${lockedFileRel}` }],
		)
		await assertRecordsHonest(world)
	})

	it('keeps a list-unreadable remote directory protected when an unrelated delta triggers parent reconciliation', async () => {
		const world = createSyncWorld({ policy: SyncPolicy.TwoWay })
		const lockedDirRel = 'notes/受限目录 🔒'
		const lockedFileRel = `${lockedDirRel}/受保护笔记 📘.md`
		const triggerRel = 'notes/触发核验 🌱.md'
		const triggerAbs = `${REMOTE_BASE_DIR}${triggerRel}`
		const protectedContent = 'protected local 受保护内容 🔒'
		world.vault.seedFile(lockedFileRel, protectedContent)
		world.vault.seedFile(triggerRel, 'trigger v1 🌱')
		expect((await runSync(world)).completed).toBe(true)

		const encodedLockedDir = encodeURIComponent('受限目录 🔒')
		const encodedTrigger = encodeURIComponent('触发核验 🌱.md')
		let inject404 = false
		const handler: typeof obsidianRuntime.requestUrlHandler = async (req) => {
			const param = typeof req === 'string' ? { url: req } : req
			const method = (param.method ?? 'GET').toUpperCase()
			const depth = param.headers?.Depth ?? param.headers?.depth ?? ''
			if (
				method === 'PROPFIND' &&
				depth === '0' &&
				param.url.includes(encodedTrigger) &&
				inject404
			) {
				return {
					status: 404,
					headers: {},
					text: 'Not Found',
					arrayBuffer: new ArrayBuffer(0),
					json: null,
				} as never
			}
			if (
				method === 'PROPFIND' &&
				depth === '1' &&
				param.url.includes(`/notes/${encodedLockedDir}`)
			) {
				return {
					status: 207,
					headers: { 'content-type': 'application/xml' },
					text: `<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:"><d:response><d:href>/dav${REMOTE_BASE_DIR}notes/${encodedLockedDir}</d:href><d:propstat><d:prop><d:getetag/></d:prop><d:status>HTTP/1.1 403 Forbidden</d:status></d:propstat></d:response></d:multistatus>`,
					arrayBuffer: new ArrayBuffer(0),
					json: null,
				} as never
			}
			return await world.remote.handleRequestUrl(req)
		}

		const nestedRel = `${lockedDirRel}/sub/remote.md`
		world.remote.seedFile(`${REMOTE_BASE_DIR}${nestedRel}`, 'nested note')
		world.remote.forceDeltaResetOnNextCall = true
		expect(
			(await runSync(world, { requestUrlHandler: handler })).completed,
		).toBe(true)
		const { value: afterFailure } = await world.storage.traversal.read()
		expect(afterFailure?.unreadablePaths).toEqual([
			{
				path: `${REMOTE_BASE_DIR}${lockedDirRel}`,
				operation: 'list',
				status: 'HTTP/1.1 403 Forbidden',
			},
		])

		world.clock.advance(2_000)
		world.remote.seedFile(triggerAbs, 'trigger v2 🌱')
		inject404 = true
		const result = await runSync(world, { requestUrlHandler: handler })
		expect(result).toMatchObject({ completed: true, failedCount: 0 })
		expect(world.vault.readTextDirect(lockedFileRel)).toBe(protectedContent)
		expect(world.vault.readTextDirect(triggerRel)).toBe('trigger v2 🌱')
		const { value: afterReconcile } = await world.storage.traversal.read()
		expect(afterReconcile?.unreadablePaths).toEqual([
			{
				path: `${REMOTE_BASE_DIR}${lockedDirRel}`,
				operation: 'list',
				status: 'HTTP/1.1 403 Forbidden',
			},
		])
		expect(world.vault.readTextDirect(nestedRel)).toBeUndefined()

		// A single 404 during a permission check is not evidence of deletion.
		world.remote.addFault({ op: 'propfind', onCall: 1, error: { status: 404 } })
		expect((await runSync(world)).completed).toBe(true)
		expect(world.vault.readTextDirect(lockedFileRel)).toBe(protectedContent)
		expect(
			(await world.storage.traversal.read()).value?.unreadablePaths,
		).toMatchObject([
			{ path: `${REMOTE_BASE_DIR}${lockedDirRel}`, operation: 'list' },
		])

		world.remote.clearOps()
		expect((await runSync(world)).completed).toBe(true)
		expect(world.vault.readTextDirect(nestedRel)).toBe('nested note')
		expect(
			world.remote.ops
				.filter(({ op }) => op === 'propfind')
				.map(({ path }) => path),
		).toEqual([
			`${REMOTE_BASE_DIR}${lockedDirRel}`,
			`${REMOTE_BASE_DIR}${lockedDirRel}/sub`,
		])
		expect(
			(await world.storage.traversal.read()).value?.unreadablePaths,
		).toBeUndefined()
		await assertRecordsHonest(world)
	})

	it('isolates file/folder type conflicts without clobbering either side while syncing unrelated files', async () => {
		const world = createSyncWorld({ policy: SyncPolicy.TwoWay })
		const localFile = '项目/草稿-🌿'
		const localDir = '合集-📦'
		const localChild = `${localDir}/子项.md`
		const remoteChild = `${localFile}/云端项.md`
		const unrelated = '正常笔记-🌱.md'
		world.vault.seedFile(localFile, '本地文件 🌱')
		world.vault.seedFile(localChild, '本地子项 📘')
		world.vault.seedFile(unrelated, '普通内容 🚀')
		world.remote.seedDir(`${REMOTE_BASE_DIR}${localFile}`)
		world.remote.seedFile(`${REMOTE_BASE_DIR}${remoteChild}`, '云端子项 🌿')
		world.remote.seedFile(`${REMOTE_BASE_DIR}${localDir}`, '云端文件 📦')

		const result = await runSync(world)
		expect(result.completed).toBe(true)
		expect(world.vault.nodes.get(localFile)?.kind).toBe('file')
		expect(world.vault.nodes.get(localDir)?.kind).toBe('folder')
		expect(world.vault.readTextDirect(localFile)).toBe('本地文件 🌱')
		expect(world.vault.readTextDirect(localChild)).toBe('本地子项 📘')
		expect(world.remote.nodes.get(`${REMOTE_BASE_DIR}${localFile}`)?.kind).toBe(
			'dir',
		)
		expect(world.remote.nodes.get(`${REMOTE_BASE_DIR}${localDir}`)?.kind).toBe(
			'file',
		)
		expect(
			decoder.decode(
				world.remote.readBytesDirect(`${REMOTE_BASE_DIR}${remoteChild}`),
			),
		).toBe('云端子项 🌿')
		expect(
			decoder.decode(
				world.remote.readBytesDirect(`${REMOTE_BASE_DIR}${localDir}`),
			),
		).toBe('云端文件 📦')
		expect(world.vault.readTextDirect(unrelated)).toBe('普通内容 🚀')
		expect(
			decoder.decode(
				world.remote.readBytesDirect(`${REMOTE_BASE_DIR}${unrelated}`),
			),
		).toBe('普通内容 🚀')
	})

	it('preserves cross-side case and Unicode-normalization path collisions without clobbering either spelling', async () => {
		const world = createSyncWorld({ policy: SyncPolicy.TwoWay })
		const localCase = '笔记/draft-🌿.md'
		const remoteCase = '笔记/Draft-🌿.md'
		const localUnicode = '资料/caf\u00e9-📘.md'
		const remoteUnicode = '资料/cafe\u0301-📘.md'
		const unrelated = '安全笔记-🌱.md'
		world.vault.seedFile(localCase, '本地小写 🌱')
		world.vault.seedFile(localUnicode, '本地预组合 📘')
		world.vault.seedFile(unrelated, '安全内容 🌿')
		world.remote.seedFile(`${REMOTE_BASE_DIR}${remoteCase}`, '云端大写 📘')
		world.remote.seedFile(`${REMOTE_BASE_DIR}${remoteUnicode}`, '云端分解 🚀')

		const result = await runSync(world)
		expect(result.completed).toBe(true)
		expect(world.vault.readTextDirect(localCase)).toBe('本地小写 🌱')
		expect(world.vault.readTextDirect(localUnicode)).toBe('本地预组合 📘')
		expect(
			decoder.decode(
				world.remote.readBytesDirect(`${REMOTE_BASE_DIR}${remoteCase}`),
			),
		).toBe('云端大写 📘')
		expect(
			decoder.decode(
				world.remote.readBytesDirect(`${REMOTE_BASE_DIR}${remoteUnicode}`),
			),
		).toBe('云端分解 🚀')
		expect(world.vault.readTextDirect(remoteCase)).toBeUndefined()
		expect(world.vault.readTextDirect(remoteUnicode)).toBeUndefined()
		expect(
			world.remote.readBytesDirect(`${REMOTE_BASE_DIR}${localCase}`),
		).toBeUndefined()
		expect(
			world.remote.readBytesDirect(`${REMOTE_BASE_DIR}${localUnicode}`),
		).toBeUndefined()
		expect(world.vault.readTextDirect(unrelated)).toBe('安全内容 🌿')
		expect(
			decoder.decode(
				world.remote.readBytesDirect(`${REMOTE_BASE_DIR}${unrelated}`),
			),
		).toBe('安全内容 🌿')
		expect(await world.syncRecord.getRecord(localCase)).toBeUndefined()
		expect(await world.syncRecord.getRecord(remoteCase)).toBeUndefined()
	})

	it('blocks deleting an ancestor folder that contains a type-colliding path', async () => {
		const world = createSyncWorld({ policy: SyncPolicy.TwoWay })
		const ancestor = '归档-📦'
		const colliding = `${ancestor}/条目-🌿`
		const unrelated = '其他笔记.md'
		world.vault.seedFile(colliding, '本地条目 🌱')
		world.vault.seedFile(unrelated, '其他内容 📘')
		world.remote.seedDir(`${REMOTE_BASE_DIR}${colliding}`)
		world.remote.seedFile(
			`${REMOTE_BASE_DIR}${ancestor}/云端.md`,
			'云端内容 🌿',
		)

		const result = await runSync(world)
		expect(result.completed).toBe(true)
		expect(world.vault.nodes.get(ancestor)?.kind).toBe('folder')
		expect(world.vault.readTextDirect(colliding)).toBe('本地条目 🌱')
		expect(world.remote.nodes.get(`${REMOTE_BASE_DIR}${ancestor}`)?.kind).toBe(
			'dir',
		)
		expect(world.vault.readTextDirect(unrelated)).toBe('其他内容 📘')
		expect(
			decoder.decode(
				world.remote.readBytesDirect(`${REMOTE_BASE_DIR}${unrelated}`),
			),
		).toBe('其他内容 📘')
	})
})
