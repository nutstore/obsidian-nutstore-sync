import { isEqual } from 'es-toolkit/compat'
import { classifyPath } from '../path-classifier'
import { detectJsonIndent } from './json-utils'
import type {
	IntelligentMergeParams,
	IntelligentMergeResult,
	MergeEngine,
} from './types'

function parseStringArray(text: string): string[] | null {
	let parsed: unknown
	try {
		parsed = JSON.parse(text)
	} catch {
		return null
	}
	if (!Array.isArray(parsed)) {
		return null
	}
	for (const item of parsed) {
		if (typeof item !== 'string') {
			return null
		}
	}
	return parsed as string[]
}

/**
 * 3-way string-set merge for `<configDir>/community-plugins.json`.
 * Preserves concurrent plugin enables while honoring single-side disables
 * against the common baseline.
 */
export const communityPluginsMergeEngine: MergeEngine = {
	id: 'community-plugins',
	match(filePath: string, configDir?: string): boolean {
		return classifyPath(filePath, configDir).kind === 'community-plugins-json'
	},
	merge({
		localContentText,
		remoteContentText,
		baseContentText,
		hasBase = true,
	}: IntelligentMergeParams): IntelligentMergeResult {
		const localArr = parseStringArray(localContentText)
		const remoteArr = parseStringArray(remoteContentText)
		if (!localArr || !remoteArr) {
			return {
				success: false,
				conflictReason: 'invalid-syntax',
				error: 'Invalid community-plugins.json array on local or remote',
			}
		}

		if (isEqual(localArr, remoteArr)) {
			return { success: true, isIdentical: true }
		}

		const baseArr = hasBase ? parseStringArray(baseContentText) : null
		const surviving = new Set<string>()
		if (baseArr) {
			const baseSet = new Set(baseArr)
			const localSet = new Set(localArr)
			const remoteSet = new Set(remoteArr)

			for (const id of baseSet) {
				if (localSet.has(id) && remoteSet.has(id)) {
					surviving.add(id)
				}
			}
			for (const id of localSet) {
				if (!baseSet.has(id)) {
					surviving.add(id)
				}
			}
			for (const id of remoteSet) {
				if (!baseSet.has(id)) {
					surviving.add(id)
				}
			}
		} else {
			// Without a common base (e.g. first-time sync across devices), take the
			// union so neither device's enabled plugins are silently dropped.
			for (const id of localArr) surviving.add(id)
			for (const id of remoteArr) surviving.add(id)
		}

		const merged: string[] = []
		const emitted = new Set<string>()
		const primary = baseArr && isEqual(localArr, baseArr) ? remoteArr : localArr
		const secondary = primary === localArr ? remoteArr : localArr
		for (const id of primary) {
			if (surviving.has(id) && !emitted.has(id)) {
				emitted.add(id)
				merged.push(id)
			}
		}
		for (const id of secondary) {
			if (surviving.has(id) && !emitted.has(id)) {
				emitted.add(id)
				merged.push(id)
			}
		}

		const trailingNewline = localContentText.endsWith('\n') ? '\n' : ''
		return {
			success: true,
			mergedText:
				JSON.stringify(merged, null, detectJsonIndent(localContentText) ?? 2) +
				trailingNewline,
		}
	},
}
