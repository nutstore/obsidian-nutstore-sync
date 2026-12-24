import { isPersistedChatSession } from '~/migrations/versioned-types/chat-session'
import { limitAsync } from 'es-toolkit'
import { fromUint8Array } from 'js-base64'
import type { ChatSession } from '~/ai/chat/types'
import type {
	PersistedBinaryRecord,
	PersistedBlobRecord,
	PersistedChatSession,
	PersistedUrlRecord,
} from '~/migrations/versioned-types'

const BLOB_RECORD_MARKER_V2 = '__nutstore_chat_blob_v2'
const URL_RECORD_MARKER = '__nutstore_chat_url_v1'
const BINARY_RECORD_MARKER_V2 = '__nutstore_chat_binary_v2'

/** Kinds emitted by current writes. Older V2 records may contain other views. */
type PersistedBinaryKind = 'arraybuffer' | 'Uint8Array'

type WritablePersistedBinaryRecord = Omit<PersistedBinaryRecord, 'kind'> & {
	kind: PersistedBinaryKind
}

/**
 * Blobs are immutable; caching their base64url encoding weakly turns repeated
 * whole-session persists across long `apply_patch` conversations from O(k^2)
 * Blob reads into O(k).
 */
const encodedBlobCache = new WeakMap<Blob, string>()

// Only views restored by the importer may be re-encoded as bytes.
const importedViews = new WeakSet<ArrayBufferView>()

export function base64UrlToArrayBuffer(value: string): ArrayBuffer {
	const base64 = value.replace(/-/g, '+').replace(/_/g, '/')
	const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4)
	const binary = atob(padded)
	const buffer = new ArrayBuffer(binary.length)
	const bytes = new Uint8Array(buffer)
	for (let i = 0; i < binary.length; i += 1) {
		bytes[i] = binary.charCodeAt(i)
	}
	return buffer
}

function createBinaryRecord(
	value: ArrayBuffer | Uint8Array,
): WritablePersistedBinaryRecord {
	if (value instanceof ArrayBuffer) {
		return {
			[BINARY_RECORD_MARKER_V2]: true,
			kind: 'arraybuffer',
			data: fromUint8Array(new Uint8Array(value), true),
		}
	}
	return {
		[BINARY_RECORD_MARKER_V2]: true,
		kind: 'Uint8Array',
		data: fromUint8Array(value, true),
	}
}

function isPersistedBlobRecord(value: unknown): value is PersistedBlobRecord {
	return (
		!!value &&
		typeof value === 'object' &&
		(value as Partial<PersistedBlobRecord>)[BLOB_RECORD_MARKER_V2] === true &&
		typeof (value as Partial<PersistedBlobRecord>).type === 'string' &&
		typeof (value as Partial<PersistedBlobRecord>).data === 'string'
	)
}

export function isPersistedBinaryRecord(
	value: unknown,
): value is PersistedBinaryRecord {
	return (
		!!value &&
		typeof value === 'object' &&
		(value as Partial<PersistedBinaryRecord>)[BINARY_RECORD_MARKER_V2] ===
			true &&
		typeof (value as Partial<PersistedBinaryRecord>).kind === 'string' &&
		typeof (value as Partial<PersistedBinaryRecord>).data === 'string'
	)
}

function isPersistedUrlRecord(value: unknown): value is PersistedUrlRecord {
	return (
		!!value &&
		typeof value === 'object' &&
		(value as Partial<PersistedUrlRecord>)[URL_RECORD_MARKER] === true &&
		typeof (value as Partial<PersistedUrlRecord>).href === 'string'
	)
}

interface BlobEncoding {
	blob: Blob
	record: PersistedBlobRecord
}

/**
 * Clones the graph synchronously so later mutations cannot enter the snapshot,
 * while collecting Blob payloads for one bounded asynchronous pass.
 */
function encodeBlobs(value: unknown, blobs: BlobEncoding[]): unknown {
	if (value instanceof Blob) {
		const cached = encodedBlobCache.get(value)
		const record: PersistedBlobRecord = {
			[BLOB_RECORD_MARKER_V2]: true,
			type: value.type,
			data: cached ?? '',
		}
		if (cached === undefined) {
			blobs.push({ blob: value, record })
		}
		return record
	}
	if (value instanceof URL) {
		return {
			[URL_RECORD_MARKER]: true,
			href: value.href,
		} satisfies PersistedUrlRecord
	}
	if (value instanceof ArrayBuffer || value instanceof Uint8Array) {
		return createBinaryRecord(value)
	}
	if (ArrayBuffer.isView(value)) {
		if (importedViews.has(value))
			return createBinaryRecord(
				new Uint8Array(value.buffer, value.byteOffset, value.byteLength),
			)
		throw new TypeError(
			'Only ArrayBuffer and Uint8Array are supported in chat session persistence',
		)
	}
	if (Array.isArray(value)) {
		return value.map((entry) => encodeBlobs(entry, blobs))
	}
	if (!value || typeof value !== 'object') {
		return value
	}

	return Object.fromEntries(
		Object.entries(value).map(([key, entry]) => [
			key,
			encodeBlobs(entry, blobs),
		]),
	)
}

/** Blob reads are memory-heavy; keep only a few buffers alive at once. */
const encodeBlob = limitAsync(async ({ blob, record }: BlobEncoding) => {
	const encoded = fromUint8Array(new Uint8Array(await blob.arrayBuffer()), true)
	encodedBlobCache.set(blob, encoded)
	record.data = encoded
}, 3)

function decodeBinaryRecord(
	value: PersistedBinaryRecord,
): ArrayBuffer | ArrayBufferView {
	const buffer = base64UrlToArrayBuffer(value.data)
	if (value.kind === 'arraybuffer') {
		return buffer
	}
	if (value.kind === 'Uint8Array') {
		return new Uint8Array(buffer)
	}
	return buffer
}

/**
 * Decodes in place on the freshly parsed snapshot. `JSON.parse` already
 * produced a private graph, so replacing records in their parents avoids a
 * second copy of the whole session.
 */
export function decodeSessionValues(
	value: unknown,
	decodeAdditional?: (value: object) => unknown,
): unknown {
	if (decodeAdditional && value && typeof value === 'object') {
		const decoded = decodeAdditional(value)
		if (decoded !== undefined) {
			if (ArrayBuffer.isView(decoded)) importedViews.add(decoded)
			return decoded
		}
	}
	if (isPersistedBlobRecord(value)) {
		const blob = new Blob([base64UrlToArrayBuffer(value.data)], {
			type: value.type,
		})
		if (/^[A-Za-z0-9_-]*$/.test(value.data)) {
			encodedBlobCache.set(blob, value.data)
		}
		return blob
	}
	if (isPersistedBinaryRecord(value)) {
		return decodeBinaryRecord(value)
	}
	if (isPersistedUrlRecord(value)) {
		return new URL(value.href)
	}
	if (Array.isArray(value)) {
		for (let index = 0; index < value.length; index += 1) {
			value[index] = decodeSessionValues(value[index], decodeAdditional)
		}
		return value
	}
	if (
		!value ||
		typeof value !== 'object' ||
		value instanceof Blob ||
		value instanceof ArrayBuffer ||
		ArrayBuffer.isView(value)
	) {
		return value
	}

	const record = value as Record<string, unknown>
	for (const key of Object.keys(record)) {
		const entry = decodeSessionValues(record[key], decodeAdditional)
		if (key === '__proto__') {
			Object.defineProperty(record, key, {
				value: entry,
				writable: true,
				enumerable: true,
				configurable: true,
			})
		} else {
			record[key] = entry
		}
	}
	return record
}

/**
 * A whole ChatSession is persisted as a plain JSON file. Nested Blob/File
 * values, ArrayBuffers and Uint8Arrays cannot survive JSON.stringify, so
 * every binary payload is base64url-encoded and restored at the session
 * boundary instead. The migration service decodes pre-current records before
 * the current session store starts.
 */
export async function encodeChatSessionForStorage(
	session: ChatSession,
): Promise<PersistedChatSession> {
	const blobs: BlobEncoding[] = []
	const snapshot = encodeBlobs(session, blobs)
	await Promise.all(blobs.map(encodeBlob))
	if (!isPersistedChatSession(snapshot))
		throw new TypeError('Invalid chat session snapshot')
	return snapshot
}

/**
 * Restores binary values in place. The input snapshot is consumed: callers must
 * not reuse it after decoding.
 */
export function decodeChatSessionFromStorage(
	stored: PersistedChatSession,
): ChatSession {
	return decodeSessionValues(stored) as ChatSession
}
