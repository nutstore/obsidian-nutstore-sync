import * as z from 'zod/mini'

export const syncPolicySchema = z.enum([
	'two-way',
	'send-only',
	'send-only-override-changes',
	'receive-only',
	'receive-only-revert-local-changes',
])
export const moduleStateSchema = z.enum(['enabled', 'disabled'])
export const chatboxLocationSchema = z.enum(['sidebar', 'editor'])
export const sessionAppOpenModeSchema = z.enum(['automatic', 'manual'])

/** The user settings read from the unversioned data.local.json in 1.6.2. */
export const deviceSettingsFileSchema = z.strictObject({
	syncPolicy: z.optional(syncPolicySchema),
	modules: z.optional(
		z.partial(
			z.strictObject({
				sync: moduleStateSchema,
				ai: moduleStateSchema,
			}),
		),
	),
	ai: z.optional(
		z.partial(
			z.strictObject({
				chatboxLocation: chatboxLocationSchema,
				sessionAppOpenMode: sessionAppOpenModeSchema,
				presetModels: z.unknown(),
				presetModelsUpdatedAt: z.string(),
			}),
		),
	),
})
export type DeviceSettingsFile = z.infer<typeof deviceSettingsFileSchema>
