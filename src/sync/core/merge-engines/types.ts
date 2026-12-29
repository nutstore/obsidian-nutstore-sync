import type { Merge3Segment } from './line-diff3'

export type MergeConflictReason =
	| 'overlapping-edits'
	| 'missing-base'
	| 'invalid-syntax'
	| 'unsupported-schema'
	| 'not-mergeable'

export interface IntelligentMergeParams {
	localContentText: string
	remoteContentText: string
	baseContentText: string
	filePath?: string
	configDir?: string
	hasBase?: boolean
}

export type IntelligentMergeResult = {
	segments?: readonly Merge3Segment[]
} & (
	| ({
			success: true
			error?: never
			conflictReason?: never
	  } & (
			| { isIdentical: true; mergedText?: never }
			| { isIdentical?: false; mergedText: string }
	  ))
	| {
			success: false
			error: string
			conflictReason: MergeConflictReason
			isIdentical?: never
			mergedText?: never
	  }
)

export interface MergeEngine {
	/** Descriptive engine identifier for diagnostics and testing. */
	readonly id: string
	/** Pure predicate: returns true when this engine should handle the given path. */
	readonly match: (filePath: string, configDir?: string) => boolean
	/** Performs a structured merge for a matched file. */
	readonly merge: (params: IntelligentMergeParams) => IntelligentMergeResult
}
