import { For, Show } from 'solid-js'
import type { UserContextItem } from '~/migrations/versioned-types'
import { t } from '../../i18n'

function basename(path: string): string {
	return path.split('/').pop() ?? path
}

function getExtension(path: string): string {
	const parts = path.split('.')
	if (parts.length < 2) return ''
	return parts[parts.length - 1].toLowerCase()
}

const MARKDOWN_EXTENSIONS = new Set(['md', 'markdown'])
const TEXT_EXTENSIONS = new Set(['txt', 'text', 'log'])
const IMAGE_EXTENSIONS = new Set([
	'png',
	'jpg',
	'jpeg',
	'gif',
	'webp',
	'bmp',
	'svg',
	'avif',
	'tiff',
])
const CODE_EXTENSIONS = new Set([
	'js',
	'ts',
	'jsx',
	'tsx',
	'json',
	'css',
	'scss',
	'html',
	'xml',
	'yaml',
	'yml',
	'toml',
	'py',
	'go',
	'rs',
	'java',
	'c',
	'cpp',
	'h',
	'sh',
	'rb',
	'php',
	'vue',
	'svelte',
])
const DATA_EXTENSIONS = new Set(['csv', 'tsv', 'db', 'sqlite'])
const ARCHIVE_EXTENSIONS = new Set(['zip', 'tar', 'gz', 'rar', '7z'])
const AUDIO_EXTENSIONS = new Set(['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac'])
const VIDEO_EXTENSIONS = new Set(['mp4', 'mkv', 'mov', 'avi', 'webm'])

function vaultFileIconClass(path: string): string {
	const ext = getExtension(path)
	if (MARKDOWN_EXTENSIONS.has(ext)) return ':uno: i-lucide-file-text'
	if (TEXT_EXTENSIONS.has(ext)) return ':uno: i-lucide-file-text'
	if (IMAGE_EXTENSIONS.has(ext)) return ':uno: i-lucide-file-image'
	if (CODE_EXTENSIONS.has(ext)) return ':uno: i-lucide-file-code'
	if (DATA_EXTENSIONS.has(ext)) return ':uno: i-lucide-file-spreadsheet'
	if (ARCHIVE_EXTENSIONS.has(ext)) return ':uno: i-lucide-file-archive'
	if (AUDIO_EXTENSIONS.has(ext)) return ':uno: i-lucide-file-audio'
	if (VIDEO_EXTENSIONS.has(ext)) return ':uno: i-lucide-file-video'
	if (ext === 'pdf') return ':uno: i-lucide-file-text'
	if (ext === 'canvas') return ':uno: i-lucide-layout-dashboard'
	return ':uno: i-lucide-file'
}

function contextIconClass(item: UserContextItem): string {
	if (item.type === 'vault-path') {
		return item.kind === 'folder'
			? ':uno: i-lucide-folder'
			: vaultFileIconClass(item.path)
	}
	if (item.type === 'selection') return ':uno: i-lucide-text-select'
	if (item.type === 'image') return ':uno: i-lucide-image'
	if (item.type === 'pending-context') return ':uno: i-lucide-loader-circle'
	if (item.type === 'file') return vaultFileIconClass(item.filename)
	return ':uno: i-lucide-file'
}

function ContextIcon(props: { item: UserContextItem }) {
	return (
		<span
			class={[
				':uno: shrink-0',
				contextIconClass(props.item),
				props.item.type === 'pending-context' ? ':uno: animate-spin' : '',
			].join(' ')}
		/>
	)
}

function RemoveButton(props: { onClick: () => void }) {
	return (
		<button
			class=":uno: ml-1 flex items-center justify-center size-3.5 rounded-full opacity-60 hover:opacity-100 !border-none !bg-transparent !shadow-none cursor-pointer p-0"
			type="button"
			title={t('chatbox.ui.actions.removeContextItem')}
			onClick={(e) => {
				e.stopPropagation()
				props.onClick()
			}}
		>
			<span class=":uno: i-lucide-x size-2.5 shrink-0" />
		</button>
	)
}

export function ContextArea(props: {
	items: UserContextItem[]
	onRemove?: (index: number) => void
}) {
	return (
		<Show when={props.items.length > 0}>
			<div class=":uno: ns-context-pill-list flex flex-wrap gap-1.5">
				<For each={props.items}>
					{(item, index) => (
						<div
							class=":uno: ns-context-pill inline-flex items-center gap-1.25 max-w-48 px-2 py-0.5 border border-solid border-[var(--background-modifier-border)] rounded-full bg-[var(--background-secondary)] text-[var(--text-muted)] text-size-[var(--font-ui-smaller)] leading-[1.4]"
							title={
								item.type === 'selection'
									? item.selectedText
									: item.type === 'file'
										? `${item.filename} ${Math.max(1, Math.round(item.size / 1024))}KB`
										: item.type === 'image'
											? item.name ||
												`${item.mimeType} ${Math.round(item.size / 1024)}KB`
											: item.type === 'pending-context'
												? item.placeholder ||
													t('chatbox.ui.states.loadingContextItem')
												: item.path
							}
						>
							<ContextIcon item={item} />
							<span class=":uno: truncate">
								{item.type === 'vault-path' && basename(item.path)}
								{item.type === 'file' && item.filename}
								{item.type === 'image' &&
									(item.name ||
										`${item.mimeType.split('/')[1] || 'image'} ${Math.max(1, Math.round(item.size / 1024))}KB`)}
								{item.type === 'pending-context' &&
									(item.placeholder ||
										t('chatbox.ui.states.loadingContextItem'))}
								{item.type === 'selection' &&
									`${basename(item.filePath)} L${item.range.from.line + 1}:${item.range.from.ch + 1}-L${item.range.to.line + 1}:${item.range.to.ch + 1}`}
							</span>
							<Show when={props.onRemove}>
								<RemoveButton onClick={() => props.onRemove!(index())} />
							</Show>
						</div>
					)}
				</For>
			</div>
		</Show>
	)
}
