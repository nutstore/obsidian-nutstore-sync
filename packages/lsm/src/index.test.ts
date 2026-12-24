import { describe, expect, expectTypeOf, it } from 'vitest'
import { defineMigration } from './index'

interface Storage {
	version: number | 'empty'
	pause?: boolean
	writes: number[]
}

const detect = (storage: Storage) => storage.version
const migration = defineMigration({
	detect,
	versions: [
		{ version: 0 },
		{
			version: 1,
			upgrade(storage) {
				storage.writes.push(1)
				storage.version = 1
			},
		},
		{
			version: 2,
			upgrade(storage) {
				if (storage.pause) return 'pause'
				storage.writes.push(2)
				storage.version = 2
			},
		},
		{
			version: 3,
			upgrade(storage) {
				storage.writes.push(3)
				storage.version = 3
			},
		},
	],
})

describe('versioned migrations', () => {
	it.each([
		[0, [1, 2, 3]],
		[1, [2, 3]],
		[2, [3]],
		[3, []],
		['empty', []],
	] as const)(
		'upgrades only missing versions from %s',
		async (version, expected) => {
			const storage: Storage = { version, writes: [] }
			expectTypeOf(migration.run).returns.toEqualTypeOf<
				Promise<0 | 1 | 2 | 3>
			>()
			expect(await migration.run(storage)).toBe(3)
			expect(storage.version).toBe(version === 'empty' ? 'empty' : 3)
			await migration.run(storage)
			expect(storage.writes).toEqual(expected)
		},
	)

	it('resumes from the last committed version in independent runs', async () => {
		const a: Storage = { version: 0, pause: true, writes: [] }
		const b: Storage = { version: 1, writes: [] }
		expect(await Promise.all([migration.run(a), migration.run(b)])).toEqual([
			1, 3,
		])
		expect(a.version).toBe(1)
		expect(b.writes).toEqual([2, 3])
		a.pause = false
		await migration.run(a)
		expect(a.writes).toEqual([1, 2, 3])
	})

	it.each([-1, 0.5, NaN, 4])(
		'preserves unsupported version %s',
		async (version) => {
			const storage = { version, writes: [] }
			await expect(migration.run(storage)).rejects.toThrow(RangeError)
			expect(storage).toEqual({ version, writes: [] })
		},
	)

	it.each([0, 2, 'empty'] as const)(
		'checks each observed version including %s',
		async (observed) => {
			const machine = defineMigration({
				detect,
				versions: [
					{ version: 0 },
					{
						version: 1,
						upgrade(storage) {
							storage.version = observed
						},
					},
					{
						version: 2,
						upgrade() {
							throw new Error('unreachable')
						},
					},
				],
			})
			await expect(machine.run({ version: 0, writes: [] })).rejects.toThrow(
				'expected 1',
			)
		},
	)

	it('does not run the next edge when an upgrade fails', async () => {
		const machine = defineMigration({
			detect,
			versions: [
				{ version: 0 },
				{
					version: 1,
					upgrade() {
						throw new Error('interrupted')
					},
				},
				{
					version: 2,
					upgrade() {
						throw new Error('unreachable')
					},
				},
			],
		})
		await expect(machine.run({ version: 0, writes: [] })).rejects.toThrow(
			'interrupted',
		)
	})

	it('rejects gaps, duplicates and missing upgrades before running', () => {
		const upgrade = () => {}
		expect(() =>
			defineMigration({
				detect,
				// @ts-expect-error missing version 1
				versions: [{ version: 0 }, { version: 2, upgrade }],
			}),
		).toThrow(TypeError)
		expect(() =>
			defineMigration({
				detect,
				versions: [
					{ version: 0 },
					{ version: 1, upgrade },
					// @ts-expect-error version 1 declared twice
					{ version: 1, upgrade },
				],
			}),
		).toThrow(TypeError)
		expect(() =>
			defineMigration({
				detect,
				// @ts-expect-error every target requires an upgrade
				versions: [{ version: 0 }, { version: 1 }],
			}),
		).toThrow(TypeError)
	})
})
