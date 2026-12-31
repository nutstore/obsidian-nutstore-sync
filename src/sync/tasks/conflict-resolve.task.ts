import { hasKnownFileSize } from '~/model/stat.model'
import type {
	StatModel,
	SyncRecordModel,
	ConflictStrategyValue,
} from '~/migrations/versioned-types'
import i18n from '~/i18n'
import { arrayBufferEquals } from '~/utils/array-buffer-equals'
import { readRemoteBinary, downloadRemoteFile } from '~/utils/chunked-download'
import { writeLocalBinary } from '~/utils/local-vault-io'
import { getIOIdentity } from '~/modules/guard-io'
import { SkipReason } from './skipped.task'
import {
	statVaultItem,
	statMatchingLocalFile,
	readStableLocalBytes,
} from '~/utils/stat-vault-item'
import { statWebDAVItem } from '~/utils/stat-webdav-item'
import { publishSafeConflictCopy } from '../core/conflict-copy'
import { resolveAutoMerge } from '../core/merge-utils'
import {
	allowsConflictCopy,
	allowsTextComparison,
} from '../core/path-classifier'
import {
	BaseTask,
	BaseTaskOptions,
	toTaskError,
	type TaskResult,
} from './task.interface'

const strictUtf8Decoder = new TextDecoder('utf-8', { fatal: true })

function decodeStrictUtf8(buffer: ArrayBuffer): string | null {
	try {
		return strictUtf8Decoder.decode(buffer)
	} catch {
		return null
	}
}

export const ConflictStrategy = {
	NSConflict: 'ns-conflict',
	LocalPriority: 'local-priority',
	ServerPriority: 'server-priority',
} as const
export type ConflictStrategy = ConflictStrategyValue

type Preserve =
	SkipReason.ConflictInSendOnlyMode | SkipReason.ConflictInReceiveOnlyMode
export type ResolutionStrategy = ConflictStrategy | Preserve

// Never persist transient failures as synchronized. Suppress only a known
// semantic conflict while both versions, policy and binding are unchanged.
const pending = new WeakMap<object, Map<string, string>>()

export default class ConflictResolveTask extends BaseTask {
	skipReason?: SkipReason
	didWriteLocalFile = false
	private _conflictCopyCount = 0
	private readonly _additionalRecordPaths: string[] = []

	constructor(
		public readonly options: BaseTaskOptions & {
			record?: SyncRecordModel
			strategy: ResolutionStrategy
			remoteStat?: StatModel
			localStat?: StatModel
			mobileAppDownloadFileChunkSize?: string
			allowsCopyPath?: (path: string) => boolean
		},
	) {
		super(options)
	}

	get conflictCopyCount() {
		return this._conflictCopyCount
	}

	override getAdditionalRecordPaths(): string[] {
		return this._additionalRecordPaths
	}

	private failure(cause: unknown): TaskResult {
		const error = toTaskError(cause, this)
		this.logger.error(`[ConflictResolve] failed: ${this.localPath}`, error)
		return { success: false, error }
	}

	async exec(): Promise<TaskResult> {
		try {
			this.logger.info(
				`[ConflictResolve] ${this.localPath} strategy=${this.options.strategy}`,
			)

			const local =
				this.options.localStat ??
				(await statVaultItem(this.vault, this.localPath))
			if (!local) {
				return this.failure(
					i18n.t('sync.error.localPathNotFound', { path: this.localPath }),
				)
			}
			if (local.isDir) {
				return this.failure(
					i18n.t('sync.error.localPathIsDirectory', {
						path: this.localPath,
					}),
				)
			}

			const remote =
				this.options.remoteStat ??
				(await statWebDAVItem(this.webdav, this.remotePath))
			if (remote.isDir) {
				return this.failure(
					i18n.t('sync.error.remotePathIsDirectory', {
						path: this.remotePath,
					}),
				)
			}

			const strategy = this.options.strategy
			const owner = getIOIdentity(this.vault.adapter)
			let cache = pending.get(owner)
			if (!cache) pending.set(owner, (cache = new Map()))
			const key = this.syncRecord.storage.keyPrefix + '/' + this.localPath
			const version = JSON.stringify([
				strategy,
				local.mtime,
				local.size,
				remote.etag,
				this.options.record?.base?.key,
			])
			if (remote.etag && cache.get(key) === version) return this.defer(strategy)
			cache.delete(key)
			const compareFirst =
				!this.options.record &&
				hasKnownFileSize(remote) &&
				local.size === remote.size
			if (!compareFirst && strategy === ConflictStrategy.ServerPriority)
				return await this.execServerPriority(remote)
			const localBuffer = await readStableLocalBytes(this.vault, local, {
				logger: this.logger,
				phase: 'conflict-resolve',
				expectedSource: this.options.localStat ? 'vault' : 'adapter',
			})
			if (!localBuffer) return this.failure(i18n.t('sync.error.fileChanged'))
			if (!compareFirst && strategy === ConflictStrategy.LocalPriority)
				return await this.upload(localBuffer, remote, local)
			const result = await this.resolve(local, remote, localBuffer)
			if (this.skipReason && remote.etag) cache.set(key, version)
			return result
		} catch (error) {
			return this.failure(error)
		}
	}

	private defer(strategy: ResolutionStrategy): TaskResult {
		this.skipReason =
			strategy === SkipReason.ConflictInSendOnlyMode ||
			strategy === SkipReason.ConflictInReceiveOnlyMode
				? strategy
				: SkipReason.ManualConflict
		return { success: true, skipRecord: true }
	}

	private async upload(
		data: ArrayBuffer,
		remote: Extract<StatModel, { isDir: false }>,
		local: Extract<StatModel, { isDir: false }>,
	): Promise<TaskResult> {
		await this.capture(data, local)
		await this.uploadFile(data, remote.etag ?? null)
		return { success: true }
	}

	private async execServerPriority(
		remote: Extract<StatModel, { isDir: false }>,
	) {
		const bytes = await downloadRemoteFile({
			vault: this.vault,
			webdav: this.webdav,
			remotePath: this.remotePath,
			localPath: this.localPath,
			expectedRemoteEtag: remote.etag ?? null,
			remoteSize: hasKnownFileSize(remote) ? remote.size : undefined,
			mobileAppDownloadFileChunkSize:
				this.options.mobileAppDownloadFileChunkSize,
		})
		this.didWriteLocalFile = true
		await this.capture(bytes, undefined, remote)
		return { success: true } as const
	}

	private async resolve(
		local: Extract<StatModel, { isDir: false }>,
		remote: Extract<StatModel, { isDir: false }>,
		localBuffer: ArrayBuffer,
	): Promise<TaskResult> {
		const remoteBuffer =
			hasKnownFileSize(remote) && remote.size === 0 && !localBuffer.byteLength
				? localBuffer
				: await readRemoteBinary(
						this.webdav,
						this.remotePath,
						hasKnownFileSize(remote) ? remote.size : undefined,
						remote.etag || undefined,
					)
		if (hasKnownFileSize(remote) && remoteBuffer.byteLength !== remote.size) {
			this.logger.warn({
				reason: 'remote file size mismatch',
				phase: 'conflict-resolve',
				localPath: this.localPath,
				remotePath: this.remotePath,
				expected: { source: 'remote', size: remote.size },
				actual: { source: 'download', bytesRead: remoteBuffer.byteLength },
			})
			return this.failure(i18n.t('sync.error.fileChanged'))
		}
		if (arrayBufferEquals(localBuffer, remoteBuffer)) {
			await this.capture(localBuffer, local, remote)
			return { success: true }
		}
		const strategy = this.options.strategy
		if (
			strategy === SkipReason.ConflictInSendOnlyMode ||
			strategy === SkipReason.ConflictInReceiveOnlyMode
		)
			return this.defer(strategy)
		if (strategy === ConflictStrategy.LocalPriority)
			return this.upload(localBuffer, remote, local)
		const write = async (
			bytes: ArrayBuffer,
			uploaded = false,
		): Promise<TaskResult> => {
			if (
				!(await statMatchingLocalFile(
					this.vault,
					this.localPath,
					localBuffer,
					local.mtime,
					{
						logger: this.logger,
						phase: 'conflict-resolve-before-write',
						expectedSource: this.options.localStat ? 'vault' : 'adapter',
					},
				))
			)
				return this.failure(i18n.t('sync.error.fileChanged'))
			await writeLocalBinary(this.vault, this.localPath, bytes)
			this.didWriteLocalFile = true
			await this.capture(bytes, undefined, uploaded ? undefined : remote)
			return { success: true }
		}
		if (strategy === ConflictStrategy.ServerPriority) return write(remoteBuffer)

		const compareText = allowsTextComparison(
			this.localPath,
			this.vault.configDir,
		)
		const localText = compareText ? decodeStrictUtf8(localBuffer) : null
		const remoteText =
			localText === null ? null : decodeStrictUtf8(remoteBuffer)
		const baseKey = this.options.record?.base?.key
		const baseBlob =
			baseKey && localText !== null && remoteText !== null
				? await this.syncRecord.storage.getBase(baseKey)
				: null
		const baseText = baseBlob
			? decodeStrictUtf8(await baseBlob.arrayBuffer())
			: null
		const mergeResult =
			localText === null || remoteText === null
				? undefined
				: resolveAutoMerge({
						localContentText: localText,
						remoteContentText: remoteText,
						baseContentText: baseText ?? '',
						filePath: this.localPath,
						configDir: this.vault.configDir,
						hasBase: baseText !== null,
					})

		if (!mergeResult?.success || remoteText === null) {
			if (!allowsConflictCopy(this.localPath, this.vault.configDir)) {
				return this.defer(strategy)
			}
			const records = await publishSafeConflictCopy(
				{ vault: this.vault, webdav: this.webdav, logger: this.logger },
				{
					localStat: local,
					remoteStat: { ...remote, path: this.remotePath },
					localBuffer,
					remoteBuffer,
				},
				this.options.allowsCopyPath,
			)
			await this.capture(
				remoteBuffer,
				records.original.local,
				records.original.remote,
			)
			await this.capture(localBuffer, records.copy.local, records.copy.remote)
			this._conflictCopyCount += 1
			this._additionalRecordPaths.push(records.copy.local.path)
			return { success: true } as const
		}

		const mergedText = mergeResult.isIdentical
			? remoteText
			: mergeResult.mergedText

		if (mergedText === remoteText) return write(remoteBuffer)
		if (mergedText === localText) return this.upload(localBuffer, remote, local)
		// Decoding strips the BOM. Restore the remote prefix for newly merged text.
		const remoteBytes = new Uint8Array(remoteBuffer)
		const remoteHasBom =
			remoteBytes[0] === 0xef &&
			remoteBytes[1] === 0xbb &&
			remoteBytes[2] === 0xbf
		const bytes = new TextEncoder().encode(
			remoteHasBom ? '\uFEFF' + mergedText : mergedText,
		).buffer
		await this.uploadFile(bytes, remote.etag ?? null)
		return write(bytes, true)
	}
}
