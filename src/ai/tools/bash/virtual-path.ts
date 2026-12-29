import { posix as pathPosix } from 'path-browserify'

/**
 * Characters that Obsidian canonicalizes inside physical Vault paths. Accepting
 * them in virtual paths would let two different paths address one Vault entry.
 */
const NON_CANONICAL_PATH_CHARACTERS = /[\\\0\u00a0\u202f]/

/** Reject characters that the Vault backend would remap into other path text. */
export function assertCanonicalVirtualPathCharacters(inputPath: string) {
	if (NON_CANONICAL_PATH_CHARACTERS.test(inputPath)) {
		throw new Error(
			`EINVAL: virtual path contains a non-canonical character: '${inputPath}'`,
		)
	}
}

/**
 * Virtual paths are absolute POSIX paths with one representation per segment.
 * Unicode is canonicalized because Obsidian normalizes Vault paths to NFC.
 */
export function normalizeVirtualPath(inputPath: string) {
	assertCanonicalVirtualPathCharacters(inputPath)
	return pathPosix.resolve('/', inputPath.normalize('NFC'))
}

export function splitNormalizedVirtualPath(normalizedPath: string): string[] {
	return normalizedPath === '/' ? [] : normalizedPath.slice(1).split('/')
}

/**
 * Matches a virtual mount prefix by whole path segments, ignoring case.
 * Returns the path inside the mount, or `undefined` when it does not match.
 */
export function matchVirtualMountPrefix(
	candidateSegments: readonly string[],
	mountSegments: readonly string[],
): string | undefined {
	if (candidateSegments.length < mountSegments.length) return undefined
	for (let i = 0; i < mountSegments.length; i++) {
		if (candidateSegments[i].toLowerCase() !== mountSegments[i].toLowerCase()) {
			return undefined
		}
	}
	return candidateSegments.length === mountSegments.length
		? '/'
		: `/${candidateSegments.slice(mountSegments.length).join('/')}`
}

export function toRelativePath(path: string) {
	const normalized = normalizeVirtualPath(path)
	return normalized === '/' ? '' : normalized.slice(1)
}
