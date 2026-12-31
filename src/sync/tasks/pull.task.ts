import type { Vault } from 'obsidian'
import type { FileStatModel } from '~/migrations/versioned-types'
import i18n from '~/i18n'
import type { LocalStabilityContext } from '~/utils/local-stability'
import { toLocalStabilityActual } from '~/utils/local-stability'
import { sha256Hex } from '~/utils/sha256'
import { downloadRemoteFile } from '~/utils/chunked-download'
import {
	readStableLocalBytes,
	statMatchingLocalFile,
	statVaultItem,
} from '~/utils/stat-vault-item'
import { BaseTask, BaseTaskOptions, toTaskError } from './task.interface'

export type ExpectedLocal = { stat: FileStatModel; hash: string } | null

export async function planPullTarget(
	vault: Vault,
	local: FileStatModel | undefined,
	baseHash: string | undefined,
	context: LocalStabilityContext,
): Promise<ExpectedLocal> {
	if (!local) return null
	if (baseHash) return { stat: local, hash: baseHash }
	const bytes = await readStableLocalBytes(vault, local, context)
	if (!bytes) throw new Error(i18n.t('sync.error.fileChanged'))
	return { stat: local, hash: await sha256Hex(bytes) }
}

export default class PullTask extends BaseTask {
	constructor(
		readonly options: BaseTaskOptions & {
			expectedRemoteEtag: string | null
			expectedLocal: ExpectedLocal
			remoteSize?: number
			mobileAppDownloadFileChunkSize?: string
		},
	) {
		super(options)
	}

	get remoteSize() {
		return this.options.remoteSize
	}

	private localChanged(): never {
		this.versionChanged = 'local'
		throw new Error(i18n.t('sync.error.fileChanged'))
	}

	private async checkTarget() {
		const expected = this.options.expectedLocal
		const current = await statVaultItem(this.vault, this.localPath, {
			adapterOnly: true,
		})
		if (!expected) {
			if (current) {
				this.logger.warn({
					reason: 'pull target appeared after planning',
					phase: 'pull-check',
					localPath: this.localPath,
					actual: toLocalStabilityActual(current),
				})
				this.localChanged()
			}
			return
		}
		if (
			!current ||
			current.isDir ||
			current.mtime !== expected.stat.mtime ||
			current.size !== expected.stat.size
		) {
			this.logger.warn({
				reason: 'pull target changed after planning',
				phase: 'pull-check',
				localPath: this.localPath,
				expected: {
					source: 'vault',
					mtime: expected.stat.mtime,
					size: expected.stat.size,
				},
				actual: toLocalStabilityActual(current),
			})
			this.localChanged()
		}
		const bytes = await readStableLocalBytes(this.vault, current, {
			logger: this.logger,
			phase: 'pull-check',
			expectedSource: 'adapter',
		})
		if (!bytes) this.localChanged()
		const hash = await sha256Hex(bytes)
		if (hash !== expected.hash) {
			this.logger.warn({
				reason: 'pull target content changed after planning',
				phase: 'pull-check',
				localPath: this.localPath,
				expected: {
					source: 'vault',
					mtime: expected.stat.mtime,
					size: expected.stat.size,
					hash: expected.hash,
				},
				actual: {
					source: 'adapter',
					mtime: current.mtime,
					size: current.size,
					hash,
				},
			})
			this.localChanged()
		}
		return bytes
	}

	async exec() {
		try {
			const beforeBytes = await this.checkTarget()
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
					const matches = beforeBytes
						? await statMatchingLocalFile(
								this.vault,
								this.localPath,
								beforeBytes,
								this.options.expectedLocal?.stat.mtime,
								{
									logger: this.logger,
									phase: 'pull-before-write',
									expectedSource: 'vault',
								},
							)
						: !(await statVaultItem(this.vault, this.localPath, {
								adapterOnly: true,
							}))
					if (!matches) this.localChanged()
					return true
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
