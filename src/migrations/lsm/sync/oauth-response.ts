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
export async function decryptOAuthUsername(raw: string): Promise<string> {
	const normalized = raw.replace(/\s+/g, '')
	if (
		normalized.length === 0 ||
		normalized.length % 4 !== 0 ||
		!/^[A-Za-z0-9+/]+={0,2}$/.test(normalized)
	) {
		throw new Error('Invalid OAuth response')
	}
	const packed = toUint8Array(normalized)
	if (packed.byteLength < OAUTH_RESPONSE_IV_BYTES + OAUTH_RESPONSE_TAG_BYTES) {
		throw new Error('Invalid OAuth response')
	}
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
	let value: unknown
	try {
		value = JSON.parse(decoder.decode(plaintext)) as unknown
	} catch (error) {
		throw new Error('Invalid OAuth response', { cause: error })
	}
	const parsed = webDavCredentialsSchema.safeParse(value)
	if (!parsed.success) throw new Error('Invalid OAuth response')
	return parsed.data.username.trim()
}
