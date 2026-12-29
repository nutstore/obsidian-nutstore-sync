import { ChatWorkspacePanel } from '~/components/ChatWorkspacePanel'
import type ChatService from '~/services/chat.service'
import {
	Component,
	ItemView,
	MarkdownView,
	MarkdownRenderer,
	normalizePath,
	type TAbstractFile,
	TFile,
	TFolder,
	WorkspaceLeaf,
} from 'obsidian'
import type { EditorView } from '@codemirror/view'
import { CHATBOX_AI_ICON_ID } from '~/assets/icons/obsidian-nutstore-ai-icon'
import { appIdFromPath } from '~/ai/apps/paths'
import { resolveResourceDataUrl } from '~/ai/tools/resource-data-url'
import {
	createImageContextItem,
	createPendingContextItem,
	createSelectedTextContextItem,
	createVaultPathContextItem,
	getUserContextItemHash,
} from '~/ai/chat/context/user-context'
import type {
	SelectedTextContextItem,
	UserContextItem,
} from '~/migrations/versioned-types'
import type { ChatboxController, ChatboxProps } from '~/ai/chat/ui/types'
import i18n from '~/i18n'
import logger from '~/utils/logger'
import type NutstorePlugin from '..'
import {
	hideChatboxSelectionHighlight,
	showChatboxSelectionHighlight,
} from './chatbox-selection-highlight'
import { enhanceHtmlCodeBlocks } from './chatbox-code-preview'
import {
	resolveMarkdownLinkAction,
	resolveMarkdownSourcePath,
} from './markdown-link-handler'
import { mountChatbox } from '../components/solid-js'

export const CHATBOX_VIEW_TYPE = 'nutstore-sync-chatbox'

function normalizeDroppedVaultPath(path: string): string | null {
	let value = path.trim()
	if (!value) return null
	if (value.startsWith('obsidian://open?')) {
		try {
			const url = new URL(value)
			value = url.searchParams.get('file') ?? value
		} catch {
			// Keep the raw value as a fallback candidate.
		}
	}
	try {
		value = decodeURIComponent(value)
	} catch {
		// Keep the raw value when it is not URI-encoded.
	}
	value = value.replace(/^\[\[/, '').replace(/\]\]$/, '')
	value = value.split('|')[0]?.trim() ?? ''
	value = value.replace(/^\/+/, '').replace(/\/+$/, '').trim()
	return value ? normalizePath(value) : null
}

export default class ChatboxView extends ItemView {
	private rootEl!: HTMLDivElement
	private workspacePanel?: ChatWorkspacePanel
	private controller?: ChatboxController
	private unsub?: () => void
	private unsubWindowMigrated?: () => void
	private lastActiveMarkdownLeaf: WorkspaceLeaf | null = null
	private activeFilePathSnapshot?: string
	private activeSelectionSnapshot?: SelectedTextContextItem
	private highlightedEditorView?: EditorView
	private preservingSelectionForChatFocus = false
	/** Vault paths for `@` completions; invalidated when the file set changes. */
	private mentionPaths?: string[]
	private readonly renderMarkdown: NonNullable<ChatboxProps['renderMarkdown']> =
		async (
			el: HTMLElement,
			markdown: string,
			options?: { streaming?: boolean },
		) => {
			const app = this.app
			const plugin = this.plugin
			const component = new Component()
			// `addChild` loads the component with this view and makes the view unload
			// it if a render is still in flight when the view closes. `removeChild`
			// below is required because unloading does not detach it from the parent;
			// streamed Markdown rerenders would otherwise accumulate one dead child
			// component per frame for the lifetime of the view.
			this.addChild(component)

			const fallbackText = markdown
			const renderedEl = el.ownerDocument.win.createDiv()
			const sourcePath = this.getMarkdownSourcePath(true)

			try {
				await MarkdownRenderer.render(
					app,
					markdown,
					renderedEl,
					sourcePath,
					component,
				)
			} catch (error) {
				logger.error('Error rendering chat markdown:', error)
				this.removeChild(component)
				el.replaceChildren()
				el.textContent = fallbackText
				return
			}

			el.replaceChildren(...Array.from(renderedEl.childNodes))
			if (!el.childNodes.length) {
				el.textContent = fallbackText
			}

			if (!options?.streaming) {
				enhanceHtmlCodeBlocks(el)
			}

			const onLinkClick = (event: MouseEvent) => {
				const target = event.target
				if (!(target instanceof Element)) {
					return
				}
				const anchor = target.closest('a')
				if (!(anchor instanceof HTMLAnchorElement)) {
					return
				}

				const action = resolveMarkdownLinkAction({
					href: anchor.getAttribute('href'),
					datasetHref: anchor.getAttribute('data-href'),
					classNames: Array.from(anchor.classList),
				})
				if (action.type === 'none') {
					return
				}

				event.preventDefault()
				event.stopPropagation()

				if (action.type === 'internal') {
					void app.workspace.openLinkText(action.linktext, sourcePath, false)
					return
				}

				if (action.type === 'protocol' && action.providerId) {
					void plugin.protocolService.openProviderEditor(
						action.providerId,
						this.chat.getChatModalMountTarget(),
					)
					return
				}

				window.open(action.href, '_blank', 'noopener,noreferrer')
			}

			el.addEventListener('click', onLinkClick)

			return () => {
				el.removeEventListener('click', onLinkClick)
				this.removeChild(component)
				el.replaceChildren()
			}
		}

	private readonly chat: ChatService

	constructor(
		leaf: WorkspaceLeaf,
		private plugin: NutstorePlugin,
	) {
		super(leaf)
		this.chat = plugin.ai.chat
		this.registerEvent(
			this.app.workspace.on('active-leaf-change', (leaf) => {
				this.handleActiveLeafChange(leaf)
				this.controller?.update(this.getChatboxProps())
			}),
		)
		this.registerEvent(
			this.app.workspace.on('file-open', () => {
				this.captureActiveContextSnapshot()
				this.controller?.update(this.getChatboxProps())
			}),
		)
		const invalidateMentionPaths = () => {
			this.mentionPaths = undefined
		}
		this.registerEvent(this.app.vault.on('create', invalidateMentionPaths))
		this.registerEvent(this.app.vault.on('delete', invalidateMentionPaths))
		this.registerEvent(this.app.vault.on('rename', invalidateMentionPaths))
		this.registerDomEvent(document, 'selectionchange', () => {
			if (this.preservingSelectionForChatFocus) {
				return
			}
			if (!this.app.workspace.getActiveViewOfType(MarkdownView)) {
				return
			}
			const previousKey = this.getActiveContextKey()
			this.captureActiveContextSnapshot()
			if (this.getActiveContextKey() !== previousKey) {
				this.controller?.update(this.getChatboxProps())
			}
		})
	}

	getViewType() {
		return CHATBOX_VIEW_TYPE
	}

	getDisplayText() {
		return i18n.t('chatbox.title')
	}

	getIcon() {
		return CHATBOX_AI_ICON_ID
	}

	private resolveDroppedAbstractFile(path: string): TAbstractFile | null {
		const normalized = normalizeDroppedVaultPath(path)
		if (!normalized) return null
		const candidates = [normalized]
		if (!/\.[^/]+$/.test(normalized)) {
			candidates.push(`${normalized}.md`)
		}
		for (const candidate of candidates) {
			const abstract = this.plugin.app.vault.getAbstractFileByPath(candidate)
			if (abstract) return abstract
		}

		const basename = normalized.split('/').pop()
		if (!basename) return null
		const matches = this.plugin.app.vault.getAllLoadedFiles().filter((file) => {
			const filePath = normalizePath(file.path)
			const filePathWithoutMd = filePath.replace(/\.md$/i, '')
			return (
				file.name === basename ||
				filePathWithoutMd === normalized ||
				filePathWithoutMd.endsWith(`/${basename}`)
			)
		})
		return matches.length === 1 ? matches[0] : null
	}

	private isVaultImageFile(file: TFile): boolean {
		return file.path.match(/\.(png|jpe?g|gif|webp|bmp)$/i) !== null
	}

	private async createDroppedImageContextItem(file: TFile) {
		const extension = file.extension.toLowerCase()
		const data = await this.app.vault.readBinary(file)
		return createImageContextItem(new Blob([data]), {
			mimeType: `image/${extension === 'jpg' ? 'jpeg' : extension}`,
			name: file.name,
			size: file.stat.size,
		})
	}

	private clearActiveContextSnapshot() {
		this.activeFilePathSnapshot = undefined
		this.activeSelectionSnapshot = undefined
	}

	private clearSelectionHighlight() {
		if (!this.highlightedEditorView) {
			return
		}
		try {
			hideChatboxSelectionHighlight(this.highlightedEditorView)
		} catch {
			// Ignore cleanup failures from destroyed views.
		}
		this.highlightedEditorView = undefined
	}

	private getLastActiveMarkdownView(): MarkdownView | null {
		const leaf = this.lastActiveMarkdownLeaf
		if (
			!(leaf?.view instanceof MarkdownView) ||
			!leaf.view.containerEl.isConnected
		) {
			this.lastActiveMarkdownLeaf = null
			return null
		}
		return leaf.view
	}

	private resolveMarkdownView(allowFallback = false): MarkdownView | null {
		const activeMarkdownView =
			this.app.workspace.getActiveViewOfType(MarkdownView)
		if (activeMarkdownView) {
			return activeMarkdownView
		}
		if (allowFallback) {
			return this.getLastActiveMarkdownView()
		}
		return null
	}

	private getEditorView(markdownView?: MarkdownView | null): EditorView | null {
		return markdownView?.editor?.cm ?? null
	}

	private getMarkdownSourcePath(allowFallback = false) {
		const markdownView = this.resolveMarkdownView(allowFallback)
		return resolveMarkdownSourcePath(
			markdownView?.file?.path ?? this.activeFilePathSnapshot,
		)
	}

	private persistSelectionHighlight(allowFallback = false) {
		const markdownView = this.resolveMarkdownView(allowFallback)
		const view = this.getEditorView(markdownView)
		if (!view) {
			this.clearSelectionHighlight()
			return
		}
		const selection = view.state.selection.main
		if (selection.from === selection.to) {
			this.clearSelectionHighlight()
			return
		}
		if (this.highlightedEditorView && this.highlightedEditorView !== view) {
			this.clearSelectionHighlight()
		}
		showChatboxSelectionHighlight(view, selection.from, selection.to)
		this.highlightedEditorView = view
	}

	private handleActiveLeafChange(leaf: WorkspaceLeaf | null) {
		if (
			this.highlightedEditorView &&
			leaf?.getViewState().type !== CHATBOX_VIEW_TYPE
		) {
			this.clearSelectionHighlight()
		}
		if (leaf?.view instanceof MarkdownView) {
			this.lastActiveMarkdownLeaf = leaf
			this.preservingSelectionForChatFocus = false
			this.captureActiveContextSnapshot()
			return
		}
		if (leaf?.getViewState().type === CHATBOX_VIEW_TYPE) {
			this.persistSelectionHighlight(true)
			return
		}
		const root = leaf?.getRoot()
		if (
			leaf &&
			(root === this.app.workspace.leftSplit ||
				root === this.app.workspace.rightSplit)
		) {
			return
		}
		this.preservingSelectionForChatFocus = false
		this.clearActiveContextSnapshot()
	}

	private captureActiveContextSnapshot(allowFallback = false) {
		const markdownView = this.resolveMarkdownView(allowFallback)
		if (!markdownView) {
			const activeFile = this.app.workspace.getActiveFile()
			if (activeFile) {
				this.activeFilePathSnapshot = activeFile.path
				this.activeSelectionSnapshot = undefined
			} else {
				this.clearActiveContextSnapshot()
			}
			this.clearSelectionHighlight()
			return
		}
		this.activeFilePathSnapshot = markdownView.file?.path
		const editor = markdownView.editor
		const selection = editor?.listSelections?.()[0]
		const selectedText = editor?.getSelection() ?? ''
		if (!markdownView.file?.path) {
			this.clearActiveContextSnapshot()
			this.clearSelectionHighlight()
			return
		}
		if (!selection || !selectedText.trim()) {
			this.activeSelectionSnapshot = undefined
			this.clearSelectionHighlight()
			return
		}
		this.activeSelectionSnapshot = createSelectedTextContextItem({
			type: 'selection',
			filePath: markdownView.file.path,
			range: {
				from: { line: selection.anchor.line, ch: selection.anchor.ch },
				to: { line: selection.head.line, ch: selection.head.ch },
			},
			selectedText,
		})
	}

	private getActiveContextKey(): string {
		if (this.activeSelectionSnapshot) {
			return `selection:${getUserContextItemHash(this.activeSelectionSnapshot)}`
		}
		if (this.activeFilePathSnapshot) {
			return `file:${this.activeFilePathSnapshot}`
		}
		return ''
	}

	private getActiveContextItems(): UserContextItem[] {
		if (this.activeSelectionSnapshot) {
			return [this.activeSelectionSnapshot]
		}
		if (this.activeFilePathSnapshot) {
			return [createVaultPathContextItem(this.activeFilePathSnapshot, 'file')]
		}
		return []
	}

	private async openFileChange(vaultPath: string, line?: number) {
		const appId = appIdFromPath(vaultPath)
		if (appId) {
			await this.plugin.ai.openApp(appId)
			return
		}
		const target = this.app.vault.getAbstractFileByPath(
			normalizePath(vaultPath),
		)
		if (!(target instanceof TFile)) return
		const leaf =
			this.app.workspace
				.getLeavesOfType('markdown')
				.find(
					(candidate) =>
						candidate.view instanceof MarkdownView &&
						candidate.view.file?.path === target.path,
				) ??
			this.getLastActiveMarkdownView()?.leaf ??
			this.app.workspace.getLeaf('tab')
		await leaf.openFile(target, { active: true })
		if (line === undefined || !(leaf.view instanceof MarkdownView)) return
		const editor = leaf.view.editor
		const position = {
			line: Math.max(0, Math.min(line - 1, editor.lastLine())),
			ch: 0,
		}
		editor.setCursor(position)
		editor.scrollIntoView({ from: position, to: position }, true)
		editor.focus()
	}

	/** Rebuilt only when files are added, removed or renamed, not per keystroke. */
	private getMentionPaths(): string[] {
		if (!this.mentionPaths) {
			this.mentionPaths = this.app.vault
				.getMarkdownFiles()
				.map((file) => file.path)
		}
		return this.mentionPaths
	}

	private getChatboxProps(): ChatboxProps {
		const viewProps = this.chat.getViewProps()
		const activeContextItems = this.getActiveContextItems().filter((item) => {
			const hash = getUserContextItemHash(item)
			return !viewProps.draft.userContext.some(
				(contextItem) => getUserContextItemHash(contextItem) === hash,
			)
		})
		return {
			...viewProps,
			activeContextItems,
			renderMarkdown: this.renderMarkdown,
			onWorkspaceHostChange: (host) => {
				this.workspacePanel?.destroy()
				this.workspacePanel = host
					? new ChatWorkspacePanel(host, this.plugin)
					: undefined
			},
			onModalHostChange: (rootEl) => this.chat.setChatModalHost(rootEl),
			onOpenFileChange: (vaultPath, line) =>
				this.openFileChange(vaultPath, line),
			onResolveResourceDataUrl: (path, mediaType) =>
				resolveResourceDataUrl(this.app, path, mediaType),
			onSendMessage: (text: string, contextItems?: UserContextItem[]) =>
				this.chat.sendMessage(text, contextItems ?? []),
			onCaptureActiveContext: () => {
				const previousKey = this.getActiveContextKey()
				this.captureActiveContextSnapshot(true)
				this.preservingSelectionForChatFocus = !!this.activeSelectionSnapshot
				this.persistSelectionHighlight(true)
				if (this.getActiveContextKey() !== previousKey) {
					this.controller?.update(this.getChatboxProps())
				}
			},
			onListMentionPaths: () => this.getMentionPaths(),
			onAddUserContext: (item) => {
				this.chat.addUserContext(item)
			},
			onDropContextItem: async (path: string) => {
				const abstract = this.resolveDroppedAbstractFile(path)
				if (!abstract) return
				if (abstract instanceof TFolder) {
					this.chat.addUserContext(
						createVaultPathContextItem(abstract.path, 'folder'),
					)
					return
				}
				if (abstract instanceof TFile) {
					if (this.isVaultImageFile(abstract)) {
						const pending = createPendingContextItem('image', abstract.name)
						this.chat.addUserContext(pending)
						try {
							const item = await this.createDroppedImageContextItem(abstract)
							this.chat.resolvePendingContextItem(pending.id, item)
						} catch (error) {
							this.chat.resolvePendingContextItem(pending.id, null)
							throw error
						}
						return
					}
					this.chat.addUserContext(
						createVaultPathContextItem(abstract.path, 'file'),
					)
					return
				}
			},
			onRemoveUserContext: (index: number) => {
				this.chat.removeUserContext(index)
			},
			onResolvePendingContextItem: (id: string, replacement) => {
				this.chat.resolvePendingContextItem(id, replacement)
			},
		}
	}

	private remountChatbox() {
		this.unsub?.()
		this.unsub = undefined
		this.controller?.destroy()
		this.controller = mountChatbox(this.rootEl, this.getChatboxProps())
		this.unsub = this.chat.subscribe(() => {
			this.controller?.update(this.getChatboxProps())
		})
	}

	async onOpen() {
		if (!this.plugin.ai.lifecycle.active) {
			this.leaf.detach()
			return
		}
		await this.plugin.ai.models.ensureInitialized()
		if (!this.plugin.ai.lifecycle.active) {
			this.leaf.detach()
			return
		}
		this.contentEl.empty()
		this.rootEl = this.contentEl.createDiv({
			cls: ':uno: nutstore-chatbox-view h-full',
		})
		this.captureActiveContextSnapshot(true)
		this.chat.setChatModalHost(this.rootEl)
		this.unsubWindowMigrated?.()
		this.unsubWindowMigrated = this.rootEl.onWindowMigrated(() => {
			this.chat.setChatModalHost(this.rootEl)
			this.remountChatbox()
		})
		this.remountChatbox()
		void this.chat.ensureSession().catch((error) => {
			logger.error('Failed to restore ChatBox session', error)
		})
	}

	async onClose() {
		this.clearSelectionHighlight()
		this.workspacePanel?.destroy()
		this.workspacePanel = undefined
		this.unsubWindowMigrated?.()
		this.unsubWindowMigrated = undefined
		this.unsub?.()
		this.unsub = undefined
		this.controller?.destroy()
		this.controller = undefined
		this.chat?.setChatModalHost(undefined)
		this.contentEl.empty()
	}
}
