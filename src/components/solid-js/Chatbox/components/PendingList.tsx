import { For, Show } from 'solid-js'
import type { ChatboxProps } from '~/ai/chat/ui/types'
import { t } from '../../i18n'
import { ContextArea } from './ContextArea'

export function PendingList(props: { pending: ChatboxProps['pending'] }) {
	return (
		<Show when={props.pending.length > 0}>
			<div class=":uno: min-w-0 px-3 py-2 rounded-[var(--radius-l)] bg-[var(--background-primary-alt)]">
				<div
					class=":uno: flex items-center gap-1.5 text-[var(--text-muted)] text-[11px] font-medium"
					role="status"
				>
					<span class=":uno: i-lucide-list-start size-3.5" aria-hidden="true" />
					<span>{t('chatbox.ui.labels.queuedSubmissions')}</span>
					<span class=":uno: min-w-4 px-1 rounded-full bg-[var(--background-modifier-hover)] text-center tabular-nums">
						{props.pending.length}
					</span>
				</div>
				<ol class=":uno: max-h-48 mt-2 m-0 p-0 pl-1.5 overflow-y-auto overscroll-contain list-none">
					<For each={props.pending}>
						{(submission) => (
							<li class="chatbox-pending-item">
								<Show when={submission.userContext.length > 0}>
									<ContextArea items={submission.userContext} />
								</Show>
								<Show when={submission.text.trim().length > 0}>
									<div class=":uno: text-[var(--text-normal)] text-size-[var(--font-ui-small)] leading-[1.5] whitespace-pre-wrap break-words select-text">
										{submission.text}
									</div>
								</Show>
							</li>
						)}
					</For>
				</ol>
			</div>
		</Show>
	)
}
