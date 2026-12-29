import { dirname } from 'path-browserify'
import type { StatModel } from '~/migrations/versioned-types'
import { hasRemoteFileChanged } from './file-changes'
import type {
	SyncDecisionInput,
	SyncRecordItem,
} from '../decision/sync-decision.interface'
import type { BaseTask } from '../tasks/task.interface'

export interface RemovedRemoteFileCandidate {
	path: string
	remote: Extract<StatModel, { isDir: false }>
	record: SyncRecordItem
}

export interface AddedLocalFileCandidate {
	path: string
	local: Extract<StatModel, { isDir: false }>
}

export interface MatchedLocalFileMove {
	fromPath: string
	toPath: string
	expectedRemoteEtag: string | null
	/** Verified local snapshot matching the moved remote bytes at decision time. */
	expectedLocal: Extract<StatModel, { isDir: false }>
}

interface MoveGroup {
	hash: string
	sources: AddedLocalFileCandidate[]
	destinations: AddedLocalFileCandidate[]
}

function comparePaths(a: AddedLocalFileCandidate, b: AddedLocalFileCandidate) {
	return a.path < b.path ? -1 : a.path > b.path ? 1 : 0
}

// A shared directory and basename would mean the same path, excluded up front.
const MATCH_TIERS: ((file: AddedLocalFileCandidate) => string)[] = [
	({ local }) => `${local.mtime}\0${local.basename}`,
	({ path, local }) => `${local.mtime}\0${dirname(path)}`,
	({ local }) => String(local.mtime),
	({ local }) => local.basename,
	({ path }) => dirname(path),
	() => '',
]

/** Pair remote deletions and local additions by recorded content hash. */
export async function resolveLocalFileMoves(
	input: Pick<SyncDecisionInput, 'getLocalContentHash' | 'logger'>,
	removedCandidates: readonly RemovedRemoteFileCandidate[],
	addedCandidates: readonly AddedLocalFileCandidate[],
): Promise<{
	moves: MatchedLocalFileMove[]
	remainingRemoved: RemovedRemoteFileCandidate[]
	remainingAdded: AddedLocalFileCandidate[]
}> {
	if (removedCandidates.length === 0 || addedCandidates.length === 0) {
		return {
			moves: [],
			remainingRemoved: [...removedCandidates],
			remainingAdded: [...addedCandidates],
		}
	}

	// Unmatched paths are also the fallback tasks. A path on both sides of a
	// skewed snapshot must never participate in a MOVE chain.
	const removed = new Map(removedCandidates.map((file) => [file.path, file]))
	const added = new Map(addedCandidates.map((file) => [file.path, file]))
	const groups = new Map<number, Map<string, MoveGroup>>()
	for (const { path, record, remote } of removed.values()) {
		const { local } = record
		if (
			added.has(path) ||
			local.isDir ||
			remote.size <= 0 ||
			local.size !== remote.size ||
			hasRemoteFileChanged(remote, record.remote)
		)
			continue
		const hash = record.base?.key
		if (!hash) continue
		const byHash = groups.get(remote.size) ?? new Map<string, MoveGroup>()
		groups.set(remote.size, byHash)
		const group = byHash.get(hash) ?? {
			hash,
			sources: [],
			destinations: [],
		}
		group.sources.push({ path, local })
		byHash.set(hash, group)
	}

	for (const candidate of added.values()) {
		const byHash = groups.get(candidate.local.size)
		if (!byHash || removed.has(candidate.path)) continue
		try {
			const hash = await input.getLocalContentHash(
				candidate.path,
				candidate.local.size,
			)
			if (hash) byHash.get(hash)?.destinations.push(candidate)
		} catch (error) {
			input.logger.debug({
				reason: 'failed reading local file for move detection',
				localPath: candidate.path,
				error: error instanceof Error ? error.message : String(error),
			})
		}
	}

	const moves: MatchedLocalFileMove[] = []
	for (const byHash of groups.values()) {
		for (const { sources, destinations } of byHash.values()) {
			if (!destinations.length) continue
			// Sort once. Popping the smallest source avoids a Cartesian product
			// even when a whole directory contains identical templates.
			sources.sort(comparePaths).reverse()
			destinations.sort(comparePaths)
			for (const keyOf of MATCH_TIERS) {
				const buckets = new Map<string, string[]>()
				for (const source of sources) {
					if (!removed.has(source.path)) continue
					const key = keyOf(source)
					const bucket = buckets.get(key)
					if (bucket) bucket.push(source.path)
					else buckets.set(key, [source.path])
				}
				if (!buckets.size) break
				for (const destination of destinations) {
					const { path: toPath, local } = destination
					if (!added.has(toPath)) continue
					const fromPath = buckets.get(keyOf(destination))?.pop()
					if (!fromPath) continue
					const expectedRemoteEtag = removed.get(fromPath)?.remote.etag ?? null
					removed.delete(fromPath)
					added.delete(toPath)
					moves.push({
						fromPath,
						toPath,
						expectedLocal: local,
						expectedRemoteEtag,
					})
					input.logger.debug({
						reason: 'detected local file move',
						fromPath,
						toPath,
						size: local.size,
					})
				}
			}
		}
	}
	return {
		moves,
		remainingRemoved: [...removed.values()],
		remainingAdded: [...added.values()],
	}
}

/**
 * Resolves move pairs from file delete/add candidates and appends MoveRemote,
 * fallback RemoveRemote, and fallback Push tasks into `tasks`.
 */
export async function resolveAndAppendMoveTasks(
	input: Pick<
		SyncDecisionInput,
		'getLocalContentHash' | 'logger' | 'taskFactory' | 'remoteBaseDir'
	>,
	removedCandidates: readonly RemovedRemoteFileCandidate[],
	addedCandidates: readonly AddedLocalFileCandidate[],
	tasks: BaseTask[],
): Promise<void> {
	const { moves, remainingRemoved, remainingAdded } =
		await resolveLocalFileMoves(input, removedCandidates, addedCandidates)
	const { taskFactory, remoteBaseDir } = input
	for (const move of moves) {
		tasks.push(
			taskFactory.createMoveRemoteTask({
				fromLocalPath: move.fromPath,
				fromRemotePath: move.fromPath,
				localPath: move.toPath,
				remotePath: move.toPath,
				remoteBaseDir,
				expectedLocalStat: move.expectedLocal,
				expectedRemoteEtag: move.expectedRemoteEtag,
			}),
		)
	}
	for (const candidate of remainingRemoved) {
		tasks.push(
			taskFactory.createRemoveRemoteTask({
				remotePath: candidate.path,
				localPath: candidate.path,
				remoteBaseDir,
			}),
		)
	}
	for (const candidate of remainingAdded) {
		tasks.push(
			taskFactory.createPushTask({
				remotePath: candidate.path,
				localPath: candidate.path,
				remoteBaseDir,
			}),
		)
	}
}
