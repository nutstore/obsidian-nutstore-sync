import { describe, expect, it } from 'vitest'
import { resolveAutoMerge } from '../merge-utils'
import { canvasMergeEngine } from './canvas-merge'

function json(value: unknown): string {
	return `${JSON.stringify(value, null, 2)}\n`
}

describe('canvasMergeEngine (JSON Canvas 1.0)', () => {
	const canvasPath = '画布/白板-🎨.canvas'

	it('merges disjoint node/edge additions, deletions, and independent fields on the same node', () => {
		const base = json({
			nodes: [
				{
					id: 'n1',
					type: 'text',
					x: 0,
					y: 0,
					width: 240,
					height: 80,
					text: '标题\n正文\n结尾',
				},
				{
					id: 'n2',
					type: 'text',
					x: 300,
					y: 0,
					width: 200,
					height: 60,
					text: '旧卡片',
				},
			],
			edges: [{ id: 'e1', fromNode: 'n1', toNode: 'n2' }],
		})
		const local = json({
			nodes: [
				{
					id: 'n1',
					type: 'text',
					x: 40,
					y: 20,
					width: 240,
					height: 80,
					text: '本地标题 🌿\n正文\n结尾',
				},
				{
					id: 'n3',
					type: 'text',
					x: 500,
					y: 100,
					width: 200,
					height: 60,
					text: '本地新增 🌱',
				},
			],
			edges: [{ id: 'e2', fromNode: 'n1', toNode: 'n3' }],
		})
		const remote = json({
			nodes: [
				{
					id: 'n1',
					type: 'text',
					x: 0,
					y: 0,
					width: 240,
					height: 80,
					text: '标题\n正文\n远端结尾 📘',
				},
				{
					id: 'n2',
					type: 'text',
					x: 300,
					y: 0,
					width: 200,
					height: 60,
					text: '旧卡片',
				},
				{
					id: 'n4',
					type: 'text',
					x: 100,
					y: 300,
					width: 200,
					height: 60,
					text: '远端新增 🚀',
				},
			],
			edges: [
				{ id: 'e1', fromNode: 'n1', toNode: 'n2' },
				{ id: 'e3', fromNode: 'n1', toNode: 'n4' },
			],
		})

		const result = resolveAutoMerge({
			filePath: canvasPath,
			baseContentText: base,
			localContentText: local,
			remoteContentText: remote,
			hasBase: true,
		})

		expect(result.success).toBe(true)
		const merged = JSON.parse(result.mergedText!)
		expect(merged.nodes).toEqual([
			{
				id: 'n1',
				type: 'text',
				x: 40,
				y: 20,
				width: 240,
				height: 80,
				text: '本地标题 🌿\n正文\n远端结尾 📘',
			},
			{
				id: 'n3',
				type: 'text',
				x: 500,
				y: 100,
				width: 200,
				height: 60,
				text: '本地新增 🌱',
			},
			{
				id: 'n4',
				type: 'text',
				x: 100,
				y: 300,
				width: 200,
				height: 60,
				text: '远端新增 🚀',
			},
		])
		expect(merged.edges).toEqual([
			{ id: 'e2', fromNode: 'n1', toNode: 'n3' },
			{ id: 'e3', fromNode: 'n1', toNode: 'n4' },
		])
	})

	it.each([
		['ab', 'ab', 'acb', 'acb'],
		['ab', 'acb', 'ab', 'acb'],
		['ab', 'axb', 'yacdbz', 'yaxcdbz'],
		['abc', 'ac', 'abxyc', 'axyc'],
		['abc', 'cab', 'axbc', 'caxb'],
		['ab', 'axcb', 'acyb', 'axcyb'],
	])(
		'preserves inserted layers for base %s, local %s and remote %s',
		(base, local, remote, expected) => {
			const nodes = (ids: string, text = 'original') =>
				[...ids].map((id) => (id === 'a' ? { id, text } : { id }))
			const result = canvasMergeEngine.merge({
				filePath: canvasPath,
				baseContentText: json({ nodes: nodes(base) }),
				localContentText: json({ nodes: nodes(local, 'edited') }),
				remoteContentText: json({ nodes: nodes(remote) }),
				hasBase: true,
			})
			expect(result.success).toBe(true)
			expect(JSON.parse(result.mergedText!).nodes).toEqual(
				nodes(expected, 'edited'),
			)
		},
	)

	it.each([
		['ba', 'acb'],
		['acb', 'abc'],
		['abc', 'acb'],
	])(
		'rejects incompatible insertion positions in %s and %s',
		(local, remote) => {
			const canvas = (ids: string) =>
				json({ nodes: [...ids].map((id) => ({ id })) })
			const result = canvasMergeEngine.merge({
				filePath: canvasPath,
				baseContentText: canvas('ab'),
				localContentText: canvas(local),
				remoteContentText: canvas(remote),
				hasBase: true,
			})
			expect(result.conflictReason).toBe('overlapping-edits')
		},
	)

	it('preserves single-side z-index reorder and rejects conflicting concurrent z-index reorders', () => {
		const nA = {
			id: 'a',
			type: 'text',
			x: 0,
			y: 0,
			width: 100,
			height: 50,
			text: '甲',
		}
		const nB = {
			id: 'b',
			type: 'text',
			x: 10,
			y: 10,
			width: 100,
			height: 50,
			text: '乙',
		}
		const nC = {
			id: 'c',
			type: 'text',
			x: 20,
			y: 20,
			width: 100,
			height: 50,
			text: '丙',
		}
		const base = json({ nodes: [nA, nB, nC], edges: [] })

		// Remote reorders z-index [c, a, b] while local edits nA.text
		const localEdit = json({
			nodes: [{ ...nA, text: '甲-本地 🌿' }, nB, nC],
			edges: [],
		})
		const remoteReorder = json({ nodes: [nC, nA, nB], edges: [] })

		const clean = canvasMergeEngine.merge({
			filePath: canvasPath,
			baseContentText: base,
			localContentText: localEdit,
			remoteContentText: remoteReorder,
			hasBase: true,
		})
		expect(clean.success).toBe(true)
		expect(
			JSON.parse(clean.mergedText!).nodes.map((n: { id: string }) => n.id),
		).toEqual(['c', 'a', 'b'])

		// Both sides reorder existing nodes differently -> conflict
		const localReorder = json({ nodes: [nB, nC, nA], edges: [] })
		const conflict = canvasMergeEngine.merge({
			filePath: canvasPath,
			baseContentText: base,
			localContentText: localReorder,
			remoteContentText: remoteReorder,
			hasBase: true,
		})
		expect(conflict.success).toBe(false)
		expect(conflict.conflictReason).toBe('overlapping-edits')
	})

	it('rejects dangling edges when one device deletes a node while the other connects an edge to it', () => {
		const n1 = {
			id: 'n1',
			type: 'text',
			x: 0,
			y: 0,
			width: 100,
			height: 50,
			text: '起点',
		}
		const n2 = {
			id: 'n2',
			type: 'text',
			x: 200,
			y: 0,
			width: 100,
			height: 50,
			text: '终点',
		}
		const base = json({ nodes: [n1, n2], edges: [] })
		const localDeletedNode = json({ nodes: [n1], edges: [] })
		const remoteAddedEdge = json({
			nodes: [n1, n2],
			edges: [{ id: 'e-new', fromNode: 'n1', toNode: 'n2' }],
		})

		const result = canvasMergeEngine.merge({
			filePath: canvasPath,
			baseContentText: base,
			localContentText: localDeletedNode,
			remoteContentText: remoteAddedEdge,
			hasBase: true,
		})
		expect(result.success).toBe(false)
		expect(result.conflictReason).toBe('overlapping-edits')
	})

	it('short-circuits semantically identical canvases regardless of formatting and rejects missing base or invalid JSON', () => {
		const compact =
			'{"nodes":[{"id":"n1","type":"text","x":0,"y":0,"width":100,"height":50,"text":"同内容 🌱"}],"edges":[]}'
		const pretty = json({
			nodes: [
				{
					id: 'n1',
					type: 'text',
					x: 0,
					y: 0,
					width: 100,
					height: 50,
					text: '同内容 🌱',
				},
			],
			edges: [],
		})
		expect(
			canvasMergeEngine.merge({
				filePath: canvasPath,
				baseContentText: '',
				localContentText: compact,
				remoteContentText: pretty,
				hasBase: false,
			}),
		).toEqual({ success: true, isIdentical: true })

		const noBase = canvasMergeEngine.merge({
			filePath: canvasPath,
			baseContentText: '',
			localContentText: compact,
			remoteContentText: json({ nodes: [], edges: [] }),
			hasBase: false,
		})
		expect(noBase.success).toBe(false)
		expect(noBase.conflictReason).toBe('missing-base')

		const badJson = canvasMergeEngine.merge({
			filePath: canvasPath,
			baseContentText: compact,
			localContentText: '{not-valid',
			remoteContentText: compact,
			hasBase: true,
		})
		expect(badJson.success).toBe(false)
		expect(badJson.conflictReason).toBe('invalid-syntax')
	})
})
