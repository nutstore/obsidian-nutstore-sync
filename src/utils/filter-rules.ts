import path from 'path-browserify'
import GlobMatch, {
	isVoidGlobMatchOptions,
	toExactPathPattern,
} from './gitignore-pattern'
import type {
	FilterRuleType,
	GlobFilterRule,
} from '~/migrations/versioned-types'

export interface CompiledFilterRule {
	match: GlobMatch
	type: FilterRuleType
}

export function compileFilterRules(
	rules: readonly GlobFilterRule[] = [],
): CompiledFilterRule[] {
	return rules
		.filter((rule) => rule.disabled !== true && !isVoidGlobMatchOptions(rule))
		.map((rule) => ({
			match: new GlobMatch(rule.expr, rule.options),
			type: rule.type,
		}))
}

function hasNormalizedSegments(rawPath: string): boolean {
	return (
		rawPath !== '' &&
		rawPath !== '.' &&
		!rawPath.includes('..') &&
		!rawPath.includes('./') &&
		!rawPath.includes('//') &&
		!rawPath.endsWith('/.')
	)
}

function isCleanNormalizedPath(rawPath: string): boolean {
	return (
		hasNormalizedSegments(rawPath) &&
		rawPath[0] !== '/' &&
		rawPath[rawPath.length - 1] !== '/'
	)
}

function normalizePathSegments(rawPath: string) {
	if (hasNormalizedSegments(rawPath)) {
		const trimmed = rawPath.replace(/^\/+/, '').replace(/\/+$/, '')
		return trimmed ? trimmed.split('/').filter(Boolean) : []
	}
	const normalized = path.normalize(rawPath)
	const trimmed = normalized.replace(/^(?:\.\.?\/)+/, '').replace(/^\/+/, '')
	const withoutTrailing = trimmed.endsWith('/') ? trimmed.slice(0, -1) : trimmed
	return withoutTrailing ? withoutTrailing.split('/').filter(Boolean) : []
}

function evaluateSegment(
	rules: readonly CompiledFilterRule[],
	normalized: string,
	lastSegment: string,
	isDirNode: boolean,
): CompiledFilterRule | undefined {
	const target = { normalized, lastSegment, isDirPath: isDirNode }
	let last: CompiledFilterRule | undefined
	for (const rule of rules) {
		if (rule.match.testNormalized(target)) last = rule
	}
	return last
}

/** Apply ordered rules to every ancestor before deciding the leaf. */
export function isPathIncluded(
	rawPath: string,
	rules: readonly CompiledFilterRule[],
	isDir = false,
): boolean {
	if (rules.length === 0) return true
	const segments = normalizePathSegments(rawPath)
	let prefix = ''
	for (let index = 0; index < segments.length; index += 1) {
		const segment = segments[index]
		prefix = index === 0 ? segment : `${prefix}/${segment}`
		const isDirNode = index < segments.length - 1 || isDir
		const last =
			isDirNode && (prefix === '.' || prefix === '..')
				? undefined
				: evaluateSegment(rules, prefix, segment, isDirNode)

		if (isDirNode) {
			if (last?.type === 'exclude') return false
			continue
		}
		return last ? last.type === 'include' : true
	}
	return true
}

/**
 * Creates a memoized inclusion checker for repeated queries against one rule set
 * (e.g. a single sync run). Caches directory-prefix pruning and leaf decisions.
 */
export function createPathInclusionChecker(
	rules: readonly CompiledFilterRule[],
): (rawPath: string, isDir?: boolean) => boolean {
	if (rules.length === 0) return () => true
	const dirCache = new Map<string, boolean>()
	const fileCache = new Map<string, boolean>()

	return (rawPath: string, isDir = false): boolean => {
		const isClean = isCleanNormalizedPath(rawPath)
		if (isClean) {
			const cached = isDir ? dirCache.get(rawPath) : fileCache.get(rawPath)
			if (cached !== undefined) return cached
		}

		const segments = normalizePathSegments(rawPath)
		if (segments.length === 0) return true

		let prefix = ''
		const lastIndex = segments.length - 1
		for (let index = 0; index < lastIndex; index += 1) {
			const segment = segments[index]
			prefix = index === 0 ? segment : `${prefix}/${segment}`
			let dirIncluded = dirCache.get(prefix)
			if (dirIncluded === undefined) {
				if (prefix === '.' || prefix === '..') {
					dirIncluded = true
				} else {
					const last = evaluateSegment(rules, prefix, segment, true)
					dirIncluded = last?.type !== 'exclude'
				}
				dirCache.set(prefix, dirIncluded)
			}
			if (!dirIncluded) {
				const fullKey = isClean ? rawPath : segments.join('/')
				if (isDir) dirCache.set(fullKey, false)
				else fileCache.set(fullKey, false)
				return false
			}
		}

		const leafSegment = segments[lastIndex]
		const fullKey = isClean
			? rawPath
			: lastIndex === 0
				? leafSegment
				: `${prefix}/${leafSegment}`

		if (isDir) {
			let dirIncluded = dirCache.get(fullKey)
			if (dirIncluded === undefined) {
				if (fullKey === '.' || fullKey === '..') {
					dirIncluded = true
				} else {
					const last = evaluateSegment(rules, fullKey, leafSegment, true)
					dirIncluded = last?.type !== 'exclude'
				}
				dirCache.set(fullKey, dirIncluded)
			}
			return dirIncluded
		}

		const cachedFile = fileCache.get(fullKey)
		if (cachedFile !== undefined) return cachedFile

		const last = evaluateSegment(rules, fullKey, leafSegment, false)
		const included = last ? last.type === 'include' : true
		fileCache.set(fullKey, included)
		return included
	}
}

export function createPathExcludeRule(rawPath: string): GlobFilterRule | null {
	const expr = toExactPathPattern(rawPath)
	if (!expr) return null
	return {
		expr,
		options: { caseSensitive: false },
		type: 'exclude',
	}
}

export function isFilterPathExcluded(
	target: FilterPathTarget,
	compiled: readonly CompiledFilterRule[],
): boolean {
	if (!toExactPathPattern(target.path)) return false
	if (target.isDir !== undefined) {
		return !isPathIncluded(target.path, compiled, target.isDir)
	}
	return (
		!isPathIncluded(target.path, compiled, false) &&
		!isPathIncluded(target.path, compiled, true)
	)
}

export function appendExcludePathRules(
	rules: readonly GlobFilterRule[],
	targets: readonly FilterPathTarget[],
): { rules: GlobFilterRule[]; added: GlobFilterRule[] } {
	const nextRules = [...rules]
	const compiled = compileFilterRules(nextRules)
	const added: GlobFilterRule[] = []
	for (const target of targets) {
		if (isFilterPathExcluded(target, compiled)) continue
		const rule = createPathExcludeRule(target.path)
		if (!rule) continue
		nextRules.push(rule)
		compiled.push(...compileFilterRules([rule]))
		added.push(rule)
	}
	return { rules: nextRules, added }
}

/** Finds the newest active exclusion in the form generated by the ignore action. */
export function getExactPathExclusionRemoval(
	rules: readonly GlobFilterRule[],
	target: FilterPathTarget,
) {
	const exact = createPathExcludeRule(target.path)
	if (!exact) return undefined
	for (let index = rules.length - 1; index >= 0; index -= 1) {
		const rule = rules[index]
		if (
			rule.type === exact.type &&
			rule.expr === exact.expr &&
			rule.options.caseSensitive === exact.options.caseSensitive &&
			rule.disabled !== true
		) {
			const nextRules = rules.filter((_, i) => i !== index)
			return {
				rule,
				rules: nextRules,
				stillExcluded: isFilterPathExcluded(
					target,
					compileFilterRules(nextRules),
				),
			}
		}
	}
	return undefined
}

export interface FilterPathTarget {
	path: string
	isDir?: boolean
}
