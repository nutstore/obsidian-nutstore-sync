import type { FilePart, ModelMessage } from 'ai'
import i18n from '~/i18n'
import type { ChatSession } from '~/ai/chat/types'
import { getMessageText } from '~/ai/chat/messages/ui-message'

const DEFAULT_IMAGE_MEDIA_TYPE = 'image/png'

function normalizeImageMediaType(mediaType: unknown) {
	return typeof mediaType === 'string' && mediaType.trim()
		? mediaType.trim()
		: DEFAULT_IMAGE_MEDIA_TYPE
}

function isImageMediaType(mediaType: unknown) {
	if (typeof mediaType !== 'string') return false
	const normalized = mediaType.toLowerCase()
	return normalized === 'image' || normalized.startsWith('image/')
}

export function toImageFilePart(
	data: FilePart['data'],
	options?: Pick<FilePart, 'mediaType' | 'filename' | 'providerOptions'>,
): FilePart {
	return {
		type: 'file',
		data,
		mediaType: normalizeImageMediaType(options?.mediaType),
		...(options?.filename ? { filename: options.filename } : {}),
		...(options?.providerOptions
			? { providerOptions: options.providerOptions }
			: {}),
	}
}

export function isImageFilePart(part: unknown): part is FilePart {
	const p = part as Partial<FilePart> | undefined
	return p?.type === 'file' && isImageMediaType(p.mediaType)
}

export function imageFilePartSrc(part: unknown): string | undefined {
	if (!isImageFilePart(part)) return undefined
	if (typeof part.data === 'string') return part.data.trim() || undefined
	if (part.data instanceof URL) return part.data.toString()
	return undefined
}

export function messageToText(message: Pick<ModelMessage, 'content'>) {
	if (typeof message.content === 'string') {
		return message.content
	}
	return (message.content as Array<{ type: string; text?: string }>)
		.filter((part) => part.type === 'text')
		.map((part) => part.text ?? '')
		.join('\n')
}
export function deriveTitle(session: ChatSession) {
	for (const message of session.subagents.master.timeline) {
		if (message.role !== 'user') continue
		const content = getMessageText(message).trim()
		if (content) return content
	}
	return i18n.t('chatbox.newChat')
}
