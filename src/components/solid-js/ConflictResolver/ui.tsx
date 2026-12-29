import { format as formatBytes } from 'bytes-iec'
import { setIcon } from 'obsidian'
import { createEffect, For, Show, type JSX } from 'solid-js'
import { t } from '../i18n'
import type {
	ConflictDetailState,
	ConflictListItem,
	CopyTabItem,
	FileMetaInfo,
} from './types'

export function splitDisplayPath(path: string): {
	folder: string
	name: string
} {
	const slash = path.lastIndexOf('/')
	if (slash < 0) return { folder: '', name: path }
	return {
		folder: path.slice(0, slash + 1),
		name: path.slice(slash + 1),
	}
}

export function hasActiveTextSelection(el: HTMLElement): boolean {
	const sel = el.ownerDocument.defaultView?.getSelection?.()
	return Boolean(sel && !sel.isCollapsed && sel.toString().length > 0)
}

function pad2(value: number): string {
	return value < 10 ? `0${value}` : String(value)
}

export function formatShortTime(mtime: number): string {
	if (!Number.isFinite(mtime) || mtime <= 0) return ''
	const d = new Date(mtime)
	if (Number.isNaN(d.getTime())) return ''
	return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

function formatByteSize(size: number): string {
	if (!Number.isFinite(size) || size < 0) return '0 B'
	return formatBytes(size) ?? `${size} B`
}

export function ObsidianIcon(props: { name: string; class?: string }) {
	let iconEl: HTMLSpanElement | undefined
	createEffect(() => {
		if (!iconEl) return
		iconEl.textContent = ''
		setIcon(iconEl, props.name)
	})
	return <span ref={iconEl} class={props.class} aria-hidden="true" />
}

export function CopyTabs(props: {
	copies: readonly CopyTabItem[]
	selectedCopyPath: string
	disabled: boolean
	onSelectCopy: (copyPath: string) => void
}) {
	return (
		<Show when={props.copies.length > 1}>
			<div
				class=":uno: ncr-copy-tabs flex flex-nowrap overflow-x-auto gap-0.5 px-3.5 border-t border-t-solid border-[var(--background-modifier-border)] bg-[var(--background-secondary)]"
				role="tablist"
			>
				<For each={props.copies}>
					{(copy, index) => (
						<button
							type="button"
							role="tab"
							class={
								copy.path === props.selectedCopyPath
									? 'ncr-copy-tab is-active'
									: 'ncr-copy-tab'
							}
							aria-selected={copy.path === props.selectedCopyPath}
							disabled={props.disabled}
							onClick={() => props.onSelectCopy(copy.path)}
						>
							<span>
								{t('conflictResolver.copyTab', {
									index: index() + 1,
									label: copy.label,
								})}
							</span>
							<Show when={copy.mtime > 0}>
								<span class=":uno: font-[var(--font-interface)] text-[var(--text-faint)] text-[11px]">
									{formatShortTime(copy.mtime)}
								</span>
							</Show>
						</button>
					)}
				</For>
			</div>
		</Show>
	)
}

export function getCopyTabs(
	detail: ConflictDetailState,
): { copies: readonly CopyTabItem[]; selectedCopyPath: string } | null {
	switch (detail.kind) {
		case 'text':
			return detail.copies && detail.selectedCopyPath
				? { copies: detail.copies, selectedCopyPath: detail.selectedCopyPath }
				: null
		case 'identical':
		case 'image':
		case 'binary':
		case 'orphan-text':
		case 'orphan-image':
		case 'orphan-binary':
		case 'unverified-copy':
			return {
				copies: detail.copies,
				selectedCopyPath: detail.selectedCopyPath,
			}
		case 'loading':
		case 'error':
			return null
	}
}

export function CardHeader(props: { children: JSX.Element }) {
	return (
		<div class=":uno: ncr-card-header flex items-center justify-between gap-2 min-h-[30px] px-2.5 py-1 border-b border-b-solid border-[var(--background-modifier-border)] bg-[var(--background-secondary)]">
			{props.children}
		</div>
	)
}

export function MetaRows(props: { meta: FileMetaInfo; dimensions?: string }) {
	return (
		<div class=":uno: ncr-meta-grid flex flex-col gap-1 px-2.5 py-2 border-t border-t-solid border-[var(--background-modifier-border)]">
			<Show when={props.dimensions}>
				<div class=":uno: flex items-center justify-between gap-3 text-size-[var(--font-ui-smaller)]">
					<span class=":uno: text-[var(--text-muted)]">
						{t('conflictResolver.metaDimensions')}
					</span>
					<span class=":uno: text-[var(--text-normal)] tabular-nums">
						{props.dimensions}
					</span>
				</div>
			</Show>
			<div class=":uno: flex items-center justify-between gap-3 text-size-[var(--font-ui-smaller)]">
				<span class=":uno: text-[var(--text-muted)]">
					{t('conflictResolver.metaSize')}
				</span>
				<span class=":uno: text-[var(--text-normal)] tabular-nums">
					{formatByteSize(props.meta.size)}
				</span>
			</div>
			<Show when={props.meta.mtime > 0}>
				<div class=":uno: flex items-center justify-between gap-3 text-size-[var(--font-ui-smaller)]">
					<span class=":uno: text-[var(--text-muted)]">
						{t('conflictResolver.metaModified')}
					</span>
					<span class=":uno: text-[var(--text-normal)] tabular-nums">
						{formatShortTime(props.meta.mtime)}
					</span>
				</div>
			</Show>
		</div>
	)
}

export function MetaCard(props: {
	title: string
	meta: FileMetaInfo
	dimensions?: string
	class?: string
}) {
	return (
		<div
			class={`:uno: ncr-media-card ${
				props.class ? `${props.class} ` : ''
			}flex flex-col border border-solid border-[var(--background-modifier-border)] rounded-[var(--radius-m)] bg-[var(--background-secondary)] overflow-hidden`}
		>
			<CardHeader>
				<span class=":uno: text-size-[var(--font-ui-smaller)] font-semibold text-[var(--text-normal)] truncate">
					{props.title}
				</span>
			</CardHeader>
			<MetaRows meta={props.meta} dimensions={props.dimensions} />
		</div>
	)
}

export function DetailMessage(props: { text: string }) {
	return (
		<div class=":uno: ncr-empty-state flex-auto flex flex-col items-center justify-center gap-2.5 px-4 py-8 text-[var(--text-muted)] text-center">
			<div class=":uno: font-medium">{props.text}</div>
		</div>
	)
}

export function badgeLabel(item: ConflictListItem): string {
	switch (item.badgeKind) {
		case 'copies':
			return item.copyCount > 1
				? t('conflictResolver.badges.copies', { count: item.copyCount })
				: t('conflictResolver.badges.copy')
		case 'markers':
			return t('conflictResolver.badges.markers')
		case 'orphan':
			return t('conflictResolver.badges.orphan')
		case 'image':
			return t('conflictResolver.badges.image')
		case 'binary':
			return t('conflictResolver.badges.binary')
	}
}
