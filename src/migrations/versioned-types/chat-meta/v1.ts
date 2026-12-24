import * as z from 'zod/mini'
export const CHAT_META_VERSION = 1
const metaItem = z.object({
	title: z.string(),
	createdAt: z.number(),
	updatedAt: z.number(),
	appId: z.optional(z.string()),
})
export const chatMetaSchema = z.object({
	activeSessionId: z.optional(z.string()),
	orderedSessionIds: z.array(z.string()),
	sessions: z.record(z.string(), metaItem),
})
export type ChatMetaSessionInfo = z.infer<typeof metaItem>
export type ChatMetaFile = z.infer<typeof chatMetaSchema>
