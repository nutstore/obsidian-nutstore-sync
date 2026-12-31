import { readStableLocalBytes, statVaultItem } from '~/utils/stat-vault-item'
import { toLocalStabilityActual } from '~/utils/local-stability'
import i18n from '~/i18n'
import { BaseTask, type BaseTaskOptions, toTaskError } from './task.interface'

export default class PushTask extends BaseTask {
	constructor(
		readonly options: BaseTaskOptions & { expectedRemoteEtag?: string | null },
	) {
		super(options)
	}

	async exec() {
		try {
			const local = await statVaultItem(this.vault, this.localPath, {
				adapterOnly: true,
			})
			if (!local || local.isDir) {
				this.logger.warn({
					reason: 'push local file unavailable',
					phase: 'push',
					localPath: this.localPath,
					actual: toLocalStabilityActual(local),
				})
				throw new Error(i18n.t('sync.error.fileChanged'))
			}
			const content = await readStableLocalBytes(this.vault, local, {
				logger: this.logger,
				phase: 'push',
				expectedSource: 'adapter',
			})
			if (!content) throw new Error(i18n.t('sync.error.fileChanged'))
			await this.capture(content, local)
			this.logger.info(
				`[PushTask] ${this.localPath} → ${this.remotePath} (${content.byteLength} bytes)`,
			)
			await this.uploadFile(content, this.options.expectedRemoteEtag)
			return { success: true } as const
		} catch (e) {
			this.logger.error(`[PushTask] failed: ${this.localPath}`, e)
			return { success: false, error: toTaskError(e, this) }
		}
	}
}
