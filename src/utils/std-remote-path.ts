import { normalizePath } from 'obsidian'
import { normalize } from 'path-browserify'

export function stdRemotePath(remotePath: string): `/${string}/` {
	if (!remotePath.startsWith('/')) {
		remotePath = `/${remotePath}`
	}
	if (!remotePath.endsWith('/')) {
		remotePath = `${remotePath}/`
	}
	return normalize(remotePath) as `/${string}/`
}

/** The remote root is not a configured sync directory. */
export function getRemoteBaseDir(remoteDir: string): string {
	const path: string = stdRemotePath(normalizePath(remoteDir.trim()))
	return path === '/' ? '' : path
}
