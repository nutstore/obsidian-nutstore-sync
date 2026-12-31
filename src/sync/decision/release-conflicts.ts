import type { FileManager } from 'obsidian'
import { join } from 'path-browserify'
import type { FsWalkResult } from '~/fs/fs.interface'
import i18n from '~/i18n'
import type { FileStatModel, StatModel } from '~/migrations/versioned-types'
import { hasKnownFileSize } from '~/model/stat.model'
import { isAbortError } from '~/utils/abort'
import { arrayBufferEquals } from '~/utils/array-buffer-equals'
import { readRemoteBinary } from '~/utils/chunked-download'
import { is503Error } from '~/utils/is-503-error'
import { readStableLocalBytes, statVaultItem } from '~/utils/stat-vault-item'
import { statWebDAVItem } from '~/utils/stat-webdav-item'
import { hasRemoteFileChanged } from '../core/file-changes'
import {
	manifestVersion,
	releasePath,
	type ReleaseKind,
} from '../core/release-path'
import type { SyncScope } from '../scope'
import ConflictResolveTask from '../tasks/conflict-resolve.task'
import NoopTask from '../tasks/noop.task'
import PullTask, {
	type ExpectedLocal,
	planPullTarget,
} from '../tasks/pull.task'
import PushTask from '../tasks/push.task'
import RemoveLocalTask from '../tasks/remove-local.task'
import RemoveRemoteTask from '../tasks/remove-remote.task'
import SkippedTask, { SkipReason } from '../tasks/skipped.task'
import type { BaseTask } from '../tasks/task.interface'

export type ReleaseSide = 'local' | 'remote'
export type ReleaseChoice = ReleaseSide | 'skip' | 'exclude'
export interface ReleaseSummary {
	dir: string
	name: string
	kind: ReleaseKind
	local: { version?: string; available: boolean }
	remote: { version?: string; available: boolean }
}

interface Member {
	path: string
	local?: FileStatModel
	remote?: FileStatModel
}

export interface ReleaseConflict extends ReleaseSummary {
	members: (Member & { expectedLocal: ExpectedLocal })[]
	changes: BaseTask[]
	verified: NoopTask[]
}

function remoteSize(file: FileStatModel) {
	return hasKnownFileSize(file) ? file.size : undefined
}

type Versions = { local?: string; remote?: string }

function versions(local?: ArrayBuffer, remote?: ArrayBuffer): Versions {
	const decoder = new TextDecoder()
	return {
		local: local && manifestVersion(decoder.decode(local)),
		remote: remote && manifestVersion(decoder.decode(remote)),
	}
}

async function compareReleaseFile(
	task: ConflictResolveTask,
	readVersions: boolean,
) {
	const { localStat: local, remoteStat: remote } = task.options
	if (!local || local.isDir || !remote || remote.isDir)
		throw new Error(i18n.t('sync.error.fileChanged'))
	if (!readVersions && hasKnownFileSize(remote) && local.size !== remote.size)
		return {}
	const bytes = await readStableLocalBytes(task.vault, local, {
		logger: task.logger,
		phase: 'release-conflict',
		expectedSource: 'vault',
	})
	if (!bytes) throw new Error(i18n.t('sync.error.fileChanged'))
	const cloud =
		!local.size && remoteSize(remote) === 0
			? bytes
			: await readRemoteBinary(task.webdav, task.remotePath, remoteSize(remote))
	return {
		labels: readVersions ? versions(bytes, cloud) : undefined,
		match: arrayBufferEquals(bytes, cloud)
			? await NoopTask.verified(task.options, bytes, local, remote)
			: undefined,
	}
}

async function readVersions(task: BaseTask, manifest: Member) {
	return versions(
		manifest.local &&
			(await readStableLocalBytes(task.vault, manifest.local, {
				logger: task.logger,
				phase: 'release-conflict',
				expectedSource: 'vault',
			})),
		manifest.remote &&
			(await readRemoteBinary(
				task.webdav,
				join(task.remoteBaseDir, manifest.path),
				remoteSize(manifest.remote),
			)),
	)
}

export function skipRelease(dir: string, task: BaseTask) {
	return new SkippedTask({
		...task.options,
		localPath: dir,
		remotePath: dir,
		isDir: true,
		reason: SkipReason.ReleaseConflict,
	})
}

/** Separate conflicting releases before the ordinary task picker or any writes. */
export async function planReleases(
	tasks: BaseTask[],
	configDir: string,
	localStats: readonly FsWalkResult[],
	remote: ReadonlyMap<string, StatModel>,
	scope: SyncScope,
	manual: boolean,
) {
	const groups = new Map<
		string,
		{ info: NonNullable<ReturnType<typeof releasePath>>; tasks: BaseTask[] }
	>()
	const ordinary: BaseTask[] = []
	const conflicts: ReleaseConflict[] = []
	for (const task of tasks) {
		const info = releasePath(task.localPath, configDir)
		if (!info) {
			ordinary.push(task)
			continue
		}
		let group = groups.get(info.dir)
		if (!group) {
			group = { info, tasks: [] }
			groups.set(info.dir, group)
		}
		group.tasks.push(task)
	}
	if (!groups.size) return { ordinary, conflicts }
	const local = new Map(
		localStats
			.filter(({ stat }) => stat.path.startsWith(configDir + '/'))
			.map(({ stat }) => [stat.path, stat]),
	)
	for (const {
		info: { dir, name, kind, files },
		tasks: group,
	} of groups.values()) {
		const members: Member[] = []
		let blocked = false
		for (const file of files) {
			const path = dir + '/' + file
			const l = local.get(path)
			const r = remote.get(path)
			if (l?.isDir || r?.isDir || !scope.allows(path, { subtree: true })) {
				blocked = true
				break
			}
			members.push({ path, local: l, remote: r })
		}
		const skipped = group.filter((task) => task instanceof SkippedTask)
		if (blocked || skipped.length) {
			ordinary.push(
				...(skipped.length ? skipped : [skipRelease(dir, group[0])]),
			)
			continue
		}
		const changes: BaseTask[] = []
		const verified: NoopTask[] = []
		const manifest = members[members.length - 1]
		let labels: Versions | undefined
		try {
			for (const task of group) {
				if (task instanceof ConflictResolveTask) {
					const { match, labels: compared } = await compareReleaseFile(
						task,
						manual && task.localPath === manifest.path,
					)
					labels ??= compared
					if (match) {
						verified.push(match)
						continue
					}
				}
				changes.push(task)
			}
			const divergent =
				changes.some((t) => t instanceof ConflictResolveTask) ||
				(changes.some(
					(t) => t instanceof PushTask || t instanceof RemoveRemoteTask,
				) &&
					changes.some(
						(t) => t instanceof PullTask || t instanceof RemoveLocalTask,
					))
			if (!divergent || !local.get(dir)?.isDir || !remote.get(dir)?.isDir) {
				ordinary.push(...changes, ...verified)
				continue
			}
			// Only styles.css is optional. Never offer to remove a required file
			// just because a partially installed release lacks it on one side.
			const available = (side: ReleaseSide) =>
				members.every(
					(m) =>
						m.path.endsWith('/styles.css') ||
						(!m.local && !m.remote) ||
						!!m[side],
				)
			if (manual) labels ??= await readVersions(group[0], manifest)
			const plannedMembers: ReleaseConflict['members'] = []
			for (const member of members) {
				const expectedLocal = await planPullTarget(
					group[0].vault,
					member.local,
					undefined,
					{
						logger: group[0].logger,
						phase: 'release-conflict',
						expectedSource: 'vault',
					},
				)
				plannedMembers.push({ ...member, expectedLocal })
			}
			conflicts.push({
				dir,
				name,
				kind,
				members: plannedMembers,
				changes,
				verified,
				local: { version: labels?.local, available: available('local') },
				remote: { version: labels?.remote, available: available('remote') },
			})
		} catch (error) {
			if (isAbortError(error) || is503Error(error)) throw error
			group[0].logger.warn('Could not compare release', dir, error)
			ordinary.push(skipRelease(dir, group[0]))
		}
	}
	return { ordinary, conflicts }
}

/** Check the whole selection again after the modal, including optional files absent at scan time. */
export async function verifyRelease(group: ReleaseConflict) {
	const [task] = group.changes
	for (const { path, local, remote } of group.members) {
		const now = await statVaultItem(task.vault, path, { adapterOnly: true })
		if (now?.isDir || now?.mtime !== local?.mtime || now?.size !== local?.size)
			return false
		const absolute = join(task.remoteBaseDir, path)
		if (!remote) {
			if (await task.webdav.exists(absolute)) return false
		} else {
			const current = await statWebDAVItem(task.webdav, absolute)
			if (current.isDir || hasRemoteFileChanged(current, remote)) return false
		}
	}
	return true
}

export function releaseTasks(
	group: ReleaseConflict,
	side: ReleaseSide,
	fileManager: FileManager,
	chunkSize?: string,
): BaseTask[] {
	if (!group[side].available) throw new Error(i18n.t('sync.error.fileChanged'))
	const tasks: BaseTask[] = [...group.verified]
	// The manifest comes last, so it is never advanced after a failed transfer.
	for (const { path, local, remote, expectedLocal } of group.members) {
		const task = group.changes.find((t) => t.localPath === path)
		if (!task || (!local && !remote)) continue
		const { options } = task
		if (side === 'local') {
			tasks.push(
				local
					? new PushTask({
							...options,
							expectedRemoteEtag: remote && (remote.etag ?? null),
						})
					: new RemoveRemoteTask(options),
			)
		} else {
			tasks.push(
				remote
					? new PullTask({
							...options,
							expectedLocal,
							expectedRemoteEtag: remote.etag ?? null,
							remoteSize: remoteSize(remote),
							mobileAppDownloadFileChunkSize: chunkSize,
						})
					: new RemoveLocalTask({ ...options, fileManager }),
			)
		}
	}
	return tasks
}
