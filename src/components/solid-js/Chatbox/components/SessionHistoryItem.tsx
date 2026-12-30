import { Menu } from 'obsidian'
import { Show } from 'solid-js'
import type { ChatSessionIndexItem } from '~/ai/chat/types'
import { t } from '../../i18n'
import { formatTime } from '../utils'

export function SessionHistoryItem(props: {
	sessionId: string
	metadata?: ChatSessionIndexItem
	isActive: boolean
	isRunning?: boolean
	onSelect: (sessionId: string) => void
	onExport: (sessionId: string) => void
	onDelete: (sessionId: string) => void
}) {
	const activate = () => props.onSelect(props.sessionId)
	const hasTime = () => props.metadata?.updatedAt != null

	const showSessionMenu = (event: MouseEvent) => {
		event.preventDefault()
		event.stopPropagation()
		const sessionId = props.sessionId
		const onExport = props.onExport
		const onDelete = props.onDelete
		const menu = new Menu()
		// The history sheet stacks above Obsidian's menu layer; lift only this menu
		// so native menus elsewhere keep their own layering.
		menu.dom?.addClass('nutstore-sync-session-menu')
		menu.addItem((item) =>
			item
				.setTitle(t('chatbox.ui.actions.exportAsMarkdown'))
				.setIcon('download')
				.onClick(() => onExport(sessionId)),
		)
		menu.addItem((item) => {
			item
				.setTitle(t('chatbox.ui.actions.deleteSession'))
				.setIcon('trash')
				.setWarning(true)
				.onClick(() => onDelete(sessionId))
		})
		menu.showAtMouseEvent(event)
	}

	return (
		<div
			role="button"
			tabIndex={0}
			class={[
				':uno: group relative w-full rounded-3 border px-3 py-3 text-left transition-colors overflow-hidden',
				props.isActive
					? ':uno: border-[var(--interactive-accent)] bg-[var(--background-secondary)]'
					: ':uno: border-[var(--background-modifier-border)] bg-[var(--background-primary-alt)] hover:bg-[var(--background-modifier-hover)] hover:cursor-pointer',
			].join(' ')}
			onClick={activate}
			onContextMenu={showSessionMenu}
			onKeyDown={(event) => {
				if (event.key === 'Enter' || event.key === ' ') {
					event.preventDefault()
					activate()
				}
			}}
		>
			<Show when={props.isActive}>
				<div class=":uno: absolute inset-y-3 left-0 w-1 rounded-r-full bg-[var(--interactive-accent)]" />
			</Show>
			<div class=":uno: flex items-start justify-between gap-3">
				<div class=":uno: min-w-0 flex-1">
					<div class=":uno: truncate pr-1 text-sm font-medium text-[var(--text-normal)]">
						{props.metadata?.title ?? props.sessionId}
					</div>
					<Show when={hasTime() || props.metadata?.appId || props.isRunning}>
						<div class=":uno: mt-2 flex items-center gap-1 text-xs text-[var(--text-muted)]">
							{formatTime(props.metadata?.updatedAt)}
							<Show when={props.metadata?.appId}>
								<span title={t('apps.workspace')}>{hasTime() && '· '}App</span>
							</Show>
							<Show when={props.isRunning}>
								<span class=":uno: font-medium text-[var(--color-yellow)]">
									{(hasTime() || props.metadata?.appId) && '· '}
									{t('chatbox.ui.history.sessionRunning')}
								</span>
							</Show>
						</div>
					</Show>
				</div>
				<div class=":uno: shrink-0">
					<div
						class=":uno: i-lucide-ellipsis-vertical flex justify-center items-center hover:text-[--interactive-accent] hover:cursor-pointer transition-colors"
						aria-label={t('chatbox.ui.history.sessionActions')}
						onClick={showSessionMenu}
					/>
				</div>
			</div>
		</div>
	)
}
