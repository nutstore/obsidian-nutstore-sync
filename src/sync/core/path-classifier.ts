import { getPathCollisionKey } from './path-key'

const CHAT_ROOT = '.agents/nutstore-sync'
const CHAT_SESSION =
	/^\.agents\/nutstore-sync\/sessions\/(?:v2\/[0-9a-f]\/)?[^/]+\.json$/
const CHAT_META = `${CHAT_ROOT}/chat-meta.json`

export type PathClass =
	| {
			kind: 'markdown' | 'plain-text' | 'canvas' | 'vault-json'
			storeBase: true
			allowConflictCopy: true
	  }
	| {
			kind: 'compare-only-text' | 'vault-opaque'
			storeBase: false
			allowConflictCopy: true
	  }
	| {
			kind:
				| 'chat-session'
				| 'chat-meta'
				| 'community-plugins-json'
				| 'config-json'
				| 'snippet-css'
				| 'plugin-release'
				| 'theme-release'
			storeBase: true
			allowConflictCopy: false
	  }
	| { kind: 'system-opaque'; storeBase: false; allowConflictCopy: false }

export function isChatSessionPath(rawPath: string): boolean {
	return CHAT_SESSION.test(getPathCollisionKey(rawPath.trim()))
}

export function isChatMetaPath(rawPath: string): boolean {
	return getPathCollisionKey(rawPath.trim()) === CHAT_META
}

export function classifyPath(rawPath: string, configDir?: string): PathClass {
	const path = getPathCollisionKey(rawPath.trim())
	const config = configDir ? getPathCollisionKey(configDir.trim()) : ''
	const systemOpaque = {
		kind: 'system-opaque',
		storeBase: false,
		allowConflictCopy: false,
	} as const
	if (!path || path === config || path === CHAT_ROOT) return systemOpaque
	if (path.startsWith(`${CHAT_ROOT}/`)) {
		if (CHAT_SESSION.test(path))
			return { kind: 'chat-session', storeBase: true, allowConflictCopy: false }
		if (path === CHAT_META)
			return { kind: 'chat-meta', storeBase: true, allowConflictCopy: false }
		return systemOpaque
	}
	if (config && path.startsWith(`${config}/`)) {
		const relative = path.slice(config.length + 1)
		if (
			/^plugins\/[^/]+\/(?:main\.js|styles\.css|manifest\.json)$/.test(relative)
		)
			return {
				kind: 'plugin-release',
				storeBase: true,
				allowConflictCopy: false,
			}
		if (/^themes\/[^/]+\/(?:theme\.css|manifest\.json)$/.test(relative))
			return {
				kind: 'theme-release',
				storeBase: true,
				allowConflictCopy: false,
			}
		if (relative === 'community-plugins.json')
			return {
				kind: 'community-plugins-json',
				storeBase: true,
				allowConflictCopy: false,
			}
		if (/^(?:[^/]*\.json|plugins\/[^/]+\/data\.json)$/.test(relative))
			return { kind: 'config-json', storeBase: true, allowConflictCopy: false }
		if (/^snippets\/[^/]+\.css$/.test(relative))
			return { kind: 'snippet-css', storeBase: true, allowConflictCopy: false }
		return systemOpaque
	}
	const name = path.slice(path.lastIndexOf('/') + 1)
	const dot = name.lastIndexOf('.')
	switch (dot < 0 ? '' : name.slice(dot + 1)) {
		case 'md':
		case 'markdown':
			return { kind: 'markdown', storeBase: true, allowConflictCopy: true }
		case 'txt':
		case 'css':
		case 'js':
		case 'ts':
		case 'py':
		case 'tex':
		case 'org':
		case 'rst':
			return { kind: 'plain-text', storeBase: true, allowConflictCopy: true }
		case 'csv':
		case 'svg':
		case 'xml':
		case 'html':
		case 'yaml':
		case 'yml':
			return {
				kind: 'compare-only-text',
				storeBase: false,
				allowConflictCopy: true,
			}
		case 'canvas':
			return { kind: 'canvas', storeBase: true, allowConflictCopy: true }
		case 'json':
			return { kind: 'vault-json', storeBase: true, allowConflictCopy: true }
	}
	return { kind: 'vault-opaque', storeBase: false, allowConflictCopy: true }
}

/** UTF-8 decoding strips a leading BOM, so only recognized text may use it for equality. */
export function allowsTextComparison(
	rawPath: string,
	configDir?: string,
): boolean {
	switch (classifyPath(rawPath, configDir).kind) {
		case 'markdown':
		case 'plain-text':
		case 'compare-only-text':
		case 'canvas':
		case 'vault-json':
		case 'chat-session':
		case 'chat-meta':
		case 'community-plugins-json':
		case 'config-json':
		case 'snippet-css':
			return true
		default:
			return false
	}
}

export function shouldStoreBase(rawPath: string, configDir?: string): boolean {
	return classifyPath(rawPath, configDir).storeBase
}

export function allowsConflictCopy(
	rawPath: string,
	configDir?: string,
): boolean {
	return classifyPath(rawPath, configDir).allowConflictCopy
}
