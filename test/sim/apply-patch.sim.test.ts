import * as fc from 'fast-check'
import type { App } from 'obsidian'
import { describe, expect, it, vi } from 'vitest'
import { decodeReversibleFileSnapshot } from '~/ai/chat/messages/reversible-content'
import type { ReversibleToolOp } from '~/migrations/versioned-types'
import { applyHunks, applyPatchTool, parsePatch } from '~/ai/tools/apply-patch'
import { createFragmentReadTracker } from '~/ai/tools/file-operation'
import { MemoryVault } from '../harness/memory-vault'
import { simParams } from '../harness/sim-config'

function createTestReadTracker(readPaths: string[] = []) {
	return createFragmentReadTracker({
		readVaultPaths: [...readPaths],
	})
}

const createReadTracker = createTestReadTracker

const LINE_POOL = [
	'alpha',
	'beta',
	'gamma',
	'中文行一',
	'中性条目 🌱',
	'复合表情 👨‍👩‍👧‍👦 校验',
	'## Section 章节',
	'- bullet item',
	'const x = 1 + 2',
	'',
]

function buildUniqueLines(count: number, seedPrefix: string): string[] {
	return Array.from(
		{ length: count },
		(_, index) =>
			`${seedPrefix}-${index}: ${LINE_POOL[index % LINE_POOL.length]}`,
	)
}

function buildUpdatePatch(
	path: string,
	beforeLines: readonly string[],
	start: number,
	deleteCount: number,
	insertedLines: readonly string[],
): string {
	const ctxBeforeStart = Math.max(0, start - 2)
	const ctxAfterEnd = Math.min(beforeLines.length, start + deleteCount + 2)
	const hunkLines: string[] = []
	for (let i = ctxBeforeStart; i < start; i += 1) {
		hunkLines.push(` ${beforeLines[i]}`)
	}
	for (let i = start; i < start + deleteCount; i += 1) {
		hunkLines.push(`-${beforeLines[i]}`)
	}
	for (const line of insertedLines) {
		hunkLines.push(`+${line}`)
	}
	for (let i = start + deleteCount; i < ctxAfterEnd; i += 1) {
		hunkLines.push(` ${beforeLines[i]}`)
	}
	return [
		'*** Begin Patch',
		`*** Update File: ${path}`,
		'@@',
		...hunkLines,
		'*** End Patch',
	].join('\n')
}

describe('apply-patch property-based & adversarial fuzzing', () => {
	it('round-trips arbitrary valid patches byte-exactly across LF/CRLF, EOF newline, CJK, and Emoji', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 18 }),
				fc.nat(100),
				fc.nat(5),
				fc.array(fc.constantFrom(...LINE_POOL), { minLength: 0, maxLength: 5 }),
				fc.constantFrom('\n', '\r\n'),
				fc.boolean(),
				(lineCount, rawStart, rawDelCount, inserted, eol, finalNewline) => {
					const beforeLines = buildUniqueLines(lineCount, 'L')
					const start = rawStart % lineCount
					const deleteCount = Math.min(rawDelCount, lineCount - start)
					// Skip no-op empty hunk when nothing is deleted and nothing inserted and no context
					fc.pre(deleteCount > 0 || inserted.length > 0)

					const before = beforeLines.join(eol) + (finalNewline ? eol : '')
					const expectedEol = before.includes('\r\n') ? '\r\n' : '\n'
					const expectedLines = [
						...beforeLines.slice(0, start),
						...inserted,
						...beforeLines.slice(start + deleteCount),
					]
					const expected =
						expectedLines.length === 0
							? ''
							: expectedLines.join(expectedEol) +
								(finalNewline ? expectedEol : '')

					const patchText = buildUpdatePatch(
						'notes/补丁验证🌱.md',
						beforeLines,
						start,
						deleteCount,
						inserted,
					)
					const operations = parsePatch(patchText)
					expect(operations).toHaveLength(1)
					expect(operations[0].kind).toBe('update')
					if (operations[0].kind === 'update') {
						const actual = applyHunks(
							before,
							operations[0].hunks,
							operations[0].path,
						)
						expect(actual).toBe(expected)
					}
				},
			),
			simParams(80, 201),
		)
	})

	it('rejects malformed, truncated, and ambiguous patches without corrupting existing files', async () => {
		const malformedPatches = [
			'',
			'not a patch',
			'*** Begin Patch\n*** End Patch',
			'*** Begin Patch\n*** Add File: a.md\nmissing-plus\n*** End Patch',
			'*** Begin Patch\n*** Update File: note.md\n@@\n*** End Patch',
			'*** Begin Patch\n*** Update File: note.md\n@@\n!bad-prefix\n*** End Patch',
			'*** Begin Patch\n*** Update File: note.md\n*** End Patch',
			'*** Begin Patch\n*** Update File: note.md\n@@\n-nonexistent line\n+replacement\n*** End Patch',
			// Truncated (missing End Patch)
			'*** Begin Patch\n*** Update File: note.md\n@@\n-dup\n+changed',
			// Ambiguous context (matches twice)
			'*** Begin Patch\n*** Update File: note.md\n@@\n-dup\n+changed\n*** End Patch',
		]

		const vault = new MemoryVault()
		const original = 'dup\nmiddle\ndup\n'
		vault.seedFile('note.md', original)
		const readTracker = createTestReadTracker(['note.md'])

		for (const badPatch of malformedPatches) {
			await expect(
				applyPatchTool.execute!(
					{ purpose: 'Test malformed patch rejection', patch: badPatch },
					{
						toolCallId: 'fuzz-bad',
						messages: [],
						context: {
							app: vault.app as never,
							readTracker,
						},
					},
				),
			).rejects.toThrow()
			expect(vault.readTextDirect('note.md')).toBe(original)
		}
	})

	it('blocks path traversal and illegal characters before touching the vault', async () => {
		const maliciousPaths = [
			'../escape.md',
			'../../etc/passwd',
			'notes/../../escape.md',
			'notes/bad\u0000name.md',
			'notes\\windows\\escape.md',
			'.',
			'..',
		]

		const vault = new MemoryVault()
		vault.seedFile('safe/笔记🌱.md', 'untouched\n')
		vault.clearMutations()

		for (const maliciousPath of maliciousPaths) {
			const patch = [
				'*** Begin Patch',
				`*** Add File: ${maliciousPath}`,
				'+pwned',
				'*** End Patch',
			].join('\n')

			await expect(
				applyPatchTool.execute!(
					{ purpose: 'Reject path traversal', patch },
					{
						toolCallId: 'fuzz-traversal',
						messages: [],
						context: {
							app: vault.app as never,
							readTracker: createTestReadTracker(),
						},
					},
				),
			).rejects.toThrow()
		}

		expect(vault.mutations).toHaveLength(0)
		expect(vault.readTextDirect('safe/笔记🌱.md')).toBe('untouched\n')
	})

	it('atomically validates multi-file patches so a late failure never partially writes earlier files', async () => {
		const vault = new MemoryVault()
		vault.seedFile('a.md', 'line-a\n')
		vault.seedFile('b.md', 'line-b\n')
		const readTracker = createTestReadTracker(['a.md', 'b.md'])
		vault.clearMutations()

		const patch = [
			'*** Begin Patch',
			'*** Add File: created-early.md',
			'+should never land',
			'*** Update File: a.md',
			'@@',
			'-line-a',
			'+line-a-modified',
			'*** Update File: b.md',
			'@@',
			'-missing-context',
			'+broken',
			'*** End Patch',
		].join('\n')

		await expect(
			applyPatchTool.execute!(
				{ purpose: 'Verify atomic planning before writes', patch },
				{
					toolCallId: 'fuzz-atomic',
					messages: [],
					context: {
						app: vault.app as never,
						readTracker,
					},
				},
			),
		).rejects.toThrow()

		expect(vault.mutations).toHaveLength(0)
		expect(vault.readTextDirect('created-early.md')).toBeUndefined()
		expect(vault.readTextDirect('a.md')).toBe('line-a\n')
		expect(vault.readTextDirect('b.md')).toBe('line-b\n')
	})
	it('does not scan the vault index or .agents directory when applying a patch', async () => {
		const mem = new MemoryVault({ name: 'DirectPatchVault' })
		mem.seedFile('notes/文档🌱.md', '第一行\n旧内容\n第三行\n')
		mem.seedFile('.agents/nutstore-sync/sessions/s1.json', '{"id":"s1"}')
		mem.seedFile('.agents/skills/demo/SKILL.md', '---\nname: demo\n---\n')

		const app = mem.app as unknown as App
		const listSpy = vi.spyOn(app.vault.adapter, 'list')
		const allLoadedSpy = vi.spyOn(app.vault, 'getAllLoadedFiles')

		const patch = [
			'*** Begin Patch',
			'*** Update File: notes/文档🌱.md',
			'@@',
			' 第一行',
			'-旧内容',
			'+新内容 🚀',
			' 第三行',
			'*** End Patch',
		].join('\n')

		const result = await applyPatchTool.execute!(
			{ purpose: '更新中性笔记 🌱', patch },
			{
				toolCallId: 'patch-no-scan',
				messages: [],
				context: {
					app,
					readTracker: createReadTracker(['notes/文档🌱.md']),
				},
			},
		)

		expect(result).toEqual({ applied: true, files: ['notes/文档🌱.md'] })
		expect(mem.readTextDirect('notes/文档🌱.md')).toBe(
			'第一行\n新内容 🚀\n第三行\n',
		)
		expect(listSpy).not.toHaveBeenCalled()
		expect(allLoadedSpy).not.toHaveBeenCalled()
	})

	it('records minimal net reversible operations when updating and moving a file', async () => {
		const mem = new MemoryVault({ name: 'UpdateMoveVault' })
		const original = '标题：旧文档 🌱\n第二行\n'
		mem.seedFile('notes/旧路径🌱.md', original)
		const app = mem.app as unknown as App
		let recorded: ReversibleToolOp[] = []

		const patch = [
			'*** Begin Patch',
			'*** Update File: notes/旧路径🌱.md',
			'*** Move to: archive/新路径🌿.md',
			'@@',
			'-标题：旧文档 🌱',
			'+标题：新文档 🌿',
			' 第二行',
			'*** End Patch',
		].join('\n')

		const result = await applyPatchTool.execute!(
			{ purpose: '更新并归档笔记 🌿', patch },
			{
				toolCallId: 'patch-move',
				messages: [],
				context: {
					app,
					readTracker: createReadTracker(['notes/旧路径🌱.md']),
					recordMetadata: (_id, metadata) => {
						recorded = metadata.reversibleOps ?? []
					},
				},
			},
		)

		expect(result).toEqual({
			applied: true,
			files: ['notes/旧路径🌱.md', 'archive/新路径🌿.md'],
		})
		expect(mem.readTextDirect('notes/旧路径🌱.md')).toBeUndefined()
		expect(mem.readTextDirect('archive/新路径🌿.md')).toBe(
			'标题：新文档 🌿\n第二行\n',
		)

		const deletedOp = recorded.find(
			(op) => op.operation === 'delete' && op.vaultPath === 'notes/旧路径🌱.md',
		)
		const createdOp = recorded.find(
			(op) =>
				op.operation === 'create' && op.vaultPath === 'archive/新路径🌿.md',
		)
		expect(deletedOp).toBeDefined()
		expect(createdOp).toBeDefined()
		if (deletedOp?.operation === 'delete' && deletedOp.before.kind === 'file') {
			const beforeBytes = await decodeReversibleFileSnapshot(deletedOp.before)
			expect(new TextDecoder('utf-8').decode(beforeBytes)).toBe(original)
		}
		if (createdOp?.operation === 'create' && createdOp.after?.kind === 'file') {
			const afterBytes = await decodeReversibleFileSnapshot(createdOp.after)
			expect(new TextDecoder('utf-8').decode(afterBytes)).toBe(
				'标题：新文档 🌿\n第二行\n',
			)
		}
	})

	it('reports fileNotFound when patching a missing file that was previously marked read', async () => {
		const mem = new MemoryVault({ name: 'MissingPatchVault' })
		const patch = [
			'*** Begin Patch',
			'*** Update File: notes/不存在🌱.md',
			'@@',
			'-a',
			'+b',
			'*** End Patch',
		].join('\n')

		await expect(
			applyPatchTool.execute!(
				{ purpose: '验证缺失文件报错', patch },
				{
					toolCallId: 'patch-missing',
					messages: [],
					context: {
						app: mem.app as unknown as App,
						readTracker: createReadTracker(['notes/不存在🌱.md']),
					},
				},
			),
		).rejects.toThrow(/notes\/不存在🌱\.md/)
	})

	it('adds, updates, moves, and deletes files inside hidden directories', async () => {
		const mem = new MemoryVault({ name: 'HiddenDirPatchVault' })
		mem.seedFile('.hidden/已有文档🌿.md', '第一行\n旧段落 🌱\n')
		mem.seedFile('.hidden/待删文档🗑️.md', '临时草稿\n')
		const app = mem.app as unknown as App
		let recorded: ReversibleToolOp[] = []

		const patch = [
			'*** Begin Patch',
			'*** Add File: .hidden/嵌套目录📁/新建笔记🌱.md',
			'+标题：隐藏目录新建文档 🌱',
			'+第二行中性内容',
			'*** Update File: .hidden/已有文档🌿.md',
			'*** Move to: .agents/归档目录📦/迁移文档🌿.md',
			'@@',
			' 第一行',
			'-旧段落 🌱',
			'+新段落 🚀',
			'*** Delete File: .hidden/待删文档🗑️.md',
			'*** End Patch',
		].join('\n')

		const result = await applyPatchTool.execute!(
			{ purpose: '验证隐藏目录增删改迁', patch },
			{
				toolCallId: 'patch-hidden-dir',
				messages: [],
				context: {
					app,
					readTracker: createReadTracker([
						'.hidden/已有文档🌿.md',
						'.hidden/待删文档🗑️.md',
					]),
					recordMetadata: (_id, metadata) => {
						recorded = metadata.reversibleOps ?? []
					},
				},
			},
		)

		expect(result).toEqual({
			applied: true,
			files: [
				'.hidden/嵌套目录📁/新建笔记🌱.md',
				'.hidden/已有文档🌿.md',
				'/.agents/归档目录📦/迁移文档🌿.md',
				'.hidden/待删文档🗑️.md',
			],
		})
		expect(mem.readTextDirect('.hidden/嵌套目录📁/新建笔记🌱.md')).toBe(
			'标题：隐藏目录新建文档 🌱\n第二行中性内容\n',
		)
		expect(mem.readTextDirect('.hidden/已有文档🌿.md')).toBeUndefined()
		expect(mem.readTextDirect('.agents/归档目录📦/迁移文档🌿.md')).toBe(
			'第一行\n新段落 🚀\n',
		)
		expect(mem.readTextDirect('.hidden/待删文档🗑️.md')).toBeUndefined()
		expect(
			recorded.some(
				(op) =>
					op.operation === 'create' &&
					op.vaultPath === '.hidden/嵌套目录📁/新建笔记🌱.md',
			),
		).toBe(true)
		expect(
			recorded.some(
				(op) =>
					op.operation === 'create' &&
					op.vaultPath === '/.agents/归档目录📦/迁移文档🌿.md',
			),
		).toBe(true)
		expect(
			recorded.some(
				(op) =>
					op.operation === 'delete' && op.vaultPath === '.hidden/待删文档🗑️.md',
			),
		).toBe(true)
	})

	it('rejects duplicate raw target paths before mutating any file', async () => {
		const mem = new MemoryVault({ name: 'DuplicatePatchTargetVault' })
		mem.seedFile('notes/重复目标 🌱.md', '第一行\n旧值\n第二行\n')
		const patch = [
			'*** Begin Patch',
			'*** Update File: notes/重复目标 🌱.md',
			'@@',
			' 第一行',
			'-旧值',
			'+改一次',
			'*** Update File: notes/重复目标 🌱.md',
			'@@',
			' 改一次',
			'-第二行',
			'+改两次',
			'*** End Patch',
		].join('\n')

		await expect(
			applyPatchTool.execute!(
				{ purpose: '验证重复目标拒绝', patch },
				{
					toolCallId: 'patch-dup',
					messages: [],
					context: {
						app: mem.app as unknown as App,
						readTracker: createReadTracker(['notes/重复目标 🌱.md']),
					},
				},
			),
		).rejects.toThrow(/multiple operations target/)
		expect(mem.readTextDirect('notes/重复目标 🌱.md')).toBe(
			'第一行\n旧值\n第二行\n',
		)
	})

	it('rolls back earlier adds, updates, and deletes when a multi-file patch fails mid-apply', async () => {
		const mem = new MemoryVault({ name: 'RollbackPatchVault' })
		mem.seedFile('.hidden/保留 📝.md', '已有占位\n')
		mem.seedFile('notes/现有 📘.md', '标题\n原始内容 🌱\n')
		mem.seedFile('notes/待删 🌿.md', '保留原始内容 🧭\n')
		const app = mem.app as unknown as App
		const permissionGuard = vi.fn(async () => {})
		let guardCallsBeforeFailure = -1
		const baseWriteBinary = app.vault.adapter.writeBinary.bind(
			app.vault.adapter,
		)
		vi.spyOn(app.vault.adapter, 'writeBinary').mockImplementation(
			async (path, data, opts) => {
				if (path === '.hidden/阻塞 🚫.md') {
					guardCallsBeforeFailure = permissionGuard.mock.calls.length
					throw new Error('simulated mid-apply write failure')
				}
				return baseWriteBinary(path, data, opts)
			},
		)
		let recorded: ReversibleToolOp[] = []

		const patch = [
			'*** Begin Patch',
			'*** Add File: .hidden/新增 🌱.md',
			'+临时新建行',
			'*** Update File: notes/现有 📘.md',
			'@@',
			' 标题',
			'-原始内容 🌱',
			'+已修改但应回滚 🚀',
			'*** Delete File: notes/待删 🌿.md',
			'*** Add File: .hidden/阻塞 🚫.md',
			'+触发失败',
			'*** End Patch',
		].join('\n')

		await expect(
			applyPatchTool.execute!(
				{ purpose: '验证多文件原子回滚 🌱', patch },
				{
					toolCallId: 'patch-rollback',
					messages: [],
					context: {
						app,
						permissionGuard,
						readTracker: createReadTracker([
							'notes/现有 📘.md',
							'notes/待删 🌿.md',
						]),
						recordMetadata: (_id, metadata) => {
							recorded = metadata.reversibleOps ?? []
						},
					},
				},
			),
		).rejects.toThrow('simulated mid-apply write failure')

		expect(mem.readTextDirect('.hidden/新增 🌱.md')).toBeUndefined()
		expect(mem.readTextDirect('notes/现有 📘.md')).toBe('标题\n原始内容 🌱\n')
		expect(mem.readTextDirect('notes/待删 🌿.md')).toBe('保留原始内容 🧭\n')
		expect(mem.readTextDirect('.hidden/阻塞 🚫.md')).toBeUndefined()
		// Forward writes/deletes may prompt permissionGuard; rollback itself must not re-prompt.
		expect(guardCallsBeforeFailure).toBeGreaterThan(0)
		expect(permissionGuard).toHaveBeenCalledTimes(guardCallsBeforeFailure)
		expect(recorded).toEqual([])
	})
})
