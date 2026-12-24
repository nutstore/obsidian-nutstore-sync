import { diff_match_patch } from 'diff-match-patch'
import { decodeReversibleFileSnapshot } from './reversible-content'
import type {
	ReversibleFileSnapshot,
	ReversibleToolOp,
} from '~/migrations/versioned-types'

const CONTEXT_LINES = 2

/**
 * diff-match-patch is superlinear on large rewrites and runs on the main
 * thread. A chat session can accumulate many file snapshots, so an oversized
 * change is summarized instead of diffed and stays inspectable in the editor.
 */
const MAX_DIFF_TEXT_CHARS = 200_000
/**
 * Character-level inline highlighting only runs on localized changed blocks
 * returned by the line diff. Beyond this budget, lines still diff accurately
 * without paying superlinear character-diff time.
 */
const MAX_INLINE_DIFF_CHARS = 8_000
const LINE_DIFF_TIMEOUT_SECONDS = 0.25
const INLINE_DIFF_TIMEOUT_SECONDS = 0.05

function splitDiffLines(text: string): string[] {
	if (!text) return []
	return (text.endsWith('\n') ? text.slice(0, -1) : text).split('\n')
}

export interface FileDiffLine {
	kind: 'context' | 'add' | 'remove'
	oldLine?: number
	newLine?: number
	text: string
	segments?: FileDiffSegment[]
}

export interface FileDiffSegment {
	text: string
	changed: boolean
}

export interface FileDiffHunk {
	oldStart: number
	oldCount: number
	newStart: number
	newCount: number
	lines: FileDiffLine[]
}

export interface FileDiff {
	vaultPath: string
	operation: ReversibleToolOp['operation']
	hunks?: FileDiffHunk[]
	binary?: boolean
	/** The change exceeds the diff budget; inspect it in the editor instead. */
	oversized?: boolean
}

interface ProjectedLine {
	line: number
	text: string
	segments: FileDiffSegment[]
	changed: boolean
}

function createProjectedLine(line: number): ProjectedLine {
	return { line, text: '', segments: [], changed: false }
}

function appendSegment(line: ProjectedLine, text: string, changed: boolean) {
	if (!text) return
	line.text += text
	line.changed ||= changed
	const previous = line.segments.at(-1)
	if (previous?.changed === changed) {
		previous.text += text
	} else {
		line.segments.push({ text, changed })
	}
}

function projectCharDiffBlock(
	beforeText: string,
	afterText: string,
	startOldLine: number,
	startNewLine: number,
	lines: FileDiffLine[],
): { oldLine: number; newLine: number } {
	const dmp = new diff_match_patch()
	dmp.Diff_Timeout = INLINE_DIFF_TIMEOUT_SECONDS
	const diffs = dmp.diff_main(beforeText, afterText)
	dmp.diff_cleanupSemantic(diffs)

	const pendingOld: ProjectedLine[] = []
	const pendingNew: ProjectedLine[] = []
	let oldLineNumber = startOldLine
	let newLineNumber = startNewLine
	let oldLine = createProjectedLine(oldLineNumber)
	let newLine = createProjectedLine(newLineNumber)

	const finishOldLine = (newlineChanged = false) => {
		oldLine.changed ||= newlineChanged
		const finished = oldLine
		oldLineNumber += 1
		oldLine = createProjectedLine(oldLineNumber)
		return finished
	}
	const finishNewLine = (newlineChanged = false) => {
		newLine.changed ||= newlineChanged
		const finished = newLine
		newLineNumber += 1
		newLine = createProjectedLine(newLineNumber)
		return finished
	}
	const flushChanges = () => {
		for (const line of pendingOld) {
			lines.push({
				kind: 'remove',
				oldLine: line.line,
				text: line.text,
				segments: line.segments,
			})
		}
		for (const line of pendingNew) {
			lines.push({
				kind: 'add',
				newLine: line.line,
				text: line.text,
				segments: line.segments,
			})
		}
		pendingOld.length = 0
		pendingNew.length = 0
	}
	const finishSharedLine = () => {
		const oldFinished = finishOldLine()
		const newFinished = finishNewLine()
		if (
			!oldFinished.changed &&
			!newFinished.changed &&
			oldFinished.text === newFinished.text
		) {
			flushChanges()
			lines.push({
				kind: 'context',
				oldLine: oldFinished.line,
				newLine: newFinished.line,
				text: oldFinished.text,
			})
			return
		}
		pendingOld.push(oldFinished)
		pendingNew.push(newFinished)
	}

	for (const [operation, text] of diffs) {
		const parts = text.split('\n')
		for (let index = 0; index < parts.length; index += 1) {
			const part = parts[index]
			if (operation !== diff_match_patch.DIFF_INSERT) {
				appendSegment(oldLine, part, operation === diff_match_patch.DIFF_DELETE)
			}
			if (operation !== diff_match_patch.DIFF_DELETE) {
				appendSegment(newLine, part, operation === diff_match_patch.DIFF_INSERT)
			}
			if (index === parts.length - 1) continue

			if (operation === diff_match_patch.DIFF_EQUAL) {
				finishSharedLine()
			} else if (operation === diff_match_patch.DIFF_DELETE) {
				pendingOld.push(finishOldLine(true))
			} else {
				pendingNew.push(finishNewLine(true))
			}
		}
	}

	const oldTail =
		beforeText && !beforeText.endsWith('\n') ? finishOldLine() : undefined
	const newTail =
		afterText && !afterText.endsWith('\n') ? finishNewLine() : undefined
	if (
		oldTail &&
		newTail &&
		!oldTail.changed &&
		!newTail.changed &&
		oldTail.text === newTail.text
	) {
		flushChanges()
		lines.push({
			kind: 'context',
			oldLine: oldTail.line,
			newLine: newTail.line,
			text: oldTail.text,
		})
	} else {
		if (oldTail) pendingOld.push(oldTail)
		if (newTail) pendingNew.push(newTail)
		flushChanges()
	}

	return { oldLine: oldLineNumber, newLine: newLineNumber }
}

/**
 * Diffs line-by-line first so unchanged context never enters character-level
 * Myers diffing, then computes inline highlights only for bounded changed
 * blocks. Pure creates/deletes skip diffing altogether.
 */
function projectDiffLines(beforeText: string, afterText: string) {
	if (!beforeText) {
		return splitDiffLines(afterText).map((text, index) => ({
			kind: 'add' as const,
			newLine: index + 1,
			text,
		}))
	}
	if (!afterText) {
		return splitDiffLines(beforeText).map((text, index) => ({
			kind: 'remove' as const,
			oldLine: index + 1,
			text,
		}))
	}

	const dmp = new diff_match_patch()
	dmp.Diff_Timeout = LINE_DIFF_TIMEOUT_SECONDS
	const { chars1, chars2, lineArray } = dmp.diff_linesToChars_(
		beforeText,
		afterText,
	)
	const lineDiffs = dmp.diff_main(chars1, chars2, false)
	dmp.diff_charsToLines_(lineDiffs, lineArray)

	const lines: FileDiffLine[] = []
	let oldLineNumber = 1
	let newLineNumber = 1
	let pendingRemoved = ''
	let pendingAdded = ''

	const flushChangedBlock = () => {
		if (!pendingRemoved && !pendingAdded) return
		const removed = pendingRemoved
		const added = pendingAdded
		pendingRemoved = ''
		pendingAdded = ''
		if (
			removed &&
			added &&
			removed.length + added.length <= MAX_INLINE_DIFF_CHARS
		) {
			const next = projectCharDiffBlock(
				removed,
				added,
				oldLineNumber,
				newLineNumber,
				lines,
			)
			oldLineNumber = next.oldLine
			newLineNumber = next.newLine
			return
		}
		if (removed) {
			for (const text of splitDiffLines(removed)) {
				lines.push({ kind: 'remove', oldLine: oldLineNumber, text })
				oldLineNumber += 1
			}
		}
		if (added) {
			for (const text of splitDiffLines(added)) {
				lines.push({ kind: 'add', newLine: newLineNumber, text })
				newLineNumber += 1
			}
		}
	}

	for (const [operation, text] of lineDiffs) {
		if (operation === diff_match_patch.DIFF_DELETE) {
			pendingRemoved += text
			continue
		}
		if (operation === diff_match_patch.DIFF_INSERT) {
			pendingAdded += text
			continue
		}
		flushChangedBlock()
		for (const lineText of splitDiffLines(text)) {
			lines.push({
				kind: 'context',
				oldLine: oldLineNumber,
				newLine: newLineNumber,
				text: lineText,
			})
			oldLineNumber += 1
			newLineNumber += 1
		}
	}
	flushChangedBlock()

	return lines
}

function buildHunks(lines: FileDiffLine[]): FileDiffHunk[] {
	const changedLines = lines
		.map((line, index) => (line.kind === 'context' ? undefined : index))
		.filter((index): index is number => index !== undefined)
	if (!changedLines.length) return []
	const oldPrefix = [0]
	const newPrefix = [0]
	for (const line of lines) {
		oldPrefix.push(
			oldPrefix[oldPrefix.length - 1] + (line.kind === 'add' ? 0 : 1),
		)
		newPrefix.push(
			newPrefix[newPrefix.length - 1] + (line.kind === 'remove' ? 0 : 1),
		)
	}

	const groups: number[][] = []
	for (const index of changedLines) {
		const previous = groups.at(-1)
		if (
			previous &&
			index - previous[previous.length - 1] - 1 <= CONTEXT_LINES * 2
		) {
			previous.push(index)
		} else {
			groups.push([index])
		}
	}

	return groups.map((group) => {
		const start = Math.max(0, group[0] - CONTEXT_LINES)
		const end = Math.min(
			lines.length,
			group[group.length - 1] + CONTEXT_LINES + 1,
		)
		const hunkLines = lines.slice(start, end)
		return {
			oldStart: oldPrefix[start] + 1,
			oldCount: oldPrefix[end] - oldPrefix[start],
			newStart: newPrefix[start] + 1,
			newCount: newPrefix[end] - newPrefix[start],
			lines: hunkLines,
		}
	})
}

export function buildLineDiff(
	beforeText: string,
	afterText: string,
): FileDiffHunk[] {
	if (beforeText === afterText) return []
	return buildHunks(projectDiffLines(beforeText, afterText))
}

async function snapshotText(snapshot: ReversibleFileSnapshot) {
	const bytes = new Uint8Array(await decodeReversibleFileSnapshot(snapshot))
	if (bytes.includes(0)) return undefined
	const text = new TextDecoder().decode(bytes)
	const replacements = text.match(/\uFFFD/g)?.length ?? 0
	return replacements > Math.max(1, text.length / 100) ? undefined : text
}

export async function buildFileDiff(
	change: ReversibleToolOp,
): Promise<FileDiff | undefined> {
	if (change.operation === 'create') {
		if (!change.after) return undefined
		if (change.after.kind === 'dir') {
			return { vaultPath: change.vaultPath, operation: change.operation }
		}
		const after = await snapshotText(change.after)
		if (after === undefined) return binaryDiff(change)
		if (after.length > MAX_DIFF_TEXT_CHARS) return oversizedDiff(change)
		return {
			vaultPath: change.vaultPath,
			operation: change.operation,
			hunks: buildLineDiff('', after),
		}
	}
	if (change.operation === 'delete') {
		if (change.before.kind === 'dir') {
			return { vaultPath: change.vaultPath, operation: change.operation }
		}
		const before = await snapshotText(change.before)
		if (before === undefined) return binaryDiff(change)
		if (before.length > MAX_DIFF_TEXT_CHARS) return oversizedDiff(change)
		return {
			vaultPath: change.vaultPath,
			operation: change.operation,
			hunks: buildLineDiff(before, ''),
		}
	}
	if (!change.after) return undefined
	const [before, after] = await Promise.all([
		snapshotText(change.before),
		snapshotText(change.after),
	])
	if (before === undefined || after === undefined) return binaryDiff(change)
	if (before.length + after.length > MAX_DIFF_TEXT_CHARS)
		return oversizedDiff(change)
	return {
		vaultPath: change.vaultPath,
		operation: change.operation,
		hunks: buildLineDiff(before, after),
	}
}

function binaryDiff(change: ReversibleToolOp): FileDiff {
	return {
		vaultPath: change.vaultPath,
		operation: change.operation,
		binary: true,
	}
}

function oversizedDiff(change: ReversibleToolOp): FileDiff {
	return {
		vaultPath: change.vaultPath,
		operation: change.operation,
		oversized: true,
	}
}
