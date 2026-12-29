import { diff_match_patch } from 'diff-match-patch'
import { diffComm } from '~/sync/core/merge-engines/line-diff3'
import {
	detectLineEnding,
	parseMergeConflictDocument,
	type MergeConflictSegment,
} from '~/utils/merge-conflict-markers'

export type ConflictSegment = MergeConflictSegment
export type ConflictHunkSegment = Extract<ConflictSegment, { kind: 'hunk' }>

export interface ConflictDocument {
	eol: '\n' | '\r\n'
	segments: readonly ConflictSegment[]
	hunkCount: number
}

export type HunkChoice =
	| { kind: 'left' }
	| { kind: 'right' }
	| { kind: 'both'; order: 'left-first' | 'right-first' }
	| { kind: 'base' }
	| { kind: 'none' }
	| { kind: 'custom'; text: string }

export type HunkChoiceMap =
	| ReadonlyMap<string, HunkChoice>
	| Readonly<Record<string, HunkChoice | undefined>>

export type CommonEditMap =
	ReadonlyMap<number, string> | Readonly<Record<number, string | undefined>>

export interface InlineDiffRun {
	text: string
	changed: boolean
}

export const MAX_MARKER_INSPECT_BYTES = 2 * 1024 * 1024

const MAX_INLINE_DIFF_CHARS = 8_000
const INLINE_DIFF_TIMEOUT_SECONDS = 0.05
const INLINE_DIFF_EDIT_COST = 4
const ASCII_WORD_CHAR_RE = /^[A-Za-z0-9_]$/

const graphemeSegmenter =
	typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function'
		? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
		: null

function isExtendingCodePoint(cp: number): boolean {
	return (
		(cp >= 0x0300 && cp <= 0x036f) ||
		(cp >= 0x1ab0 && cp <= 0x1aff) ||
		(cp >= 0x1dc0 && cp <= 0x1dff) ||
		(cp >= 0x20d0 && cp <= 0x20ff) ||
		(cp >= 0xfe00 && cp <= 0xfe0f) ||
		(cp >= 0xfe20 && cp <= 0xfe2f) ||
		(cp >= 0xe0100 && cp <= 0xe01ef) ||
		(cp >= 0x1f3fb && cp <= 0x1f3ff)
	)
}

function isRegionalIndicator(cp: number): boolean {
	return cp >= 0x1f1e6 && cp <= 0x1f1ff
}

function segmentGraphemes(
	text: string,
): Array<{ segment: string; index: number }> {
	if (graphemeSegmenter) {
		const clusters: Array<{ segment: string; index: number }> = []
		for (const part of graphemeSegmenter.segment(text)) {
			clusters.push({ segment: part.segment, index: part.index })
		}
		return clusters
	}
	const clusters: Array<{ segment: string; index: number }> = []
	let i = 0
	while (i < text.length) {
		const start = i
		const firstCp = text.codePointAt(i) ?? 0
		i += firstCp > 0xffff ? 2 : 1
		if (isRegionalIndicator(firstCp) && i < text.length) {
			const nextCp = text.codePointAt(i) ?? 0
			if (isRegionalIndicator(nextCp)) {
				i += nextCp > 0xffff ? 2 : 1
			}
		}
		while (i < text.length) {
			const cp = text.codePointAt(i) ?? 0
			if (cp === 0x200d) {
				i += 1
				if (i < text.length) {
					const linkedCp = text.codePointAt(i) ?? 0
					i += linkedCp > 0xffff ? 2 : 1
				}
				continue
			}
			if (isExtendingCodePoint(cp)) {
				i += cp > 0xffff ? 2 : 1
				continue
			}
			break
		}
		clusters.push({ segment: text.slice(start, i), index: start })
	}
	return clusters
}

/**
 * Reconstructs inline runs aligned to atomic display units (Unicode grapheme
 * clusters first, grouping consecutive single-code-unit ASCII word characters)
 * so UTF-16 diffs from diff-match-patch never split combining marks, keycap
 * emoji, English words/numbers (e.g. "1[5]:[0]0"), or ZWJ sequences mid-glyph.
 */
function buildRunsFromChangedMask(
	text: string,
	changed: Uint8Array,
): InlineDiffRun[] {
	if (!text) return []
	const runs: InlineDiffRun[] = []
	const push = (chunk: string, isChanged: boolean) => {
		if (!chunk) return
		const last = runs[runs.length - 1]
		if (last && last.changed === isChanged) {
			last.text += chunk
		} else {
			runs.push({ text: chunk, changed: isChanged })
		}
	}
	const rangeChanged = (start: number, end: number): boolean => {
		for (let i = start; i < end; i += 1) {
			if (changed[i]) return true
		}
		return false
	}

	const graphemes = segmentGraphemes(text)
	let wordStart = -1
	let wordEnd = -1
	const flushWord = () => {
		if (wordStart !== -1) {
			push(text.slice(wordStart, wordEnd), rangeChanged(wordStart, wordEnd))
			wordStart = -1
			wordEnd = -1
		}
	}

	for (const { segment, index } of graphemes) {
		const end = index + segment.length
		if (segment.length === 1 && ASCII_WORD_CHAR_RE.test(segment)) {
			if (wordStart === -1) {
				wordStart = index
			}
			wordEnd = end
			continue
		}
		flushWord()
		push(segment, rangeChanged(index, end))
	}
	flushWord()
	return runs
}

export function buildConflictCopyDocument(
	originalText: string,
	copyText: string,
): ConflictDocument {
	const eol = detectLineEnding(originalText)
	const leftLines = originalText.split(/\r?\n/)
	const rightLines = copyText.split(/\r?\n/)
	const segments: ConflictSegment[] = []
	let hunkCount = 0

	for (const region of diffComm(leftLines, rightLines)) {
		if (region.common !== undefined) {
			if (!region.common.length) continue
			const previous = segments[segments.length - 1]
			if (previous?.kind === 'common') {
				for (const line of region.common) previous.lines.push(line)
			} else {
				segments.push({ kind: 'common', lines: region.common.slice() })
			}
		} else {
			segments.push({
				kind: 'hunk',
				id: `hunk-${hunkCount++}`,
				leftLines: region.buffer1,
				rightLines: region.buffer2,
			})
		}
	}

	return { eol, segments, hunkCount }
}

export function buildMarkerConflictDocument(text: string): ConflictDocument {
	const { eol, segments, hunkCount } = parseMergeConflictDocument(text)
	return { eol, segments, hunkCount }
}

export function resolveHunkLines(
	hunk: ConflictHunkSegment,
	choice: HunkChoice,
): string[] {
	switch (choice.kind) {
		case 'left':
			return hunk.leftLines.slice()
		case 'right':
			return hunk.rightLines.slice()
		case 'both':
			return choice.order === 'left-first'
				? [...hunk.leftLines, ...hunk.rightLines]
				: [...hunk.rightLines, ...hunk.leftLines]
		case 'base':
			return hunk.baseLines ? hunk.baseLines.slice() : []
		case 'none':
			return []
		case 'custom':
			return choice.text === '' ? [] : choice.text.split(/\r?\n/)
	}
}

function isChoiceMap(
	choices: HunkChoiceMap,
): choices is ReadonlyMap<string, HunkChoice> {
	return choices instanceof Map
}

function readChoice(
	choices: HunkChoiceMap,
	id: string,
): HunkChoice | undefined {
	if (isChoiceMap(choices)) {
		return choices.get(id)
	}
	return Object.prototype.hasOwnProperty.call(choices, id)
		? choices[id]
		: undefined
}

function isCommonEditMap(
	edits: CommonEditMap,
): edits is ReadonlyMap<number, string> {
	return edits instanceof Map
}

function readCommonEdit(
	edits: CommonEditMap,
	index: number,
): string | undefined {
	if (isCommonEditMap(edits)) {
		return edits.get(index)
	}
	return Object.prototype.hasOwnProperty.call(edits, index)
		? edits[index]
		: undefined
}

export function assembleConflictDocument(
	doc: ConflictDocument,
	choices: HunkChoiceMap,
	commonEdits?: CommonEditMap,
): string | null {
	const output: string[] = []
	for (let segIdx = 0; segIdx < doc.segments.length; segIdx += 1) {
		const segment = doc.segments[segIdx]
		if (segment.kind === 'common') {
			const edited = commonEdits
				? readCommonEdit(commonEdits, segIdx)
				: undefined
			if (edited !== undefined) {
				if (edited !== '') {
					const lines = edited.split(/\r?\n/)
					for (let i = 0; i < lines.length; i += 1) {
						output.push(lines[i])
					}
				}
			} else {
				for (let i = 0; i < segment.lines.length; i += 1) {
					output.push(segment.lines[i])
				}
			}
			continue
		}
		const choice = readChoice(choices, segment.id)
		if (!choice) return null
		const resolved = resolveHunkLines(segment, choice)
		for (let i = 0; i < resolved.length; i += 1) {
			output.push(resolved[i])
		}
	}
	return output.join(doc.eol)
}

export function diffInlineRuns(
	leftText: string,
	rightText: string,
): { left: InlineDiffRun[]; right: InlineDiffRun[] } {
	if (leftText === rightText) {
		return {
			left: leftText ? [{ text: leftText, changed: false }] : [],
			right: rightText ? [{ text: rightText, changed: false }] : [],
		}
	}

	if (leftText.length + rightText.length > MAX_INLINE_DIFF_CHARS) {
		return {
			left: leftText ? [{ text: leftText, changed: false }] : [],
			right: rightText ? [{ text: rightText, changed: false }] : [],
		}
	}

	const dmp = new diff_match_patch()
	dmp.Diff_Timeout = INLINE_DIFF_TIMEOUT_SECONDS
	dmp.Diff_EditCost = INLINE_DIFF_EDIT_COST
	const diffs = dmp.diff_main(leftText, rightText)
	dmp.diff_cleanupSemantic(diffs)
	dmp.diff_cleanupEfficiency(diffs)

	const leftChanged = new Uint8Array(leftText.length)
	const rightChanged = new Uint8Array(rightText.length)
	let leftOffset = 0
	let rightOffset = 0

	for (let i = 0; i < diffs.length; i += 1) {
		const [op, chunk] = diffs[i]
		const len = chunk.length
		if (op === diff_match_patch.DIFF_EQUAL) {
			leftOffset += len
			rightOffset += len
		} else if (op === diff_match_patch.DIFF_DELETE) {
			leftChanged.fill(1, leftOffset, leftOffset + len)
			leftOffset += len
		} else if (op === diff_match_patch.DIFF_INSERT) {
			rightChanged.fill(1, rightOffset, rightOffset + len)
			rightOffset += len
		}
	}

	return {
		left: buildRunsFromChangedMask(leftText, leftChanged),
		right: buildRunsFromChangedMask(rightText, rightChanged),
	}
}
