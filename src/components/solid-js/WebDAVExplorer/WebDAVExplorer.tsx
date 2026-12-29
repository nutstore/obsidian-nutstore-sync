import { Notice } from 'obsidian'
import path from 'path-browserify'
import { createSignal, Show } from 'solid-js'
import { t } from '../i18n'
import { createFileList } from './components/FileList'
import NewFolder from './components/NewFolder'
import { fs } from './fs'

export interface WebDAVExplorerProps {
	fs: fs
	onConfirm: (path: string) => void
	onClose: () => void
}

function App(props: WebDAVExplorerProps) {
	const [stack, setStack] = createSignal<string[]>(['/'])
	const [showNewFolder, setShowNewFolder] = createSignal(false)
	const cwd = () => stack().at(-1)

	function enter(path: string) {
		setStack((stack) => [...stack, path])
	}

	function pop() {
		setStack((stack) =>
			stack.length > 1 ? stack.slice(0, stack.length - 1) : stack,
		)
	}

	const SingleCol = () => {
		const list = createFileList()
		return (
			<div class=":uno: flex-1 flex flex-col overflow-y-auto scrollbar-hide">
				<Show when={showNewFolder()}>
					<NewFolder
						class=":uno: mt-1"
						onCancel={() => setShowNewFolder(false)}
						onConfirm={(name) => {
							const target = path.join(cwd() ?? '/', name)
							void Promise.resolve(props.fs.mkdirs(target))
								.then(() => {
									setShowNewFolder(false)
									list.refresh()
								})
								.catch((e) => {
									if (e instanceof Error) {
										new Notice(e.message)
									}
								})
						}}
					/>
				</Show>
				<list.FileList
					fs={props.fs}
					path={cwd() ?? ''}
					onClick={(f) => enter(f.path)}
				/>
			</div>
		)
	}

	return (
		<div class=":uno: flex flex-col gap-4 h-50vh">
			<SingleCol />
			<div class=":uno: flex gap-2 text-xs">
				<span>{t('webdavExplorer.labels.currentPath')}:</span>
				<span class=":uno: break-all">{cwd() ?? '/'}</span>
			</div>
			<div class=":uno: flex items-center gap-2">
				<button onClick={pop}>{t('webdavExplorer.actions.goBack')}</button>
				<a class=":uno: no-underline" onClick={() => setShowNewFolder(true)}>
					{t('webdavExplorer.actions.newFolder')}
				</a>
				<div class=":uno: flex-1" />
				<button onClick={() => props.onClose()}>
					{t('webdavExplorer.actions.cancel')}
				</button>
				<button
					class="mod-cta"
					disabled={cwd() === '/'}
					onClick={() => props.onConfirm(cwd() ?? '/')}
				>
					{t('webdavExplorer.actions.confirm')}
				</button>
			</div>
		</div>
	)
}

export default App
