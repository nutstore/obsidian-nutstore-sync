import type { LocalBinaryKV } from '~/storage'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

export interface LocalJsonSnapshot<T> {
	value?: T
	/** The object exists but is unreadable or no longer matches the expected shape. */
	damaged: boolean
}

function encodeLocalJson(value: unknown): Uint8Array {
	return encoder.encode(JSON.stringify(value))
}

export function decodeLocalJson<T>(
	bytes: Uint8Array,
	accepts: (value: unknown) => value is T,
): T | undefined {
	try {
		const value = JSON.parse(decoder.decode(bytes)) as unknown
		return accepts(value) ? value : undefined
	} catch {
		return undefined
	}
}

export type LocalJsonStore<T> = ReturnType<typeof localJson<T>>

export function localJson<T>(
	kv: LocalBinaryKV,
	key: string,
	accepts: (value: unknown) => value is T,
) {
	async function persist(operation: ReturnType<LocalBinaryKV['put']>) {
		const result = await operation
		if (!result.ok)
			throw new Error(
				`Local storage ${result.error.code} for ${key}: ${result.error.message}`,
				{ cause: result.error },
			)
	}
	return {
		key,
		async read(): Promise<LocalJsonSnapshot<T>> {
			const result = await kv.get(key)
			if (!result.ok) return { damaged: true }
			if (!result.value) return { damaged: false }
			const value = decodeLocalJson(result.value, accepts)
			return value === undefined ? { damaged: true } : { value, damaged: false }
		},
		async write(value: T) {
			if (!accepts(value)) throw new Error(`Invalid local state: ${key}`)
			await persist(kv.put(key, encodeLocalJson(value)))
		},
		clear: () => persist(kv.delete(key)),
	}
}
