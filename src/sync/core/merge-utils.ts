import { MERGE_ENGINES, resolveWithMergeRouter } from './merge-engines/router'
import type {
	IntelligentMergeParams,
	IntelligentMergeResult,
} from './merge-engines/types'

export type {
	IntelligentMergeParams,
	IntelligentMergeResult,
} from './merge-engines/types'

// --- Logic for Merge Strategy Resolution ---

export function resolveAutoMerge(
	params: IntelligentMergeParams,
): IntelligentMergeResult {
	return resolveWithMergeRouter(params, MERGE_ENGINES)
}
