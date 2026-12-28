import { allowsTextComparison } from '../path-classifier'
import { canvasMergeEngine } from './canvas-merge'
import { chatMetaMergeEngine, chatSessionMergeEngine } from './chat-merge'
import { communityPluginsMergeEngine } from './community-plugins-merge'
import { cleanTextMergeEngine } from './diff3-merge'
import { jsonMergeEngine } from './json-merge'
import type {
	IntelligentMergeParams,
	IntelligentMergeResult,
	MergeEngine,
} from './types'

/**
 * Single priority-ordered list of automatic merge engines, driven exclusively
 * by `classifyPath(filePath, configDir)`.
 */
export const MERGE_ENGINES: readonly MergeEngine[] = [
	chatSessionMergeEngine,
	chatMetaMergeEngine,
	communityPluginsMergeEngine,
	canvasMergeEngine,
	jsonMergeEngine,
	cleanTextMergeEngine,
]

export function matchMergeEngine(
	filePath: string | undefined,
	configDir?: string,
	engines: readonly MergeEngine[] = MERGE_ENGINES,
): MergeEngine | undefined {
	const path = filePath ?? ''
	if (!path) return undefined
	return engines.find((engine) => engine.match(path, configDir))
}

export function resolveWithMergeRouter(
	params: IntelligentMergeParams,
	engines: readonly MergeEngine[] = MERGE_ENGINES,
): IntelligentMergeResult {
	if (
		params.localContentText === params.remoteContentText &&
		allowsTextComparison(params.filePath ?? '', params.configDir)
	) {
		return { success: true, isIdentical: true }
	}

	const engine = matchMergeEngine(params.filePath, params.configDir, engines)
	if (!engine) {
		return {
			success: false,
			conflictReason: 'not-mergeable',
			error: `No merge engine matched path: ${params.filePath ?? ''}`,
		}
	}

	return engine.merge(params)
}
