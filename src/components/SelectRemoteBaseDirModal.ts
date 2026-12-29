import { App, Modal, Notice } from 'obsidian'
import i18n from '~/i18n'
import { describeSyncRunError } from '~/utils/describe-sync-error'
import NutstorePlugin from '..'

import { getDirectoryContents } from '~/api/webdav'
import { throwIfAborted } from '~/utils/abort'
import { fileStatToStatModel } from '~/utils/file-stat-to-stat-model'
import { mkdirsWebDAV } from '~/utils/mkdirs-webdav'
import { stdRemotePath } from '~/utils/std-remote-path'
import {
	mountWebDAVExplorer,
	type WebDAVExplorerController,
} from '../components/solid-js'

export default class SelectRemoteBaseDirModal extends Modal {
	private controller?: WebDAVExplorerController
	private abortController?: AbortController
	private closed = false
	private saving = false

	constructor(
		app: App,
		private plugin: NutstorePlugin,
		private onConfirm: (path: string) => void | Promise<void>,
	) {
		super(app)
	}

	async onOpen() {
		this.setTitle(i18n.t('sync.chooseFolder'))
		this.closed = false
		const abortController = new AbortController()
		this.abortController = abortController
		const scope = this.plugin.sync.lifecycle.scope
		scope.ownModal(this)
		const check = () => {
			scope.check()
			throwIfAborted(abortController.signal)
		}
		const { contentEl } = this

		const explorer = createDiv()
		contentEl.appendChild(explorer)

		const connection = this.plugin.getConnectionSnapshot()
		const webdav = await this.plugin.sync.webdav.createWebDAVClient(
			check,
			connection,
		)
		if (this.closed || abortController.signal.aborted) return

		this.controller?.destroy()
		this.controller = mountWebDAVExplorer(explorer, {
			fs: {
				ls: async (target: string) => {
					check()
					const token = await this.plugin.getToken(connection)
					check()
					const items = await getDirectoryContents(
						connection,
						token,
						target,
						check,
						undefined,
						undefined,
						abortController.signal,
					)
					check()
					return items.map(fileStatToStatModel)
				},
				mkdirs: async (path: string) => {
					check()
					await mkdirsWebDAV(webdav, path)
				},
			},
			onClose: () => {
				if (this.closed) return
				explorer.remove()
				this.close()
			},
			onConfirm: (path) => {
				if (this.closed || this.saving || String(stdRemotePath(path)) === '/')
					return
				this.saving = true
				check()
				void Promise.resolve(this.onConfirm(stdRemotePath(path)))
					.then(() => {
						if (this.closed) return
						explorer.remove()
						this.close()
					})
					.catch((error: unknown) => {
						this.saving = false
						if (!this.closed)
							new Notice(
								describeSyncRunError(
									error instanceof Error ? error : new Error(String(error)),
								),
							)
					})
			},
		})
	}

	onClose() {
		this.closed = true
		this.abortController?.abort()
		this.abortController = undefined
		this.controller?.destroy()
		this.controller = undefined
		const { contentEl } = this
		contentEl.empty()
	}
}
