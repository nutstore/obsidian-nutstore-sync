import { detectLineEnding } from '~/utils/merge-conflict-markers'
import { classifyPath } from '../path-classifier'
import { diff3Segments } from './line-diff3'
import type {
	IntelligentMergeParams,
	IntelligentMergeResult,
	MergeEngine,
} from './types'

export function isCleanTextMergePath(
	filePath: string,
	configDir?: string,
): boolean {
	const { kind } = classifyPath(filePath, configDir)
	return kind === 'markdown' || kind === 'plain-text' || kind === 'snippet-css'
}

/**
 * Clean-only 3-way line merge for Markdown notes, plain text files, and
 * `.obsidian/snippets/*.css`. Never writes `<<<<<<<` conflict markers into
 * files and never fabricates a synthetic empty baseline when `hasBase` is false.
 */
export const cleanTextMergeEngine: MergeEngine = {
	id: 'clean-text-diff3',
	match: isCleanTextMergePath,
	merge({
		localContentText,
		remoteContentText,
		baseContentText,
		hasBase = true,
	}: IntelligentMergeParams): IntelligentMergeResult {
		if (localContentText === remoteContentText) {
			return { success: true, isIdentical: true }
		}
		if (!hasBase) {
			return {
				success: false,
				conflictReason: 'missing-base',
				error: 'Cannot cleanly 3-way merge text without a common base',
			}
		}

		const hasExplicitEol = (text: string) => /\r?\n/.test(text)
		const eol = hasExplicitEol(localContentText)
			? detectLineEnding(localContentText)
			: hasExplicitEol(baseContentText)
				? detectLineEnding(baseContentText)
				: detectLineEnding(remoteContentText)

		const { conflict, segments } = diff3Segments(
			localContentText.split(/\r?\n/),
			baseContentText.split(/\r?\n/),
			remoteContentText.split(/\r?\n/),
			{
				excludeFalseConflicts: true,
			},
		)

		if (conflict) {
			return {
				success: false,
				conflictReason: 'overlapping-edits',
				segments,
				error: 'Overlapping text edits require manual resolution',
			}
		}

		const mergedLines: string[] = []
		for (const segment of segments) {
			if (segment.kind !== 'conflict') {
				for (let i = 0; i < segment.lines.length; i += 1) {
					mergedLines.push(segment.lines[i])
				}
			}
		}

		return {
			success: true,
			mergedText: mergedLines.join(eol),
			segments,
		}
	},
}
