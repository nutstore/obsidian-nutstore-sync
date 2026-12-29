import { CHAT_META_VERSION } from '~/migrations/versioned-types/chat-meta'
import { CHAT_SESSION_VERSION } from '~/migrations/versioned-types/chat-session'
export class UnsupportedChatSchemaVersionError extends Error {
	constructor(
		public readonly schemaVersion: number,
		kind: 'session' | 'meta' = 'session',
	) {
		super(`Unsupported chat ${kind} schemaVersion: ${schemaVersion}`)
		this.name = 'UnsupportedChatSchemaVersionError'
	}
}

function readFutureSchemaVersion(
	value: unknown,
	maxSupported: number,
): number | undefined {
	if (!value || typeof value !== 'object') return undefined
	const version = (value as { schemaVersion?: unknown }).schemaVersion
	if (
		typeof version === 'number' &&
		Number.isFinite(version) &&
		version > maxSupported
	) {
		return version
	}
	return undefined
}

/**
 * Returns the unsupported future schema version when a chat session (or its
 * persisted `{ session }` file envelope) targets a newer plugin schema.
 */
export function getUnsupportedChatSessionSchemaVersion(
	value: unknown,
): number | undefined {
	const direct = readFutureSchemaVersion(value, CHAT_SESSION_VERSION)
	if (direct !== undefined) return direct
	if (value && typeof value === 'object' && 'session' in value) {
		return readFutureSchemaVersion(
			(value as { session?: unknown }).session,
			CHAT_SESSION_VERSION,
		)
	}
	return undefined
}

export function getUnsupportedChatMetaSchemaVersion(
	value: unknown,
): number | undefined {
	return readFutureSchemaVersion(value, CHAT_META_VERSION)
}
