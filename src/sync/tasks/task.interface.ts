import { extractHttpStatus } from '~/utils/nutstore-dav-error'
import { Platform, type Vault } from 'obsidian'
import { getMaxHashBytes } from '~/model/stat.model'
import {
	type FileSyncRecordModel,
	type FileStatModel,
} from '~/migrations/versioned-types'
import { shouldStoreBase } from '~/sync/core/path-classifier'
import { sha256Hex } from '~/utils/sha256'
import { statVaultItem } from '~/utils/stat-vault-item'
import { toLocalStabilityActual } from '~/utils/local-stability'
import i18n from '~/i18n'
import { isAbsolute, join } from 'path-browserify'
import { WebDAVClient } from 'webdav'
import { SyncRecord } from '~/sync/record'
import type { SyncLogger } from '~/sync/log'
import { MaybePromise } from '~/utils/types'
import { normalizeVaultPath } from '~/utils/normalize-vault-path'

export interface BaseTaskOptions {
	vault: Vault
	webdav: WebDAVClient
	remoteBaseDir: string
	remotePath: string
	localPath: string
	syncRecord: SyncRecord
	logger: SyncLogger
	isDir?: boolean
}

interface TaskSuccessResult {
	success: true
	skipRecord?: boolean
}

interface TaskFailureResult {
	success: false
	error: TaskError
	skipRecord?: boolean
}

export type TaskResult = TaskSuccessResult | TaskFailureResult

/** A path a task may change, and how far that change reaches. */
export interface ScopeTarget {
	path: string
	/** The change may replace or remove everything beneath `path`. */
	subtree: boolean
	/** `path` names a directory, which decides how filter rules match it. */
	isDir: boolean
}

export abstract class BaseTask {
	constructor(readonly options: BaseTaskOptions) {}

	versionChanged?: 'remote' | 'local'

	protected async uploadFile(
		bytes: ArrayBuffer,
		etag: string | null | undefined,
	) {
		// Only a planned creation has no prior version. Nutstore ignores If-None-Match.
		if (etag !== undefined && !etag) {
			this.logger.warn({
				reason: 'remote file version unavailable for conditional upload',
				localPath: this.localPath,
				remotePath: this.remotePath,
				expectedRemoteEtag: etag,
			})
			throw new Error(i18n.t('sync.error.fileChanged'))
		}
		try {
			const uploaded = await this.webdav.putFileContents(
				this.remotePath,
				bytes,
				{
					overwrite: true,
					...(etag ? { headers: { 'If-Match': etag } } : {}),
				},
			)
			if (!uploaded) throw new Error('Upload failed')
		} catch (error) {
			if (etag && extractHttpStatus(error) === 412) {
				this.versionChanged = 'remote'
				this.snapshots.clear()
			}
			throw error
		}
	}

	/** Keep metadata and digest of the bytes transferred, never a later editor revision. */
	readonly snapshots = new Map<
		string,
		Omit<FileSyncRecordModel, 'remote'> & { remote?: FileStatModel }
	>()
	protected async capture(
		bytes: ArrayBuffer,
		before?: FileStatModel,
		remote?: FileStatModel,
	) {
		const local =
			before ??
			(await statVaultItem(this.vault, this.localPath, { adapterOnly: true }))
		if (!local || local.isDir || local.size !== bytes.byteLength) {
			this.logger.warn({
				reason: 'local file size changed while capturing task bytes',
				localPath: this.localPath,
				expected: { source: 'transfer', byteLength: bytes.byteLength },
				actual: toLocalStabilityActual(local),
			})
			throw new Error(i18n.t('sync.error.fileChanged'))
		}
		const key = shouldStoreBase(local.path, this.vault.configDir)
			? await this.syncRecord.storage.storeBase(bytes)
			: bytes.byteLength <= getMaxHashBytes(Platform.isMobile)
				? await sha256Hex(bytes)
				: undefined
		this.snapshots.set(local.path, {
			local,
			remote,
			...(key ? { base: { key } } : {}),
		})
	}

	get vault() {
		return this.options.vault
	}

	get syncRecord() {
		return this.options.syncRecord
	}

	get webdav() {
		return this.options.webdav
	}

	get remoteBaseDir() {
		return this.options.remoteBaseDir
	}

	get remotePath() {
		return isAbsolute(this.options.remotePath)
			? this.options.remotePath
			: join(this.remoteBaseDir, this.options.remotePath)
	}

	get localPath() {
		return normalizeVaultPath(this.options.localPath)
	}

	get logger() {
		return this.options.logger
	}

	/**
	 * What this task may change. Any write may replace a directory, so by default
	 * it claims the whole subtree; only non-destructive tasks narrow this.
	 */
	get scopeTargets(): ScopeTarget[] {
		return [
			{
				path: this.localPath,
				subtree: true,
				isDir: this.options.isDir === true,
			},
		]
	}

	/** Extra paths created by this task that need a fresh record, e.g. conflict copies. */
	getAdditionalRecordPaths(): string[] {
		return []
	}

	abstract exec(): MaybePromise<TaskResult>

	toJSON() {
		const { localPath, remoteBaseDir, remotePath } = this
		return {
			taskName: this.constructor.name,
			localPath,
			remoteBaseDir,
			remotePath,
		}
	}
}

export class TaskError extends Error {
	constructor(
		message: string,
		readonly task: BaseTask,
		readonly cause?: Error,
	) {
		super(message)
		this.name = 'TaskError'
	}
}

export function toTaskError(e: unknown, task: BaseTask): TaskError {
	if (e instanceof TaskError) {
		return e
	}
	const message = e instanceof Error ? e.message : String(e)
	return new TaskError(message, task, e instanceof Error ? e : undefined)
}
