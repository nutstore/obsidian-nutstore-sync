import type { FsWalkResult } from '~/fs/fs.interface'
import type {
	StatModel,
	SyncRecordModel,
	GlobFilterRule,
} from '~/migrations/versioned-types'
import { isLocalStatePath } from '~/utils/local-vault-io'
import {
	compileFilterRules,
	createPathInclusionChecker,
} from '~/utils/glob-match'
import { normalizeVaultPath } from '~/utils/normalize-vault-path'
import { getPathCollisionKey } from './core/path-collisions'
import type { BaseTask } from './tasks/task.interface'

export interface ScanIssue {
	path: string
	operation: 'list' | 'stat'
	cause: unknown
}

export interface ScanSnapshot {
	entries: StatModel[]
	issues: ScanIssue[]
}

/** `''` (the vault root) first, then each ancestor of `path` down to `path` itself. */
function* pathChain(path: string): Generator<string> {
	yield ''
	if (path === '') return
	for (
		let end = path.indexOf('/');
		end !== -1;
		end = path.indexOf('/', end + 1)
	)
		yield path.slice(0, end)
	yield path
}

/** One run's boundary: unknown or excluded paths never authorize mutations. */
export class SyncScope {
	private readonly rules
	private readonly checkRuleIncluded: (path: string, isDir?: boolean) => boolean
	/** Paths whose subtree must stay untouched. Lookups walk a path's ancestors,
	 * so cost follows path depth, not how many paths are protected. */
	private readonly protectedRoots = new Set<string>()
	/** Every proper ancestor of a protected root: answers "does this subtree
	 * contain something protected?" without scanning the roots. */
	private readonly protectedAncestors = new Set<string>()
	readonly issues: ScanIssue[] = []

	constructor(
		rules: GlobFilterRule[] = [],
		private readonly configDir?: string,
	) {
		this.rules = compileFilterRules(rules)
		this.checkRuleIncluded = createPathInclusionChecker(this.rules)
	}

	protect(path: string): void {
		const key = getPathCollisionKey(path)
		if (this.coversKey(key)) return
		this.protectedRoots.add(key)
		for (const ancestor of pathChain(key)) {
			if (ancestor !== key) this.protectedAncestors.add(ancestor)
		}
	}

	/** Whether a collision-normalized path key is a protected root or lies beneath one. */
	private coversKey(key: string): boolean {
		for (const prefix of pathChain(key)) {
			if (this.protectedRoots.has(prefix)) return true
		}
		return false
	}

	/** Whether `path` is a protected root or lies beneath one. */
	private covers(path: string): boolean {
		return this.coversKey(getPathCollisionKey(path))
	}

	/** Whether `path` is a protected root or has one somewhere beneath it. */
	private contains(path: string): boolean {
		const key = getPathCollisionKey(path)
		// `''` is an ancestor of every root, so the vault root needs no special case.
		return this.protectedRoots.has(key) || this.protectedAncestors.has(key)
	}

	report(issue: ScanIssue): void {
		this.issues.push({ ...issue, path: normalizeVaultPath(issue.path) })
		this.protect(issue.path)
	}

	matchesRules(path: string, isDir = false): boolean {
		const normalized = normalizeVaultPath(path)
		return (
			(!this.configDir || !isLocalStatePath(normalized, this.configDir)) &&
			this.checkRuleIncluded(normalized, isDir)
		)
	}

	includes(path: string, isDir = false): boolean {
		const normalized = normalizeVaultPath(path)
		return this.matchesRules(normalized, isDir) && !this.covers(normalized)
	}

	/** Path type controls filter matching; mutation extent controls ancestor
	 * protection. A write to a file may affect a subtree without being a directory. */
	allows(
		path: string,
		{
			subtree = false,
			isDir = false,
		}: { subtree?: boolean; isDir?: boolean } = {},
	): boolean {
		const normalized = normalizeVaultPath(path)
		return (
			this.includes(normalized, isDir) &&
			(!subtree || (normalized !== '' && !this.contains(normalized)))
		)
	}

	/** A task runs only if every path it may change is in scope. */
	allowsTask(task: BaseTask): boolean {
		return task.scopeTargets.every((target) => this.allows(target.path, target))
	}

	/** A directory record tracks the directory itself; file records guard their subtree. */
	allowsRecord(path: string, record: SyncRecordModel): boolean {
		return this.allows(path, {
			subtree: !record.local.isDir,
			isDir: record.local.isDir,
		})
	}

	observe(entries: readonly FsWalkResult[]): void {
		for (const { stat, ignored } of entries) {
			// Inactive Obsidian profiles can occur in either walk. Protect both
			// sides before planning so a profile is never treated as ordinary notes.
			if (this.configDir && stat.path.startsWith('.')) {
				const profile =
					/^(\.obsidian)(?:\/|$)|^(\.[^/]+)\/(?:community-plugins\.json|(?:plugins|themes)\/[^/]+\/manifest\.json)$/i.exec(
						stat.path,
					)
				const root = profile?.[1] ?? profile?.[2]
				if (
					root &&
					getPathCollisionKey(root) !== getPathCollisionKey(this.configDir)
				)
					this.protect(root)
			}
			if (ignored || !this.matchesRules(stat.path, stat.isDir)) {
				this.protect(stat.path)
			}
		}
	}

	apply(entries: readonly FsWalkResult[]): FsWalkResult[] {
		return entries.map(({ stat, ignored }) => ({
			stat,
			ignored: ignored || !this.includes(stat.path, stat.isDir),
		}))
	}
}
