import { isAbsolute, join, normalize } from 'path-browserify'
import type { StatModel } from '~/migrations/versioned-types'
import type { NutstoreSettings } from '~/settings/types'
import type { EffectiveFilterRules } from '~/utils/config-dir-rules'
import type { SyncLocalState } from '~/sync/local-state'
import {
	compileFilterRules,
	createPathInclusionChecker,
} from '~/utils/glob-match'
import { isSub } from '~/utils/is-sub'
import { stdRemotePath } from '~/utils/std-remote-path'
import type { ScanIssue } from '~/sync/scope'
import {
	ResumableWebDAVTraversal,
	type WebDAVTraversalProgress,
} from '~/utils/traverse-webdav'
import AbstractFileSystem from './fs.interface'
import completeLossDir from './utils/complete-loss-dir'

export class NutstoreFileSystem implements AbstractFileSystem {
	issues: ScanIssue[] = []
	readonly scanned = new Map<string, StatModel>()
	private hasWalked = false

	constructor(
		private options: {
			settings: NutstoreSettings
			token: string
			remoteAccountId: string
			remoteBaseDir: string
			localState: SyncLocalState
			filterRules: EffectiveFilterRules
			onTraversalProgress?: (progress: WebDAVTraversalProgress) => void
			signal?: AbortSignal
			throwIfCancelled?: () => void
		},
	) {}

	async walk() {
		this.issues = []

		const base = normalizeRemotePath(stdRemotePath(this.options.remoteBaseDir))
		const checkIncluded = createPathInclusionChecker(
			compileFilterRules(this.options.filterRules.rules),
		)

		const traversal = new ResumableWebDAVTraversal({
			includeDirectory: (path) => {
				const local = toLocalPath(base, path)
				return local !== undefined && (!local || checkIncluded(local, true))
			},
			settings: this.options.settings,
			token: this.options.token,
			remoteBaseDir: this.options.remoteBaseDir,
			kvKey: this.options.localState.traversal.key,
			cache: this.options.localState.traversal,
			onProgress: this.options.onTraversalProgress,
			signal: this.options.signal,
			throwIfCancelled: this.options.throwIfCancelled,
		})

		// A post-write metadata refresh belongs to the same sync run.
		const traversedStats = await traversal.traverse({
			recheckUnreadable: !this.hasWalked,
		})
		this.hasWalked = true

		for (const entry of traversal.getUnreadableEntries()) {
			const localPath = toLocalPath(base, entry.path)
			if (localPath === undefined) continue
			this.issues.push({
				path: localPath,
				operation: entry.operation,
				cause: new Error(
					entry.status
						? `Remote PROPFIND failed (${entry.status}): ${entry.path}`
						: `Remote PROPFIND entry unreadable: ${entry.path}`,
				),
			})
		}

		if (traversedStats.length === 0) {
			return []
		}

		const statsByLocalPath = new Map<string, StatModel>()
		for (const stat of traversedStats) {
			const normalized = toLocalStat(base, stat)
			if (!normalized) continue
			if (!statsByLocalPath.has(normalized.path)) {
				statsByLocalPath.set(normalized.path, normalized)
			}
		}
		const stats = [...statsByLocalPath.values()]

		const includedStats = stats.filter((stat) =>
			checkIncluded(stat.path, stat.isDir),
		)
		const completeStats = completeLossDir(stats, includedStats)
		const completeStatPaths = new Set(completeStats.map((s) => s.path))
		const results = stats.map((stat) => ({
			stat,
			ignored: !completeStatPaths.has(stat.path),
		}))
		return results
	}
}

function toLocalPath(base: string, remotePath: string): string | undefined {
	const absolutePath = normalizeRemotePath(
		isAbsolute(remotePath) ? remotePath : join(base, remotePath),
	)
	if (absolutePath === base) {
		return ''
	}
	if (!isSub(base, absolutePath)) {
		return undefined
	}
	return absolutePath.slice(base === '/' ? 1 : base.length).replace(/^\/+/, '')
}

function toLocalStat(base: string, stat: StatModel): StatModel | undefined {
	const localPath = toLocalPath(base, stat.path)
	if (!localPath) {
		return undefined
	}
	return { ...stat, path: localPath }
}

function normalizeRemotePath(path: string): string {
	const normalized = normalize(path)
	return normalized.length > 1 && normalized.endsWith('/')
		? normalized.slice(0, -1)
		: normalized
}
