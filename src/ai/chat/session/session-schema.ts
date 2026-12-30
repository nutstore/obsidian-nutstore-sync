import { CHAT_META_VERSION } from '~/migrations/versioned-types/chat-meta'
import {
	CHAT_SESSION_VERSION,
	type SessionMetadata,
} from '~/migrations/versioned-types/chat-session'

export function getMessageTimestamp(message: unknown) {
	if (!message || typeof message !== 'object' || !('metadata' in message))
		return
	const { metadata } = message
	if (!metadata || typeof metadata !== 'object' || !('createdAt' in metadata))
		return
	const { createdAt } = metadata
	return typeof createdAt === 'number' && Number.isFinite(createdAt)
		? createdAt
		: undefined
}

// A history sort key, never a replacement for missing fields on disk.
// null means readable but undated. A failed metadata read has no key.
export function getSessionActivityTime(
	session: SessionMetadata,
): number | null {
	if (session.updatedAt != null) return session.updatedAt
	const { master } = session.subagents
	for (let i = master.timeline.length - 1; i >= 0; i--) {
		const time = getMessageTimestamp(master.timeline[i])
		if (time !== undefined) return time
	}
	return session.createdAt ?? master.createdAt ?? null
}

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
