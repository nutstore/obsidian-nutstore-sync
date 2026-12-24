import { debounce } from 'es-toolkit'
import {
	ItemView,
	Notice,
	Platform,
	TFile,
	TFolder,
	type EventRef,
	type Vault,
	type ViewStateResult,
	type WorkspaceLeaf,
} from 'obsidian'
import { basename, dirname } from 'path-browserify'
import {
	mountConflictResolver,
	type ConflictDetailState,
	type ConflictListItem,
	type ConflictResolverController,
	type CopyTabItem,
} from '~/components/solid-js'
import { onEndSync } from '~/events/sync-end'
import i18n from '~/i18n'
import type NutstorePlugin from '~/index'
import {
	matchesConflictCopyHash,
	parseConflictCopyPath,
	resolveConflictCopyPath,
	type ParsedConflictCopyPath,
} from '~/sync/core/conflict-copy'
import {
	buildConflictCopyDocument,
	buildMarkerConflictDocument,
	MAX_MARKER_INSPECT_BYTES,
} from '~/sync/core/conflict-document'
import { allowsConflictCopy } from '~/sync/core/path-classifier'
import { getPathCollisionKey } from '~/sync/core/path-collisions'
import { arrayBufferEquals } from '~/utils/array-buffer-equals'
import logger from '~/utils/logger'
import { countMergeConflictBlocks } from '~/utils/merge-conflict-markers'
import { sha256Hex } from '~/utils/sha256'

export const CONFLICT_RESOLVER_VIEW_TYPE = 'nutstore-conflict-resolver'

// This UI loads both snapshots in memory for preview and replacement.
const MAX_MOBILE_CONFLICT_PREVIEW_BYTES = 20 * 1024 * 1024
const MAX_DESKTOP_CONFLICT_PREVIEW_BYTES = 100 * 1024 * 1024
const MARKER_SCAN_BATCH_SIZE = 15
const VAULT_REFRESH_DEBOUNCE_MS = 250

const TEXT_EXTENSIONS = new Set(['md', 'markdown', 'txt'])
const IMAGE_EXTENSIONS = new Set([
	'png',
	'jpg',
	'jpeg',
	'webp',
	'gif',
	'svg',
	'bmp',
	'avif',
])

interface FileSnapshot {
	path: string
	mtime: number
	size: number
	bytes: ArrayBuffer
}

interface CopyGroupRecord {
	id: string
	kind: 'copy'
	originalPath: string
	originalFile: TFile | null
	copies: Array<{
		file: TFile
		source: ParsedConflictCopyPath
		mtime: number
		size: number
	}>
}

interface MarkerRecord {
	id: string
	kind: 'markers'
	file: TFile
}

type ConflictRecord = CopyGroupRecord | MarkerRecord

type LoadedFileSnapshots = {
	id: string
	originalPath: string
} & (
	| { kind: 'markers'; original: FileSnapshot; copy: null }
	| { kind: 'copy'; original: FileSnapshot | null; copy: FileSnapshot }
)

type MutationNotice =
	| 'conflictResolver.savedNotice'
	| 'conflictResolver.trashedNotice'
	| 'conflictResolver.restoredNotice'

class StaleConflictSnapshotError extends Error {}

interface MarkerCacheEntry {
	mtime: number
	size: number
	hasMarkers: boolean
}

function decodeStrictUtf8(buffer: ArrayBuffer): string | null {
	try {
		return new TextDecoder('utf-8', { fatal: true }).decode(buffer)
	} catch {
		return null
	}
}

function copyTabItem(copy: CopyGroupRecord['copies'][number]): CopyTabItem {
	return {
		path: copy.file.path,
		label: copy.source.label,
		mtime: copy.mtime,
		size: copy.size,
	}
}

function isImageExtension(pathOrExt: string): boolean {
	const dot = pathOrExt.lastIndexOf('.')
	const ext = (dot >= 0 ? pathOrExt.slice(dot + 1) : pathOrExt).toLowerCase()
	return IMAGE_EXTENSIONS.has(ext)
}

function splitFolderAndName(path: string): {
	displayName: string
	folderPath: string
} {
	const displayName = basename(path)
	const dir = dirname(path)
	return {
		displayName,
		folderPath: dir === '.' || dir === '/' ? '' : dir,
	}
}

function statMatches(
	file: TFile | null,
	snapshot: FileSnapshot | null,
): boolean {
	if (!snapshot) return file === null
	if (!file) return false
	return (
		file.path === snapshot.path &&
		file.stat.mtime === snapshot.mtime &&
		file.stat.size === snapshot.size
	)
}

async function readSnapshot(vault: Vault, file: TFile): Promise<FileSnapshot> {
	const {
		path,
		stat: { mtime, size },
	} = file
	return { path, mtime, size, bytes: await vault.readBinary(file) }
}

/**
 * Obsidian creates a new view *before* applying the leaf state (`setViewState`
 * awaits `onOpen()` first), so the view cannot learn an explicit "open this
 * conflict" request from `setState` early enough for the first render. The
 * opener therefore hands the intent over here, keyed by the leaf that is about
 * to host the new view.
 */
const preparedOpenTargets = new WeakMap<WorkspaceLeaf, string>()

export function prepareConflictResolverOpen(
	leaf: WorkspaceLeaf,
	targetPath: string,
): void {
	preparedOpenTargets.set(leaf, targetPath)
}

export function clearConflictResolverOpen(leaf: WorkspaceLeaf): void {
	preparedOpenTargets.delete(leaf)
}

function takePreparedOpenTarget(leaf: WorkspaceLeaf): string | undefined {
	const target = preparedOpenTargets.get(leaf)
	if (target !== undefined) preparedOpenTargets.delete(leaf)
	return target
}

export default class ConflictResolverView extends ItemView {
	private controller?: ConflictResolverController
	private unsubWindowMigrated?: () => void
	private closed = true
	private scanning = false
	private mutating = false
	private scanGeneration = 0
	private openRequestSeq = 0
	private loadingTarget: { id: string; copyPath: string | null } | null = null
	private requestedTargetPath?: string

	private records = new Map<string, ConflictRecord>()
	private items: ConflictListItem[] = []
	private selectedId: string | null = null
	private selectedCopyPath: string | null = null
	private detail: ConflictDetailState | null = null
	private loadedSnapshots: LoadedFileSnapshots | null = null

	private readonly markerCache = new Map<string, MarkerCacheEntry>()
	private readonly refs: Array<() => void> = []
	private readonly debouncedVaultRefresh = debounce(() => {
		if (!this.mutating) void this.refreshAndSelect(undefined, true)
	}, VAULT_REFRESH_DEBOUNCE_MS)

	private isActive(): boolean {
		return !this.closed && this.plugin.sync.lifecycle.active
	}

	private mountViewContent() {
		this.controller?.destroy()
		this.controller = mountConflictResolver(this.contentEl, this.buildProps())
	}

	private getActiveTargetPath(): string | undefined {
		if (this.selectedCopyPath) return this.selectedCopyPath
		if (this.selectedId) {
			const record = this.records.get(this.selectedId)
			if (record) {
				return record.kind === 'copy' ? record.originalPath : record.file.path
			}
		}
		return this.requestedTargetPath
	}

	constructor(
		leaf: WorkspaceLeaf,
		private readonly plugin: NutstorePlugin,
	) {
		super(leaf)
	}

	override getViewType(): string {
		return CONFLICT_RESOLVER_VIEW_TYPE
	}

	override getDisplayText(): string {
		return i18n.t('conflictResolver.title')
	}

	override getIcon(): string {
		return 'git-merge'
	}

	override getState(): Record<string, unknown> {
		const targetPath = this.getActiveTargetPath()
		return targetPath ? { targetPath } : {}
	}

	override async setState(state: unknown, result: ViewStateResult) {
		const rawTarget =
			state && typeof state === 'object'
				? Reflect.get(state, 'targetPath')
				: undefined
		const targetPath = typeof rawTarget === 'string' ? rawTarget : undefined
		const reveal =
			targetPath !== undefined &&
			state !== null &&
			typeof state === 'object' &&
			Reflect.get(state, 'reveal') === true
		this.requestedTargetPath = targetPath
		// `reveal` marks an explicit user request (note icon, command, notice);
		// persisted leaf state never carries it, so layout restores stay put.
		// Obsidian applies this state *after* onOpen returns, so render the
		// intent right away: compact screens must not show the list drawer first.
		if (targetPath !== undefined && reveal) {
			this.openRequestSeq += 1
			if (this.isActive()) this.render()
		}
		await super.setState(state, result)
		if (!this.mutating)
			void this.refreshAndSelect(this.requestedTargetPath, true)
	}

	override async onOpen() {
		if (!this.plugin.sync.lifecycle.active) {
			this.leaf.detach()
			return
		}
		this.closed = false
		const preparedTarget = takePreparedOpenTarget(this.leaf)
		if (preparedTarget !== undefined) {
			this.requestedTargetPath = preparedTarget
			this.detail = {
				kind: 'loading',
				id: `open:${preparedTarget}`,
				path: preparedTarget,
			}
			this.openRequestSeq += 1
		}
		this.contentEl.empty()
		this.contentEl.addClass('nutstore-conflict-resolver-host')

		this.unsubWindowMigrated?.()
		this.unsubWindowMigrated =
			typeof this.contentEl.onWindowMigrated === 'function'
				? this.contentEl.onWindowMigrated(() => {
						if (this.isActive()) {
							this.mountViewContent()
						}
					})
				: undefined
		this.mountViewContent()

		const vault = this.plugin.app.vault
		this.registerRef(
			vault,
			vault.on('create', (file) => {
				if (file instanceof TFile) this.markerCache.delete(file.path)
				this.debouncedVaultRefresh()
			}),
		)
		this.registerRef(
			vault,
			vault.on('delete', (file) => {
				this.markerCache.delete(file.path)
				this.debouncedVaultRefresh()
			}),
		)
		this.registerRef(
			vault,
			vault.on('rename', (file, oldPath) => {
				this.markerCache.delete(oldPath)
				if (file instanceof TFile) this.markerCache.delete(file.path)
				this.debouncedVaultRefresh()
			}),
		)
		this.registerRef(
			vault,
			vault.on('modify', (file) => {
				if (file instanceof TFile) this.markerCache.delete(file.path)
				this.debouncedVaultRefresh()
			}),
		)
		const syncEnd = onEndSync().subscribe(({ conflictCopyCount }) => {
			if (!conflictCopyCount || this.mutating) return
			void this.refreshAndSelect(undefined, true)
		})
		this.refs.push(() => syncEnd.unsubscribe())

		// Fire-and-forget: marker scanning can take seconds and `onOpen` is awaited
		// by Obsidian before it applies the leaf state, so blocking here would delay
		// the "open this conflict" intent (and keep the list drawer on screen).
		void this.refreshAndSelect(this.requestedTargetPath)
	}

	override async onClose() {
		this.closed = true
		this.debouncedVaultRefresh.cancel()
		this.scanGeneration += 1
		this.loadingTarget = null
		this.unsubWindowMigrated?.()
		this.unsubWindowMigrated = undefined
		this.refs.splice(0).forEach((dispose) => dispose())
		this.controller?.destroy()
		this.controller = undefined
		this.markerCache.clear()
		this.records.clear()
		this.items = []
		this.selectedId = null
		this.selectedCopyPath = null
		this.detail = null
		this.loadedSnapshots = null
	}

	private registerRef(
		target: { offref: (ref: EventRef) => void },
		ref: EventRef,
	) {
		this.refs.push(() => target.offref(ref))
	}

	private render() {
		this.controller?.update(this.buildProps())
	}

	private buildProps() {
		return {
			items: this.items,
			selectedId: this.selectedId,
			detail: this.detail,
			openRequestSeq: this.openRequestSeq,
			scanning: this.scanning,
			busy: this.mutating,
			onSelectItem: (id: string) => {
				if (this.mutating || !this.isActive()) return
				this.requestedTargetPath = undefined
				this.openRequestSeq += 1
				if (
					id === this.selectedId &&
					this.loadedSnapshots?.id === id &&
					this.doLoadedSnapshotStatsMatch()
				) {
					this.render()
					return
				}
				this.selectedCopyPath = null
				this.selectedId = id
				void this.loadSelectedEntry()
			},
			onSelectCopy: (copyPath: string) => {
				if (this.mutating || !this.isActive()) return
				this.selectedCopyPath = copyPath
				void this.loadSelectedEntry()
			},
			onRefresh: () => {
				if (this.mutating || !this.isActive()) return
				this.markerCache.clear()
				void this.refreshAndSelect()
			},
			onSaveMerged: (mergedText: string) => {
				void this.handleSaveMerged(mergedText)
			},
			onKeepCurrent: () => {
				void this.handleKeepCurrent()
			},
			onKeepCopy: () => {
				void this.handleKeepCopy()
			},
			onRestoreOrphan: () => {
				void this.handleRestoreOrphan()
			},
			onTrashCopy: () => {
				void this.handleTrashCopy()
			},
			onOpenFile: (path: string) => {
				void this.handleOpenFile(path)
			},
		}
	}

	private resolveTargetSelection(targetPath?: string): {
		id: string | null
		copyPath: string | null
	} {
		if (!targetPath) {
			return { id: null, copyPath: null }
		}
		const parsed = parseConflictCopyPath(targetPath)
		if (parsed) {
			const id = `copy:${parsed.originalPath}`
			if (this.records.has(id)) {
				return { id, copyPath: targetPath }
			}
		}
		const copyId = `copy:${targetPath}`
		if (this.records.has(copyId)) {
			return { id: copyId, copyPath: null }
		}
		const markerId = `markers:${targetPath}`
		if (this.records.has(markerId)) {
			return { id: markerId, copyPath: null }
		}
		return { id: null, copyPath: null }
	}

	private buildCopyGroups(): {
		copyRecords: Map<string, CopyGroupRecord>
		copyOriginalPaths: Set<string>
		copyFilePaths: Set<string>
	} {
		const vault = this.plugin.app.vault
		const files = vault.getFiles()
		const filePaths = new Set(files.map((file) => file.path))
		const grouped = new Map<
			string,
			Array<{
				file: TFile
				source: ParsedConflictCopyPath
				mtime: number
				size: number
			}>
		>()

		for (let i = 0; i < files.length; i += 1) {
			const file = files[i]
			if (!allowsConflictCopy(file.path, vault.configDir)) continue
			const parsed = resolveConflictCopyPath(file.path, (originalPath) =>
				filePaths.has(originalPath),
			)
			if (!parsed) continue
			let list = grouped.get(parsed.originalPath)
			if (!list) {
				list = []
				grouped.set(parsed.originalPath, list)
			}
			list.push({
				file,
				source: parsed,
				mtime: file.stat.mtime,
				size: file.stat.size,
			})
		}

		const copyRecords = new Map<string, CopyGroupRecord>()
		const copyOriginalPaths = new Set<string>()
		const copyFilePaths = new Set<string>()

		const sortedOriginalPaths = Array.from(grouped.keys()).sort((a, b) =>
			a.localeCompare(b),
		)
		for (const originalPath of sortedOriginalPaths) {
			copyOriginalPaths.add(originalPath)
			const copies = grouped.get(originalPath)!
			for (const copy of copies) copyFilePaths.add(copy.file.path)
			copies.sort((a, b) => {
				if (b.mtime !== a.mtime) return b.mtime - a.mtime
				return a.file.path.localeCompare(b.file.path)
			})
			const abstractOriginal = vault.getAbstractFileByPath(originalPath)
			const originalFile =
				abstractOriginal instanceof TFile ? abstractOriginal : null
			const id = `copy:${originalPath}`
			copyRecords.set(id, {
				id,
				kind: 'copy',
				originalPath,
				originalFile,
				copies,
			})
		}

		return { copyRecords, copyOriginalPaths, copyFilePaths }
	}

	private rebuildItemsFromRecords(
		copyRecords: Map<string, CopyGroupRecord>,
		markerRecords: Map<string, MarkerRecord>,
	) {
		const nextRecords = new Map<string, ConflictRecord>()
		const nextItems: ConflictListItem[] = []

		for (const [id, rec] of copyRecords) {
			nextRecords.set(id, rec)
			const { displayName, folderPath } = splitFolderAndName(rec.originalPath)
			const badgeKind =
				rec.originalFile === null
					? 'orphan'
					: isImageExtension(rec.originalPath)
						? 'image'
						: 'copies'
			nextItems.push({
				id,
				kind: 'copy',
				path: rec.originalPath,
				displayName,
				folderPath,
				badgeKind,
				copyCount: rec.copies.length,
			})
		}

		const sortedMarkerIds = Array.from(markerRecords.keys()).sort((a, b) =>
			a.localeCompare(b),
		)
		for (const id of sortedMarkerIds) {
			const rec = markerRecords.get(id)!
			nextRecords.set(id, rec)
			const { displayName, folderPath } = splitFolderAndName(rec.file.path)
			nextItems.push({
				id,
				kind: 'markers',
				path: rec.file.path,
				displayName,
				folderPath,
				badgeKind: 'markers',
				copyCount: 0,
			})
		}

		this.records = nextRecords
		this.items = nextItems
	}

	private async inspectFileForMarkers(file: TFile): Promise<boolean> {
		const { mtime, size } = file.stat
		if (size > MAX_MARKER_INSPECT_BYTES) return false
		const cached = this.markerCache.get(file.path)
		if (cached && cached.mtime === mtime && cached.size === size) {
			return cached.hasMarkers
		}
		const content = await this.plugin.app.vault.cachedRead(file)
		const hasMarkers = countMergeConflictBlocks(content) > 0
		if (file.stat.mtime === mtime && file.stat.size === size) {
			this.markerCache.set(file.path, { mtime, size, hasMarkers })
		} else {
			this.markerCache.delete(file.path)
		}
		return hasMarkers
	}

	private async refreshAndSelect(
		targetPath?: string,
		preserveReloadIfUnchanged = false,
	): Promise<void> {
		if (!this.isActive()) return

		const generation = ++this.scanGeneration
		const { copyRecords, copyOriginalPaths, copyFilePaths } =
			this.buildCopyGroups()
		const markerRecords = new Map<string, MarkerRecord>()

		// Seed marker records already known in cache immediately.
		const vault = this.plugin.app.vault
		const vaultFiles = vault.getFiles()
		const candidates: TFile[] = []
		const prioritizedCandidates: TFile[] = []
		const seenPaths = new Set<string>()
		const selectedMarkerPath = this.selectedId?.startsWith('markers:')
			? this.selectedId.slice('markers:'.length)
			: undefined

		for (let i = 0; i < vaultFiles.length; i += 1) {
			const file = vaultFiles[i]
			seenPaths.add(file.path)
			if (!allowsConflictCopy(file.path, vault.configDir)) continue
			if (copyFilePaths.has(file.path) || copyOriginalPaths.has(file.path)) {
				continue
			}
			if (!TEXT_EXTENSIONS.has(file.extension.toLowerCase())) continue
			if (file.stat.size > MAX_MARKER_INSPECT_BYTES) continue

			const cached = this.markerCache.get(file.path)
			if (
				cached &&
				cached.mtime === file.stat.mtime &&
				cached.size === file.stat.size
			) {
				if (cached.hasMarkers) {
					const id = `markers:${file.path}`
					markerRecords.set(id, { id, kind: 'markers', file })
				}
				continue
			}

			if (
				(targetPath && file.path === targetPath) ||
				(selectedMarkerPath && file.path === selectedMarkerPath)
			) {
				prioritizedCandidates.push(file)
			} else {
				candidates.push(file)
			}
		}

		// Inspect prioritized target/selected marker files synchronously before initial selection.
		for (const file of prioritizedCandidates) {
			try {
				const hasMarkers = await this.inspectFileForMarkers(file)
				if (!this.isActive() || generation !== this.scanGeneration) return
				if (hasMarkers) {
					const id = `markers:${file.path}`
					markerRecords.set(id, { id, kind: 'markers', file })
				}
			} catch (error) {
				logger.warn(`Failed to inspect markers in ${file.path}`, error)
			}
		}

		this.rebuildItemsFromRecords(copyRecords, markerRecords)
		this.applySelection(targetPath, preserveReloadIfUnchanged)
		this.scanning = candidates.length > 0
		this.render()

		if (candidates.length === 0) {
			this.pruneMarkerCache(seenPaths)
			return
		}

		let readsInBatch = 0
		let discoveredAny = false

		for (let i = 0; i < candidates.length; i += 1) {
			if (!this.isActive() || generation !== this.scanGeneration) return
			const file = candidates[i]
			try {
				const hasMarkers = await this.inspectFileForMarkers(file)
				if (!this.isActive() || generation !== this.scanGeneration) return
				if (hasMarkers) {
					const id = `markers:${file.path}`
					markerRecords.set(id, { id, kind: 'markers', file })
					discoveredAny = true
				}
			} catch (error) {
				logger.warn(`Failed to inspect markers in ${file.path}`, error)
			}

			readsInBatch += 1
			if (readsInBatch >= MARKER_SCAN_BATCH_SIZE) {
				readsInBatch = 0
				if (discoveredAny) {
					discoveredAny = false
					this.rebuildItemsFromRecords(copyRecords, markerRecords)
					this.applySelection(undefined, true)
					this.render()
				}
				const win = this.contentEl.ownerDocument.defaultView ?? window
				await new Promise<void>((resolve) => win.setTimeout(resolve, 0))
			}
		}

		if (!this.isActive() || generation !== this.scanGeneration) return
		this.scanning = false
		this.pruneMarkerCache(seenPaths)
		if (discoveredAny) {
			this.rebuildItemsFromRecords(copyRecords, markerRecords)
			this.applySelection(undefined, true)
		} else {
			this.render()
		}
	}

	private pruneMarkerCache(seenPaths: Set<string>) {
		for (const key of Array.from(this.markerCache.keys())) {
			if (!seenPaths.has(key)) {
				this.markerCache.delete(key)
			}
		}
	}

	private resolveEffectiveCopyPath(
		record: ConflictRecord | undefined,
		requestedCopyPath: string | null,
	): string | null {
		if (!record || record.kind !== 'copy') return null
		const selected =
			record.copies.find((c) => c.file.path === requestedCopyPath) ??
			record.copies[0]
		return selected?.file.path ?? null
	}

	private syncDetailCopyTabs(record: ConflictRecord | undefined) {
		if (!record || record.kind !== 'copy' || !this.detail) return
		const detail = this.detail
		if (
			detail.kind === 'loading' ||
			detail.kind === 'error' ||
			(detail.kind === 'text' && detail.source !== 'copy')
		) {
			return
		}
		const nextCopies: CopyTabItem[] = record.copies.map(copyTabItem)
		const prevCopies = detail.copies ?? []
		const unchanged =
			prevCopies.length === nextCopies.length &&
			prevCopies.every(
				(c, idx) =>
					c.path === nextCopies[idx].path &&
					c.label === nextCopies[idx].label &&
					c.mtime === nextCopies[idx].mtime &&
					c.size === nextCopies[idx].size,
			)
		if (unchanged) return
		this.detail = { ...detail, copies: nextCopies }
	}

	private applySelection(
		targetPath: string | undefined,
		preserveIfAlreadyLoaded: boolean,
	) {
		const target = this.resolveTargetSelection(targetPath)
		let nextId = target.id
		let nextCopyPath = target.copyPath

		if (!nextId) {
			if (this.selectedId && this.records.has(this.selectedId)) {
				nextId = this.selectedId
				nextCopyPath = this.selectedCopyPath
			} else {
				nextId = this.items[0]?.id ?? null
				nextCopyPath = null
			}
		}

		const nextRecord = nextId ? this.records.get(nextId) : undefined
		const effectiveCopyPath = this.resolveEffectiveCopyPath(
			nextRecord,
			nextCopyPath,
		)
		const selectionChanged =
			nextId !== this.selectedId || effectiveCopyPath !== this.selectedCopyPath

		this.selectedId = nextId
		this.selectedCopyPath = effectiveCopyPath

		if (!nextId) {
			this.detail = null
			this.loadedSnapshots = null
			this.loadingTarget = null
			this.render()
			return
		}

		if (
			this.loadingTarget &&
			this.loadingTarget.id === nextId &&
			this.loadingTarget.copyPath === effectiveCopyPath
		) {
			this.render()
			return
		}

		if (
			preserveIfAlreadyLoaded &&
			!selectionChanged &&
			this.loadedSnapshots?.id === nextId &&
			this.doLoadedSnapshotStatsMatch()
		) {
			this.syncDetailCopyTabs(nextRecord)
			this.render()
			return
		}

		void this.loadSelectedEntry()
	}

	private doLoadedSnapshotStatsMatch(): boolean {
		const snap = this.loadedSnapshots
		if (!snap) return false
		const vault = this.plugin.app.vault
		const origAbs = vault.getAbstractFileByPath(snap.originalPath)
		const origFile = origAbs instanceof TFile ? origAbs : null
		if (!statMatches(origFile, snap.original)) return false
		if (snap.copy) {
			const copyAbs = vault.getAbstractFileByPath(snap.copy.path)
			const copyFile = copyAbs instanceof TFile ? copyAbs : null
			if (!statMatches(copyFile, snap.copy)) return false
		}
		return true
	}

	private async loadSelectedEntry(): Promise<void> {
		const id = this.selectedId
		if (!id || !this.isActive()) {
			this.detail = null
			this.loadedSnapshots = null
			this.loadingTarget = null
			this.render()
			return
		}
		const record = this.records.get(id)
		if (!record) {
			this.detail = null
			this.loadedSnapshots = null
			this.loadingTarget = null
			this.render()
			return
		}

		const effectiveCopyPath = this.resolveEffectiveCopyPath(
			record,
			this.selectedCopyPath,
		)
		const target = { id, copyPath: effectiveCopyPath }
		this.loadingTarget = target
		const isCurrentLoad = () => this.isActive() && this.loadingTarget === target
		const displayPath =
			record.kind === 'copy' ? record.originalPath : record.file.path
		this.detail = { kind: 'loading', id, path: displayPath }
		this.loadedSnapshots = null
		this.render()

		try {
			const vault = this.plugin.app.vault
			if (record.kind === 'markers') {
				const file = record.file
				if (file.stat.size > MAX_MARKER_INSPECT_BYTES) {
					this.detail = {
						kind: 'error',
						id,
						path: file.path,
						message: i18n.t('conflictResolver.loadFailed'),
					}
					this.render()
					return
				}
				const snapshot = await readSnapshot(vault, file)
				const digest = await sha256Hex(snapshot.bytes)
				if (!isCurrentLoad()) return
				const text = decodeStrictUtf8(snapshot.bytes)
				if (text === null)
					throw new Error(i18n.t('conflictResolver.loadFailed'))
				const doc = buildMarkerConflictDocument(text)
				if (doc.hunkCount === 0) {
					this.markerCache.set(file.path, {
						mtime: snapshot.mtime,
						size: snapshot.size,
						hasMarkers: false,
					})
					this.loadingTarget = null
					await this.refreshAndSelect()
					return
				}
				this.loadedSnapshots = {
					id,
					kind: 'markers',
					originalPath: file.path,
					original: snapshot,
					copy: null,
				}
				this.detail = {
					kind: 'text',
					id,
					path: file.path,
					source: 'markers',
					draftKey: `${id}|${digest}`,
					document: doc,
					currentMeta: {
						size: snapshot.size,
						mtime: snapshot.mtime,
					},
				}
				this.render()
				return
			}

			// Copy conflict group
			const selectedCopy =
				record.copies.find((c) => c.file.path === this.selectedCopyPath) ??
				record.copies[0]
			if (!selectedCopy) {
				this.detail = null
				this.render()
				return
			}
			this.selectedCopyPath = selectedCopy.file.path

			const copyFile = selectedCopy.file
			const originalFile = record.originalFile
			const maxPreviewBytes = Platform.isMobile
				? MAX_MOBILE_CONFLICT_PREVIEW_BYTES
				: MAX_DESKTOP_CONFLICT_PREVIEW_BYTES
			if (
				copyFile.stat.size > maxPreviewBytes ||
				(originalFile && originalFile.stat.size > maxPreviewBytes)
			) {
				this.detail = {
					kind: 'error',
					id,
					path: record.originalPath,
					message: i18n.t('conflictResolver.loadFailed'),
				}
				this.render()
				return
			}
			const [copySnapshot, originalSnapshot] = await Promise.all([
				readSnapshot(vault, copyFile),
				originalFile ? readSnapshot(vault, originalFile) : null,
			])
			const copyBytes = copySnapshot.bytes
			const copyDigest = await sha256Hex(copyBytes)
			if (!isCurrentLoad()) return

			const latestRecord = this.records.get(id)
			const tabSource = latestRecord?.kind === 'copy' ? latestRecord : record
			const copyTabs: CopyTabItem[] = tabSource.copies.map(copyTabItem)
			if (
				!originalFile &&
				selectedCopy.source.hash &&
				!matchesConflictCopyHash(selectedCopy.source.hash, copyDigest)
			) {
				this.detail = {
					kind: 'unverified-copy',
					id,
					path: copySnapshot.path,
					copies: copyTabs,
					selectedCopyPath: copySnapshot.path,
				}
				this.render()
				return
			}

			this.loadedSnapshots = {
				id,
				kind: 'copy',
				originalPath: record.originalPath,
				original: originalSnapshot,
				copy: copySnapshot,
			}

			const copyMeta = { size: copySnapshot.size, mtime: copySnapshot.mtime }

			if (!originalFile || !originalSnapshot) {
				if (isImageExtension(record.originalPath)) {
					this.detail = {
						kind: 'orphan-image',
						id,
						path: record.originalPath,
						copyUrl: vault.getResourcePath(copyFile),
						copyMeta,
						copies: copyTabs,
						selectedCopyPath: copyFile.path,
					}
				} else {
					const text =
						copyBytes.byteLength <= MAX_MARKER_INSPECT_BYTES
							? decodeStrictUtf8(copyBytes)
							: null
					if (text !== null) {
						this.detail = {
							kind: 'orphan-text',
							id,
							path: record.originalPath,
							text,
							copyMeta,
							copies: copyTabs,
							selectedCopyPath: copyFile.path,
						}
					} else {
						this.detail = {
							kind: 'orphan-binary',
							id,
							path: record.originalPath,
							copyMeta,
							copies: copyTabs,
							selectedCopyPath: copyFile.path,
						}
					}
				}
				this.render()
				return
			}

			const currentMeta = {
				size: originalSnapshot.size,
				mtime: originalSnapshot.mtime,
			}
			const originalBytes = originalSnapshot.bytes

			if (arrayBufferEquals(originalBytes, copyBytes)) {
				this.detail = {
					kind: 'identical',
					id,
					path: record.originalPath,
					currentMeta,
					copyMeta,
					copies: copyTabs,
					selectedCopyPath: copyFile.path,
				}
				this.render()
				return
			}
			const originalDigest = await sha256Hex(originalBytes)
			if (!isCurrentLoad()) return
			const draftKey = `${id}|${copySnapshot.path}|${originalDigest}|${copyDigest}`

			if (
				isImageExtension(record.originalPath) ||
				isImageExtension(copyFile.path)
			) {
				this.detail = {
					kind: 'image',
					id,
					path: record.originalPath,
					draftKey,
					currentUrl: vault.getResourcePath(originalFile),
					copyUrl: vault.getResourcePath(copyFile),
					currentMeta,
					copyMeta,
					copies: copyTabs,
					selectedCopyPath: copyFile.path,
				}
				this.render()
				return
			}

			const originalText =
				originalBytes.byteLength <= MAX_MARKER_INSPECT_BYTES
					? decodeStrictUtf8(originalBytes)
					: null
			const copyText =
				copyBytes.byteLength <= MAX_MARKER_INSPECT_BYTES
					? decodeStrictUtf8(copyBytes)
					: null
			if (originalText !== null && copyText !== null) {
				const doc = buildConflictCopyDocument(originalText, copyText)
				this.detail = {
					kind: 'text',
					id,
					path: record.originalPath,
					source: 'copy',
					draftKey,
					document: doc,
					currentMeta,
					copyMeta,
					copies: copyTabs,
					selectedCopyPath: copyFile.path,
				}
			} else {
				this.detail = {
					kind: 'binary',
					id,
					path: record.originalPath,
					draftKey,
					currentMeta,
					copyMeta,
					copies: copyTabs,
					selectedCopyPath: copyFile.path,
				}
			}
			this.render()
		} catch (error) {
			if (!isCurrentLoad()) return
			logger.error(`Failed to load conflict ${displayPath}`, error)
			this.detail = {
				kind: 'error',
				id,
				path: displayPath,
				message:
					error instanceof Error
						? error.message
						: i18n.t('conflictResolver.loadFailed'),
			}
			this.render()
		} finally {
			if (this.loadingTarget === target) this.loadingTarget = null
		}
	}

	private async verifyFile(snapshot: FileSnapshot): Promise<TFile> {
		const vault = this.plugin.app.vault
		const file = vault.getAbstractFileByPath(snapshot.path)
		if (!(file instanceof TFile) || !statMatches(file, snapshot)) {
			throw new StaleConflictSnapshotError()
		}
		const bytes = await vault.readBinary(file)
		if (
			!arrayBufferEquals(bytes, snapshot.bytes) ||
			!statMatches(file, snapshot) ||
			vault.getAbstractFileByPath(snapshot.path) !== file
		) {
			throw new StaleConflictSnapshotError()
		}
		return file
	}

	private requireSelectedSnapshot(snapshot: LoadedFileSnapshots): void {
		if (!this.isActive() || this.loadedSnapshots !== snapshot) {
			throw new StaleConflictSnapshotError()
		}
	}

	private async trashVerifiedCopy(
		snapshot: LoadedFileSnapshots,
	): Promise<void> {
		if (!snapshot.copy) return
		const copy = await this.verifyFile(snapshot.copy)
		this.requireSelectedSnapshot(snapshot)
		await this.app.fileManager.trashFile(copy)
	}

	private findPathCollision(
		targetPath: string,
		excludePath?: string,
	): string | null {
		const targetKey = getPathCollisionKey(targetPath)
		const entries = this.plugin.app.vault.getAllLoadedFiles()
		for (let i = 0; i < entries.length; i += 1) {
			const entry = entries[i]
			if (!entry.path || entry.path === excludePath) continue
			if (getPathCollisionKey(entry.path) === targetKey) {
				return entry.path
			}
		}
		return null
	}

	private async ensureParentFolder(filePath: string): Promise<void> {
		const dir = dirname(filePath)
		if (!dir || dir === '.' || dir === '/') return
		const vault = this.plugin.app.vault
		const segments = dir.split('/').filter(Boolean)
		let current = ''
		for (const segment of segments) {
			current = current ? `${current}/${segment}` : segment
			const existing = vault.getAbstractFileByPath(current)
			if (existing instanceof TFolder) continue
			if (existing) {
				throw new Error(
					i18n.t('conflictResolver.restoreCollision', { path: existing.path }),
				)
			}
			const colliding = this.findPathCollision(current)
			if (colliding) {
				throw new Error(
					i18n.t('conflictResolver.restoreCollision', { path: colliding }),
				)
			}
			try {
				await vault.createFolder(current)
			} catch (error) {
				if (!(vault.getAbstractFileByPath(current) instanceof TFolder)) {
					throw error
				}
			}
		}
	}

	private async finishMutationAndAdvance(
		resolvedId: string,
		noticeKey: MutationNotice,
	): Promise<void> {
		if (!this.isActive()) return
		const prevIndex = this.items.findIndex((item) => item.id === resolvedId)
		new Notice(i18n.t(noticeKey))

		const { copyRecords, copyOriginalPaths } = this.buildCopyGroups()
		const markerRecords = new Map<string, MarkerRecord>()
		for (const [id, rec] of this.records) {
			if (rec.kind === 'markers' && id !== resolvedId) {
				const file = this.plugin.app.vault.getAbstractFileByPath(rec.file.path)
				if (file instanceof TFile && !copyOriginalPaths.has(file.path)) {
					markerRecords.set(id, { id, kind: 'markers', file })
				}
			}
		}

		this.rebuildItemsFromRecords(copyRecords, markerRecords)
		if (this.records.has(resolvedId)) {
			this.selectedId = resolvedId
			this.selectedCopyPath = null
		} else {
			const nextItem =
				this.items[Math.min(Math.max(prevIndex, 0), this.items.length - 1)]
			this.selectedId = nextItem?.id ?? null
			this.selectedCopyPath = null
		}
		this.render()
		await this.loadSelectedEntry()
	}

	private async mutateSelected(
		mutate: (
			snapshot: LoadedFileSnapshots,
		) => Promise<MutationNotice | undefined>,
	): Promise<void> {
		const snapshot = this.loadedSnapshots
		if (!snapshot || this.mutating || !this.isActive()) return
		this.scanGeneration += 1
		this.scanning = false
		this.requestedTargetPath = undefined
		this.mutating = true
		this.render()
		try {
			const notice = await mutate(snapshot)
			if (notice) await this.finishMutationAndAdvance(snapshot.id, notice)
		} catch (error) {
			if (error instanceof StaleConflictSnapshotError) {
				if (this.isActive() && this.loadedSnapshots === snapshot) {
					new Notice(i18n.t('conflictResolver.externalChangeReloaded'))
					this.markerCache.delete(snapshot.originalPath)
					this.loadedSnapshots = null
				}
				return
			}
			logger.error(
				`Failed to resolve conflict for ${snapshot.originalPath}`,
				error,
			)
			new Notice(
				error instanceof Error
					? error.message
					: i18n.t('conflictResolver.loadFailed'),
			)
			if (
				this.isActive() &&
				this.loadedSnapshots === snapshot &&
				!this.doLoadedSnapshotStatsMatch()
			) {
				this.markerCache.delete(snapshot.originalPath)
				this.loadedSnapshots = null
			}
		} finally {
			this.mutating = false
			this.render()
			// Resume the interrupted scan and honor any explicit target opened during the write.
			void this.refreshAndSelect(this.requestedTargetPath, true)
		}
	}

	private handleSaveMerged(mergedText: string): Promise<void> {
		return this.mutateSelected(async (snapshot) => {
			if (!snapshot.original) return
			const expected = decodeStrictUtf8(snapshot.original.bytes)
			if (expected === null) return
			const unstripped = new TextDecoder('utf-8', { ignoreBOM: true }).decode(
				snapshot.original.bytes,
			)
			if (snapshot.copy) await this.verifyFile(snapshot.copy)
			const original = await this.verifyFile(snapshot.original)
			this.requireSelectedSnapshot(snapshot)
			await this.plugin.app.vault.process(original, (actual) => {
				this.requireSelectedSnapshot(snapshot)
				if (
					!statMatches(original, snapshot.original) ||
					(actual !== expected && actual !== unstripped)
				) {
					throw new StaleConflictSnapshotError()
				}
				return mergedText
			})
			if (snapshot.kind === 'markers')
				this.markerCache.delete(snapshot.originalPath)
			await this.trashVerifiedCopy(snapshot)
			return 'conflictResolver.savedNotice'
		})
	}

	private handleKeepCurrent(): Promise<void> {
		return this.mutateSelected(async (snapshot) => {
			if (!snapshot.original || !snapshot.copy) return
			await this.verifyFile(snapshot.original)
			await this.trashVerifiedCopy(snapshot)
			return 'conflictResolver.trashedNotice'
		})
	}

	private handleKeepCopy(): Promise<void> {
		return this.mutateSelected(async (snapshot) => {
			if (!snapshot.original || !snapshot.copy) return
			await this.verifyFile(snapshot.copy)
			const original = await this.verifyFile(snapshot.original)
			this.requireSelectedSnapshot(snapshot)
			await this.plugin.app.vault.modifyBinary(original, snapshot.copy.bytes)
			await this.trashVerifiedCopy(snapshot)
			return 'conflictResolver.savedNotice'
		})
	}

	private handleRestoreOrphan(): Promise<void> {
		return this.mutateSelected(async (snapshot) => {
			if (snapshot.original || !snapshot.copy) return
			await this.ensureParentFolder(snapshot.originalPath)
			await this.verifyFile(snapshot.copy)
			this.requireSelectedSnapshot(snapshot)
			const collision = this.findPathCollision(
				snapshot.originalPath,
				snapshot.copy.path,
			)
			if (collision) {
				throw new Error(
					i18n.t('conflictResolver.restoreCollision', { path: collision }),
				)
			}
			await this.plugin.app.vault.createBinary(
				snapshot.originalPath,
				snapshot.copy.bytes,
			)
			await this.trashVerifiedCopy(snapshot)
			return 'conflictResolver.restoredNotice'
		})
	}

	private handleTrashCopy(): Promise<void> {
		return this.mutateSelected(async (snapshot) => {
			if (!snapshot.copy) return
			if (snapshot.original) await this.verifyFile(snapshot.original)
			else if (
				this.plugin.app.vault.getAbstractFileByPath(snapshot.originalPath)
			) {
				throw new StaleConflictSnapshotError()
			}
			await this.trashVerifiedCopy(snapshot)
			return 'conflictResolver.trashedNotice'
		})
	}

	private async handleOpenFile(path: string): Promise<void> {
		if (!this.isActive()) return
		const file = this.plugin.app.vault.getAbstractFileByPath(path)
		if (!(file instanceof TFile)) return
		const leaf = this.plugin.app.workspace.getLeaf('tab')
		await leaf.openFile(file)
	}
}
