import {
	BaseTask,
	type BaseTaskOptions,
	toTaskError,
	type ScopeTarget,
} from './task.interface'

export interface CleanRecordTaskOptions extends BaseTaskOptions {
	additionalPaths?: string[]
	additionalTargets?: Array<{ path: string; isDir: boolean }>
}

export default class CleanRecordTask extends BaseTask {
	readonly additionalPaths: string[]
	readonly additionalTargets: Array<{ path: string; isDir: boolean }>

	constructor(options: CleanRecordTaskOptions) {
		super(options)
		this.additionalPaths = options.additionalPaths ?? []
		this.additionalTargets = options.additionalTargets ?? []
	}

	getAllPaths(): string[] {
		return [this.localPath, ...this.additionalPaths]
	}

	/** Touches only the recorded entries or nothing at all, never their subtrees. */
	override get scopeTargets(): ScopeTarget[] {
		const seen = new Map<string, boolean>()
		seen.set(this.localPath, this.options.isDir === true)
		for (const path of this.additionalPaths) {
			if (!seen.has(path)) seen.set(path, false)
		}
		for (const target of this.additionalTargets) {
			seen.set(target.path, seen.get(target.path) || target.isDir)
		}
		return [...seen.entries()].map(([path, isDir]) => ({
			path,
			subtree: false,
			isDir,
		}))
	}

	async exec() {
		try {
			await this.syncRecord.batchDelete(this.getAllPaths())

			return { success: true, skipRecord: true } as const
		} catch (e) {
			this.logger.error(this, e)
			return {
				success: false,
				error: toTaskError(e, this),
			}
		}
	}

	override toJSON() {
		const base = super.toJSON()
		if (this.additionalPaths.length === 0) return base
		return {
			...base,
			additionalPaths: this.additionalPaths,
			totalPaths: this.additionalPaths.length + 1,
		}
	}
}
