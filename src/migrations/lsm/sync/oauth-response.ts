import { toUint8Array } from 'js-base64'
import { webDavCredentialsSchema } from '../../versioned-types/device-settings/v2'
import { toArrayBuffer } from '~/utils/uint8array-to-arraybuffer'

const OAUTH_RESPONSE_IV_BYTES = 12
const OAUTH_RESPONSE_TAG_BYTES = 16
const OBSIDIAN_SSO_KEY = toUint8Array(
	'SGFYSUNLWUJ1dEJFYThpdXFmczhrNmVRdm1Kd1RBekQ=',
)
const decoder = new TextDecoder()

/** Decode the encrypted OAuth response written by the released sync format. */
export async function readOAuthCredentials(raw: unknown) {
	if (typeof raw !== 'string') return undefined
	const normalized = raw.replace(/\s+/g, '')
	if (
		normalized.length === 0 ||
		normalized.length % 4 !== 0 ||
		!/^[A-Za-z0-9+/]+={0,2}$/.test(normalized)
	) {
		return undefined
	}
	try {
		const packed = toUint8Array(normalized)
		if (packed.byteLength < OAUTH_RESPONSE_IV_BYTES + OAUTH_RESPONSE_TAG_BYTES)
			return undefined
		const key = await crypto.subtle.importKey(
			'raw',
			toArrayBuffer(OBSIDIAN_SSO_KEY),
			{ name: 'AES-GCM' },
			false,
			['decrypt'],
		)
		const plaintext = await crypto.subtle.decrypt(
			{
				name: 'AES-GCM',
				iv: toArrayBuffer(packed.slice(0, OAUTH_RESPONSE_IV_BYTES)),
				tagLength: OAUTH_RESPONSE_TAG_BYTES * 8,
			},
			key,
			toArrayBuffer(packed.slice(OAUTH_RESPONSE_IV_BYTES)),
		)
		const value: unknown = JSON.parse(decoder.decode(plaintext))
		return webDavCredentialsSchema.safeParse(value).data
	} catch {
		return undefined
	}
}
