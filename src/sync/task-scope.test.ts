import { describe, expect, it } from 'vitest'
import type { Vault, FileManager } from 'obsidian'
import type { WebDAVClient } from 'webdav'
import type { SyncRecord } from '~/sync/record'
import { SyncScope } from './scope'
import type { BaseTaskOptions } from './tasks/task.interface'
import RemoveLocalTask from './tasks/remove-local.task'
import RemoveRemoteTask from './tasks/remove-remote.task'
import PushTask from './tasks/push.task'
import PullTask from './tasks/pull.task'
import ConflictResolveTask, {
	ConflictStrategy,
} from './tasks/conflict-resolve.task'
import MkdirRemoteTask from './tasks/mkdir-remote.task'
import MkdirsRemoteTask from './tasks/mkdirs-remote.task'
import MkdirLocalTask from './tasks/mkdir-local.task'
import MoveRemoteTask from './tasks/move-remote.task'
import NoopTask from './tasks/noop.task'
import CleanRecordTask from './tasks/clean-record.task'
import SkippedTask, { SkipReason } from './tasks/skipped.task'
import { mergeRemoveRemoteTasks } from './utils/merge-remove-remote-tasks'

const options: BaseTaskOptions = {
	vault: {} as Vault,
	webdav: {} as WebDAVClient,
	syncRecord: {} as SyncRecord,
	logger: { info() {}, debug() {}, warn() {}, error() {} },
	remoteBaseDir: '/remote/',
	remotePath: '',
	localPath: '',
}

describe.each(['Notes/Section', '笔记/小节', 'Notes 笔记🌱/Section 小节📘'])(
	'mutation boundaries: %s',
	(root) => {
		const parent = root.slice(0, root.lastIndexOf('/'))
		const sibling = `${root}-archive/Example 示例🌿.bin`
		it('blocks replacement and recursive deletion of the protected root, its children and its ancestors', () => {
			const scope = new SyncScope()
			scope.protect(`/${root}/`)
			for (const path of [
				parent,
				root,
				`${root}/Example 示例🌿.bin`,
				sibling,
			]) {
				const base = { ...options, localPath: path, remotePath: path }
				const removeRemote = new RemoveRemoteTask(base)
				const tasks = [
					new RemoveLocalTask({
						...base,
						fileManager: {} as FileManager,
						recursive: true,
					}),
					removeRemote,
					...mergeRemoveRemoteTasks([removeRemote]),
					new PushTask(base),
					new PullTask({
						expectedLocal: null,
						expectedRemoteEtag: 'etag',
						...base,
						remoteSize: 0,
					}),
					new ConflictResolveTask({
						...base,
						strategy: ConflictStrategy.LocalPriority,
					}),
				]
				for (const task of tasks)
					expect(
						scope.allowsTask(task),
						`${task.constructor.name}: ${path}`,
					).toBe(path === sibling)
			}
		})

		it('lets non-destructive tasks touch an ancestor of the protected root, never the root itself', () => {
			const scope = new SyncScope()
			scope.protect(root)
			for (const path of [parent, root]) {
				const base = { ...options, localPath: path, remotePath: path }
				const tasks = [
					new MkdirLocalTask(base),
					new MkdirRemoteTask(base),
					new NoopTask(base),
					new CleanRecordTask(base),
					new SkippedTask({
						...base,
						reason: SkipReason.DeletedRemotelyButChangedLocally,
					}),
				]
				for (const task of tasks)
					expect(
						scope.allowsTask(task),
						`${task.constructor.name}: ${path}`,
					).toBe(path === parent)
			}
		})

		it('allows parent directory creation but rejects any merged mkdir that contains a protected path', () => {
			const scope = new SyncScope()
			scope.protect(root)
			const base = { ...options, localPath: parent, remotePath: parent }
			expect(scope.allowsTask(new MkdirRemoteTask(base))).toBe(true)
			for (const path of [root, sibling]) {
				const task = new MkdirsRemoteTask({
					...base,
					additionalPaths: [{ localPath: path, remotePath: path }],
				})
				expect(scope.allowsTask(task)).toBe(path === sibling)
			}
		})

		it('blocks remote move when either source or destination lies inside a protected subtree', () => {
			const scope = new SyncScope()
			scope.protect(`/${root}/`)
			const protectedPath = `${root}/Example 示例🌿.bin`
			const safePath = sibling

			expect(
				scope.allowsTask(
					new MoveRemoteTask({
						...options,
						fromLocalPath: protectedPath,
						fromRemotePath: protectedPath,
						expectedRemoteEtag: null,
						localPath: safePath,
						remotePath: safePath,
					}),
				),
			).toBe(false)
			expect(
				scope.allowsTask(
					new MoveRemoteTask({
						...options,
						fromLocalPath: safePath,
						fromRemotePath: safePath,
						expectedRemoteEtag: null,
						localPath: protectedPath,
						remotePath: protectedPath,
					}),
				),
			).toBe(false)
			expect(
				scope.allowsTask(
					new MoveRemoteTask({
						...options,
						fromLocalPath: safePath,
						fromRemotePath: safePath,
						expectedRemoteEtag: null,
						localPath: `${root}-archive/Renamed 重命名📘.bin`,
						remotePath: `${root}-archive/Renamed 重命名📘.bin`,
					}),
				),
			).toBe(true)
		})
	},
)
