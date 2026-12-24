import type { FileStatModel } from '~/migrations/versioned-types'
import type { BaseTaskOptions } from './task.interface'
import { BaseTask, type ScopeTarget } from './task.interface'

export default class NoopTask extends BaseTask {
	/** Keep the exact snapshots verified before a release choice, even if a later edit occurs. */
	static async verified(
		options: BaseTaskOptions,
		bytes: ArrayBuffer,
		local: FileStatModel,
		remote: FileStatModel,
	) {
		const task = new NoopTask(options)
		await task.capture(bytes, local, remote)
		return task
	}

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

	exec() {
		return { success: true } as const
	}
}
