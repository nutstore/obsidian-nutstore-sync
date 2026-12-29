import type { SyncRecordModel } from '~/migrations/versioned-types'
import type { SyncLocalState } from './local-state'

export class SyncRecord {
	private current?: Map<string, SyncRecordModel>

	constructor(readonly storage: SyncLocalState) {}

	private async load() {
		if (!this.current) {
			const { records } = await this.storage.baseline.read()
			this.current = records
		}
		return this.current
	}

	async batchDelete(paths: readonly string[]): Promise<void> {
		if (paths.length === 0) {
			return
		}
		const map = await this.getRecords()
		let deleted = false
		for (const path of paths) {
			if (map.delete(path)) {
				deleted = true
			}
		}
		if (deleted) {
			await this.setRecords(map)
		}
	}

	async getRecords(): Promise<Map<string, SyncRecordModel>> {
		return new Map(await this.load())
	}

	async setRecords(records: Map<string, SyncRecordModel>) {
		await this.storage.baseline.write(records)
		this.current = new Map(records)
	}

	async getRecord(path: string): Promise<SyncRecordModel | undefined> {
		if (this.current) {
			return this.current.get(path)
		}
		return await this.storage.baseline.readRecord(path)
	}
}
