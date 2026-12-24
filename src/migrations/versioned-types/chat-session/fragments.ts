import * as z from 'zod/mini'

// IndexedDB sessions stored fragments without a schemaVersion. The importer
// interprets the SDK-specific message body.
const record = z.object({
	id: z.string(),
	createdAt: z.number(),
	message: z.looseObject({
		role: z.enum(['system', 'user', 'assistant', 'tool']),
	}),
	isError: z.optional(z.boolean()),
})
const fragment = z.object({
	id: z.string(),
	createdAt: z.number(),
	updatedAt: z.number(),
	summary: z.optional(z.string()),
	messages: z.array(record),
	readVaultPaths: z.optional(z.array(z.string())),
})
export const fragmentSessionSchema = z.object({
	id: z.string(),
	createdAt: z.number(),
	updatedAt: z.number(),
	model: z.optional(z.object({ providerId: z.string(), modelId: z.string() })),
	systemPrompt: z.optional(z.string()),
	disabledMcpServers: z.optional(z.array(z.string())),
	fragments: z.array(fragment),
	activeFragmentId: z.string(),
})
export type ChatMessageRecord = z.infer<typeof record>
export type ChatFragment = z.infer<typeof fragment>
export type StoredFragmentSession = z.infer<typeof fragmentSessionSchema>
export interface V1PersistedBlobRecord {
	__nutstore_chat_blob_v1: true
	type: string
	data: ArrayBuffer
}
