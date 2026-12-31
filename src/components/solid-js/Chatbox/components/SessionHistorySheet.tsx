import {
	For,
	Show,
	createEffect,
	createMemo,
	createSignal,
	onCleanup,
	untrack,
} from 'solid-js'
import { Portal } from 'solid-js/web'
import type { ChatboxProps } from '~/ai/chat/ui/types'
import { t } from '../../i18n'
import { createVirtualRows } from '../../virtual-rows'
import { SessionHistoryItem } from './SessionHistoryItem'

export function SessionHistorySheet(props: {
	open: boolean
	sessionIds: ChatboxProps['sessionHistory']
	metadata: ChatboxProps['sessionHistoryMetadata']
	onOpen: ChatboxProps['onOpenSessionHistory']
	onLoadItems: ChatboxProps['onLoadSessionHistoryItems']
	activeSessionId: string | undefined
	activeSessionIsRunning: boolean
	otherBusySessionIds: ChatboxProps['otherBusySessionIds']
	mountEl: HTMLElement
	contained: boolean
	onClose: () => void
	onNewSession: () => void
	onSwitchSession: (sessionId: string) => void
	onExportSession: (sessionId: string) => void
	onDelete: (sessionId: string) => void
}) {
	let scrollElement: HTMLDivElement | undefined
	const [rendered, setRendered] = createSignal(untrack(() => props.open))
	createEffect(() => {
		if (props.open) {
			setRendered(true)
			return
		}
		if (!rendered()) return
		const timer = window.setTimeout(() => setRendered(false), 300)
		onCleanup(() => window.clearTimeout(timer))
	})
	const { rows, totalSize, measure } = createVirtualRows({
		count: () => props.sessionIds.length,
		estimateSize: 80,
		scrollElement: () => scrollElement,
	})
	createEffect(() => {
		if (props.open) untrack(props.onOpen)
	})
	createEffect(() => {
		if (!props.open) return
		const ids = rows().flatMap((row) => {
			const id = props.sessionIds[row.index]
			return id && !props.metadata.has(id) ? [id] : []
		})
		if (!ids.length) return
		const loadItems = props.onLoadItems
		const timer = window.setTimeout(() => loadItems(ids), 75)
		onCleanup(() => window.clearTimeout(timer))
	})
	const runningSessionIds = createMemo(
		() =>
			new Set([
				...(props.activeSessionId && props.activeSessionIsRunning
					? [props.activeSessionId]
					: []),
				...props.otherBusySessionIds,
			]),
	)

	return (
		<Show when={rendered()}>
			<Portal mount={props.mountEl}>
				<div
					class={[
						':uno: inset-0 z-[200] bg-black/40 transition-opacity duration-300',
						props.contained ? ':uno: absolute' : ':uno: fixed',
						props.open
							? ':uno: opacity-100'
							: ':uno: pointer-events-none opacity-0',
					].join(' ')}
					onPointerDown={() => props.onClose()}
				/>
				<div
					class={[
						':uno: inset-x-0 bottom-0 z-[201] mx-auto max-w-xl rounded-t-4 border-t border-[var(--background-modifier-border)] bg-[var(--background-primary)] shadow-xl transition-transform duration-300 ease-out',
						props.contained ? ':uno: absolute' : ':uno: fixed',
						props.open ? ':uno: translate-y-0' : ':uno: translate-y-full',
					].join(' ')}
					style={!props.open ? { transform: 'translateY(100%)' } : undefined}
				>
					<div class=":uno: flex justify-center pb-1 pt-2">
						<div class=":uno: h-1 w-10 rounded-full bg-[var(--background-modifier-border)]" />
					</div>
					<div class=":uno: flex items-center justify-between border-b border-[var(--background-modifier-border)] px-4 py-3">
						<div class=":uno: text-sm font-semibold text-[var(--text-normal)]">
							{t('chatbox.ui.history.title')}
						</div>
						<button
							type="button"
							onClick={() => {
								props.onNewSession()
								props.onClose()
							}}
						>
							{t('chatbox.newChat')}
						</button>
					</div>
					<div
						class=":uno: max-h-[65vh] overflow-auto p-3 scrollbar-default"
						ref={scrollElement}
					>
						<div class=":uno: relative" style={{ height: `${totalSize()}px` }}>
							<For each={rows()}>
								{(row) => {
									const id = () => props.sessionIds[row.index]
									return (
										<div
											class=":uno: absolute left-0 top-0 w-full pb-2"
											data-index={row.index}
											ref={measure}
											style={{ transform: `translateY(${row.start}px)` }}
										>
											<SessionHistoryItem
												sessionId={id()}
												metadata={props.metadata.get(id())}
												isActive={id() === props.activeSessionId}
												isRunning={runningSessionIds().has(id())}
												onSelect={(sessionId) => {
													props.onSwitchSession(sessionId)
													props.onClose()
												}}
												onExport={(sessionId) => {
													props.onExportSession(sessionId)
													props.onClose()
												}}
												onDelete={(sessionId) => {
													props.onDelete(sessionId)
													props.onClose()
												}}
											/>
										</div>
									)
								}}
							</For>
						</div>
					</div>
				</div>
			</Portal>
		</Show>
	)
}
