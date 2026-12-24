import { isAbsolute, join } from 'path-browserify'
import type { StatModel } from '~/migrations/versioned-types'
import { existsLocalPath } from '~/utils/local-vault-io'
import { normalizeVaultPath } from '~/utils/normalize-vault-path'
import {
	BaseTask,
	BaseTaskOptions,
	toTaskError,
	type ScopeTarget,
} from './task.interface'

export interface MoveRemoteTaskOptions extends BaseTaskOptions {
	fromLocalPath: string
	fromRemotePath: string
	expectedRemoteEtag: string | null
	/** Verified local snapshot matching the moved remote bytes during planning. */
	expectedLocalStat?: Extract<StatModel, { isDir: false }>
}

export default class MoveRemoteTask extends BaseTask {
	constructor(readonly options: MoveRemoteTaskOptions) {
		super(options)
	}

	get fromLocalPath(): string {
		return normalizeVaultPath(this.options.fromLocalPath)
	}

	get fromRemotePath(): string {
		return isAbsolute(this.options.fromRemotePath)
			? this.options.fromRemotePath
			: join(this.remoteBaseDir, this.options.fromRemotePath)
	}

	get expectedLocalStat(): Extract<StatModel, { isDir: false }> | undefined {
		return this.options.expectedLocalStat
	}

	/** Protects both the source and destination paths across partial-scan boundaries. */
	override get scopeTargets(): ScopeTarget[] {
		return [
			{ path: this.fromLocalPath, subtree: true, isDir: false },
			{ path: this.localPath, subtree: true, isDir: false },
		]
	}

	async exec() {
		try {
			const exists = await existsLocalPath(this.vault, this.localPath)
			if (!exists) {
				throw new Error(`cannot find file in local fs: ${this.localPath}`)
			}

			this.logger.info(
				`[MoveRemote] ${this.fromRemotePath} → ${this.remotePath}`,
			)
			await this.webdav.moveFile(this.fromRemotePath, this.remotePath, {
				overwrite: false,
			})
			return { success: true } as const
		} catch (e) {
			this.logger.error(
				`[MoveRemote] failed: ${this.fromLocalPath} → ${this.localPath}`,
				e,
			)
			return { success: false, error: toTaskError(e, this) }
		}
	}

	override toJSON() {
		return {
			...super.toJSON(),
			fromLocalPath: this.fromLocalPath,
			fromRemotePath: this.fromRemotePath,
		}
	}
}
