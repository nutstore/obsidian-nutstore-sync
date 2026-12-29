import { expect, it } from 'vitest'
import { migrateSyncedSettings } from './synced-settings'

it('converts legacy sync options while keeping AI settings in data.json', () => {
	const migrated = migrateSyncedSettings({
		remoteDir: '同步目录 📘',
		conflictStrategy: 'diff3',
		downloadChunkSize: '2 MiB',
		filterRules: {
			exclusionRules: [{ expr: '**/.*', options: { caseSensitive: false } }],
			inclusionRules: [{ expr: '.obsidian', options: { caseSensitive: true } }],
		},
		aiModule: 'disabled',
		ai: { yolo: true },
	})

	expect(migrated.changed).toBe(true)
	expect(migrated.sync).toEqual({
		remoteDir: '同步目录 📘',
		conflictStrategy: 'ns-conflict',
		mobileAppDownloadFileChunkSize: '2 MiB',
		filterRules: {
			rules: [
				{ expr: '**/.*', options: { caseSensitive: false }, type: 'exclude' },
				{
					expr: '.obsidian',
					options: { caseSensitive: true },
					type: 'include',
				},
			],
		},
	})
	expect(migrated.settings).toEqual({
		ai: { yolo: true, moduleState: 'disabled' },
	})
	expect(migrateSyncedSettings(migrated.settings).changed).toBe(false)
})

it('preserves the order of an existing filter rule list', () => {
	const filterRules = {
		rules: [
			{ expr: '*.md', options: { caseSensitive: true }, type: 'include' },
			{ expr: '草稿.md', options: { caseSensitive: false }, type: 'exclude' },
		],
	}
	expect(migrateSyncedSettings({ filterRules }).sync.filterRules).toEqual(
		filterRules,
	)
})

it('keeps credentials out of the sync and AI settings projections', () => {
	const { settings, sync } = migrateSyncedSettings({
		account: 'manual',
		credential: 'password',
		oauthResponseText: 'old token',
		ssoCredentials: {
			username: 'name',
			access_token: 'device token',
			userid: 'id',
		},
		manualWebDavCredentials: { account: 'local', password: 'device password' },
		ai: { yolo: true, credential: 'nested' },
	})

	expect(settings).toStrictEqual({ ai: { yolo: true } })
	expect(sync).toEqual({})
})
