import {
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
} from 'solid-js'
import {
	diffInlineRuns,
	resolveHunkLines,
	type ConflictHunkSegment,
	type ConflictSegment,
	type HunkChoice,
	type InlineDiffRun,
} from '~/sync/core/conflict-document'
import { t } from '../i18n'
import {
	CardHeader,
	hasActiveTextSelection,
	MetaCard,
	MetaRows,
	ObsidianIcon,
	formatShortTime,
} from './ui'
import type { ConflictDetailState, FileMetaInfo } from './types'

export type BinaryChoice = 'current' | 'copy'

const COLLAPSE_THRESHOLD_LINES = 6
const COLLAPSE_CONTEXT_LINES = 2

function LinesBlock(props: { lines: readonly string[] }) {
	return (
		<div class="ncr-lines">
			<For each={props.lines}>
				{(line) => <div class="ncr-line">{line === '' ? <br /> : line}</div>}
			</For>
		</div>
	)
}

function LiveCellEditor(props: {
	value: string
	disabled: boolean
	placeholder?: string
	autoFocus?: boolean
	textareaClass?: string
	onInput: (value: string) => void
}) {
	let textareaEl: HTMLTextAreaElement | undefined

	onMount(() => {
		if (props.autoFocus) {
			queueMicrotask(() => textareaEl?.focus())
		}
	})

	return (
		<div class="ncr-live-cell" data-replicated-value={props.value}>
			<textarea
				ref={textareaEl}
				class={
					props.textareaClass
						? `ncr-live-textarea ${props.textareaClass}`
						: 'ncr-live-textarea'
				}
				rows={1}
				spellcheck={false}
				value={props.value}
				placeholder={props.placeholder}
				disabled={props.disabled}
				onInput={(e) => props.onInput(e.currentTarget.value)}
			/>
		</div>
	)
}

function CommonSegmentView(props: {
	segment: Extract<ConflictSegment, { kind: 'common' }>
	editedText: string | undefined
	expanded: boolean
	busy: boolean
	onToggle: () => void
	onChangeText: (text: string) => void
	onRevert: () => void
}) {
	const isModified = () => props.editedText !== undefined
	const currentText = () =>
		props.editedText !== undefined
			? props.editedText
			: props.segment.lines.join('\n')
	const collapsible = () =>
		!isModified() && props.segment.lines.length > COLLAPSE_THRESHOLD_LINES
	const isCollapsed = () => collapsible() && !props.expanded
	const hiddenCount = () =>
		props.segment.lines.length - COLLAPSE_CONTEXT_LINES * 2
	const [focusAfterExpand, setFocusAfterExpand] = createSignal(false)

	return (
		<div
			class={isModified() ? 'ncr-common-block is-modified' : 'ncr-common-block'}
		>
			<div class=":uno: flex-auto min-w-0">
				<Show
					when={isCollapsed()}
					fallback={
						<>
							<LiveCellEditor
								value={currentText()}
								disabled={props.busy}
								placeholder={t('conflictResolver.removedHunk')}
								autoFocus={focusAfterExpand()}
								onInput={(next) => {
									setFocusAfterExpand(false)
									props.onChangeText(next)
								}}
							/>
							<Show when={collapsible()}>
								<button
									type="button"
									class="ncr-collapse-toggle"
									onClick={() => {
										setFocusAfterExpand(false)
										props.onToggle()
									}}
								>
									<span class=":uno: flex-auto h-px bg-[var(--background-modifier-border)]" />
									<span class=":uno: ncr-collapse-label shrink-0 px-2 py-px rounded-full border border-solid border-[var(--background-modifier-border)] bg-[var(--background-secondary)]">
										{t('conflictResolver.hideUnchanged')}
									</span>
									<span class=":uno: flex-auto h-px bg-[var(--background-modifier-border)]" />
								</button>
							</Show>
						</>
					}
				>
					<div
						class=":uno: cursor-text"
						onClick={(e) => {
							if (hasActiveTextSelection(e.currentTarget)) return
							setFocusAfterExpand(true)
							props.onToggle()
						}}
					>
						<LinesBlock
							lines={props.segment.lines.slice(0, COLLAPSE_CONTEXT_LINES)}
						/>
					</div>
					<button
						type="button"
						class="ncr-collapse-toggle"
						onClick={() => {
							setFocusAfterExpand(false)
							props.onToggle()
						}}
					>
						<span class=":uno: flex-auto h-px bg-[var(--background-modifier-border)]" />
						<span class=":uno: ncr-collapse-label shrink-0 px-2 py-px rounded-full border border-solid border-[var(--background-modifier-border)] bg-[var(--background-secondary)]">
							{t('conflictResolver.showUnchanged', { count: hiddenCount() })}
						</span>
						<span class=":uno: flex-auto h-px bg-[var(--background-modifier-border)]" />
					</button>
					<div
						class=":uno: cursor-text"
						onClick={(e) => {
							if (hasActiveTextSelection(e.currentTarget)) return
							setFocusAfterExpand(true)
							props.onToggle()
						}}
					>
						<LinesBlock
							lines={props.segment.lines.slice(-COLLAPSE_CONTEXT_LINES)}
						/>
					</div>
				</Show>
			</div>

			<Show when={isModified()}>
				<div class=":uno: ncr-cell-actions is-visible shrink-0 flex items-center gap-1">
					<span class=":uno: px-1.5 py-px rounded-[var(--radius-s)] bg-[var(--background-secondary)] text-[var(--text-muted)] text-[11px]">
						{t('conflictResolver.choiceTags.custom')}
					</span>
					<button
						type="button"
						class="ncr-link-btn"
						disabled={props.busy}
						onClick={() => props.onRevert()}
					>
						{t('conflictResolver.revert')}
					</button>
				</div>
			</Show>
		</div>
	)
}

function isBlankLinesOnly(lines: readonly string[]): boolean {
	return lines.length > 0 && lines.every((line) => line === '')
}

function HunkChoiceCard(props: {
	side: 'left' | 'right'
	title: string
	metaTime: string
	lines: readonly string[]
	runs: readonly InlineDiffRun[]
	busy: boolean
	onSelect: () => void
}) {
	return (
		<div
			class={`:uno: ncr-choice-card ncr-choice-card--${props.side} flex flex-col min-w-0 bg-[var(--background-primary)] cursor-pointer hover:bg-[var(--background-primary-alt)]`}
			onClick={(e) => {
				if (props.busy || hasActiveTextSelection(e.currentTarget)) {
					return
				}
				props.onSelect()
			}}
		>
			<CardHeader>
				<div class=":uno: flex items-center gap-1.5 min-w-0">
					<span class={`ncr-card-dot ncr-card-dot--${props.side}`} />
					<span class=":uno: text-size-[var(--font-ui-smaller)] font-semibold text-[var(--text-normal)] truncate">
						{props.title}
					</span>
					<Show when={props.metaTime}>
						<span class=":uno: shrink-0 text-[11px] text-[var(--text-faint)] tabular-nums">
							{props.metaTime}
						</span>
					</Show>
				</div>
				<button
					type="button"
					class={`ncr-pane-accept-btn ncr-pane-accept-btn--${props.side}`}
					disabled={props.busy}
					onClick={(e) => {
						e.stopPropagation()
						props.onSelect()
					}}
				>
					{t('conflictResolver.useThis')}
				</button>
			</CardHeader>
			<div class=":uno: px-2.5 py-2 flex-auto">
				<Show
					when={props.lines.length > 0}
					fallback={
						<span class=":uno: text-size-[var(--font-ui-smaller)] italic text-[var(--text-faint)]">
							{t('conflictResolver.emptySide')}
						</span>
					}
				>
					<Show
						when={!isBlankLinesOnly(props.lines)}
						fallback={
							<span class=":uno: text-size-[var(--font-ui-smaller)] italic text-[var(--text-faint)]">
								{t('conflictResolver.blankLines', {
									count: props.lines.length,
								})}
							</span>
						}
					>
						<div class="ncr-code-flow">
							<For each={props.runs}>
								{(run) => (
									<span
										class={
											run.changed
												? `ncr-diff-hl ncr-diff-hl--${props.side}`
												: undefined
										}
									>
										{run.text}
									</span>
								)}
							</For>
						</div>
					</Show>
				</Show>
			</div>
		</div>
	)
}

function HunkSegmentView(props: {
	hunk: ConflictHunkSegment
	source: 'copy' | 'markers'
	choice: HunkChoice | undefined
	autoFocusEditor: boolean
	showReference: boolean
	baseExpanded: boolean
	currentMtime?: number
	copyMtime?: number
	busy: boolean
	onRegisterEl: (el: HTMLDivElement) => void
	onUnregisterEl: (el: HTMLDivElement) => void
	onSelectChoice: (choice: HunkChoice) => void
	onStartDirectEdit: () => void
	onToggleReference: () => void
	onReopen: () => void
	onToggleBase: () => void
}) {
	const inlineDiff = createMemo(() =>
		diffInlineRuns(
			props.hunk.leftLines.join('\n'),
			props.hunk.rightLines.join('\n'),
		),
	)

	const leftTitle = () =>
		props.hunk.leftLabel ?? t('conflictResolver.currentLabel')
	const rightTitle = () =>
		props.hunk.rightLabel ??
		(props.source === 'copy'
			? t('conflictResolver.copyLabel')
			: t('conflictResolver.incomingLabel'))

	const leftMetaTime = () =>
		props.currentMtime ? formatShortTime(props.currentMtime) : ''
	const rightMetaTime = () =>
		props.copyMtime ? formatShortTime(props.copyMtime) : ''

	const resolvedText = createMemo(() => {
		const c = props.choice
		if (!c) return null
		if (c.kind === 'custom') return c.text
		return resolveHunkLines(props.hunk, c).join('\n')
	})

	const choiceLabel = () => {
		const c = props.choice
		if (!c) return ''
		switch (c.kind) {
			case 'left':
				return props.hunk.leftLabel ?? t('conflictResolver.choiceTags.left')
			case 'right':
				return (
					props.hunk.rightLabel ??
					(props.source === 'copy'
						? t('conflictResolver.choiceTags.rightCopy')
						: t('conflictResolver.choiceTags.rightIncoming'))
				)
			case 'both':
				return t('conflictResolver.choiceTags.both')
			case 'base':
				return t('conflictResolver.choiceTags.base')
			case 'none':
				return t('conflictResolver.choiceTags.none')
			case 'custom':
				return t('conflictResolver.choiceTags.custom')
		}
	}

	const resolvedVariantClass = () => {
		const c = props.choice
		if (!c) return ''
		return `ncr-hunk-resolved--${c.kind}`
	}

	let hunkEl: HTMLDivElement | undefined
	onCleanup(() => {
		if (hunkEl) props.onUnregisterEl(hunkEl)
	})

	return (
		<div
			class=":uno: ncr-hunk my-1.5"
			data-hunk-id={props.hunk.id}
			ref={(el) => {
				hunkEl = el
				props.onRegisterEl(el)
			}}
		>
			<Switch>
				<Match when={props.choice !== undefined && resolvedText() !== null}>
					<div
						class={`:uno: ncr-hunk-resolved ${resolvedVariantClass()} flex flex-col gap-1.5 px-2.5 py-1`}
					>
						<div class=":uno: ncr-hunk-resolved-main flex items-start justify-between gap-2.5">
							<div class=":uno: flex-auto min-w-0">
								<Show
									when={props.choice?.kind !== 'none'}
									fallback={
										<span class=":uno: text-size-[var(--font-ui-smaller)] italic text-[var(--text-faint)]">
											{t('conflictResolver.removedHunk')}
										</span>
									}
								>
									<LiveCellEditor
										value={resolvedText() ?? ''}
										disabled={props.busy}
										placeholder={t('conflictResolver.removedHunk')}
										autoFocus={props.autoFocusEditor}
										textareaClass="ncr-hunk-textarea"
										onInput={(next) =>
											props.onSelectChoice({ kind: 'custom', text: next })
										}
									/>
								</Show>
							</div>
							<div class=":uno: ncr-hunk-resolved-bar shrink-0 flex items-center gap-1">
								<span class=":uno: px-1.5 py-px rounded-[var(--radius-s)] bg-[var(--background-secondary)] text-[var(--text-muted)] text-[11px]">
									{choiceLabel()}
								</span>
								<button
									type="button"
									class="ncr-link-btn"
									disabled={props.busy}
									onClick={() => props.onToggleReference()}
								>
									{props.showReference
										? t('conflictResolver.hideReference')
										: t('conflictResolver.showReference')}
								</button>
								<button
									type="button"
									class="ncr-link-btn"
									disabled={props.busy}
									onClick={() => props.onReopen()}
								>
									{t('conflictResolver.change')}
								</button>
							</div>
						</div>
						<Show when={props.showReference}>
							<div class=":uno: ncr-editor-ref-grid bg-[var(--background-primary-alt)] border border-solid border-[var(--background-modifier-border)] rounded-[var(--radius-s)] overflow-hidden">
								<div class=":uno: ncr-editor-ref-card--left px-2.5 py-2">
									<div class=":uno: text-[11px] font-semibold text-[var(--text-muted)]">
										{leftTitle()}
									</div>
									<pre class="ncr-code-pre">
										{props.hunk.leftLines.length > 0
											? props.hunk.leftLines.join('\n')
											: t('conflictResolver.emptySide')}
									</pre>
								</div>
								<div class=":uno: px-2.5 py-2">
									<div class=":uno: text-[11px] font-semibold text-[var(--text-muted)]">
										{rightTitle()}
									</div>
									<pre class="ncr-code-pre">
										{props.hunk.rightLines.length > 0
											? props.hunk.rightLines.join('\n')
											: t('conflictResolver.emptySide')}
									</pre>
								</div>
							</div>
						</Show>
					</div>
				</Match>
				<Match when={true}>
					<div class=":uno: flex flex-col border border-solid border-[var(--background-modifier-border)] rounded-[var(--radius-m)] bg-[var(--background-primary)] overflow-hidden">
						<div class="ncr-cards-grid">
							<HunkChoiceCard
								side="left"
								title={leftTitle()}
								metaTime={leftMetaTime()}
								lines={props.hunk.leftLines}
								runs={inlineDiff().left}
								busy={props.busy}
								onSelect={() => props.onSelectChoice({ kind: 'left' })}
							/>
							<HunkChoiceCard
								side="right"
								title={rightTitle()}
								metaTime={rightMetaTime()}
								lines={props.hunk.rightLines}
								runs={inlineDiff().right}
								busy={props.busy}
								onSelect={() => props.onSelectChoice({ kind: 'right' })}
							/>
						</div>

						<Show
							when={props.hunk.baseLines !== undefined && props.baseExpanded}
						>
							<div class=":uno: ncr-base-box border-t border-t-solid border-[var(--background-modifier-border)] bg-[var(--background-primary-alt)]">
								<div class=":uno: flex items-center justify-between gap-2 px-2.5 py-1 border-b border-b-solid border-[var(--background-modifier-border)] bg-[var(--background-secondary)]">
									<span class=":uno: text-[11px] font-semibold text-[var(--text-muted)]">
										{t('conflictResolver.baseLabel')}
									</span>
									<button
										type="button"
										class="ncr-footer-btn"
										disabled={props.busy}
										onClick={() => props.onSelectChoice({ kind: 'base' })}
									>
										{t('conflictResolver.useThis')}
									</button>
								</div>
								<div class=":uno: px-2.5 py-2">
									<Show
										when={(props.hunk.baseLines?.length ?? 0) > 0}
										fallback={
											<span class=":uno: text-size-[var(--font-ui-smaller)] italic text-[var(--text-faint)]">
												{t('conflictResolver.emptySide')}
											</span>
										}
									>
										<pre class="ncr-code-pre">
											{props.hunk.baseLines?.join('\n')}
										</pre>
									</Show>
								</div>
							</div>
						</Show>

						<div class=":uno: ncr-hunk-footer flex flex-wrap items-center justify-between gap-1.5 min-h-[30px] px-2 py-[3px] border-t border-t-solid border-[var(--background-modifier-border)] bg-[var(--background-secondary)]">
							<div class=":uno: flex flex-wrap items-center gap-1">
								<Show when={props.hunk.baseLines !== undefined}>
									<button
										type="button"
										class="ncr-footer-btn ncr-footer-btn--subtle"
										onClick={() => props.onToggleBase()}
									>
										{t('conflictResolver.baseLabel')}
									</button>
								</Show>
							</div>
							<div class=":uno: flex flex-wrap items-center gap-1 ml-auto">
								<button
									type="button"
									class="ncr-footer-btn"
									disabled={props.busy}
									onClick={() =>
										props.onSelectChoice({ kind: 'both', order: 'left-first' })
									}
								>
									{props.source === 'copy'
										? t('conflictResolver.bothLeftFirst')
										: t('conflictResolver.bothCurrentIncoming')}
								</button>
								<button
									type="button"
									class="ncr-footer-btn"
									disabled={props.busy}
									onClick={() =>
										props.onSelectChoice({ kind: 'both', order: 'right-first' })
									}
								>
									{props.source === 'copy'
										? t('conflictResolver.bothRightFirst')
										: t('conflictResolver.bothIncomingCurrent')}
								</button>
								<button
									type="button"
									class="ncr-footer-btn ncr-footer-btn--danger"
									disabled={props.busy}
									onClick={() => props.onSelectChoice({ kind: 'none' })}
								>
									{t('conflictResolver.dropBoth')}
								</button>
								<span class="ncr-footer-divider" aria-hidden="true" />
								<button
									type="button"
									class="ncr-footer-btn"
									disabled={props.busy}
									onClick={() => props.onStartDirectEdit()}
								>
									{t('conflictResolver.edit')}
								</button>
							</div>
						</div>
					</div>
				</Match>
			</Switch>
		</div>
	)
}

export function TextDetailToolbar(props: {
	detail: Extract<ConflictDetailState, { kind: 'text' }>
	resolvedCount: number
	busy: boolean
	canSave: boolean
	onAcceptAll: (side: 'left' | 'right') => void
	onKeepCurrent: () => void
	onKeepCopy: () => void
	onSave: () => void
	onJump: (direction: -1 | 1) => void
}) {
	return (
		<>
			<div class=":uno: ncr-progress-group inline-flex items-center gap-1 pl-2 pr-0.5 h-[26px] border border-solid border-[var(--background-modifier-border)] rounded-[var(--radius-s)] bg-[var(--background-secondary)]">
				<span class=":uno: text-size-[var(--font-ui-smaller)] font-medium text-[var(--text-muted)] tabular-nums">
					{t('conflictResolver.progress', {
						resolved: props.resolvedCount,
						total: props.detail.document.hunkCount,
					})}
				</span>
				<Show when={props.detail.document.hunkCount > 0}>
					<div class=":uno: inline-flex items-center">
						<button
							type="button"
							class="clickable-icon ncr-jump-btn"
							aria-label={t('conflictResolver.prevHunk')}
							title={t('conflictResolver.prevHunk')}
							onClick={() => props.onJump(-1)}
						>
							<ObsidianIcon name="chevron-up" />
						</button>
						<button
							type="button"
							class="clickable-icon ncr-jump-btn"
							aria-label={t('conflictResolver.nextHunk')}
							title={t('conflictResolver.nextHunk')}
							onClick={() => props.onJump(1)}
						>
							<ObsidianIcon name="chevron-down" />
						</button>
					</div>
				</Show>
			</div>

			<div class=":uno: flex flex-wrap items-center gap-1.5">
				<Show
					when={props.detail.source === 'copy'}
					fallback={
						<>
							<button
								type="button"
								class="ncr-cmd-btn"
								disabled={props.busy}
								onClick={() => props.onAcceptAll('left')}
							>
								{t('conflictResolver.acceptAllCurrent')}
							</button>
							<button
								type="button"
								class="ncr-cmd-btn"
								disabled={props.busy}
								onClick={() => props.onAcceptAll('right')}
							>
								{t('conflictResolver.acceptAllIncoming')}
							</button>
						</>
					}
				>
					<button
						type="button"
						class="ncr-cmd-btn"
						disabled={props.busy}
						onClick={() => props.onKeepCurrent()}
					>
						{t('conflictResolver.keepCurrent')}
					</button>
					<button
						type="button"
						class="ncr-cmd-btn"
						disabled={props.busy}
						onClick={() => props.onKeepCopy()}
					>
						{t('conflictResolver.keepCopy')}
					</button>
				</Show>
				<button
					type="button"
					class="mod-cta ncr-cmd-btn"
					disabled={!props.canSave}
					onClick={() => props.onSave()}
				>
					{t('conflictResolver.save')}
				</button>
			</div>
		</>
	)
}

export function TextDetailContent(props: {
	detail: Extract<ConflictDetailState, { kind: 'text' }>
	choices: Record<string, HunkChoice>
	commonEdits: Record<number, string>
	expandedRef: Record<string, boolean>
	expandedCommon: Record<number, boolean>
	expandedBase: Record<string, boolean>
	autoFocusHunkId: string | null
	busy: boolean
	onToggleCommon: (index: number) => void
	onChangeCommon: (
		index: number,
		originalText: string,
		nextText: string,
	) => void
	onRevertCommon: (index: number) => void
	onRegisterHunkEl: (hunkId: string, el: HTMLDivElement) => void
	onUnregisterHunkEl: (hunkId: string, el: HTMLDivElement) => void
	onSelectHunkChoice: (hunkId: string, choice: HunkChoice) => void
	onStartDirectEdit: (hunk: ConflictHunkSegment) => void
	onToggleReference: (hunkId: string) => void
	onReopenHunk: (hunkId: string) => void
	onToggleBase: (hunkId: string) => void
}) {
	return (
		<div class=":uno: flex flex-col gap-0.5">
			<For each={props.detail.document.segments}>
				{(segment, index) =>
					segment.kind === 'common' ? (
						<CommonSegmentView
							segment={segment}
							editedText={props.commonEdits[index()]}
							expanded={Boolean(props.expandedCommon[index()])}
							busy={props.busy}
							onToggle={() => props.onToggleCommon(index())}
							onChangeText={(nextText) =>
								props.onChangeCommon(
									index(),
									segment.lines.join('\n'),
									nextText,
								)
							}
							onRevert={() => props.onRevertCommon(index())}
						/>
					) : (
						<HunkSegmentView
							hunk={segment}
							source={props.detail.source}
							choice={props.choices[segment.id]}
							autoFocusEditor={props.autoFocusHunkId === segment.id}
							showReference={Boolean(props.expandedRef[segment.id])}
							baseExpanded={Boolean(props.expandedBase[segment.id])}
							currentMtime={props.detail.currentMeta.mtime}
							copyMtime={props.detail.copyMeta?.mtime}
							busy={props.busy}
							onRegisterEl={(el) => props.onRegisterHunkEl(segment.id, el)}
							onUnregisterEl={(el) => props.onUnregisterHunkEl(segment.id, el)}
							onSelectChoice={(choice) =>
								props.onSelectHunkChoice(segment.id, choice)
							}
							onStartDirectEdit={() => props.onStartDirectEdit(segment)}
							onToggleReference={() => props.onToggleReference(segment.id)}
							onReopen={() => props.onReopenHunk(segment.id)}
							onToggleBase={() => props.onToggleBase(segment.id)}
						/>
					)
				}
			</For>
		</div>
	)
}

function ImageFrame(props: {
	src: string
	alt: string
	onDimensions?: (dimensions: string) => void
}) {
	return (
		<div class="ncr-image-frame">
			<img
				src={props.src}
				alt={props.alt}
				onLoad={(e) => {
					const img = e.currentTarget
					if (img.naturalWidth > 0 && img.naturalHeight > 0) {
						props.onDimensions?.(`${img.naturalWidth} × ${img.naturalHeight}`)
					}
				}}
			/>
		</div>
	)
}

function MediaVersionCard(props: {
	side: 'left' | 'right'
	title: string
	meta: FileMetaInfo
	imageUrl?: string
	alt?: string
	dimensions: string
	onImageLoad?: (dimensions: string) => void
	selected: boolean
	disabled: boolean
	onSelect: () => void
}) {
	return (
		<div
			class={`:uno: ncr-media-card ncr-media-card--${props.side}${
				props.selected ? ' is-selected' : ''
			} flex flex-col border border-solid border-[var(--background-modifier-border)] rounded-[var(--radius-m)] bg-[var(--background-secondary)] overflow-hidden`}
		>
			<CardHeader>
				<div class=":uno: flex items-center gap-1.5 min-w-0">
					<span class={`ncr-card-dot ncr-card-dot--${props.side}`} />
					<span class=":uno: text-size-[var(--font-ui-smaller)] font-semibold text-[var(--text-normal)] truncate">
						{props.title}
					</span>
				</div>
			</CardHeader>
			<Show when={props.imageUrl}>
				{(imageUrl) => (
					<ImageFrame
						src={imageUrl()}
						alt={props.alt ?? props.title}
						onDimensions={props.onImageLoad}
					/>
				)}
			</Show>
			<MetaRows meta={props.meta} dimensions={props.dimensions} />
			<div class=":uno: px-2.5 py-2 border-t border-t-solid border-[var(--background-modifier-border)] bg-[var(--background-primary)]">
				<button
					type="button"
					class={`ncr-media-keep-btn ncr-media-keep-btn--${props.side}`}
					disabled={props.disabled}
					aria-pressed={props.selected}
					onClick={() => props.onSelect()}
				>
					{t('conflictResolver.useThis')}
				</button>
			</div>
		</div>
	)
}

export function BinaryComparisonView(props: {
	currentMeta: FileMetaInfo
	copyMeta: FileMetaInfo
	currentUrl?: string
	copyUrl?: string
	currentAlt: string
	copyAlt: string
	busy: boolean
	choice: BinaryChoice | null
	onSelect: (choice: BinaryChoice) => void
}) {
	const [leftDims, setLeftDims] = createSignal('')
	const [rightDims, setRightDims] = createSignal('')

	createEffect(
		on(
			() => [props.currentUrl, props.copyUrl],
			() => {
				setLeftDims('')
				setRightDims('')
			},
		),
	)

	return (
		<div class=":uno: max-w-[960px] mx-auto flex flex-col gap-3">
			<div class="ncr-image-grid">
				<MediaVersionCard
					side="left"
					title={t('conflictResolver.currentLabel')}
					meta={props.currentMeta}
					imageUrl={props.currentUrl}
					alt={props.currentAlt}
					dimensions={leftDims()}
					onImageLoad={setLeftDims}
					selected={props.choice === 'current'}
					disabled={props.busy}
					onSelect={() => props.onSelect('current')}
				/>
				<MediaVersionCard
					side="right"
					title={t('conflictResolver.copyLabel')}
					meta={props.copyMeta}
					imageUrl={props.copyUrl}
					alt={props.copyAlt}
					dimensions={rightDims()}
					onImageLoad={setRightDims}
					selected={props.choice === 'copy'}
					disabled={props.busy}
					onSelect={() => props.onSelect('copy')}
				/>
			</div>
		</div>
	)
}

export function IdenticalDetailView(props: {
	detail: Extract<ConflictDetailState, { kind: 'identical' }>
}) {
	return (
		<div class=":uno: max-w-[960px] mx-auto flex flex-col gap-3">
			<div class=":uno: flex items-center gap-2 px-3 py-2 border border-solid border-[var(--background-modifier-border)] rounded-[var(--radius-m)] bg-[var(--background-secondary)] text-[var(--text-normal)]">
				<ObsidianIcon name="check-circle-2" />
				<span>{t('conflictResolver.identicalNotice')}</span>
			</div>
			<div class="ncr-cards-grid">
				<MetaCard
					title={t('conflictResolver.currentLabel')}
					meta={props.detail.currentMeta}
				/>
				<MetaCard
					title={t('conflictResolver.copyLabel')}
					meta={props.detail.copyMeta}
				/>
			</div>
		</div>
	)
}

export function OrphanImageView(props: {
	detail: Extract<ConflictDetailState, { kind: 'orphan-image' }>
}) {
	const [dims, setDims] = createSignal('')

	createEffect(
		on(
			() => props.detail.copyUrl,
			() => setDims(''),
		),
	)

	return (
		<div class=":uno: max-w-[960px] mx-auto flex flex-col gap-3">
			<div class=":uno: ncr-media-card max-w-[560px] flex flex-col border border-solid border-[var(--background-modifier-border)] rounded-[var(--radius-m)] bg-[var(--background-secondary)] overflow-hidden">
				<ImageFrame
					src={props.detail.copyUrl}
					alt={props.detail.selectedCopyPath}
					onDimensions={setDims}
				/>
				<MetaRows meta={props.detail.copyMeta} dimensions={dims()} />
			</div>
		</div>
	)
}

export function OrphanTextView(props: {
	detail: Extract<ConflictDetailState, { kind: 'orphan-text' }>
}) {
	return (
		<div class=":uno: flex flex-col gap-0.5">
			<div class=":uno: ncr-orphan-meta border border-solid border-[var(--background-modifier-border)] rounded-[var(--radius-m)] bg-[var(--background-secondary)] overflow-hidden mb-2">
				<MetaRows meta={props.detail.copyMeta} />
			</div>
			<pre class=":uno: ncr-orphan-preview px-3 py-2.5 border border-solid border-[var(--background-modifier-border)] rounded-[var(--radius-m)] bg-[var(--background-secondary)]">
				{props.detail.text}
			</pre>
		</div>
	)
}

export function OrphanBinaryView(props: {
	detail: Extract<ConflictDetailState, { kind: 'orphan-binary' }>
}) {
	return (
		<div class=":uno: max-w-[960px] mx-auto flex flex-col gap-3">
			<MetaCard
				title={t('conflictResolver.copyLabel')}
				meta={props.detail.copyMeta}
				class=":uno: max-w-[560px]"
			/>
		</div>
	)
}
