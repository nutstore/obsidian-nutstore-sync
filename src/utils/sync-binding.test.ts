import { describe, expect, it } from 'vitest'
import { getSyncBindingKey, SYNC_BINDING_SCHEMA_VERSION } from './sync-binding'

describe('getSyncBindingKey', () => {
	it('normalizes every identity component inside the key function', () => {
		expect(
			getSyncBindingKey(
				'  alice@example.com  ',
				'HTTPS://DAV.EXAMPLE.COM/dav///',
				'/SyncVault',
			),
		).toBe(
			getSyncBindingKey(
				'alice@example.com',
				'https://dav.example.com/dav',
				'/SyncVault/',
			),
		)
	})

	it('includes the namespace schema version and isolates each binding component', () => {
		const key = getSyncBindingKey(
			'alice@example.com',
			'https://dav.example.com/dav',
			'/SyncVault/',
		)

		expect(key).toMatch(
			new RegExp(`^v${SYNC_BINDING_SCHEMA_VERSION}/[0-9a-f]{64}$`),
		)
		for (const [account, endpoint, baseDir] of [
			['bob@example.com', 'https://dav.example.com/dav', '/SyncVault/'],
			['alice@example.com', 'https://other.example.com/dav', '/SyncVault/'],
			['alice@example.com', 'https://dav.example.com/dav', '/OtherVault/'],
		]) {
			expect(getSyncBindingKey(account, endpoint, baseDir)).not.toBe(key)
		}
	})
})
