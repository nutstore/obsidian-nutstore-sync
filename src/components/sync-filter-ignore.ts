import { Notice } from 'obsidian'
import i18n from '~/i18n'
import type { SyncTaskRef } from '~/services/progress.service'
import type { ScanIssue } from '~/sync/scope'
import type { TaskKind } from '~/utils/get-task-name'
import {
	type CompiledFilterRule,
	isFilterPathExcluded,
	toExactPathPattern,
} from '~/utils/glob-match'
import type { FilterPathTarget } from '~/utils/filter-rules'
import type { GlobFilterRule } from '~/migrations/versioned-types'
import logger from '~/utils/logger'

export interface SyncFilterRuleController {
	getRules: () => readonly GlobFilterRule[]
	ignoreTargets: (
		targets: readonly FilterPathTarget[],
	) => Promise<GlobFilterRule[]>
}

const TASK_KIND_IS_DIR: Record<TaskKind, boolean | undefined> = {
	createLocalDir: true,
	createRemoteDir: true,
	createRemoteDirs: true,
	removeRemoteRecursively: true,
	upload: false,
	download: false,
	initialCheck: false,
	merge: false,
	moveRemote: false,
	cleanRecord: undefined,
	filenameError: undefined,
	noop: undefined,
	removeLocal: undefined,
	removeRemote: undefined,
	skip: undefined,
	sync: undefined,
}

export function getTaskIgnoreTargets(task: SyncTaskRef): FilterPathTarget[] {
	const isDir = TASK_KIND_IS_DIR[task.kind]
	const paths = task.fromLocalPath
		? [task.fromLocalPath, task.localPath]
		: [task.localPath]
	return paths
		.filter((path) => toExactPathPattern(path) !== '')
		.map((path) => (isDir === undefined ? { path } : { path, isDir }))
}

export function getScanIssueIgnoreTargets(
	issue: Pick<ScanIssue, 'path' | 'operation'>,
): FilterPathTarget[] {
	if (toExactPathPattern(issue.path) === '') return []
	return [
		issue.operation === 'list'
			? { path: issue.path, isDir: true }
			: { path: issue.path },
	]
}

export function areTargetsExcluded(
	targets: readonly FilterPathTarget[],
	compiled: readonly CompiledFilterRule[],
): boolean {
	return (
		targets.length > 0 &&
		targets.every((target) => isFilterPathExcluded(target, compiled))
	)
}

export async function executeIgnoreTargets(
	controller: Pick<SyncFilterRuleController, 'ignoreTargets'>,
	targets: readonly FilterPathTarget[],
	displayPath: string,
): Promise<boolean> {
	try {
		const added = await controller.ignoreTargets(targets)
		if (added.length > 0) {
			new Notice(
				i18n.t('failedTasks.ignoredNotice', {
					path: displayPath,
				}),
			)
		}
		return true
	} catch (error) {
		logger.error('Failed to add path to filter rules', error)
		new Notice(i18n.t('failedTasks.ignoreFailed'))
		return false
	}
}

export function applyIgnoreButtonState(
	button: HTMLButtonElement,
	state: { ignored: boolean; pending: boolean; disabled?: boolean },
): void {
	button.setText(
		i18n.t(state.ignored ? 'failedTasks.ignored' : 'failedTasks.ignore'),
	)
	button.disabled = state.pending || state.ignored || Boolean(state.disabled)
	if (state.ignored) {
		button.setAttribute('data-ignored', 'true')
	} else {
		button.removeAttribute('data-ignored')
	}
}
