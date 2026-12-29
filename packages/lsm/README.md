# @nutstore/lsm

A linear state machine for persisted domain versions. Version 0 describes existing unversioned data. Each later declaration owns the upgrade from its immediate predecessor.

```ts
const migration = defineMigration({
	detect: (ctx: Context) => detectFormat(ctx),
	versions: [
		{ version: 0 },
		{ version: 1, upgrade: upgradeToV1 },
		{ version: 2, upgrade: upgradeToV2 },
	],
})
await migration.run(ctx)
```

Return `'empty'` for a new installation. It needs no writes or historical upgrades. A domain with data returns the version inferred from its persisted format.

Every run detects the version from storage. After each upgrade the detector must observe its immediate successor. Returning `'pause'` stops the run. Errors, unknown versions and unexpected observations also stop the run. The next invocation always detects again. Callers own error isolation, write verification and recovery from partially completed effects. There is no separate version store or transaction across stores.
