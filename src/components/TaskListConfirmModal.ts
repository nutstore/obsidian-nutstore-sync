import { App, Modal, Setting, type ButtonComponent } from 'obsidian'
import i18n from '~/i18n'
import type {
	ReleaseChoice,
	ReleaseSummary,
} from '~/sync/decision/release-conflicts'
import { renderReleaseChoices } from './release-choices'
import getTaskName from '~/utils/get-task-name'
import {
	mountTaskSelectionVirtualList,
	type TaskSelectionItem,
	type TaskSelectionVirtualListController,
} from '../components/solid-js'
import MoveRemoteTask from '../sync/tasks/move-remote.task'
import { BaseTask } from '../sync/tasks/task.interface'

interface Confirmation {
	confirm: boolean
	tasks: BaseTask[]
	choices: ReadonlyMap<string, ReleaseChoice>
}

export default class TaskListConfirmModal extends Modal {
	private result?: boolean
	private continueButton?: ButtonComponent
	private readonly choices = new Map<string, ReleaseChoice>()
	private selectedTasks: boolean[] = []
	private listController?: TaskSelectionVirtualListController
	private resolveOpen?: (value: Confirmation) => void

	constructor(
		app: App,
		private tasks: BaseTask[],
		private releases: readonly ReleaseSummary[] = [],
	) {
		super(app)
		this.selectedTasks = Array.from({ length: tasks.length }, () => true)
	}

	onOpen() {
		this.setTitle(i18n.t('taskList.title'))

		const { contentEl } = this
		contentEl.empty()

		const body = contentEl.createDiv({
			cls: ':uno: max-h-[60vh] overflow-y-auto',
		})
		if (this.releases.length)
			renderReleaseChoices(body, this.releases, this.choices)
		if (this.tasks.length) {
			const listContainer = body.createDiv({
				cls: this.releases.length
					? ':uno: h-[30vh] w-full'
					: ':uno: h-[60vh] min-h-[16rem] w-full',
			})
			this.mountList(listContainer)
		}
		new Setting(contentEl.createDiv({ cls: ':uno: mt-4' }))
			.addButton((button) => {
				if (this.releases.length) button.setButtonText(i18n.t('release.apply'))
				else {
					this.continueButton = button
					this.updateCount()
				}
				button.setCta().onClick(() => {
					this.result = true
					this.close()
				})
			})
			.addButton((button) => {
				button.setButtonText(i18n.t('taskList.cancel')).onClick(() => {
					this.result = false
					this.close()
				})
			})
	}

	private mountList(listContainer: HTMLElement) {
		const updateList = () => {
			this.listController?.update({
				items: this.buildListItems(),
				onToggle,
				onToggleMany,
			})
			this.updateCount()
		}
		const onToggle = (index: number, checked: boolean) => {
			this.selectedTasks[index] = checked
			updateList()
		}
		const onToggleMany = (indices: number[], checked: boolean) => {
			for (const index of indices) {
				this.selectedTasks[index] = checked
			}
			updateList()
		}
		this.listController = mountTaskSelectionVirtualList(listContainer, {
			items: this.buildListItems(),
			onToggle,
			onToggleMany,
		})
	}

	private updateCount() {
		this.continueButton?.setButtonText(
			i18n.t('taskList.continue', {
				count: this.selectedTasks.filter(Boolean).length,
			}),
		)
	}

	openAndWait(): Promise<Confirmation> {
		return new Promise((resolve) => {
			this.resolveOpen = resolve
			super.open()
		})
	}

	onClose() {
		this.listController?.destroy()
		this.listController = undefined
		const selectedTasks = this.tasks.filter(
			(_, index) => this.selectedTasks[index],
		)
		this.resolveOpen?.({
			// Dismissing a release-only prompt skips its choices. A task list
			// always requires explicit confirmation.
			confirm: this.result ?? (this.releases.length > 0 && !this.tasks.length),
			tasks: selectedTasks,
			choices: this.result ? this.choices : new Map(),
		})
		this.resolveOpen = undefined
		this.contentEl.empty()
	}

	private buildListItems(): TaskSelectionItem[] {
		return this.tasks.map((task, index) => {
			if (task instanceof MoveRemoteTask) {
				return {
					id: `${index}-${task.fromLocalPath}-${task.localPath}-${task.remotePath}`,
					action: getTaskName(task),
					localPath: `${task.fromLocalPath} → ${task.localPath}`,
					remotePath: `${task.fromRemotePath} → ${task.remotePath}`,
					checked: this.selectedTasks[index],
				}
			}
			return {
				id: `${index}-${task.localPath}-${task.remotePath}`,
				action: getTaskName(task),
				localPath: task.localPath,
				remotePath: task.remotePath,
				checked: this.selectedTasks[index],
			}
		})
	}
}
