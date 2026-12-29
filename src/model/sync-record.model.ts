import { syncRecordSchema } from '~/migrations/versioned-types/sync-baseline'
import type {
	FileSyncRecordModel,
	SyncRecordModel,
} from '~/migrations/versioned-types'

export function isFileSyncRecordModel(
	record: SyncRecordModel,
): record is FileSyncRecordModel {
	return !record.local.isDir
}

export function isSyncRecordModel(value: unknown): value is SyncRecordModel {
	return syncRecordSchema.safeParse(value).success
}
