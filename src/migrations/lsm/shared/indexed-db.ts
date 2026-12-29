import localforage from 'localforage'

export const PLUGIN_CACHE_DB_NAME = 'Nutstore_Plugin_Cache'

/** WebKit service failures can surface as AbortError as well as UnknownError.
 * These names permit one recovery attempt; they are not proof of disconnection.
 * Never classify by browser-localized messages or retry quota/serialization errors.
 */
function canRecover(error: unknown): boolean {
	return (
		typeof error === 'object' &&
		error !== null &&
		'name' in error &&
		(error.name === 'UnknownError' ||
			error.name === 'InvalidStateError' ||
			error.name === 'AbortError')
	)
}

export function createIndexedDbStorage<T>(name: string, storeName: string) {
	const instance = localforage.createInstance({ name, storeName })
	const shouldRecover = (error: unknown) =>
		instance.driver() === localforage.INDEXEDDB && canRecover(error)
	const recover = () => {
		// localforage 1.10 shares this connection across stores. Closing it forces
		// its transaction-level reconnect to reopen the database and update all
		// shared instances on the next call.
		// Keep this private-driver dependency here; integration tests exercise it
		// against the actual library so upgrades cannot silently break recovery.
		const driver = instance as LocalForage & {
			_dbInfo?: { db?: IDBDatabase | null }
		}
		driver._dbInfo?.db?.close()
	}

	async function runWithRecovery<R>(operation: () => Promise<R>): Promise<R> {
		try {
			return await operation()
		} catch (firstError) {
			if (!shouldRecover(firstError)) throw firstError
			recover()
			try {
				return await operation()
			} catch {
				throw firstError
			}
		}
	}

	return {
		set: (key: string, value: T) =>
			runWithRecovery(() => instance.setItem<T>(key, value)),
		get: (key: string) => runWithRecovery(() => instance.getItem<T>(key)),
		unset: (key: string) => runWithRecovery(() => instance.removeItem(key)),
		keys: () => runWithRecovery(() => instance.keys()),
		isUsingIndexedDb: () => instance.driver() === localforage.INDEXEDDB,
	}
}
