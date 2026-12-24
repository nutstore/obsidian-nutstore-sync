import { BaseTask, BaseTaskOptions, type ScopeTarget } from './task.interface'

export enum SkipReason {
	ManualConflict = 'manual-conflict',
	ReleaseConflict = 'release-conflict',
	FileTooLarge = 'file-too-large',
	FolderContainsIgnoredItems = 'folder-contains-ignored-items',
	ConflictInSendOnlyMode = 'conflict-in-send-only-mode',
	ConflictInReceiveOnlyMode = 'conflict-in-receive-only-mode',
	DeletedLocallyButChangedRemotely = 'deleted-locally-but-changed-remotely',
	DeletedRemotelyButChangedLocally = 'deleted-remotely-but-changed-locally',
	PathTypeConflict = 'path-type-conflict',
	PathCaseConflict = 'path-case-conflict',
}

export type SkippedTaskReasonOptions =
	| { reason: SkipReason.ReleaseConflict }
	| {
			reason: SkipReason.FileTooLarge
			maxSize: number
			remoteSize?: number
			localSize?: number
	  }
	| {
			reason: SkipReason.FolderContainsIgnoredItems
			ignoredPaths: string[]
	  }
	| {
			reason: SkipReason.ConflictInSendOnlyMode
	  }
	| {
			reason: SkipReason.ConflictInReceiveOnlyMode
	  }
	| {
			reason: SkipReason.DeletedLocallyButChangedRemotely
	  }
	| {
			reason: SkipReason.DeletedRemotelyButChangedLocally
	  }
	| {
			reason: SkipReason.PathTypeConflict
	  }
	| {
			reason: SkipReason.PathCaseConflict
			conflictingPaths: readonly string[]
	  }

export type SkippedTaskOptions = BaseTaskOptions & SkippedTaskReasonOptions

export default class SkippedTask extends BaseTask {
	/** Touches only the record or nothing at all, never the subtree. */
	override get scopeTargets(): ScopeTarget[] {
		return [
			{
				path: this.localPath,
				subtree: false,
				isDir: this.options.isDir === true,
			},
		]
	}

	constructor(readonly options: SkippedTaskOptions) {
		super(options)
	}

	exec() {
		return {
			success: true,
			skipRecord: true,
		} as const
	}
}
