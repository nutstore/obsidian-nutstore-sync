import type { V1PersistedBlobRecord } from '../../versioned-types/chat-session/fragments'
import {
	decodeSessionValues,
	base64UrlToArrayBuffer,
	isPersistedBinaryRecord,
} from '~/ai/chat/session/session-persistence'
import type { PersistedBinaryRecord } from '~/migrations/versioned-types'
import { migrateChatSession } from './session'

const BLOB_RECORD_MARKER_V1 = '__nutstore_chat_blob_v1'
type StoredViewConstructor = new (buffer: ArrayBuffer) => ArrayBufferView

const STORED_VIEW_CONSTRUCTORS: Record<string, StoredViewConstructor> = {
	Int8Array,
	Uint8ClampedArray,
	Int16Array,
	Uint16Array,
	Int32Array,
	Uint32Array,
	Float32Array,
	Float64Array,
}

if (typeof BigInt64Array !== 'undefined') {
	STORED_VIEW_CONSTRUCTORS.BigInt64Array = BigInt64Array
}
if (typeof BigUint64Array !== 'undefined') {
	STORED_VIEW_CONSTRUCTORS.BigUint64Array = BigUint64Array
}

function isV1PersistedBlobRecord(
	value: unknown,
): value is V1PersistedBlobRecord {
	return (
		!!value &&
		typeof value === 'object' &&
		(value as Partial<V1PersistedBlobRecord>)[BLOB_RECORD_MARKER_V1] === true &&
		typeof (value as Partial<V1PersistedBlobRecord>).type === 'string' &&
		(value as Partial<V1PersistedBlobRecord>).data instanceof ArrayBuffer
	)
}

function decodeBinaryRecord(
	value: PersistedBinaryRecord,
): ArrayBuffer | ArrayBufferView {
	const buffer = base64UrlToArrayBuffer(value.data)

	if (value.kind === 'dataview') return new DataView(buffer)
	if (value.kind === 'Buffer') return new Uint8Array(buffer)
	const viewCtor = STORED_VIEW_CONSTRUCTORS[value.kind]
	if (viewCtor) {
		try {
			return new viewCtor(buffer)
		} catch {
			// Keep the bytes when a historical view constructor is unavailable.
		}
	}
	return buffer
}

function decodeStoredValue(value: object) {
	if (isV1PersistedBlobRecord(value))
		return new Blob([value.data], { type: value.type })
	if (ArrayBuffer.isView(value)) return value
	if (
		isPersistedBinaryRecord(value) &&
		value.kind !== 'arraybuffer' &&
		value.kind !== 'Uint8Array'
	)
		return decodeBinaryRecord(value)
	return undefined
}

/** Decode the 1.6.2 IndexedDB/session payload at the migration boundary. */
export function decodeStoredChatSession(stored: unknown): unknown {
	return decodeSessionValues(stored, decodeStoredValue)
}

export function migrateStoredChatSession(stored: unknown) {
	return migrateChatSession(decodeStoredChatSession(stored))
}
