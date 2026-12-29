import { App, Modal, Notice, Setting } from 'obsidian'
import { escapeRegExp, sortBy } from 'es-toolkit'
import i18n from '~/i18n'
import {
	mountScanIssueList,
	type ScanIssueListController,
	type ScanIssueRow,
} from './solid-js'
import {
	areTargetsExcluded,
	executeIgnoreTargets,
	getScanIssueIgnoreTargets,
	type SyncFilterRuleController,
} from './sync-filter-ignore'
import type { ScanIssue } from '~/sync/scope'
import { addClassTokens, removeClassTokens } from '~/utils/class-tokens'
import { describeThrownValue } from '~/utils/error-inspection'
import { compileFilterRules } from '~/utils/glob-match'

/**
 * Host errors quote the absolute path of the failing item, which the row already
 * shows. Drop that quotation so the cause reads as "what went wrong", and fall
 * back to the raw message when nothing else remains.
 */
export function describeScanCause({ path, cause }: ScanIssue): string {
	const message = describeThrownValue(cause).trim()
	const escaped = escapeRegExp(path)
	// A quoted absolute path may contain spaces; an unquoted one ends at whitespace.
	const quoted = new RegExp(`['"][^'"]*${escaped}['"]|\\S*${escaped}`, 'g')
	const brief = message
		.replace(quoted, '')
		.replace(/[\s,:;]+$/, '')
		.trim()
	return brief || message
}

const issueKey = (issue: Pick<ScanIssue, 'operation' | 'path'>) =>
	`${issue.operation}:${issue.path}`

const formatRows = (rows: readonly ScanIssueRow[]) =>
	rows.map(({ path, step, cause }) => [path, step, cause].join('\t')).join('\n')

/**
 * Lists in-scope paths that could not be scanned in the last sync. Rule-excluded
 * paths never become issues, so everything shown here was meant to sync but was
 * left untouched on both devices until the next successful scan.
 */
export default class ScanIssuesModal extends Modal {
	/** Sorted by path: scan order depends on I/O timing, the list should not. */
	private issues: readonly ScanIssue[]
	private rows: ScanIssueRow[]
	private pendingKeys = new Set<string>()
	private isOpen = false
	private list?: ScanIssueListController
	private intro?: HTMLElement

	private readonly handleIgnore = (row: ScanIssueRow) => {
		void this.ignoreRow(row)
	}

	constructor(
		app: App,
		issues: readonly ScanIssue[],
		private filterController: SyncFilterRuleController,
	) {
		super(app)
		this.issues = sortBy(issues, [(issue) => issue.path])
		this.rows = this.buildRows()
	}

	private buildRows(): ScanIssueRow[] {
		const compiled = compileFilterRules(this.filterController.getRules())
		return this.issues.map((issue) => {
			const key = issueKey(issue)
			const targets = getScanIssueIgnoreTargets(issue)
			return {
				key,
				path: issue.path,
				step: i18n.t(`scanIssues.operations.${issue.operation}`),
				cause: describeScanCause(issue),
				canIgnore: targets.length > 0,
				ignored: areTargetsExcluded(targets, compiled),
				pending: this.pendingKeys.has(key),
			}
		})
	}

	private syncList() {
		this.rows = this.buildRows()
		this.list?.update({ items: this.rows, onIgnore: this.handleIgnore })
	}

	/** Refresh a modal that is still on screen when another sync ends. */
	update(issues: readonly ScanIssue[]) {
		this.issues = sortBy(issues, [(issue) => issue.path])
		this.pendingKeys.clear()
		this.syncList()
		if (this.intro) this.intro.textContent = this.introText()
	}

	private introText() {
		return i18n.t('scanIssues.instruction', { count: this.rows.length })
	}

	onOpen() {
		this.isOpen = true
		addClassTokens(this.modalEl, 'scan-issues-modal', 'mod-lg')
		this.setTitle(i18n.t('scanIssues.title'))
		const { contentEl } = this
		contentEl.empty()

		this.rows = this.buildRows()
		this.intro = contentEl.createEl('p', {
			cls: 'scan-issues-intro',
			text: this.introText(),
		})
		this.list = mountScanIssueList(
			contentEl.createDiv({ cls: 'scan-issues-mount' }),
			{ items: this.rows, onIgnore: this.handleIgnore },
		)

		new Setting(contentEl)
			.setClass('scan-issues-actions')
			.addButton((button) =>
				button
					.setButtonText(i18n.t('scanIssues.copy'))
					.onClick(() => this.copyAll()),
			)
			.addButton((button) =>
				button
					.setButtonText(i18n.t('scanIssues.close'))
					.setCta()
					.onClick(() => this.close()),
			)
	}

	private async ignoreRow(row: ScanIssueRow): Promise<void> {
		if (row.pending || row.ignored || !row.canIgnore) return
		const issue = this.issues.find((entry) => issueKey(entry) === row.key)
		if (!issue) return
		const targets = getScanIssueIgnoreTargets(issue)
		if (targets.length === 0) return

		this.pendingKeys.add(row.key)
		this.syncList()
		try {
			await executeIgnoreTargets(this.filterController, targets, issue.path)
		} finally {
			this.pendingKeys.delete(row.key)
			if (this.isOpen) {
				this.syncList()
			}
		}
	}

	private async copyAll() {
		try {
			await navigator.clipboard.writeText(formatRows(this.rows))
			new Notice(i18n.t('scanIssues.copied', { count: this.rows.length }))
		} catch {
			new Notice(i18n.t('scanIssues.copyFailed'))
		}
	}

	onClose() {
		this.isOpen = false
		this.pendingKeys.clear()
		this.list?.destroy()
		this.list = undefined
		this.intro = undefined
		removeClassTokens(this.modalEl, 'scan-issues-modal', 'mod-lg')
		this.contentEl.empty()
	}
}
