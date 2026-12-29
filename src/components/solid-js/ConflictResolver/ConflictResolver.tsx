import {
	createComputed,
	createEffect,
	createMemo,
	createSignal,
	For,
	Match,
	on,
	onCleanup,
	onMount,
	Show,
	Switch,
	untrack,
} from 'solid-js'
import {
	assembleConflictDocument,
	type ConflictHunkSegment,
	type HunkChoice,
} from '~/sync/core/conflict-document'
import { t } from '../i18n'
import {
	BinaryComparisonView,
	IdenticalDetailView,
	OrphanBinaryView,
	OrphanImageView,
	OrphanTextView,
	TextDetailContent,
	TextDetailToolbar,
	type BinaryChoice,
} from './DetailViews'
import {
	CopyTabs,
	DetailMessage,
	ObsidianIcon,
	badgeLabel,
	getCopyTabs,
	splitDisplayPath,
} from './ui'
import type { ConflictDetailState, ConflictResolverProps } from './types'

const COMPACT_BREAKPOINT_PX = 720
const SIDEBAR_WIDTH_STORAGE_KEY = 'nutstore-conflict-resolver-sidebar-width'
const DEFAULT_SIDEBAR_WIDTH = 260
const MIN_SIDEBAR_WIDTH = 180
const MAX_SIDEBAR_WIDTH = 520

interface HunkDraftState {
	choices: Record<string, HunkChoice>
	commonEdits: Record<number, string>
	expandedCommon: Record<number, boolean>
	expandedBase: Record<string, boolean>
}

function readStoredSidebarWidth(): number {
	try {
		const raw = window.localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY)
		if (!raw) return DEFAULT_SIDEBAR_WIDTH
		const parsed = Number(raw)
		if (Number.isFinite(parsed)) {
			return Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, parsed))
		}
	} catch {
		// Ignore restricted storage environments.
	}
	return DEFAULT_SIDEBAR_WIDTH
}

function writeStoredSidebarWidth(width: number): void {
	try {
		window.localStorage.setItem(
			SIDEBAR_WIDTH_STORAGE_KEY,
			String(Math.round(width)),
		)
	} catch {
		// Ignore restricted storage environments.
	}
}

function selectDetail<K extends ConflictDetailState['kind']>(
	detail: ConflictDetailState,
	kind: K,
): Extract<ConflictDetailState, { kind: K }> | null {
	return detail.kind === kind
		? (detail as Extract<ConflictDetailState, { kind: K }>)
		: null
}

function isOrphanKind(kind: ConflictDetailState['kind']): boolean {
	return (
		kind === 'orphan-text' ||
		kind === 'orphan-image' ||
		kind === 'orphan-binary'
	)
}

function ConflictDetailPane(props: {
	detail: ConflictDetailState
	resolver: ConflictResolverProps
	isCompact: boolean
	listOpen: boolean
	onOpenList: () => void
}) {
	const busy = () => props.resolver.busy
	const textDetail = () => selectDetail(props.detail, 'text')
	const identicalDetail = () => selectDetail(props.detail, 'identical')
	const imageDetail = () => selectDetail(props.detail, 'image')
	const binaryDetail = () => selectDetail(props.detail, 'binary')
	const orphanTextDetail = () => selectDetail(props.detail, 'orphan-text')
	const orphanImageDetail = () => selectDetail(props.detail, 'orphan-image')
	const orphanBinaryDetail = () => selectDetail(props.detail, 'orphan-binary')
	const errorDetail = () => selectDetail(props.detail, 'error')
	const pathParts = () => splitDisplayPath(props.detail.path)

	const [choices, setChoices] = createSignal<Record<string, HunkChoice>>({})
	const [commonEdits, setCommonEdits] = createSignal<Record<number, string>>({})
	const [autoFocusHunkId, setAutoFocusHunkId] = createSignal<string | null>(
		null,
	)
	const [expandedRef, setExpandedRef] = createSignal<Record<string, boolean>>(
		{},
	)
	const [expandedCommon, setExpandedCommon] = createSignal<
		Record<number, boolean>
	>({})
	const [expandedBase, setExpandedBase] = createSignal<Record<string, boolean>>(
		{},
	)
	const [hunkCursor, setHunkCursor] = createSignal(0)

	const hunkEls = new Map<string, HTMLDivElement>()
	const draftStore = new Map<string, HunkDraftState>()

	const textDetailIdentity = createMemo(
		() => {
			const d = props.detail
			if (d.kind !== 'text') return null
			return {
				id: d.id,
				copyPath: d.selectedCopyPath ?? '',
				draftKey: d.draftKey ?? `${d.id}|${d.selectedCopyPath ?? ''}`,
				doc: d.document,
			}
		},
		undefined,
		{
			equals: (prev, next) =>
				prev === next ||
				(prev !== null &&
					next !== null &&
					prev.id === next.id &&
					prev.copyPath === next.copyPath &&
					prev.draftKey === next.draftKey &&
					prev.doc === next.doc),
		},
	)

	createComputed(
		on(textDetailIdentity, (identity) => {
			const saved = identity ? draftStore.get(identity.draftKey) : undefined
			setChoices(saved ? { ...saved.choices } : {})
			setCommonEdits(saved ? { ...saved.commonEdits } : {})
			setAutoFocusHunkId(null)
			setExpandedRef({})
			setExpandedCommon(saved ? { ...saved.expandedCommon } : {})
			setExpandedBase(saved ? { ...saved.expandedBase } : {})
			setHunkCursor(0)
		}),
	)

	const syncDraft = (
		nextChoices: Record<string, HunkChoice>,
		nextCommonEdits: Record<number, string>,
		nextCommon: Record<number, boolean>,
		nextBase: Record<string, boolean>,
	) => {
		const identity = textDetailIdentity()
		if (!identity) return
		draftStore.set(identity.draftKey, {
			choices: { ...nextChoices },
			commonEdits: { ...nextCommonEdits },
			expandedCommon: { ...nextCommon },
			expandedBase: { ...nextBase },
		})
	}

	const hunkSegments = createMemo(() => {
		const d = textDetail()
		if (!d) return []
		return d.document.segments.filter(
			(seg): seg is ConflictHunkSegment => seg.kind === 'hunk',
		)
	})

	const resolvedCount = createMemo(() => {
		const map = choices()
		let count = 0
		for (const hunk of hunkSegments()) {
			if (map[hunk.id] !== undefined) count += 1
		}
		return count
	})

	const canSave = createMemo(() => {
		const d = textDetail()
		if (!d || busy()) return false
		return resolvedCount() === d.document.hunkCount
	})

	const [binaryChoice, setBinaryChoice] = createSignal<BinaryChoice | null>(
		null,
	)
	const binaryDraftStore = new Map<string, BinaryChoice>()

	const binaryDetailIdentity = createMemo(() => {
		const d = props.detail
		if (d.kind !== 'image' && d.kind !== 'binary') return null
		return d.draftKey ?? `${d.id}|${d.selectedCopyPath}`
	})

	createComputed(
		on(binaryDetailIdentity, (key) => {
			setBinaryChoice(key ? (binaryDraftStore.get(key) ?? null) : null)
		}),
	)

	const selectBinaryVersion = (next: BinaryChoice) => {
		const key = binaryDetailIdentity()
		setBinaryChoice(next)
		if (key) binaryDraftStore.set(key, next)
	}

	const canSaveBinary = createMemo(() => !busy() && binaryChoice() !== null)

	const handleBinarySave = () => {
		const key = binaryDetailIdentity()
		const choice = binaryChoice()
		if (!key || !choice || busy()) return
		binaryDraftStore.delete(key)
		if (choice === 'current') {
			props.resolver.onKeepCurrent()
		} else {
			props.resolver.onKeepCopy()
		}
	}

	const setHunkChoice = (hunkId: string, choice: HunkChoice) => {
		setChoices((prev) => {
			const next = { ...prev, [hunkId]: choice }
			syncDraft(next, commonEdits(), expandedCommon(), expandedBase())
			return next
		})
	}

	const clearHunkChoice = (hunkId: string) => {
		setChoices((prev) => {
			const next = { ...prev }
			delete next[hunkId]
			syncDraft(next, commonEdits(), expandedCommon(), expandedBase())
			return next
		})
		setAutoFocusHunkId((cur) => (cur === hunkId ? null : cur))
		setExpandedRef((prev) => {
			if (!prev[hunkId]) return prev
			const next = { ...prev }
			delete next[hunkId]
			return next
		})
	}

	const selectHunkChoice = (hunkId: string, choice: HunkChoice) => {
		setAutoFocusHunkId(null)
		setHunkChoice(hunkId, choice)
	}

	const startDirectEdit = (hunk: ConflictHunkSegment) => {
		setAutoFocusHunkId(hunk.id)
		setExpandedRef((prev) => ({ ...prev, [hunk.id]: true }))
		setHunkChoice(hunk.id, {
			kind: 'custom',
			text: hunk.leftLines.join('\n'),
		})
	}

	const toggleReference = (hunkId: string) => {
		setExpandedRef((prev) => ({ ...prev, [hunkId]: !prev[hunkId] }))
	}

	const reopenHunk = (hunkId: string) => clearHunkChoice(hunkId)

	const registerHunkEl = (hunkId: string, el: HTMLDivElement) => {
		hunkEls.set(hunkId, el)
	}

	const unregisterHunkEl = (hunkId: string, el: HTMLDivElement) => {
		if (hunkEls.get(hunkId) === el) hunkEls.delete(hunkId)
	}

	const toggleCommon = (index: number) => {
		setExpandedCommon((prev) => {
			const next = { ...prev, [index]: !prev[index] }
			syncDraft(choices(), commonEdits(), next, expandedBase())
			return next
		})
	}

	const toggleBase = (hunkId: string) => {
		setExpandedBase((prev) => {
			const next = { ...prev, [hunkId]: !prev[hunkId] }
			syncDraft(choices(), commonEdits(), expandedCommon(), next)
			return next
		})
	}

	const setCommonEdit = (
		segIndex: number,
		originalText: string,
		nextText: string,
	) => {
		setCommonEdits((prev) => {
			const next = { ...prev }
			if (nextText === originalText) {
				delete next[segIndex]
			} else {
				next[segIndex] = nextText
			}
			syncDraft(choices(), next, expandedCommon(), expandedBase())
			return next
		})
	}

	const revertCommonEdit = (segIndex: number) => {
		setCommonEdits((prev) => {
			const next = { ...prev }
			delete next[segIndex]
			syncDraft(choices(), next, expandedCommon(), expandedBase())
			return next
		})
	}

	const acceptAllMarkers = (side: 'left' | 'right') => {
		const hunks = hunkSegments()
		const next: Record<string, HunkChoice> = {}
		for (const hunk of hunks) {
			next[hunk.id] = { kind: side }
		}
		setChoices(next)
		syncDraft(next, commonEdits(), expandedCommon(), expandedBase())
		setAutoFocusHunkId(null)
	}

	const jumpToHunk = (direction: -1 | 1) => {
		const hunks = hunkSegments()
		if (hunks.length === 0) return
		const currentChoices = choices()
		const undecidedIndices: number[] = []
		for (let i = 0; i < hunks.length; i += 1) {
			if (currentChoices[hunks[i].id] === undefined) {
				undecidedIndices.push(i)
			}
		}
		const pool =
			undecidedIndices.length > 0
				? undecidedIndices
				: hunks.map((_, idx) => idx)

		const cur = hunkCursor()
		let targetIndex: number
		if (direction === 1) {
			const next = pool.find((idx) => idx > cur)
			targetIndex = next !== undefined ? next : pool[0]
		} else {
			const prevList = pool.filter((idx) => idx < cur)
			targetIndex =
				prevList.length > 0
					? prevList[prevList.length - 1]
					: pool[pool.length - 1]
		}
		setHunkCursor(targetIndex)
		const targetHunk = hunks[targetIndex]
		const el = hunkEls.get(targetHunk.id)
		el?.scrollIntoView?.({ block: 'center', behavior: 'smooth' })
	}

	const handleSave = () => {
		const d = textDetail()
		if (!d || !canSave()) return
		const assembled = assembleConflictDocument(
			d.document,
			choices(),
			commonEdits(),
		)
		if (assembled !== null) {
			const identity = textDetailIdentity()
			if (identity) draftStore.delete(identity.draftKey)
			props.resolver.onSaveMerged(assembled)
		}
	}

	return (
		<>
			<header class=":uno: shrink-0 flex flex-col border-b border-b-solid border-[var(--background-modifier-border)] bg-[var(--background-primary)]">
				<div class=":uno: ncr-command-bar flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 min-h-10 px-3.5 py-1.25">
					<div class=":uno: ncr-detail-title-row flex items-center gap-1.5 min-w-0 flex-[1_1_200px]">
						<Show when={props.isCompact}>
							<button
								type="button"
								class="clickable-icon ncr-list-toggle-btn"
								aria-label={t('conflictResolver.openList')}
								title={t('conflictResolver.openList')}
								aria-expanded={props.listOpen}
								onClick={() => props.onOpenList()}
							>
								<ObsidianIcon name="panel-left" />
							</button>
						</Show>
						<div
							class=":uno: ncr-detail-path min-w-0 truncate select-text"
							title={props.detail.path}
						>
							<Show when={pathParts().folder}>
								<span class=":uno: text-[var(--text-faint)]">
									{pathParts().folder}
								</span>
							</Show>
							<span class=":uno: font-semibold text-[var(--text-normal)]">
								{pathParts().name}
							</span>
						</div>
						<Show when={!isOrphanKind(props.detail.kind)}>
							<button
								type="button"
								class="clickable-icon ncr-open-btn"
								aria-label={t('conflictResolver.openFile')}
								title={t('conflictResolver.openFile')}
								onClick={() => props.resolver.onOpenFile(props.detail.path)}
							>
								<ObsidianIcon name="external-link" />
							</button>
						</Show>
					</div>

					<div class=":uno: ncr-detail-toolbar flex flex-wrap items-center gap-2 ml-auto">
						<Switch>
							<Match when={textDetail()}>
								{(text) => (
									<TextDetailToolbar
										detail={text()}
										resolvedCount={resolvedCount()}
										busy={busy()}
										canSave={canSave()}
										onAcceptAll={acceptAllMarkers}
										onKeepCurrent={props.resolver.onKeepCurrent}
										onKeepCopy={props.resolver.onKeepCopy}
										onSave={handleSave}
										onJump={jumpToHunk}
									/>
								)}
							</Match>

							<Match when={props.detail.kind === 'identical'}>
								<div class=":uno: flex flex-wrap items-center gap-1.5">
									<button
										type="button"
										class="mod-cta ncr-cmd-btn"
										disabled={busy()}
										onClick={() => props.resolver.onTrashCopy()}
									>
										{t('conflictResolver.trashCopy')}
									</button>
								</div>
							</Match>

							<Match
								when={
									props.detail.kind === 'image' ||
									props.detail.kind === 'binary'
								}
							>
								<div class=":uno: flex flex-wrap items-center gap-1.5">
									<button
										type="button"
										class="mod-cta ncr-cmd-btn"
										disabled={!canSaveBinary()}
										onClick={handleBinarySave}
									>
										{t('conflictResolver.save')}
									</button>
								</div>
							</Match>

							<Match when={isOrphanKind(props.detail.kind)}>
								<div class=":uno: flex flex-wrap items-center gap-1.5">
									<button
										type="button"
										class="mod-warning ncr-cmd-btn"
										disabled={busy()}
										onClick={() => props.resolver.onTrashCopy()}
									>
										{t('conflictResolver.trashOrphan')}
									</button>
									<button
										type="button"
										class="mod-cta ncr-cmd-btn"
										disabled={busy()}
										onClick={() => props.resolver.onRestoreOrphan()}
									>
										{t('conflictResolver.restoreOrphan')}
									</button>
								</div>
							</Match>
						</Switch>
					</div>
				</div>

				<Show when={getCopyTabs(props.detail)}>
					{(tabs) => (
						<CopyTabs
							copies={tabs().copies}
							selectedCopyPath={tabs().selectedCopyPath}
							disabled={busy()}
							onSelectCopy={props.resolver.onSelectCopy}
						/>
					)}
				</Show>
			</header>

			<div class="ncr-detail-scroll">
				<Switch>
					<Match when={props.detail.kind === 'loading'}>
						<DetailMessage text={t('conflictResolver.loading')} />
					</Match>

					<Match when={errorDetail()}>
						{(error) => (
							<DetailMessage
								text={error().message || t('conflictResolver.loadFailed')}
							/>
						)}
					</Match>

					<Match when={props.detail.kind === 'unverified-copy'}>
						<DetailMessage text={t('conflictResolver.unverifiedCopy')} />
					</Match>

					<Match when={textDetail()}>
						{(text) => (
							<TextDetailContent
								detail={text()}
								choices={choices()}
								commonEdits={commonEdits()}
								expandedRef={expandedRef()}
								expandedCommon={expandedCommon()}
								expandedBase={expandedBase()}
								autoFocusHunkId={autoFocusHunkId()}
								busy={busy()}
								onToggleCommon={toggleCommon}
								onChangeCommon={setCommonEdit}
								onRevertCommon={revertCommonEdit}
								onRegisterHunkEl={registerHunkEl}
								onUnregisterHunkEl={unregisterHunkEl}
								onSelectHunkChoice={selectHunkChoice}
								onStartDirectEdit={startDirectEdit}
								onToggleReference={toggleReference}
								onReopenHunk={reopenHunk}
								onToggleBase={toggleBase}
							/>
						)}
					</Match>

					<Match when={identicalDetail()}>
						{(detail) => <IdenticalDetailView detail={detail()} />}
					</Match>

					<Match when={imageDetail()}>
						{(detail) => (
							<BinaryComparisonView
								currentMeta={detail().currentMeta}
								copyMeta={detail().copyMeta}
								currentUrl={detail().currentUrl}
								copyUrl={detail().copyUrl}
								currentAlt={detail().path}
								copyAlt={detail().selectedCopyPath}
								busy={busy()}
								choice={binaryChoice()}
								onSelect={selectBinaryVersion}
							/>
						)}
					</Match>

					<Match when={binaryDetail()}>
						{(detail) => (
							<BinaryComparisonView
								currentMeta={detail().currentMeta}
								copyMeta={detail().copyMeta}
								currentAlt={detail().path}
								copyAlt={detail().selectedCopyPath}
								busy={busy()}
								choice={binaryChoice()}
								onSelect={selectBinaryVersion}
							/>
						)}
					</Match>

					<Match when={orphanTextDetail()}>
						{(detail) => <OrphanTextView detail={detail()} />}
					</Match>

					<Match when={orphanImageDetail()}>
						{(detail) => <OrphanImageView detail={detail()} />}
					</Match>

					<Match when={orphanBinaryDetail()}>
						{(detail) => <OrphanBinaryView detail={detail()} />}
					</Match>
				</Switch>
			</div>
		</>
	)
}

export default function ConflictResolver(props: ConflictResolverProps) {
	let rootEl: HTMLDivElement | undefined
	const [isCompact, setIsCompact] = createSignal(false)
	const [listOpen, setListOpen] = createSignal(
		// Started from an explicit request (e.g. the note icon)? Begin on the
		// conflict instead of flashing the list drawer first.
		untrack(() => (props.openRequestSeq ?? 0) === 0),
	)
	const [sidebarWidth, setSidebarWidth] = createSignal(readStoredSidebarWidth())
	const [isResizing, setIsResizing] = createSignal(false)

	let stopResizeDrag: (() => void) | undefined

	const clampSidebarWidth = (candidate: number): number => {
		const containerWidth = rootEl?.clientWidth ?? 0
		const maxByContainer =
			containerWidth > 0
				? Math.max(MIN_SIDEBAR_WIDTH, Math.floor(containerWidth * 0.55))
				: MAX_SIDEBAR_WIDTH
		const upper = Math.min(MAX_SIDEBAR_WIDTH, maxByContainer)
		return Math.round(Math.min(upper, Math.max(MIN_SIDEBAR_WIDTH, candidate)))
	}

	createEffect(() => {
		if (!rootEl) return
		rootEl.setCssProps({ '--ncr-sidebar-width': `${sidebarWidth()}px` })
	})

	onMount(() => {
		let hasMeasuredWidth = false
		const updateCompact = () => {
			if (!rootEl) return
			const width = rootEl.clientWidth
			if (width > 0) {
				hasMeasuredWidth = true
				const nextCompact = width < COMPACT_BREAKPOINT_PX
				setIsCompact(nextCompact)
				if (!nextCompact) {
					setSidebarWidth((prev) => clampSidebarWidth(prev))
				}
			} else if (!hasMeasuredWidth) {
				const winWidth = rootEl.ownerDocument.defaultView?.innerWidth ?? 1024
				setIsCompact(winWidth < COMPACT_BREAKPOINT_PX)
			}
		}
		updateCompact()
		if (typeof ResizeObserver === 'function' && rootEl) {
			const observer = new ResizeObserver(updateCompact)
			observer.observe(rootEl)
			onCleanup(() => observer.disconnect())
		}
		onCleanup(() => {
			stopResizeDrag?.()
			stopResizeDrag = undefined
		})
	})

	const startSidebarResize = (e: PointerEvent) => {
		if (isCompact()) return
		e.preventDefault()
		stopResizeDrag?.()
		const target = e.currentTarget as HTMLElement
		const win = target.ownerDocument.defaultView ?? window
		const startX = e.clientX
		const startWidth = sidebarWidth()
		let latestWidth = startWidth
		setIsResizing(true)

		const onMove = (ev: PointerEvent) => {
			latestWidth = clampSidebarWidth(startWidth + (ev.clientX - startX))
			setSidebarWidth(latestWidth)
		}
		const finish = () => {
			win.removeEventListener('pointermove', onMove)
			win.removeEventListener('pointerup', finish)
			win.removeEventListener('pointercancel', finish)
			stopResizeDrag = undefined
			setIsResizing(false)
			writeStoredSidebarWidth(latestWidth)
		}
		stopResizeDrag = finish
		win.addEventListener('pointermove', onMove)
		win.addEventListener('pointerup', finish)
		win.addEventListener('pointercancel', finish)
	}

	const handleResizerKeyDown = (e: KeyboardEvent) => {
		if (e.key === 'ArrowLeft') {
			e.preventDefault()
			const next = clampSidebarWidth(sidebarWidth() - 16)
			setSidebarWidth(next)
			writeStoredSidebarWidth(next)
		} else if (e.key === 'ArrowRight') {
			e.preventDefault()
			const next = clampSidebarWidth(sidebarWidth() + 16)
			setSidebarWidth(next)
			writeStoredSidebarWidth(next)
		} else if (e.key === 'Home') {
			e.preventDefault()
			const next = clampSidebarWidth(DEFAULT_SIDEBAR_WIDTH)
			setSidebarWidth(next)
			writeStoredSidebarWidth(next)
		}
	}

	// The list is an auxiliary drawer on compact screens, never a navigation
	// state: background scans may change the selection at any moment, and only an
	// explicit open request (note icon, command or a list tap, all surfaced as an
	// openRequestSeq bump) closes the drawer to reveal a conflict.
	createEffect(
		on(
			() => props.openRequestSeq ?? 0,
			(seq, prev) => {
				if (seq > 0 && seq !== prev) setListOpen(false)
			},
		),
	)

	createEffect(
		on(
			() => props.selectedId,
			(next) => {
				if (!next) setListOpen(true)
			},
			// The initial null selection is just "not resolved yet" for an explicit
			// open request; only a later change to empty should reveal the list.
			{ defer: true },
		),
	)

	// The list is the conflict set's navigator: with no conflicts it has nothing
	// to show, so the whole sidebar (and the compact drawer) stays absent.
	const hasItems = () => props.items.length > 0

	const rootClass = () => {
		const classes = ['nutstore-conflict-resolver']
		if (isCompact()) classes.push('is-compact')
		if (isResizing()) classes.push('is-resizing')
		return classes.join(' ')
	}

	const closeList = () => setListOpen(false)

	return (
		<div
			ref={rootEl}
			class={rootClass()}
			onKeyDown={(e) => {
				if (e.key === 'Escape' && isCompact() && listOpen()) {
					e.stopPropagation()
					closeList()
				}
			}}
		>
			<Show when={isCompact() && hasItems()}>
				<div
					class={listOpen() ? 'ncr-drawer-scrim is-open' : 'ncr-drawer-scrim'}
					aria-hidden="true"
					onClick={closeList}
				/>
			</Show>
			<Show when={hasItems()}>
				<aside
					class={listOpen() ? 'ncr-sidebar is-open' : 'ncr-sidebar'}
					aria-hidden={isCompact() && !listOpen() ? 'true' : undefined}
				>
					<div class=":uno: ncr-sidebar-header shrink-0 flex items-center justify-between gap-2 h-10 pl-3 pr-2 border-b border-b-solid border-[var(--background-modifier-border)]">
						<div class=":uno: flex items-center gap-1.5 font-semibold text-[var(--text-normal)]">
							<span>{t('conflictResolver.title')}</span>
							<span class=":uno: inline-flex items-center justify-center min-w-[18px] h-[18px] px-1.25 rounded-full bg-[var(--background-modifier-hover)] text-[var(--text-muted)] text-[11px] font-medium tabular-nums">
								{props.items.length}
							</span>
						</div>
						<button
							type="button"
							class="clickable-icon ncr-refresh-btn"
							aria-label={t('conflictResolver.refresh')}
							title={t('conflictResolver.refresh')}
							disabled={props.busy}
							onClick={() => props.onRefresh()}
						>
							<ObsidianIcon
								name="refresh-cw"
								class={props.scanning ? 'nutstore-sync-spinning' : undefined}
							/>
						</button>
					</div>

					<div class="ncr-list" role="list">
						<For each={props.items}>
							{(item) => (
								<button
									type="button"
									role="listitem"
									class={
										item.id === props.selectedId
											? 'ncr-list-item is-selected'
											: 'ncr-list-item'
									}
									disabled={props.busy}
									onClick={() => {
										props.onSelectItem(item.id)
										closeList()
									}}
								>
									<div class=":uno: flex items-center justify-between gap-1.5 min-w-0">
										<span class=":uno: flex-auto min-w-0 truncate font-medium text-[var(--text-normal)]">
											{item.displayName}
										</span>
										<span class={`ncr-badge ncr-badge--${item.badgeKind}`}>
											{badgeLabel(item)}
										</span>
									</div>
									<Show when={item.folderPath}>
										<div class=":uno: text-[11px] text-[var(--text-faint)] truncate">
											{item.folderPath}
										</div>
									</Show>
								</button>
							)}
						</For>
					</div>
				</aside>
			</Show>

			<Show when={!isCompact() && hasItems()}>
				<div
					class={isResizing() ? 'ncr-resizer is-dragging' : 'ncr-resizer'}
					role="separator"
					aria-orientation="vertical"
					aria-label={t('conflictResolver.resizeSidebar')}
					aria-valuenow={sidebarWidth()}
					aria-valuemin={MIN_SIDEBAR_WIDTH}
					aria-valuemax={MAX_SIDEBAR_WIDTH}
					tabIndex={0}
					onPointerDown={startSidebarResize}
					onDblClick={() => {
						const next = clampSidebarWidth(DEFAULT_SIDEBAR_WIDTH)
						setSidebarWidth(next)
						writeStoredSidebarWidth(next)
					}}
					onKeyDown={handleResizerKeyDown}
				/>
			</Show>

			<main class=":uno: flex flex-col flex-auto min-w-0 min-h-0 overflow-hidden">
				<Show
					when={props.detail}
					fallback={
						<div class=":uno: ncr-empty-state flex-auto flex flex-col items-center justify-center gap-2.5 px-4 py-8 text-[var(--text-muted)] text-center">
							<Show when={isCompact() && hasItems()}>
								<button
									type="button"
									class=":uno: inline-flex items-center gap-1.5"
									onClick={() => setListOpen(true)}
								>
									<ObsidianIcon name="panel-left" />
									<span>{t('conflictResolver.openList')}</span>
								</button>
							</Show>
							<ObsidianIcon
								name={hasItems() ? 'git-merge' : 'check-circle-2'}
								class="ncr-empty-icon"
							/>
							<div class=":uno: font-medium">
								{hasItems()
									? t('conflictResolver.selectConflict')
									: t('conflictResolver.empty')}
							</div>
							<Show when={!hasItems()}>
								<button
									type="button"
									class=":uno: ncr-cmd-btn inline-flex items-center gap-1.5"
									disabled={props.busy}
									onClick={() => props.onRefresh()}
								>
									<ObsidianIcon
										name="refresh-cw"
										class={
											props.scanning ? 'nutstore-sync-spinning' : undefined
										}
									/>
									<span>{t('conflictResolver.refresh')}</span>
								</button>
							</Show>
						</div>
					}
				>
					{(detail) => (
						<ConflictDetailPane
							detail={detail()}
							resolver={props}
							isCompact={isCompact()}
							listOpen={listOpen()}
							onOpenList={() => setListOpen(true)}
						/>
					)}
				</Show>
			</main>
		</div>
	)
}
