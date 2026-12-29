import type { ConflictDocument } from '~/sync/core/conflict-document'

export type ConflictBadgeKind =
	'copies' | 'markers' | 'orphan' | 'image' | 'binary'

export interface ConflictListItem {
	id: string
	kind: 'copy' | 'markers'
	path: string
	displayName: string
	folderPath: string
	badgeKind: ConflictBadgeKind
	copyCount: number
}

export interface FileMetaInfo {
	size: number
	mtime: number
}

export interface CopyTabItem {
	path: string
	label: string
	mtime: number
	size: number
}

export type ConflictDetailState =
	| { kind: 'loading'; id: string; path: string }
	| { kind: 'error'; id: string; path: string; message: string }
	| {
			kind: 'unverified-copy'
			id: string
			path: string
			copies: readonly CopyTabItem[]
			selectedCopyPath: string
	  }
	| {
			kind: 'text'
			id: string
			path: string
			source: 'copy' | 'markers'
			draftKey?: string
			document: ConflictDocument
			currentMeta: FileMetaInfo
			copyMeta?: FileMetaInfo
			copies?: readonly CopyTabItem[]
			selectedCopyPath?: string
	  }
	| {
			kind: 'identical'
			id: string
			path: string
			currentMeta: FileMetaInfo
			copyMeta: FileMetaInfo
			copies: readonly CopyTabItem[]
			selectedCopyPath: string
	  }
	| {
			kind: 'image'
			id: string
			path: string
			draftKey?: string
			currentUrl: string
			copyUrl: string
			currentMeta: FileMetaInfo
			copyMeta: FileMetaInfo
			copies: readonly CopyTabItem[]
			selectedCopyPath: string
	  }
	| {
			kind: 'binary'
			id: string
			path: string
			draftKey?: string
			currentMeta: FileMetaInfo
			copyMeta: FileMetaInfo
			copies: readonly CopyTabItem[]
			selectedCopyPath: string
	  }
	| {
			kind: 'orphan-text'
			id: string
			path: string
			text: string
			copyMeta: FileMetaInfo
			copies: readonly CopyTabItem[]
			selectedCopyPath: string
	  }
	| {
			kind: 'orphan-image'
			id: string
			path: string
			copyUrl: string
			copyMeta: FileMetaInfo
			copies: readonly CopyTabItem[]
			selectedCopyPath: string
	  }
	| {
			kind: 'orphan-binary'
			id: string
			path: string
			copyMeta: FileMetaInfo
			copies: readonly CopyTabItem[]
			selectedCopyPath: string
	  }

export interface ConflictResolverProps {
	items: readonly ConflictListItem[]
	selectedId: string | null
	detail: ConflictDetailState | null
	/**
	 * Bumped for each explicit "show this conflict" request (note icon, command,
	 * notice or a list tap). Compact screens use it as drawer navigation; a
	 * selection change alone never navigates, so background scans can't.
	 */
	openRequestSeq?: number
	scanning: boolean
	busy: boolean
	onSelectItem: (id: string) => void
	onSelectCopy: (copyPath: string) => void
	onRefresh: () => void
	onSaveMerged: (mergedText: string) => void
	onKeepCurrent: () => void
	onKeepCopy: () => void
	onRestoreOrphan: () => void
	onTrashCopy: () => void
	onOpenFile: (path: string) => void
}
