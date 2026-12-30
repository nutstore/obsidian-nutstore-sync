import * as z from 'zod/mini'

// Device-local, rebuildable from the session files. No conversation content.
export const sessionTimesSchema = z.array(
	z.object({
		id: z.string(),
		mtime: z.number(),
		size: z.number(),
		updatedAt: z.nullable(z.number()),
	}),
)
export type SessionTimes = z.infer<typeof sessionTimesSchema>
