import type { FilePart, UserModelMessage } from 'ai'

export interface ViewImageAttachmentRegistry {
	register(toolCallId: string, file: FilePart): void
	takeUninjected(toolCalls: ReadonlyArray<{ toolCallId: string }>): FilePart[]
}

export class InMemoryViewImageAttachmentRegistry implements ViewImageAttachmentRegistry {
	// null marks an injected call without retaining its image bytes.
	private readonly attachments = new Map<string, FilePart | null>()

	register(toolCallId: string, file: FilePart) {
		if (this.attachments.get(toolCallId) !== null)
			this.attachments.set(toolCallId, file)
	}

	takeUninjected(toolCalls: ReadonlyArray<{ toolCallId: string }>) {
		const files: FilePart[] = []
		for (const { toolCallId } of toolCalls) {
			const file = this.attachments.get(toolCallId)
			if (!file) continue
			this.attachments.set(toolCallId, null)
			files.push(file)
		}
		return files
	}
}

export function createViewImageAttachmentMessage(
	attachments: FilePart[],
): UserModelMessage | undefined {
	if (!attachments.length) return undefined
	return {
		role: 'user',
		content: attachments.flatMap((file) => [
			{
				type: 'text' as const,
				text: 'The image from the preceding view_image result is attached for visual inspection.',
			},
			file,
		]),
	}
}
