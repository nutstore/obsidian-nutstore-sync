import type { FileStatModel, StatModel } from '~/migrations/versioned-types'
import type { SyncDecisionInput } from '../decision/sync-decision.interface'
import { SkipReason } from '../tasks/skipped.task'
import type { BaseTask } from '../tasks/task.interface'
import { normalizeVaultPath } from '~/utils/normalize-vault-path'

import { getPathCollisionKey } from './path-key'
export { getPathCollisionKey }

function* pathPrefixes(normalized: string): Generator<string> {
	yield* properAncestors(normalized)
	if (normalized) yield normalized
}

export function* properAncestors(normalized: string): Generator<string> {
	for (
		let end = normalized.indexOf('/');
		end !== -1;
		end = normalized.indexOf('/', end + 1)
	) {
		yield normalized.slice(0, end)
	}
}

export interface PathCollisionInput {
	/** Active (in-scope) local entries. */
	localStats: readonly StatModel[]
	/** Active (in-scope) remote entries. */
	remoteStats: readonly StatModel[]
	/** Only override/revert policies may replace a file with a directory or vice versa. */
	canReplaceType?: (file: FileStatModel) => boolean
}

export interface PathCollisionAnalysis {
	/** Root paths with local/remote file-vs-directory type conflicts. */
	readonly typeConflicts: readonly string[]
	/** Root paths colliding under NFC + lowercase + NFC, mapped to their peer paths. */
	readonly caseConflicts: ReadonlyMap<string, readonly string[]>
	/** Whether `path` itself or any ancestor is blocked by a collision. */
	readonly isBlocked: (path: string) => boolean
	/** Whether `path` is blocked or contains any blocked descendant (guards ancestor deletion). */
	coversBlocked(path: string): boolean
}

/**
 * Detects file-vs-directory type collisions and cross-OS case/Unicode (NFC)
 * path collisions among active sync entries before any sync decider emits
 * file, folder, move, or record tasks.
 */
export function analyzePathCollisions({
	localStats,
	remoteStats,
	canReplaceType,
}: PathCollisionInput): PathCollisionAnalysis {
	const localMap = new Map<string, StatModel>()
	const remoteMap = new Map<string, StatModel>()
	const duplicatePaths = new Set<string>()
	const pathsByCollisionKey = new Map<string, Set<string>>()

	const registerPath = (normalized: string) => {
		if (!normalized) return
		for (const prefix of pathPrefixes(normalized)) {
			const key = getPathCollisionKey(prefix)
			let group = pathsByCollisionKey.get(key)
			if (!group) {
				group = new Set<string>()
				pathsByCollisionKey.set(key, group)
			}
			group.add(prefix)
		}
	}

	for (const stat of localStats) {
		const path = normalizeVaultPath(stat.path)
		if (localMap.has(path)) {
			duplicatePaths.add(path)
		}
		localMap.set(path, stat)
		registerPath(path)
	}
	for (const stat of remoteStats) {
		const path = normalizeVaultPath(stat.path)
		if (remoteMap.has(path)) {
			duplicatePaths.add(path)
		}
		remoteMap.set(path, stat)
		registerPath(path)
	}

	const rawTypeConflicts = new Set<string>()
	for (const [path, local] of localMap) {
		const remote = remoteMap.get(path)
		if (!remote || local.isDir === remote.isDir) continue
		const file = local.isDir ? remote : local
		if (!file.isDir && !canReplaceType?.(file)) rawTypeConflicts.add(path)
	}

	const rawCaseConflicts = new Map<string, readonly string[]>()
	for (const group of pathsByCollisionKey.values()) {
		if (group.size < 2) continue
		const members = [...group].sort()
		for (const path of members) {
			rawCaseConflicts.set(
				path,
				members.filter((peer) => peer !== path),
			)
		}
	}
	for (const path of duplicatePaths) {
		if (!rawCaseConflicts.has(path)) {
			rawCaseConflicts.set(path, [path])
		}
	}

	// Keep only shallowest colliding roots so descendants beneath an already
	// blocked folder do not emit redundant skip tasks.
	const blockedRoots = new Set<string>()
	const typeConflicts: string[] = []
	const caseConflicts = new Map<string, readonly string[]>()

	const hasBlockedProperAncestor = (path: string): boolean => {
		for (const ancestor of properAncestors(path)) {
			if (blockedRoots.has(ancestor)) return true
		}
		return false
	}

	const allCandidateRoots = [
		...new Set([...rawTypeConflicts, ...rawCaseConflicts.keys()]),
	].sort((a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0))

	for (const path of allCandidateRoots) {
		if (hasBlockedProperAncestor(path)) continue
		blockedRoots.add(path)
		if (rawTypeConflicts.has(path)) {
			typeConflicts.push(path)
		} else {
			const casePeers = rawCaseConflicts.get(path)
			if (casePeers) {
				caseConflicts.set(path, casePeers)
			}
		}
	}

	const blockedAncestors = new Set<string>()
	for (const root of blockedRoots) {
		for (const ancestor of properAncestors(root)) {
			blockedAncestors.add(ancestor)
		}
	}

	return {
		typeConflicts,
		caseConflicts,
		isBlocked(path: string): boolean {
			const normalized = normalizeVaultPath(path)
			for (const prefix of pathPrefixes(normalized)) {
				if (blockedRoots.has(prefix)) return true
			}
			return false
		},
		coversBlocked(path: string): boolean {
			const normalized = normalizeVaultPath(path)
			return blockedRoots.has(normalized) || blockedAncestors.has(normalized)
		},
	}
}

export function appendCollisionSkipTasks(
	collisions: PathCollisionAnalysis,
	input: Pick<SyncDecisionInput, 'logger' | 'remoteBaseDir' | 'taskFactory'>,
	tasks: BaseTask[],
): void {
	const { logger, remoteBaseDir, taskFactory } = input
	for (const path of collisions.typeConflicts) {
		logger.warn('Skipping file/folder type conflict:', { path })
		tasks.push(
			taskFactory.createSkippedTask({
				localPath: path,
				remotePath: path,
				remoteBaseDir,
				reason: SkipReason.PathTypeConflict,
			}),
		)
	}
	for (const [path, conflictingPaths] of collisions.caseConflicts) {
		logger.warn('Skipping case/Unicode path collision:', {
			path,
			conflictingPaths,
		})
		tasks.push(
			taskFactory.createSkippedTask({
				localPath: path,
				remotePath: path,
				remoteBaseDir,
				reason: SkipReason.PathCaseConflict,
				conflictingPaths,
			}),
		)
	}
}
