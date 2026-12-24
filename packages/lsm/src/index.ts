type Awaitable<T> = T | Promise<T>
type Origin = { version: 0; upgrade?: never }
type Upgrade<Context> = {
	version: number
	upgrade: (ctx: Context) => Awaitable<void | 'pause'>
}

// The position in the tuple is also the only legal target of that edge.
type Contiguous<T extends readonly unknown[]> = {
	[
		K in keyof T as K extends `${number}` ? K : never
	]: K extends `${infer N extends number}` ? { version: N } : never
}

/** An existing unversioned domain starts at 0. Empty storage starts at latest. */
export function defineMigration<
	Context,
	const Versions extends readonly [Origin, ...Upgrade<Context>[]],
>(definition: {
	detect: (ctx: Context) => Awaitable<number | 'empty'>
	versions: Versions & Contiguous<Versions>
}) {
	const { detect, versions } = definition
	if (!versions.length || typeof detect !== 'function')
		throw new TypeError('Expected a version detector and version 0')
	const upgrades = Array.from(versions, (entry, index) => {
		if (
			entry?.version !== index ||
			(index === 0
				? entry.upgrade !== undefined
				: typeof entry.upgrade !== 'function')
		)
			throw new TypeError(`Invalid migration declaration at version ${index}`)
		return entry.upgrade
	})
	const latest = upgrades.length - 1

	async function run(ctx: Context): Promise<Versions[number]['version']> {
		const start = await detect(ctx)
		if (start === 'empty') return latest
		if (!Number.isSafeInteger(start) || start < 0 || start > latest)
			throw new RangeError(`Unsupported migration version: ${start}`)
		for (let target = start + 1; target <= latest; target++) {
			const result = await upgrades[target]!(ctx)
			if (result === 'pause') return target - 1
			if (result !== undefined)
				throw new TypeError(`Invalid upgrade result for version ${target}`)
			const observed = await detect(ctx)
			if (observed !== target)
				throw new Error(`Migration expected ${target}, observed ${observed}`)
		}
		return latest
	}

	return { latest, run }
}
