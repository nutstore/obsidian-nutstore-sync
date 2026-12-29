import i18n from '~/i18n'
import type {
	ReleaseChoice,
	ReleaseSummary,
} from '~/sync/decision/release-conflicts'

export function renderReleaseChoices(
	root: HTMLElement,
	releases: readonly ReleaseSummary[],
	choices: Map<string, ReleaseChoice>,
) {
	const header = root.createDiv({
		cls: ':uno: flex flex-wrap items-center justify-between gap-2 mb-2',
	})
	header.createEl('strong', { text: i18n.t('release.title') })
	const reset = header.createEl('button', { text: i18n.t('release.skipAll') })
	const clear: Array<() => void> = []
	reset.onclick = () => clear.forEach((fn) => fn())
	for (const release of releases) {
		const row = root.createDiv({
			cls: ':uno: ns-release-row flex flex-col gap-2 py-3 border-t border-[var(--background-modifier-border)] border-solid border-x-0 border-b-0',
		})
		row.createDiv({
			cls: ':uno: font-semibold break-words',
			text: i18n.t(`release.${release.kind}`, { name: release.name }),
		})
		const grid = row.createDiv({ cls: ':uno: grid grid-cols-2 gap-2' })
		const buttons = new Map<ReleaseChoice, HTMLButtonElement>()
		for (const side of ['local', 'remote'] as const) {
			const col = grid.createDiv({
				cls: ':uno: flex min-w-0 flex-col gap-1 text-center',
			})
			const { version, available } = release[side]
			col.createDiv({
				cls: ':uno: break-words text-[var(--text-muted)]',
				text: i18n.t(`release.${side}`, {
					version: !available
						? i18n.t('release.incomplete')
						: (version ?? i18n.t('release.unknown')),
				}),
			})
			const button = col.createEl('button', {
				text: i18n.t(
					side === 'local' ? 'release.keepLocal' : 'release.keepRemote',
				),
			})
			button.disabled = !available
			buttons.set(side, button)
		}
		for (const choice of ['skip', 'exclude'] as const) {
			buttons.set(
				choice,
				grid.createEl('button', { text: i18n.t(`release.${choice}`) }),
			)
		}
		const hint = row.createDiv({
			cls: ':uno: text-sm text-[var(--text-muted)] break-words',
		})
		const select = (choice: ReleaseChoice) => {
			choices.set(release.dir, choice)
			for (const [key, button] of buttons) {
				button.setAttribute('aria-pressed', String(choice === key))
				button.classList.toggle('mod-cta', choice === key)
			}
			hint.hidden = choice === 'skip'
			hint.setText(
				choice === 'skip'
					? ''
					: choice === 'exclude'
						? i18n.t('release.excludeHint', { dir: release.dir })
						: i18n.t(
								choice === 'local'
									? 'release.overwriteRemote'
									: 'release.overwriteLocal',
							),
			)
		}
		for (const [key, button] of buttons) {
			button.onclick = () => select(key)
		}
		clear.push(() => select('skip'))
		select('skip')
	}
	root.createDiv({
		cls: ':uno: text-sm text-[var(--text-muted)] mb-3',
		text: i18n.t('release.tip'),
	})
}
