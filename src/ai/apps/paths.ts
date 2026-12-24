import * as z from 'zod/mini'

/** App source trees are plain vault directories; the directory name is the identity. */
export const APP_ROOT_DIR = '.agents/nutstore-sync/apps'
export const APP_MANIFEST_FILE = 'manifest.json'
export const APP_ENTRY_FILE = 'index.html'
export const APP_DATA_FILE = 'data.json'
export const APP_LOG_FILE = 'logs.jsonl'
export const APP_STATE_FILE = 'state.json'
export const APP_PERMISSIONS_FILE = 'permissions.json'
/** Host-owned files: App code reads them, but can never write, rename or delete. */
export const APP_HOST_FILES = [
	APP_DATA_FILE,
	APP_LOG_FILE,
	APP_STATE_FILE,
	APP_PERMISSIONS_FILE,
] as const
/** App identity is a stable lowercase reverse-domain name, independent of revisions. */
export const appIdSchema = z
	.string()
	.check(z.maxLength(100), z.regex(/^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)+$/))
export function appDirectoryPath(id: string): string {
	return `${APP_ROOT_DIR}/${appIdSchema.parse(id)}`
}
/** Device-local authorization state; never stored inside synced App folders. */
export function appPermissionsKey(id: string): string {
	return `app-permissions/${appIdSchema.parse(id)}.json`
}
/** Map a vault path to its App id; an empty string denotes the Apps root itself. */
export function appIdFromPath(vaultPath: string): string | undefined {
	const normalized = vaultPath.replace(/^\/+/, '').replace(/\/+$/, '')
	if (!normalized) return undefined
	const segments = normalized.split('/')
	const rootSegments = APP_ROOT_DIR.split('/')
	if (segments.length < rootSegments.length) return undefined
	for (let i = 0; i < rootSegments.length; i++) {
		if (segments[i].toLowerCase() !== rootSegments[i].toLowerCase()) {
			return undefined
		}
	}
	if (segments.length === rootSegments.length) return ''
	const id = segments[rootSegments.length].toLowerCase()
	return appIdSchema.safeParse(id).success ? id : undefined
}
/** True for KV, diagnostics and state files that only the host may mutate. */
export function isHostFileName(fileName: string): boolean {
	const lower = fileName.toLowerCase()
	return (APP_HOST_FILES as readonly string[]).some(
		(hostFile) => hostFile.toLowerCase() === lower,
	)
}
/** The Apps root or one App directory itself; its lifecycle belongs to the host. */
export function isAppDirectoryPath(vaultPath: string): boolean {
	const id = appIdFromPath(vaultPath)
	if (id === undefined) return false
	const segments = vaultPath
		.replace(/^\/+/, '')
		.replace(/\/+$/, '')
		.split('/')
		.filter(Boolean)
	const rootLength = APP_ROOT_DIR.split('/').length
	return segments.length === rootLength || segments.length === rootLength + 1
}
export function isReservedAppPath(vaultPath: string): boolean {
	const id = appIdFromPath(vaultPath)
	if (!id) return false
	const segments = vaultPath
		.replace(/^\/+/, '')
		.replace(/\/+$/, '')
		.split('/')
		.filter(Boolean)
	const rootLength = APP_ROOT_DIR.split('/').length
	if (segments.length <= rootLength + 1) return false
	return isHostFileName(segments.slice(rootLength + 1).join('/'))
}
