/** File and directory statistics stored by the first sync baseline. */
export type StatModel =
	| {
			path: string
			basename: string
			isDir: true
			isDeleted: boolean
			mtime?: number
	  }
	| {
			path: string
			basename: string
			isDir: false
			isDeleted: boolean
			mtime: number
			size: number
	  }

/** A sync record stored by the first sync baseline. */
export interface SyncRecordModel {
	local: StatModel
	remote: StatModel
	base?: {
		key: string
	}
}
