import { describe, expect, it } from 'vitest'
import { toArrayBuffer } from './uint8array-to-arraybuffer'

describe('toArrayBuffer', () => {
	it('copies a view that spans its entire buffer', () => {
		const bytes = new Uint8Array([1, 2, 3])
		const buffer = toArrayBuffer(bytes)

		bytes[0] = 0

		expect(new Uint8Array(buffer)).toEqual(new Uint8Array([1, 2, 3]))
	})

	it.each([ArrayBuffer, SharedArrayBuffer])(
		'copies only the bytes within a view backed by %p',
		(BufferConstructor) => {
			const bytes = new Uint8Array(new BufferConstructor(4))
			bytes.set([1, 2, 3, 4])

			const buffer = toArrayBuffer(bytes.subarray(1, 3))

			expect(buffer).toBeInstanceOf(ArrayBuffer)
			expect(new Uint8Array(buffer)).toEqual(new Uint8Array([2, 3]))
		},
	)
})
