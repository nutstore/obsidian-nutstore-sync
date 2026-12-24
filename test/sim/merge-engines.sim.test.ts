import * as fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { canvasMergeEngine } from '~/sync/core/merge-engines/canvas-merge'
import { communityPluginsMergeEngine } from '~/sync/core/merge-engines/community-plugins-merge'
import { cleanTextMergeEngine } from '~/sync/core/merge-engines/diff3-merge'
import { jsonMergeEngine } from '~/sync/core/merge-engines/json-merge'
import { resolveAutoMerge } from '~/sync/core/merge-utils'
import { simParams } from '../harness/sim-config'

const utf8Encoder = new TextEncoder()
const utf8Decoder = new TextDecoder('utf-8', { fatal: true })

const NEUTRAL_TOKENS = [
	'alpha',
	'beta',
	'gamma',
	'delta',
	'笔记',
	'摘要',
	'条目',
	'段落',
	'🌱',
	'📘',
	'🛠️',
	'👨‍👩‍👧‍👦',
	'🏳️‍🌈',
	'42',
	'3.14',
	'-100',
	'1e5',
	'# Heading',
	'- [x] done',
	'key: value',
	'a & b < c > d',
	'',
]

function hasLoneSurrogate(value: string): boolean {
	for (let i = 0; i < value.length; i += 1) {
		const code = value.charCodeAt(i)
		if (code >= 0xd800 && code <= 0xdbff) {
			const next = value.charCodeAt(i + 1)
			if (!(next >= 0xdc00 && next <= 0xdfff)) return true
			i += 1
		} else if (code >= 0xdc00 && code <= 0xdfff) {
			return true
		}
	}
	return false
}

function assertValidUtf16(value: string): void {
	expect(hasLoneSurrogate(value)).toBe(false)
	expect(utf8Decoder.decode(utf8Encoder.encode(value))).toBe(value)
}

const lineArb = fc
	.array(fc.constantFrom(...NEUTRAL_TOKENS), { minLength: 0, maxLength: 5 })
	.map((parts) => parts.join(' '))

const docLinesArb = fc.array(lineArb, { minLength: 0, maxLength: 14 })

const lineEditOpArb = fc.oneof(
	fc.record({
		kind: fc.constant('replace' as const),
		index: fc.nat(20),
		line: lineArb,
	}),
	fc.record({
		kind: fc.constant('insert' as const),
		index: fc.nat(20),
		line: lineArb,
	}),
	fc.record({
		kind: fc.constant('delete' as const),
		index: fc.nat(20),
	}),
)

type LineEditOp =
	| { kind: 'replace'; index: number; line: string }
	| { kind: 'insert'; index: number; line: string }
	| { kind: 'delete'; index: number }

function applyLineEdits(
	baseLines: readonly string[],
	ops: readonly LineEditOp[],
): string[] {
	const lines = [...baseLines]
	for (const op of ops) {
		if (op.kind === 'insert') {
			const pos = lines.length === 0 ? 0 : op.index % (lines.length + 1)
			lines.splice(pos, 0, op.line)
		} else if (lines.length > 0) {
			const pos = op.index % lines.length
			if (op.kind === 'replace') {
				lines[pos] = op.line
			} else {
				lines.splice(pos, 1)
			}
		}
	}
	return lines
}

describe('Merge engines property-based fuzzing', () => {
	it('satisfies algebraic laws, clean-only conflict detection, and UTF-16 integrity for cleanTextMergeEngine', () => {
		fc.assert(
			fc.property(
				docLinesArb,
				fc.array(lineEditOpArb, { minLength: 0, maxLength: 5 }),
				fc.array(lineEditOpArb, { minLength: 0, maxLength: 5 }),
				fc.constantFrom('\n', '\r\n'),
				(baseLines, localOps, remoteOps, eol) => {
					const base = baseLines.join(eol)
					const local = applyLineEdits(baseLines, localOps).join(eol)
					const remote = applyLineEdits(baseLines, remoteOps).join(eol)

					// 1. One-sided local change must win verbatim
					const localOnly = cleanTextMergeEngine.merge({
						baseContentText: base,
						localContentText: local,
						remoteContentText: base,
						filePath: '笔记/sample🌱.md',
						hasBase: true,
					})
					expect(localOnly.success).toBe(true)
					expect(localOnly.isIdentical ? local : localOnly.mergedText).toBe(
						local,
					)

					// 2. One-sided remote change must win verbatim
					const remoteOnly = cleanTextMergeEngine.merge({
						baseContentText: base,
						localContentText: base,
						remoteContentText: remote,
						filePath: '笔记/sample🌱.md',
						hasBase: true,
					})
					expect(remoteOnly.success).toBe(true)
					expect(remoteOnly.isIdentical ? remote : remoteOnly.mergedText).toBe(
						remote,
					)

					// 3. Equal concurrent edits must be idempotent
					const equalBoth = cleanTextMergeEngine.merge({
						baseContentText: base,
						localContentText: local,
						remoteContentText: local,
						filePath: '笔记/sample🌱.md',
						hasBase: true,
					})
					expect(equalBoth.success).toBe(true)
					expect(equalBoth.isIdentical).toBe(true)

					// 4. General 3-way merge: either clean with valid UTF-16 & zero markers,
					//    or explicit conflict with structured conflict segments.
					const merged = cleanTextMergeEngine.merge({
						baseContentText: base,
						localContentText: local,
						remoteContentText: remote,
						filePath: '笔记/sample🌱.md',
						hasBase: true,
					})
					if (merged.success) {
						const out = merged.isIdentical ? local : merged.mergedText!
						assertValidUtf16(out)
						if (
							!base.includes('<<<<<<<') &&
							!local.includes('<<<<<<<') &&
							!remote.includes('<<<<<<<')
						) {
							expect(out).not.toContain('<<<<<<<')
							expect(out).not.toContain('>>>>>>>')
						}
					} else {
						expect(merged.conflictReason).toBe('overlapping-edits')
						expect(merged.mergedText).toBeUndefined()
						expect(
							merged.segments?.some((seg) => seg.kind === 'conflict'),
						).toBe(true)
					}
				},
			),
			simParams(60, 101),
		)
	})

	it('preserves disjoint edits cleanly across randomized CJK/Emoji text', () => {
		fc.assert(
			fc.property(
				fc.stringMatching(/^[a-zA-Z0-9\u4e00-\u9fa5]{1,12}$/),
				fc.stringMatching(/^[a-zA-Z0-9\u4e00-\u9fa5]{1,12}$/),
				fc.constantFrom('🌱', '📘', '👨‍👩‍👧‍👦', '🛠️'),
				(localTag, remoteTag, emoji) => {
					const base = [
						'# Header 标题',
						'line-top-stable',
						'middle-anchor-1',
						'middle-anchor-2',
						'middle-anchor-3',
						'line-bottom-stable',
					].join('\n')
					const local = [
						`# Header 标题 local-${localTag}-${emoji}`,
						'line-top-stable',
						'middle-anchor-1',
						'middle-anchor-2',
						'middle-anchor-3',
						'line-bottom-stable',
					].join('\n')
					const remote = [
						'# Header 标题',
						'line-top-stable',
						'middle-anchor-1',
						'middle-anchor-2',
						'middle-anchor-3',
						`line-bottom-stable remote-${remoteTag}-${emoji}`,
					].join('\n')

					const expected = [
						`# Header 标题 local-${localTag}-${emoji}`,
						'line-top-stable',
						'middle-anchor-1',
						'middle-anchor-2',
						'middle-anchor-3',
						`line-bottom-stable remote-${remoteTag}-${emoji}`,
					].join('\n')

					const res = resolveAutoMerge({
						baseContentText: base,
						localContentText: local,
						remoteContentText: remote,
						filePath: 'notes/disjoint-🌱.md',
						hasBase: true,
					})
					expect(res.success).toBe(true)
					expect(res.mergedText).toBe(expected)
					assertValidUtf16(res.mergedText!)
				},
			),
			simParams(40, 102),
		)
	})

	it('preserves algebraic 3-way set laws for communityPluginsMergeEngine and canvas node invariants for canvasMergeEngine', () => {
		const pluginIdArb = fc.constantFrom(
			'nutstore-sync',
			'plugin-alpha',
			'plugin-beta',
			'插件-甲-🌿',
			'插件-乙-📘',
			'plugin-gamma',
		)
		const setArb = fc
			.uniqueArray(pluginIdArb, { minLength: 0, maxLength: 6 })
			.map((arr) => JSON.stringify(arr))

		fc.assert(
			fc.property(setArb, setArb, setArb, (base, local, remote) => {
				const res = communityPluginsMergeEngine.merge({
					filePath: '.obsidian/community-plugins.json',
					configDir: '.obsidian',
					baseContentText: base,
					localContentText: local,
					remoteContentText: remote,
					hasBase: true,
				})
				expect(res.success).toBe(true)
				const merged: string[] = res.isIdentical
					? JSON.parse(local)
					: JSON.parse(res.mergedText!)
				// No duplicates
				expect(new Set(merged).size).toBe(merged.length)
				const baseSet = new Set<string>(JSON.parse(base))
				const localSet = new Set<string>(JSON.parse(local))
				const remoteSet = new Set<string>(JSON.parse(remote))
				// Every item added by either side must survive
				for (const id of localSet) {
					if (!baseSet.has(id)) expect(merged).toContain(id)
				}
				for (const id of remoteSet) {
					if (!baseSet.has(id)) expect(merged).toContain(id)
				}
				// Every base item removed by either side must stay removed
				for (const id of baseSet) {
					if (!localSet.has(id) || !remoteSet.has(id)) {
						expect(merged).not.toContain(id)
					}
				}
			}),
			simParams(50, 103),
		)

		// Canvas fuzz: valid merged output never contains dangling edges or duplicate IDs
		const nodeIdArb = fc.constantFrom('n1', 'n2', 'n3', 'n4')
		const canvasDocArb = fc
			.uniqueArray(nodeIdArb, { minLength: 0, maxLength: 4 })
			.chain((nodeIds) =>
				fc.record({
					nodes: fc.constant(
						nodeIds.map((id, idx) => ({
							id,
							type: 'text',
							x: idx * 100,
							y: 0,
							width: 120,
							height: 60,
							text: `卡片-${id}-🌱`,
						})),
					),
					edges:
						nodeIds.length >= 2
							? fc.constant([
									{
										id: `e-${nodeIds[0]}-${nodeIds[1]}`,
										fromNode: nodeIds[0],
										toNode: nodeIds[1],
									},
								])
							: fc.constant([]),
				}),
			)
			.map((doc) => JSON.stringify(doc))

		fc.assert(
			fc.property(
				canvasDocArb,
				canvasDocArb,
				canvasDocArb,
				(base, local, remote) => {
					const res = canvasMergeEngine.merge({
						filePath: '画布/fuzz-🎨.canvas',
						baseContentText: base,
						localContentText: local,
						remoteContentText: remote,
						hasBase: true,
					})
					if (res.success && !res.isIdentical) {
						const parsed = JSON.parse(res.mergedText!) as {
							nodes: Array<{ id: string }>
							edges: Array<{ id: string; fromNode: string; toNode: string }>
						}
						const nodeIds = new Set(parsed.nodes.map((n) => n.id))
						expect(nodeIds.size).toBe(parsed.nodes.length)
						for (const edge of parsed.edges) {
							expect(nodeIds.has(edge.fromNode)).toBe(true)
							expect(nodeIds.has(edge.toNode)).toBe(true)
						}
					}
				},
			),
			simParams(50, 105),
		)
	})

	it('maintains valid JSON, disjoint key preservation, and zero prototype pollution in jsonMergeEngine', () => {
		const jsonKeyArb = fc.constantFrom(
			'title',
			'count',
			'enabled',
			'标题',
			'标签🌱',
			'nested',
			'__proto__',
			'constructor',
			'toString',
		)
		const jsonLeafArb = fc.oneof(
			fc.string({ maxLength: 16 }),
			fc.integer({ min: -1000, max: 1000 }),
			fc.boolean(),
			fc.constant(null),
			fc.constant('中文内容 🌱'),
		)
		const jsonObjArb = fc.dictionary(jsonKeyArb, jsonLeafArb, {
			minKeys: 0,
			maxKeys: 6,
		})

		fc.assert(
			fc.property(
				jsonObjArb,
				jsonObjArb,
				jsonObjArb,
				(baseObj, localObj, remoteObj) => {
					const base = JSON.stringify(baseObj, null, 2)
					const local = JSON.stringify(localObj, null, 2)
					const remote = JSON.stringify(remoteObj, null, 2)

					const res = jsonMergeEngine.merge({
						baseContentText: base,
						localContentText: local,
						remoteContentText: remote,
						filePath: 'config/设置🌱.json',
						hasBase: true,
					})
					if (!res.success) {
						expect(res.conflictReason).toBe('overlapping-edits')
					} else {
						const parsed = JSON.parse(
							res.isIdentical ? local : res.mergedText!,
						) as Record<string, unknown>
						expect(typeof parsed).toBe('object')
					}
					expect(({} as Record<string, unknown>).polluted).toBeUndefined()
					expect(Object.prototype).not.toHaveProperty('polluted')

					const localOnly = jsonMergeEngine.merge({
						baseContentText: base,
						localContentText: local,
						remoteContentText: base,
						filePath: 'config/设置🌱.json',
						hasBase: true,
					})
					expect(
						JSON.parse(localOnly.isIdentical ? local : localOnly.mergedText!),
					).toEqual(JSON.parse(local))

					const remoteOnly = jsonMergeEngine.merge({
						baseContentText: base,
						localContentText: base,
						remoteContentText: remote,
						filePath: 'config/设置🌱.json',
						hasBase: true,
					})
					expect(
						JSON.parse(
							remoteOnly.isIdentical ? remote : remoteOnly.mergedText!,
						),
					).toEqual(JSON.parse(remote))
				},
			),
			simParams(60, 104),
		)
	})
})
