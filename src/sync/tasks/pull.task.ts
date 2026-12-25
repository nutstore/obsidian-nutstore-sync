import { downloadRemoteFile } from '~/utils/chunked-download'
import {
	readStableLocalBytes,
	statMatchingLocalFile,
	statVaultItem,
} from '~/utils/stat-vault-item'
import { BaseTask, BaseTaskOptions, toTaskError } from './task.interface'

export default class PullTask extends BaseTask {
	constructor(
		readonly options: BaseTaskOptions & {
			expectedRemoteEtag: string | null
			remoteSize?: number
			mobileAppDownloadFileChunkSize?: string
		},
	) {
		super(options)
	}

	get remoteSize() {
		return this.options.remoteSize
	}

	async exec() {
		try {
			const before = await statVaultItem(this.vault, this.localPath, {
				adapterOnly: true,
			})
			const beforeBytes =
				before && !before.isDir
					? await readStableLocalBytes(this.vault, before)
					: undefined
			this.logger.info(
				`[PullTask] ${this.remotePath} → ${this.localPath} (${this.remoteSize ?? 'unknown'} bytes)`,
			)
			const bytes = await downloadRemoteFile({
				vault: this.vault,
				webdav: this.webdav,
				remotePath: this.remotePath,
				localPath: this.localPath,
				expectedRemoteEtag: this.options.expectedRemoteEtag,
				remoteSize: this.remoteSize,
				mobileAppDownloadFileChunkSize:
					this.options.mobileAppDownloadFileChunkSize,
				beforeWrite: async () => {
					if (!before)
						return !(await statVaultItem(this.vault, this.localPath, {
							adapterOnly: true,
						}))
					return (
						!!beforeBytes &&
						!!(await statMatchingLocalFile(
							this.vault,
							this.localPath,
							beforeBytes,
							before.mtime,
						))
					)
				},
			})
			await this.capture(bytes)
			return { success: true } as const
		} catch (e) {
			this.logger.error(`[PullTask] failed: ${this.localPath}`, e)
			return { success: false, error: toTaskError(e, this) }
		}
	}
}
