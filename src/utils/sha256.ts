import { sha256 as nobleSha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js'
import { fromUint8Array } from 'js-base64'

/** Synchronous UTF-8 digest for persistent identifiers. */
export function sha256Text(text: string) {
	return bytesToHex(nobleSha256(utf8ToBytes(text)))
}

export async function sha256(data: BufferSource) {
	return crypto.subtle.digest('SHA-256', data)
}

export async function sha256Hex(data: BufferSource) {
	const hashBuffer = await sha256(data)
	return bytesToHex(new Uint8Array(hashBuffer))
}

export async function sha256Base64(data: BufferSource) {
	const hashBuffer = await sha256(data)
	const hashBase64 = fromUint8Array(new Uint8Array(hashBuffer), false)
	return hashBase64
}
