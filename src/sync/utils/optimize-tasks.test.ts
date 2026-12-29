import { describe, expect, it } from 'vitest'
import type { Vault } from 'obsidian'
import type { WebDAVClient } from 'webdav'
import type { SyncRecord } from '~/sync/record'
import type { SyncLogger } from '~/sync/log'
import CleanRecordTask from '../tasks/clean-record.task'
import MoveRemoteTask from '../tasks/move-remote.task'
import PushTask from '../tasks/push.task'
import RemoveRemoteRecursivelyTask from '../tasks/remove-remote-recursively.task'
import RemoveRemoteTask from '../tasks/remove-remote.task'
import { optimizeTasksForExecution } from './optimize-tasks'

const sharedDeps = {
	vault: {} as Vault,
	webdav: {} as WebDAVClient,
	remoteBaseDir: '/sync',
	syncRecord: {} as SyncRecord,
	logger: {} as SyncLogger,
}

describe('optimizeTasksForExecution', () => {
	it('preserves per-target isDir when merging CleanRecordTasks', () => {
		const fileClean = new CleanRecordTask({
			...sharedDeps,
			localPath: '笔记/草稿 🌱.md',
			remotePath: '/sync/笔记/草稿 🌱.md',
			isDir: false,
		})
		const dirClean = new CleanRecordTask({
			...sharedDeps,
			localPath: '目录/归档 📘',
			remotePath: '/sync/目录/归档 📘',
			isDir: true,
		})

		const optimized = optimizeTasksForExecution([fileClean, dirClean])
		const cleanTasks = optimized.filter((t) => t instanceof CleanRecordTask)
		expect(cleanTasks).toHaveLength(1)
		expect(cleanTasks[0].scopeTargets).toEqual([
			{ path: '笔记/草稿 🌱.md', subtree: false, isDir: false },
			{ path: '目录/归档 📘', subtree: false, isDir: true },
		])
	})

	it('orders RemoveRemoteTask covering a move source and touching a write target between MoveRemoteTask and PushTask', () => {
		const removeOldDir = new RemoveRemoteTask({
			...sharedDeps,
			localPath: '旧目录 🌿',
			remotePath: '/sync/旧目录 🌿',
			isDir: true,
		})
		const moveChildOut = new MoveRemoteTask({
			...sharedDeps,
			fromLocalPath: '旧目录 🌿/保留 📘.md',
			fromRemotePath: '/sync/旧目录 🌿/保留 📘.md',
			expectedRemoteEtag: null,
			localPath: '新位置 🌱/保留 📘.md',
			remotePath: '/sync/新位置 🌱/保留 📘.md',
		})
		const pushReplacementFile = new PushTask({
			...sharedDeps,
			localPath: '旧目录 🌿',
			remotePath: '/sync/旧目录 🌿',
			isDir: false,
		})

		const optimized = optimizeTasksForExecution([
			pushReplacementFile,
			removeOldDir,
			moveChildOut,
		])

		const moveIdx = optimized.findIndex((t) => t instanceof MoveRemoteTask)
		const removeIdx = optimized.findIndex(
			(t) => t instanceof RemoveRemoteRecursivelyTask,
		)
		const pushIdx = optimized.findIndex((t) => t instanceof PushTask)

		expect(moveIdx).toBeGreaterThanOrEqual(0)
		expect(removeIdx).toBeGreaterThan(moveIdx)
		expect(pushIdx).toBeGreaterThan(removeIdx)
	})
})
