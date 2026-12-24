import { isEqual } from 'es-toolkit/compat'
import { classifyPath } from '../path-classifier'
import { detectJsonIndent, isPlainObject } from './json-utils'
import type { JsonValue } from '~/migrations/versioned-types'
import { diff3Segments } from './line-diff3'
import type {
	IntelligentMergeParams,
	IntelligentMergeResult,
	MergeEngine,
} from './types'

interface CanvasNode {
	id: string
	[key: string]: JsonValue
}

interface CanvasEdge {
	id: string
	fromNode: string
	toNode: string
	[key: string]: JsonValue
}

interface CanvasDocument {
	nodes: CanvasNode[]
	edges: CanvasEdge[]
	extras: Record<string, JsonValue>
	hasNodesKey: boolean
	hasEdgesKey: boolean
}

const MISSING = Symbol('missing-canvas-field')
type Missing = typeof MISSING

function parseCanvasDocument(text: string): CanvasDocument | null {
	let parsed: unknown
	try {
		parsed = JSON.parse(text)
	} catch {
		return null
	}
	if (!isPlainObject(parsed)) {
		return null
	}

	const hasNodesKey = Object.hasOwn(parsed, 'nodes')
	const hasEdgesKey = Object.hasOwn(parsed, 'edges')
	const rawNodes = hasNodesKey ? parsed.nodes : []
	const rawEdges = hasEdgesKey ? parsed.edges : []
	if (!Array.isArray(rawNodes) || !Array.isArray(rawEdges)) {
		return null
	}

	const nodes: CanvasNode[] = []
	const nodeIds = new Set<string>()
	for (const item of rawNodes) {
		if (
			!isPlainObject(item) ||
			typeof item.id !== 'string' ||
			item.id.length === 0 ||
			nodeIds.has(item.id)
		) {
			return null
		}
		nodeIds.add(item.id)
		nodes.push(item as CanvasNode)
	}

	const edges: CanvasEdge[] = []
	const edgeIds = new Set<string>()
	for (const item of rawEdges) {
		if (
			!isPlainObject(item) ||
			typeof item.id !== 'string' ||
			item.id.length === 0 ||
			typeof item.fromNode !== 'string' ||
			typeof item.toNode !== 'string' ||
			edgeIds.has(item.id)
		) {
			return null
		}
		edgeIds.add(item.id)
		edges.push(item as CanvasEdge)
	}

	const extras: Record<string, JsonValue> = Object.create(null)
	for (const key of Object.keys(parsed)) {
		if (key !== 'nodes' && key !== 'edges') {
			extras[key] = parsed[key]
		}
	}

	return { nodes, edges, extras, hasNodesKey, hasEdgesKey }
}

function mergeStrictFieldValue(
	baseVal: JsonValue | Missing,
	localVal: JsonValue | Missing,
	remoteVal: JsonValue | Missing,
	allowCleanTextMerge: boolean,
): { ok: true; value: JsonValue | Missing } | { ok: false } {
	if (localVal === MISSING && remoteVal === MISSING) {
		return { ok: true, value: MISSING }
	}
	if (
		localVal !== MISSING &&
		remoteVal !== MISSING &&
		isEqual(localVal, remoteVal)
	) {
		return { ok: true, value: localVal }
	}
	if (
		(localVal === MISSING && baseVal === MISSING) ||
		(localVal !== MISSING && baseVal !== MISSING && isEqual(localVal, baseVal))
	) {
		return { ok: true, value: remoteVal }
	}
	if (
		(remoteVal === MISSING && baseVal === MISSING) ||
		(remoteVal !== MISSING &&
			baseVal !== MISSING &&
			isEqual(remoteVal, baseVal))
	) {
		return { ok: true, value: localVal }
	}

	if (
		allowCleanTextMerge &&
		typeof baseVal === 'string' &&
		typeof localVal === 'string' &&
		typeof remoteVal === 'string'
	) {
		const { conflict, segments } = diff3Segments(localVal, baseVal, remoteVal, {
			excludeFalseConflicts: true,
			stringSeparator: '\n',
		})
		if (!conflict) {
			const lines: string[] = []
			for (const seg of segments) {
				if (seg.kind !== 'conflict') {
					for (let i = 0; i < seg.lines.length; i += 1) {
						lines.push(seg.lines[i])
					}
				}
			}
			return { ok: true, value: lines.join('\n') }
		}
	}

	return { ok: false }
}

function mergeCanvasRecord<T extends { id: string; [key: string]: JsonValue }>(
	baseRec: T,
	localRec: T,
	remoteRec: T,
	cleanTextFields: ReadonlySet<string>,
): T | null {
	const keys = new Set([
		...Object.keys(baseRec),
		...Object.keys(localRec),
		...Object.keys(remoteRec),
	])
	const merged: Record<string, JsonValue> = Object.create(null)
	for (const key of keys) {
		const res = mergeStrictFieldValue(
			Object.hasOwn(baseRec, key) ? baseRec[key] : MISSING,
			Object.hasOwn(localRec, key) ? localRec[key] : MISSING,
			Object.hasOwn(remoteRec, key) ? remoteRec[key] : MISSING,
			cleanTextFields.has(key),
		)
		if (!res.ok) {
			return null
		}
		if (res.value !== MISSING) {
			merged[key] = res.value
		}
	}
	return merged as T
}

function mergeIdArray<T extends { id: string; [key: string]: JsonValue }>(
	baseArr: readonly T[],
	localArr: readonly T[],
	remoteArr: readonly T[],
	cleanTextFields: ReadonlySet<string>,
	preserveOrderStrictly: boolean,
): T[] | null {
	const baseMap = new Map(baseArr.map((item) => [item.id, item]))
	const localMap = new Map(localArr.map((item) => [item.id, item]))
	const remoteMap = new Map(remoteArr.map((item) => [item.id, item]))

	const allIds = new Set([
		...baseMap.keys(),
		...localMap.keys(),
		...remoteMap.keys(),
	])
	const mergedById = new Map<string, T>()

	for (const id of allIds) {
		const baseItem = baseMap.get(id)
		const localItem = localMap.get(id)
		const remoteItem = remoteMap.get(id)

		if (localItem && remoteItem && isEqual(localItem, remoteItem)) {
			mergedById.set(id, localItem)
			continue
		}
		if (!localItem && !remoteItem) {
			continue
		}

		if (baseItem) {
			const localUnchanged =
				localItem !== undefined && isEqual(localItem, baseItem)
			const remoteUnchanged =
				remoteItem !== undefined && isEqual(remoteItem, baseItem)

			if (localUnchanged) {
				if (remoteItem) mergedById.set(id, remoteItem)
				continue
			}
			if (remoteUnchanged) {
				if (localItem) mergedById.set(id, localItem)
				continue
			}
			// Both modified, or one modified and the other deleted.
			if (!localItem || !remoteItem) {
				return null
			}
			const mergedItem = mergeCanvasRecord(
				baseItem,
				localItem,
				remoteItem,
				cleanTextFields,
			)
			if (!mergedItem) {
				return null
			}
			mergedById.set(id, mergedItem)
			continue
		}

		// Neither was in base: added on one or both sides.
		if (localItem && remoteItem) {
			// Same new ID with different contents is a real conflict.
			return null
		}
		const added = localItem ?? remoteItem
		if (added) {
			mergedById.set(id, added)
		}
	}

	const survivingBaseOrder = baseArr
		.map((item) => item.id)
		.filter((id) => mergedById.has(id))
	const localSurvivingBaseOrder = localArr
		.map((item) => item.id)
		.filter((id) => baseMap.has(id) && mergedById.has(id))
	const remoteSurvivingBaseOrder = remoteArr
		.map((item) => item.id)
		.filter((id) => baseMap.has(id) && mergedById.has(id))

	const localReordered = !isEqual(localSurvivingBaseOrder, survivingBaseOrder)
	const remoteReordered = !isEqual(remoteSurvivingBaseOrder, survivingBaseOrder)

	if (
		preserveOrderStrictly &&
		localReordered &&
		remoteReordered &&
		!isEqual(localSurvivingBaseOrder, remoteSurvivingBaseOrder)
	) {
		// Conflicting z-index reorders on existing canvas nodes.
		return null
	}

	const primarySource =
		remoteReordered && !localReordered ? remoteArr : localArr
	const secondarySource = primarySource === localArr ? remoteArr : localArr

	// Insert each run before its next surviving shared layer. Additions from
	// the primary side keep precedence within the same gap.
	const positions = new Map(primarySource.map(({ id }, index) => [id, index]))
	const before = new Map<string, T[]>()
	let pending: T[] = []
	let previous = -1
	let sharedInsertion = -1
	for (const { id } of secondarySource) {
		const merged = mergedById.get(id)
		if (!merged) continue
		const position = positions.get(id)
		if (position === undefined) {
			pending.push(merged)
			continue
		}
		if (!preserveOrderStrictly) continue
		// A node added on both sides must agree on its position relative
		// to all other shared layers, even if its fields are identical.
		if (position < sharedInsertion) return null
		if (!baseMap.has(id)) {
			if (position < previous) return null
			sharedInsertion = position
		}
		if (pending.length) {
			if (position < previous) return null
			before.set(id, pending)
			pending = []
		}
		previous = Math.max(previous, position)
	}

	const ordered: T[] = []
	for (const { id } of primarySource) {
		const merged = mergedById.get(id)
		if (!merged) continue
		for (const item of before.get(id) ?? []) ordered.push(item)
		ordered.push(merged)
	}
	for (const item of pending) ordered.push(item)

	return ordered
}

const CANVAS_NODE_TEXT_FIELDS = new Set(['text'])
const CANVAS_EDGE_TEXT_FIELDS = new Set(['label'])

export const canvasMergeEngine: MergeEngine = {
	id: 'canvas',
	match(filePath: string, configDir?: string): boolean {
		return classifyPath(filePath, configDir).kind === 'canvas'
	},
	merge({
		localContentText,
		remoteContentText,
		baseContentText,
		hasBase = true,
	}: IntelligentMergeParams): IntelligentMergeResult {
		const localDoc = parseCanvasDocument(localContentText)
		const remoteDoc = parseCanvasDocument(remoteContentText)
		if (!localDoc || !remoteDoc) {
			return {
				success: false,
				conflictReason: 'invalid-syntax',
				error: 'Invalid JSON Canvas document on local or remote',
			}
		}

		// Semantic equality short-circuit (ignores formatting/whitespace differences).
		if (
			isEqual(localDoc.nodes, remoteDoc.nodes) &&
			isEqual(localDoc.edges, remoteDoc.edges) &&
			isEqual(localDoc.extras, remoteDoc.extras)
		) {
			return { success: true, isIdentical: true }
		}

		const baseDoc = hasBase ? parseCanvasDocument(baseContentText) : null
		if (!baseDoc) {
			return {
				success: false,
				conflictReason: 'missing-base',
				error: 'Cannot cleanly 3-way merge canvas without a valid common base',
			}
		}

		const mergedNodes = mergeIdArray(
			baseDoc.nodes,
			localDoc.nodes,
			remoteDoc.nodes,
			CANVAS_NODE_TEXT_FIELDS,
			true,
		)
		if (!mergedNodes) {
			return {
				success: false,
				conflictReason: 'overlapping-edits',
				error: 'Conflicting edits or z-index reorders on canvas nodes',
			}
		}

		const mergedEdges = mergeIdArray(
			baseDoc.edges,
			localDoc.edges,
			remoteDoc.edges,
			CANVAS_EDGE_TEXT_FIELDS,
			false,
		)
		if (!mergedEdges) {
			return {
				success: false,
				conflictReason: 'overlapping-edits',
				error: 'Conflicting edits on canvas edges',
			}
		}

		// Reject dangling edges (e.g. one device deleted a node while another connected an edge to it).
		const survivingNodeIds = new Set(mergedNodes.map((node) => node.id))
		for (const edge of mergedEdges) {
			if (
				!survivingNodeIds.has(edge.fromNode) ||
				!survivingNodeIds.has(edge.toNode)
			) {
				return {
					success: false,
					conflictReason: 'overlapping-edits',
					error: `Dangling canvas edge '${edge.id}' references a removed node`,
				}
			}
		}

		const extraKeys = new Set([
			...Object.keys(baseDoc.extras),
			...Object.keys(localDoc.extras),
			...Object.keys(remoteDoc.extras),
		])
		const output: Record<string, JsonValue> = Object.create(null)
		if (
			localDoc.hasNodesKey ||
			remoteDoc.hasNodesKey ||
			mergedNodes.length > 0
		) {
			output.nodes = mergedNodes
		}
		if (
			localDoc.hasEdgesKey ||
			remoteDoc.hasEdgesKey ||
			mergedEdges.length > 0
		) {
			output.edges = mergedEdges
		}
		for (const key of extraKeys) {
			const res = mergeStrictFieldValue(
				Object.hasOwn(baseDoc.extras, key) ? baseDoc.extras[key] : MISSING,
				Object.hasOwn(localDoc.extras, key) ? localDoc.extras[key] : MISSING,
				Object.hasOwn(remoteDoc.extras, key) ? remoteDoc.extras[key] : MISSING,
				false,
			)
			if (!res.ok) {
				return {
					success: false,
					conflictReason: 'overlapping-edits',
					error: `Conflicting edits on canvas metadata key '${key}'`,
				}
			}
			if (res.value !== MISSING) {
				output[key] = res.value
			}
		}

		const trailingNewline = localContentText.endsWith('\n') ? '\n' : ''
		return {
			success: true,
			mergedText:
				JSON.stringify(output, null, detectJsonIndent(localContentText)) +
				trailingNewline,
		}
	},
}
