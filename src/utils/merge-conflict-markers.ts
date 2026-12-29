const START_MARKER = /^<{7,}(?: (.*))?$/
const BASE_MARKER = /^\|{7,}(?: (.*))?$/
const SEPARATOR_MARKER = /^={7,}$/
const END_MARKER = /^>{7,}(?: (.*))?$/

type ConflictState = 'idle' | 'current' | 'base' | 'incoming'

export type MergeConflictSegment =
	| { kind: 'common'; lines: string[] }
	| {
			kind: 'hunk'
			id: string
			leftLines: string[]
			rightLines: string[]
			baseLines?: string[]
			leftLabel?: string
			rightLabel?: string
	  }

export interface ParsedMergeConflictDocument {
	eol: '\n' | '\r\n'
	segments: MergeConflictSegment[]
	hunkCount: number
	hasConflicts: boolean
}

export function detectLineEnding(content: string): '\n' | '\r\n' {
	const lfIndex = content.indexOf('\n')
	if (lfIndex > 0 && content[lfIndex - 1] === '\r') return '\r\n'
	return content.includes('\r\n') ? '\r\n' : '\n'
}

function appendCommonLines(
	segments: MergeConflictSegment[],
	lines: readonly string[],
): void {
	if (lines.length === 0) return
	const last = segments[segments.length - 1]
	if (last?.kind === 'common') {
		for (let i = 0; i < lines.length; i += 1) {
			last.lines.push(lines[i])
		}
		return
	}
	segments.push({ kind: 'common', lines: lines.slice() })
}

function normalizeLabel(raw: string | undefined): string | undefined {
	const trimmed = raw?.trim()
	return trimmed ? trimmed : undefined
}

export function parseMergeConflictDocument(
	content: string,
): ParsedMergeConflictDocument {
	const eol = detectLineEnding(content)
	const lines = content.split(/\r?\n/)
	const segments: MergeConflictSegment[] = []

	let state: ConflictState = 'idle'
	let hunkCount = 0
	let rawBlockLines: string[] = []
	let leftLines: string[] = []
	let baseLines: string[] | undefined
	let rightLines: string[] = []
	let leftLabel: string | undefined

	const resetCandidate = () => {
		state = 'idle'
		rawBlockLines = []
		leftLines = []
		baseLines = undefined
		rightLines = []
		leftLabel = undefined
	}

	const flushIncompleteToCommon = () => {
		if (rawBlockLines.length > 0) {
			appendCommonLines(segments, rawBlockLines)
		}
		resetCandidate()
	}

	for (let i = 0; i < lines.length; i += 1) {
		const line = lines[i]
		const startMatch = START_MARKER.exec(line)
		if (startMatch) {
			if (state !== 'idle') {
				flushIncompleteToCommon()
			}
			state = 'current'
			rawBlockLines = [line]
			leftLines = []
			baseLines = undefined
			rightLines = []
			leftLabel = normalizeLabel(startMatch[1])
			continue
		}

		if (state === 'idle') {
			appendCommonLines(segments, [line])
			continue
		}

		rawBlockLines.push(line)

		if (state === 'current' && BASE_MARKER.test(line)) {
			state = 'base'
			baseLines = []
			continue
		}

		if (
			(state === 'current' || state === 'base') &&
			SEPARATOR_MARKER.test(line)
		) {
			state = 'incoming'
			continue
		}

		const endMatch = END_MARKER.exec(line)
		if (endMatch) {
			if (state === 'incoming') {
				segments.push({
					kind: 'hunk',
					id: `hunk-${hunkCount}`,
					leftLines,
					rightLines,
					...(baseLines !== undefined ? { baseLines } : {}),
					...(leftLabel !== undefined ? { leftLabel } : {}),
					...(normalizeLabel(endMatch[1]) !== undefined
						? { rightLabel: normalizeLabel(endMatch[1]) }
						: {}),
				})
				hunkCount += 1
				resetCandidate()
			} else {
				flushIncompleteToCommon()
			}
			continue
		}

		if (state === 'current') {
			leftLines.push(line)
		} else if (state === 'base') {
			baseLines?.push(line)
		} else {
			rightLines.push(line)
		}
	}

	if (state !== 'idle') {
		flushIncompleteToCommon()
	}

	return {
		eol,
		segments,
		hunkCount,
		hasConflicts: hunkCount > 0,
	}
}

export function countMergeConflictBlocks(content: string): number {
	return parseMergeConflictDocument(content).hunkCount
}
