import { sha256Text } from '~/utils/sha256'
import { normalizeNutstoreBaseUrl } from './nutstore-endpoints'
import { stdRemotePath } from './std-remote-path'

/** Bump when the local sync-state namespace or its identity rules change. */
export const SYNC_BINDING_SCHEMA_VERSION = 1

function normalizeBindingEndpoint(value: string) {
	const trimmed = String(value ?? '').trim()
	if (!trimmed) return ''
	try {
		return normalizeNutstoreBaseUrl(trimmed)
	} catch {
		// Keep callers deterministic even when they provide an
		// endpoint that is outside the user-facing settings validation boundary.
		return trimmed.replace(/\/+$/, '')
	}
}

export function getSyncBindingKey(
	remoteAccountId: string,
	remoteEndpoint: string,
	remoteBaseDir: string,
) {
	const endpoint = normalizeBindingEndpoint(remoteEndpoint)
	const account = remoteAccountId.trim()
	const baseDir = stdRemotePath(remoteBaseDir)
	const digest = sha256Text(
		JSON.stringify([SYNC_BINDING_SCHEMA_VERSION, endpoint, account, baseDir]),
	)
	return `v${SYNC_BINDING_SCHEMA_VERSION}/${digest}`
}
