import * as z from 'zod/mini'

const common = {
	path: z.string(),
	basename: z.string(),
	isDeleted: z.boolean(),
}
const dir = z.object({
	...common,
	isDir: z.literal(true),
	mtime: z.optional(z.number()),
})
const file = z.object({
	...common,
	isDir: z.literal(false),
	mtime: z.number(),
	size: z.int().check(z.nonnegative()),
	sizeUnknown: z.optional(z.literal(true)),
	etag: z.optional(z.nullable(z.string())),
	revision: z.optional(z.number()),
})
export const statSchema = z.discriminatedUnion('isDir', [dir, file])
export type StatModel = z.infer<typeof statSchema>
export type FileStatModel = z.infer<typeof file>
export const digestSchema = z.string().check(z.regex(/^[0-9a-f]{64}$/))
const dirRecord = z.object({
	local: dir,
	remote: dir,
	base: z.optional(z.never()),
})
const fileRecord = z.object({
	local: file,
	remote: file,
	base: z.optional(z.object({ key: digestSchema })),
})
export const syncRecordSchema = z.union([fileRecord, dirRecord])
export type DirSyncRecordModel = z.infer<typeof dirRecord>
export type FileSyncRecordModel = z.infer<typeof fileRecord>
export type SyncRecordModel = z.infer<typeof syncRecordSchema>
export interface BaselineBucket {
	records: [string, SyncRecordModel][]
}

export interface RemoteUnreadableEntry {
	path: string
	operation: 'list' | 'stat'
	status?: string
}

export interface TraverseWebDAVCache {
	rootCursor: string
	queue: string[]
	/** Unresolved directory or file reads; an empty queue alone does not imply completeness. */
	pendingVerification: string[]
	/** Remote entries whose PROPFIND returned non-200 status; protected by SyncScope across runs. */
	unreadablePaths?: RemoteUnreadableEntry[]
	nodes: Record<string, StatModel[]>
	/** Timestamp (ms) of the last completed root-to-leaf full scan + delta catch-up. */
	lastFullScanAt?: number
}
