import { readRemoteBinary } from '~/utils/chunked-download'
import remotePathToAbsolute from '~/utils/remote-path-to-absolute'
import { Platform } from 'obsidian'
import { NutstoreFileSystem } from '~/fs/nutstore'
import { getMaxHashBytes } from '~/model/stat.model'
import { SyncRecord } from '~/sync/record'
import { arrayBufferEquals } from '~/utils/array-buffer-equals'
import { existsLocalPath, readLocalBinary } from '~/utils/local-vault-io'
import { sha256Hex } from '~/utils/sha256'
import { MaybePromise } from '~/utils/types'
import { NutstoreSync } from '..'
import CleanRecordTask from '../tasks/clean-record.task'
import ConflictResolveTask from '../tasks/conflict-resolve.task'
import FilenameErrorTask from '../tasks/filename-error.task'
import MkdirLocalTask from '../tasks/mkdir-local.task'
import MkdirRemoteTask from '../tasks/mkdir-remote.task'
import MoveRemoteTask from '../tasks/move-remote.task'
import NoopTask from '../tasks/noop.task'
import PullTask, { planPullTarget } from '../tasks/pull.task'
import PushTask from '../tasks/push.task'
import RemoveLocalTask from '../tasks/remove-local.task'
import RemoveRemoteTask from '../tasks/remove-remote.task'
import SkippedTask from '../tasks/skipped.task'
import { BaseTask } from '../tasks/task.interface'
import {
	ConflictTaskOptions,
	MoveRemoteTaskOptionsInput,
	PullTaskOptions,
	SkippedTaskOptions,
	SyncDecisionInput,
	TaskFactory,
	TaskOptions,
} from './sync-decision.interface'

export default abstract class BaseSyncDecider {
	constructor(
		protected sync: NutstoreSync,
		protected syncRecordStorage: SyncRecord,
		private readonly localStats: SyncDecisionInput['localStats'],
		private readonly changedPullTargets?: ReadonlySet<string>,
	) {}

	abstract decide(): MaybePromise<BaseTask[]>

	protected getSyncRecordStorage() {
		return this.syncRecordStorage
	}

	protected async buildDecisionInput(): Promise<SyncDecisionInput> {
		const syncRecordStorage = this.getSyncRecordStorage()
		const [syncRecords, remoteStats] = await Promise.all([
			syncRecordStorage.getRecords(),
			this.sync.remoteRootExists === false ? [] : this.sync.remoteFs.walk(),
		])

		const scope = this.sync.scope
		if (this.sync.remoteFs instanceof NutstoreFileSystem) {
			this.sync.remoteFs.scanned.clear()
			for (const { stat } of remoteStats)
				this.sync.remoteFs.scanned.set(stat.path, stat)
			for (const issue of this.sync.remoteFs.issues) {
				if (scope.matchesRules(issue.path, issue.operation === 'list')) {
					scope.report(issue)
					this.sync.logger.warn(
						'Remote subtree unavailable:',
						issue.path,
						issue.operation,
						issue.cause,
					)
				} else {
					scope.protect(issue.path)
				}
			}
		}
		scope.observe(this.localStats)
		scope.observe(remoteStats)

		const commonTaskOptions = {
			webdav: this.webdav,
			vault: this.vault,
			remoteBaseDir: this.remoteBaseDir,
			syncRecord: syncRecordStorage,
			logger: this.sync.logger,
		}

		const remoteEtags = new Map(
			remoteStats.map(({ stat }) => [
				stat.path,
				stat.isDir ? undefined : (stat.etag ?? null),
			]),
		)
		const taskFactory: TaskFactory = {
			createPullTask: async ({
				local,
				baseHash,
				...options
			}: PullTaskOptions) =>
				new PullTask({
					expectedLocal: await planPullTarget(this.vault, local, baseHash, {
						logger: this.sync.logger,
						phase: 'plan-pull',
						expectedSource: 'vault',
					}),
					...commonTaskOptions,
					...options,
					expectedRemoteEtag: remoteEtags.get(options.localPath) ?? null,
				}),
			createPushTask: (options: TaskOptions) =>
				new PushTask({
					...commonTaskOptions,
					...options,
					expectedRemoteEtag: remoteEtags.get(options.localPath),
				}),
			createMoveRemoteTask: (options: MoveRemoteTaskOptionsInput) =>
				new MoveRemoteTask({ ...commonTaskOptions, ...options }),
			createConflictResolveTask: (options: ConflictTaskOptions) =>
				new ConflictResolveTask({
					...commonTaskOptions,
					...options,
					allowsCopyPath: (path) =>
						scope.allows(path, { subtree: true }) &&
						(options.allowsCopyPath?.(path) ?? true),
				}),
			createNoopTask: (options: TaskOptions) =>
				new NoopTask({ ...commonTaskOptions, ...options }),
			createRemoveLocalTask: (options: TaskOptions) =>
				new RemoveLocalTask({
					...commonTaskOptions,
					...options,
					fileManager: this.sync.app.fileManager,
				}),
			createRemoveRemoteTask: (options: TaskOptions) =>
				new RemoveRemoteTask({ ...commonTaskOptions, ...options }),
			createMkdirLocalTask: (options: TaskOptions) =>
				new MkdirLocalTask({ ...commonTaskOptions, ...options }),
			createMkdirRemoteTask: (options: TaskOptions) =>
				new MkdirRemoteTask({ ...commonTaskOptions, ...options }),
			createCleanRecordTask: (options: TaskOptions) =>
				new CleanRecordTask({ ...commonTaskOptions, ...options }),
			createFilenameErrorTask: (options: TaskOptions) =>
				new FilenameErrorTask({ ...commonTaskOptions, ...options }),
			createSkippedTask: (options: SkippedTaskOptions) =>
				new SkippedTask({ ...commonTaskOptions, ...options }),
		}

		const compareFileContent = async (
			filePath: string,
			baseContent: ArrayBuffer,
		): Promise<boolean> => {
			if (!(await existsLocalPath(this.vault, filePath))) return false
			const currentContent = await readLocalBinary(this.vault, filePath)
			return arrayBufferEquals(baseContent, currentContent)
		}

		const getBaseContent = async (key: string): Promise<ArrayBuffer | null> => {
			const blob = await syncRecordStorage.storage.getBase(key)
			if (!blob) return null
			return await blob.arrayBuffer()
		}

		const getLocalContentHash = async (
			filePath: string,
			size: number,
		): Promise<string | null> => {
			if (size > getMaxHashBytes(Platform.isMobile)) {
				return null
			}
			if (!(await existsLocalPath(this.vault, filePath))) {
				return null
			}
			const content = await readLocalBinary(this.vault, filePath)
			return await sha256Hex(content)
		}

		return {
			changedPullTargets: this.changedPullTargets,
			logger: this.sync.logger,
			settings: {
				skipLargeFiles: this.sync.settings.skipLargeFiles,
				mobileAppDownloadFileChunkSize:
					this.sync.settings.mobileAppDownloadFileChunkSize,
				conflictStrategy: this.sync.conflictStrategy,
				configDir: this.vault.configDir,
			},
			localStats: scope.apply(this.localStats),
			remoteStats: scope.apply(remoteStats),
			syncRecords: new Map(
				[...syncRecords].filter(
					([path, record]) =>
						this.sync.remoteRootExists !== false &&
						scope.allowsRecord(path, record),
				),
			),
			remoteBaseDir: this.remoteBaseDir,
			compareRemoteContent: async (path, etag, base) => {
				const bytes = await readRemoteBinary(
					this.webdav,
					remotePathToAbsolute(this.remoteBaseDir, path),
					base.byteLength,
					etag,
				)
				return arrayBufferEquals(bytes, base)
			},
			getBaseContent,
			compareFileContent,
			getLocalContentHash,
			taskFactory,
		}
	}

	get webdav() {
		return this.sync.webdav
	}

	get vault() {
		return this.sync.vault
	}

	get remoteBaseDir() {
		return this.sync.remoteBaseDir
	}
}
