import { FsWalkResult } from '~/fs/fs.interface'
import type {
	FileStatModel,
	StatModel,
	SyncRecordModel,
} from '~/migrations/versioned-types'
import type { SyncLogger } from '~/sync/log'
import {
	ConflictStrategy,
	type ResolutionStrategy,
} from '../tasks/conflict-resolve.task'
import { SkippedTaskReasonOptions } from '../tasks/skipped.task'
import type { MoveRemoteTaskOptions } from '../tasks/move-remote.task'
import { BaseTask } from '../tasks/task.interface'

export interface SyncDecisionSettings {
	skipLargeFiles: { maxSize: string }
	mobileAppDownloadFileChunkSize: string
	conflictStrategy: ConflictStrategy
	configDir: string
}

export type SyncRecordItem = SyncRecordModel

export interface TaskOptions {
	remotePath: string
	localPath: string
	remoteBaseDir: string
	recursive?: boolean
	isDir?: boolean
}

export type MoveRemoteTaskOptionsInput = TaskOptions &
	Pick<
		MoveRemoteTaskOptions,
		| 'fromLocalPath'
		| 'fromRemotePath'
		| 'expectedLocalStat'
		| 'expectedRemoteEtag'
	>

export interface ConflictTaskOptions extends TaskOptions {
	record?: SyncRecordItem
	strategy: ResolutionStrategy
	localStat: StatModel
	remoteStat: StatModel
	mobileAppDownloadFileChunkSize?: string
	allowsCopyPath?: (path: string) => boolean
}

export interface PullTaskOptions extends TaskOptions {
	local: FileStatModel | undefined
	baseHash?: string
	remoteSize?: number
	mobileAppDownloadFileChunkSize?: string
}

export type SkippedTaskOptions = TaskOptions & SkippedTaskReasonOptions

export interface TaskFactory {
	createPullTask(options: PullTaskOptions): Promise<BaseTask>
	createPushTask(options: TaskOptions): BaseTask
	createMoveRemoteTask(options: MoveRemoteTaskOptionsInput): BaseTask
	createConflictResolveTask(options: ConflictTaskOptions): BaseTask
	createNoopTask(options: TaskOptions): BaseTask
	createRemoveLocalTask(options: TaskOptions): BaseTask
	createRemoveRemoteTask(options: TaskOptions): BaseTask
	createMkdirLocalTask(options: TaskOptions): BaseTask
	createMkdirRemoteTask(options: TaskOptions): BaseTask
	createCleanRecordTask(options: TaskOptions): BaseTask
	createFilenameErrorTask(options: TaskOptions): BaseTask
	createSkippedTask(options: SkippedTaskOptions): BaseTask
}

export interface SyncDecisionInput {
	changedPullTargets?: ReadonlySet<string>
	logger: SyncLogger
	settings: SyncDecisionSettings
	localStats: FsWalkResult[]
	remoteStats: FsWalkResult[]
	syncRecords: Map<string, SyncRecordItem>
	remoteBaseDir: string
	compareRemoteContent: (
		path: string,
		etag: string,
		base: ArrayBuffer,
	) => Promise<boolean>
	getBaseContent: (key: string) => Promise<ArrayBuffer | null>
	compareFileContent: (
		filePath: string,
		baseContent: ArrayBuffer,
	) => Promise<boolean>
	getLocalContentHash: (
		filePath: string,
		size: number,
	) => Promise<string | null>
	taskFactory: TaskFactory
}
