import { cloneDeep } from 'es-toolkit/compat'
import path from 'path-browserify'
import { normalizeVaultPath } from './normalize-vault-path'
import type {
	GlobMatchOptions,
	GlobMatchUserOptions,
} from '~/migrations/versioned-types'

const DEFAULT_USER_OPTIONS: GlobMatchUserOptions = {
	caseSensitive: false,
}

function normalizePattern(expr: string) {
	let end = expr.length
	while (end > 0 && expr[end - 1] === ' ') {
		let precedingBackslashes = 0
		for (let index = end - 2; index >= 0 && expr[index] === '\\'; index -= 1) {
			precedingBackslashes += 1
		}
		if (precedingBackslashes % 2 === 1) break
		end -= 1
	}
	return expr.slice(0, end)
}

export function isVoidGlobMatchOptions(options: GlobMatchOptions): boolean {
	return normalizePattern(options.expr).trimEnd() === ''
}

function generateFlags(options: GlobMatchUserOptions) {
	return options.caseSensitive ? 'u' : 'ui'
}

export interface NormalizedGlobPath {
	normalized: string
	lastSegment: string
	isDirPath: boolean
}

function normalizePath(rawPath: string): NormalizedGlobPath {
	const normalized = path.normalize(rawPath)
	const trimmed = normalized.replace(/^(?:\.\.?\/)+/, '').replace(/^\/+/, '')
	const isDirPath = trimmed.endsWith('/')
	const withoutTrailing = isDirPath ? trimmed.slice(0, -1) : trimmed
	const segments = withoutTrailing
		? withoutTrailing.split('/').filter(Boolean)
		: []
	return {
		normalized: segments.join('/'),
		lastSegment: segments[segments.length - 1] ?? '',
		isDirPath,
	}
}

const REGEXP_SPECIAL_CHARACTERS = /[\\^$.*+?()[\]{}|]/

const POSIX_CHARACTER_CLASSES: Record<string, string> = {
	alnum: 'A-Za-z0-9',
	alpha: 'A-Za-z',
	blank: ' \\t',
	cntrl: '\\x00-\\x1f\\x7f',
	digit: '0-9',
	graph: '\\x21-\\x7e',
	lower: 'a-z',
	print: '\\x20-\\x7e',
	punct: '\\x21-\\x2f\\x3a-\\x40\\x5b-\\x60\\x7b-\\x7e',
	space: ' \\t-\\r',
	upper: 'A-Z',
	xdigit: 'A-Fa-f0-9',
}

function escapeRegExpCharacter(character: string) {
	return REGEXP_SPECIAL_CHARACTERS.test(character)
		? `\\${character}`
		: character
}

function findCharacterClassEnd(pattern: string, start: number) {
	let index = start + 1
	if (pattern[index] === '!' || pattern[index] === '^') index += 1
	if (pattern[index] === ']') index += 1
	for (; index < pattern.length; index += 1) {
		if (pattern[index] === '\\') {
			index += 1
		} else if (pattern[index] === '[' && pattern[index + 1] === ':') {
			const posixEnd = pattern.indexOf(':]', index + 2)
			if (posixEnd !== -1) index = posixEnd + 1
		} else if (pattern[index] === ']') {
			return index
		}
	}
	return -1
}

function escapeCharClassLiteral(character: string) {
	if (
		character === '\\' ||
		character === ']' ||
		character === '-' ||
		character === '^' ||
		character === '['
	) {
		return `\\${character}`
	}
	return character
}

type CharClassToken =
	| { kind: 'char'; value: string; codePoint: number }
	| { kind: 'posix'; fragment: string }
	| { kind: 'hyphen' }

function compileCharacterClass(pattern: string, start: number, end: number) {
	let index = start + 1
	let negated = false
	if (pattern[index] === '!' || pattern[index] === '^') {
		negated = true
		index += 1
	}

	const tokens: CharClassToken[] = []
	if (pattern[index] === ']') {
		tokens.push({ kind: 'char', value: ']', codePoint: 0x5d })
		index += 1
	}

	for (; index < end; index += 1) {
		const character = pattern[index]
		if (character === '[' && pattern[index + 1] === ':') {
			const posixEnd = pattern.indexOf(':]', index + 2)
			const className = pattern.slice(index + 2, posixEnd)
			const posixClass = POSIX_CHARACTER_CLASSES[className]
			if (posixEnd !== -1 && posixEnd < end && posixClass) {
				tokens.push({ kind: 'posix', fragment: posixClass })
				index = posixEnd + 1
				continue
			}
		}
		if (character === '\\' && index + 1 < end) {
			index += 1
			const escaped = pattern[index]
			const cp = pattern.codePointAt(index) ?? escaped.charCodeAt(0)
			const unit = cp > 0xffff ? pattern.slice(index, index + 2) : escaped
			if (cp > 0xffff) index += 1
			if (unit !== '/') {
				tokens.push({ kind: 'char', value: unit, codePoint: cp })
			}
			continue
		}
		if (character === '/') continue
		if (character === '-') {
			tokens.push({ kind: 'hyphen' })
			continue
		}
		const cp = pattern.codePointAt(index) ?? character.charCodeAt(0)
		const unit = cp > 0xffff ? pattern.slice(index, index + 2) : character
		if (cp > 0xffff) index += 1
		tokens.push({ kind: 'char', value: unit, codePoint: cp })
	}

	let body = ''
	for (let i = 0; i < tokens.length; i += 1) {
		const cur = tokens[i]
		if (cur.kind === 'posix') {
			body += cur.fragment
			continue
		}
		if (cur.kind === 'hyphen') {
			body += '\\-'
			continue
		}
		const next = tokens[i + 1]
		const after = tokens[i + 2]
		if (next?.kind === 'hyphen' && after?.kind === 'char') {
			if (cur.codePoint <= after.codePoint) {
				body += `${escapeCharClassLiteral(cur.value)}-${escapeCharClassLiteral(after.value)}`
			}
			i += 2
			continue
		}
		body += escapeCharClassLiteral(cur.value)
	}

	if (negated) return `[^/${body}]`
	return body === '' ? '(?!)' : `[${body}]`
}

/** Convert the wildcard subset defined by gitignore into a path-safe RegExp. */
function buildRegExp(pattern: string, options: GlobMatchUserOptions) {
	let source = ''
	for (let index = 0; index < pattern.length; index += 1) {
		const character = pattern[index]

		if (character === '\\') {
			if (index + 1 < pattern.length) {
				index += 1
				source += escapeRegExpCharacter(pattern[index])
			} else {
				source += '\\\\'
			}
			continue
		}

		if (character === '[') {
			const end = findCharacterClassEnd(pattern, index)
			if (end === -1) {
				source += '\\['
			} else {
				source += compileCharacterClass(pattern, index, end)
				index = end
			}
			continue
		}

		if (character === '?') {
			source += '[^/]'
			continue
		}

		if (character === '*') {
			let end = index
			while (pattern[end + 1] === '*') end += 1
			const isGlobstar =
				end > index &&
				(index === 0 || pattern[index - 1] === '/') &&
				(end === pattern.length - 1 || pattern[end + 1] === '/')

			if (isGlobstar) {
				if (pattern[end + 1] === '/') {
					source += '(?:[^/]+/)*'
					end += 1
				} else {
					source += '.*'
				}
			} else {
				source += '[^/]*'
			}
			index = end
			continue
		}

		source += escapeRegExpCharacter(character)
	}

	return new RegExp(`^${source}$`, generateFlags(options))
}

export default class GlobMatch {
	private readonly isRooted: boolean
	private readonly isDirOnly: boolean
	private readonly hasSlash: boolean
	private readonly patternBody: string
	private readonly pathRegex?: RegExp
	private readonly segmentRegex?: RegExp

	constructor(
		public expr: string,
		public options: GlobMatchUserOptions,
	) {
		const normalizedExpr = normalizePattern(expr)
		this.isRooted = normalizedExpr.startsWith('/')
		this.isDirOnly = normalizedExpr.endsWith('/')
		this.patternBody = normalizedExpr.slice(
			this.isRooted ? 1 : 0,
			this.isDirOnly ? -1 : undefined,
		)
		this.hasSlash = this.patternBody.includes('/')
		if (this.patternBody !== '') {
			if (this.isRooted || this.hasSlash) {
				this.pathRegex = buildRegExp(this.patternBody, options)
			} else {
				this.segmentRegex = buildRegExp(this.patternBody, options)
			}
		}
	}

	testNormalized({
		normalized,
		lastSegment,
		isDirPath,
	}: NormalizedGlobPath): boolean {
		if (this.patternBody === '' || normalized === '') return false
		if (this.isDirOnly && !isDirPath) return false
		if (this.isRooted || this.hasSlash) {
			return this.pathRegex?.test(normalized) ?? false
		}
		return this.segmentRegex?.test(lastSegment) ?? false
	}

	test(path: string) {
		if (this.patternBody === '') return false
		return this.testNormalized(normalizePath(path))
	}
}

export function getUserOptions(
	opt: GlobMatchOptions | string,
): GlobMatchUserOptions {
	if (typeof opt === 'string') return cloneDeep(DEFAULT_USER_OPTIONS)
	return opt.options ?? cloneDeep(DEFAULT_USER_OPTIONS)
}

/**
 * Convert a vault-relative path into a root-anchored gitignore pattern that
 * matches only that exact path (file or directory) without wildcard expansion.
 */
export function toExactPathPattern(rawPath: string): string {
	const normalized = normalizeVaultPath(rawPath)
	if (!normalized || normalized === '.' || normalized === '..') return ''
	const escaped = normalized
		.replace(/[\\*?[]/g, '\\$&')
		.replace(/ +$/, (spaces) => spaces.replace(/ /g, '\\ '))
	return `/${escaped}`
}
