import { debounce } from 'es-toolkit'
import { MarkdownView, TFile, type EventRef } from 'obsidian'
import i18n from '~/i18n'
import type NutstorePlugin from '~/index'
import {
	parseConflictCopyPath,
	resolveConflictCopyPath,
} from '~/sync/core/conflict-copy'
import { MAX_MARKER_INSPECT_BYTES } from '~/sync/core/conflict-document'
import { allowsConflictCopy } from '~/sync/core/path-classifier'
import logger from '~/utils/logger'
import { countMergeConflictBlocks } from '~/utils/merge-conflict-markers'
import { BaseService } from './service.interface'

const MODIFY_DEBOUNCE_MS = 250

export default class ConflictActionService extends BaseService {
	private readonly actions = new Map<MarkdownView, HTMLElement>()
	private refreshVersion = 0
	private unloaded = false
	private refs: Array<() => void> = []
	private readonly debouncedRefresh = debounce(() => {
		void this.refresh()
	}, MODIFY_DEBOUNCE_MS)

	constructor(private readonly plugin: NutstorePlugin) {
		super()
	}

	private affectsActiveView(filePath: string, oldPath?: string): boolean {
		const activePath =
			this.plugin.app.workspace.getActiveViewOfType(MarkdownView)?.file?.path
		if (!activePath) return false
		const activeOriginalPath = parseConflictCopyPath(activePath)?.originalPath
		const relates = (candidate: string | undefined) => {
			if (!candidate) return false
			if (candidate === activePath || candidate === activeOriginalPath) {
				return true
			}
			return parseConflictCopyPath(candidate)?.originalPath === activePath
		}
		return relates(filePath) || relates(oldPath)
	}

	override onload() {
		this.onunload()
		this.unloaded = false

		const workspace = this.plugin.app.workspace
		const vault = this.plugin.app.vault

		this.registerRef(
			workspace,
			workspace.on('active-leaf-change', () => {
				void this.refresh()
			}),
		)
		this.registerRef(
			workspace,
			workspace.on('file-open', () => {
				void this.refresh()
			}),
		)
		this.registerRef(
			workspace,
			workspace.on('file-menu', (menu, file) => {
				if (this.unloaded || !this.plugin.sync.lifecycle.active) return
				if (!(file instanceof TFile)) return
				if (!this.hasCopyConflict(file)) return
				menu.addItem((item) => {
					item
						.setTitle(i18n.t('conflictResolver.openMenuAction'))
						.setIcon('git-merge')
						.onClick(() => {
							if (this.unloaded || !this.plugin.sync.lifecycle.active) return
							void this.plugin.sync.openConflictResolver(file.path)
						})
				})
			}),
		)

		workspace.onLayoutReady(() => {
			if (this.unloaded) return
			this.registerRef(
				vault,
				vault.on('create', (file) => {
					if (file instanceof TFile && this.affectsActiveView(file.path)) {
						this.debouncedRefresh()
					}
				}),
			)
			this.registerRef(
				vault,
				vault.on('delete', (file) => {
					if (this.affectsActiveView(file.path)) {
						this.debouncedRefresh()
					}
				}),
			)
			this.registerRef(
				vault,
				vault.on('rename', (file, oldPath) => {
					if (this.affectsActiveView(file.path, oldPath)) {
						this.debouncedRefresh()
					}
				}),
			)
			this.registerRef(
				vault,
				vault.on('modify', (file) => {
					if (file instanceof TFile && this.affectsActiveView(file.path)) {
						this.debouncedRefresh()
					}
				}),
			)

			void this.refresh()
		})
	}

	private registerRef(
		target: { offref: (ref: EventRef) => void },
		ref: EventRef,
	) {
		this.refs.push(() => target.offref(ref))
	}

	private hasCopyConflict(file: TFile): boolean {
		const configDir = this.plugin.app.vault.configDir
		if (!allowsConflictCopy(file.path, configDir)) return false
		const files = this.plugin.app.vault.getFiles()
		const filePaths = new Set(files.map((entry) => entry.path))
		const hasOriginal = (originalPath: string) => filePaths.has(originalPath)
		if (resolveConflictCopyPath(file.path, hasOriginal)) return true
		for (let i = 0; i < files.length; i += 1) {
			const parsed = resolveConflictCopyPath(files[i].path, hasOriginal)
			if (parsed && parsed.originalPath === file.path) {
				return true
			}
		}
		return false
	}

	private async isConflictFile(file: TFile, version: number): Promise<boolean> {
		if (!allowsConflictCopy(file.path, this.plugin.app.vault.configDir)) {
			return false
		}
		if (this.hasCopyConflict(file)) return true
		if ((file.stat?.size ?? 0) > MAX_MARKER_INSPECT_BYTES) return false
		const content = await this.plugin.app.vault.cachedRead(file)
		if (
			this.unloaded ||
			!this.plugin.sync.lifecycle.active ||
			version !== this.refreshVersion
		) {
			return false
		}
		return countMergeConflictBlocks(content) > 0
	}

	private removeAction(view: MarkdownView) {
		const action = this.actions.get(view)
		if (!action) return
		action.remove()
		this.actions.delete(view)
	}

	private ensureAction(view: MarkdownView): HTMLElement {
		const existing = this.actions.get(view)
		if (existing && existing.isConnected) return existing
		if (existing) {
			existing.remove()
			this.actions.delete(view)
		}
		const title = i18n.t('conflictResolver.openAction')
		const action = view.addAction('git-merge', title, () => {
			const file = view.file
			if (!file || this.unloaded || !this.plugin.sync.lifecycle.active) return
			void this.plugin.sync.openConflictResolver(file.path)
		})
		action.setAttribute('aria-label', title)
		action.setAttribute('data-tooltip-position', 'bottom')
		action.setAttribute('title', title)
		this.actions.set(view, action)
		return action
	}

	async refresh(): Promise<void> {
		const version = ++this.refreshVersion
		if (this.unloaded || !this.plugin.sync.lifecycle.active) return

		const view = this.plugin.app.workspace.getActiveViewOfType(MarkdownView)
		for (const trackedView of Array.from(this.actions.keys())) {
			if (trackedView !== view) {
				this.removeAction(trackedView)
			}
		}

		if (!view) return
		const file = view.file
		if (!file) {
			this.removeAction(view)
			return
		}

		try {
			const isConflict = await this.isConflictFile(file, version)
			if (
				this.unloaded ||
				!this.plugin.sync.lifecycle.active ||
				version !== this.refreshVersion ||
				view.file?.path !== file.path
			) {
				return
			}
			if (isConflict) {
				this.ensureAction(view)
			} else {
				this.removeAction(view)
			}
		} catch (error) {
			if (this.unloaded || !this.plugin.sync.lifecycle.active) return
			this.removeAction(view)
			logger.error(`Failed to inspect conflicts for ${file.path}`, error)
		}
	}

	override onunload() {
		this.debouncedRefresh.cancel()
		this.refs.splice(0).forEach((dispose) => dispose())
		this.unloaded = true
		this.refreshVersion += 1
		for (const action of this.actions.values()) {
			action.remove()
		}
		this.actions.clear()
	}
}
