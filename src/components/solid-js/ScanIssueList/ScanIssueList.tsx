import { For, Show } from 'solid-js'
import { t } from '../i18n'
import { createVirtualRows } from '../virtual-rows'

/** One unreadable path, already phrased for display. */
export interface ScanIssueRow {
	key: string
	path: string
	step: string
	cause: string
	canIgnore: boolean
	ignored: boolean
	pending: boolean
}

export interface ScanIssueListProps {
	items: ScanIssueRow[]
	onIgnore?: (row: ScanIssueRow) => void
}

const ROW_ESTIMATE = 72

/**
 * Cards for unreadable paths, windowed so thousands of them stay cheap. Styling
 * lives in the scoped `.scan-issues-*` rules in global.css.
 */
export default function ScanIssueList(props: ScanIssueListProps) {
	let scrollEl: HTMLDivElement | undefined
	const { rows, totalSize, measure } = createVirtualRows({
		count: () => props.items.length,
		estimateSize: ROW_ESTIMATE,
		scrollElement: () => scrollEl,
	})

	return (
		<div
			class=":uno: scan-issues-list flex-[0_1_auto] min-h-0 overflow-y-auto overscroll-contain"
			role="list"
			ref={scrollEl}
			style={{ '--scan-issues-content-height': `${totalSize()}px` }}
		>
			<div class=":uno: relative w-full" style={{ height: `${totalSize()}px` }}>
				<For each={rows()}>
					{(row) => {
						const item = () => props.items[row.index]
						return (
							<div
								class=":uno: absolute top-0 left-0 w-full pb-2"
								role="listitem"
								aria-posinset={row.index + 1}
								aria-setsize={props.items.length}
								data-index={row.index}
								ref={measure}
								style={{ transform: `translateY(${row.start}px)` }}
							>
								<div class=":uno: scan-issues-item flex items-center justify-between gap-3 px-3 py-2 border border-solid border-[var(--background-modifier-border)] border-l-[3px] border-l-[var(--text-warning)] rounded-[var(--radius-s)] bg-[var(--background-secondary)]">
									<div class=":uno: scan-issues-body flex-auto min-w-0">
										<div class=":uno: text-[var(--text-normal)] font-medium break-words select-text">
											{item()?.path}
										</div>
										<div class=":uno: flex flex-wrap gap-x-2 gap-y-1 mt-1 text-[var(--text-muted)] text-size-[var(--font-ui-smaller)] break-words select-text">
											<span class=":uno: px-2 rounded-[var(--radius-s)] bg-[var(--background-modifier-hover)] text-[var(--text-normal)]">
												{item()?.step}
											</span>
											<span class="scan-issues-cause">{item()?.cause}</span>
										</div>
									</div>
									<Show when={item()?.canIgnore}>
										<button
											type="button"
											class="ns-sync-ignore-btn scan-issues-ignore-btn"
											data-ignored={item()?.ignored ? 'true' : undefined}
											disabled={item()?.ignored || item()?.pending}
											onClick={() => {
												const current = item()
												if (current) props.onIgnore?.(current)
											}}
										>
											{t(
												item()?.ignored
													? 'failedTasks.ignored'
													: 'failedTasks.ignore',
											)}
										</button>
									</Show>
								</div>
							</div>
						)
					}}
				</For>
			</div>
		</div>
	)
}
