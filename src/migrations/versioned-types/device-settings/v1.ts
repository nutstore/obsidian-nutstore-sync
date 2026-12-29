import * as z from 'zod/mini'
import {
	chatboxLocationSchema,
	moduleStateSchema,
	sessionAppOpenModeSchema,
	syncPolicySchema,
} from './v0'

export const webDavCredentialsSchema = z.object({
	username: z.string().check(z.regex(/\S/)),
	userid: z.string().check(z.regex(/\S/)),
	access_token: z.string().check(z.regex(/\S/)),
})
const manualCredentials = z.object({
	account: z.string(),
	password: z.string(),
})
export const deviceSettingsSchema = z.object({
	syncPolicy: syncPolicySchema,
	modules: z.object({ sync: moduleStateSchema, ai: moduleStateSchema }),
	ssoCredentials: z.optional(webDavCredentialsSchema),
	manualWebDavCredentials: z.optional(manualCredentials),
	ai: z.object({
		chatboxLocation: chatboxLocationSchema,
		sessionAppOpenMode: sessionAppOpenModeSchema,
	}),
})
export type DeviceSettings = z.infer<typeof deviceSettingsSchema>
export type WebDavCredentials = z.infer<typeof webDavCredentialsSchema>
export type ManualWebDavCredentials = z.infer<typeof manualCredentials>
export type FeatureModule = keyof DeviceSettings['modules']
export type SyncPolicy = DeviceSettings['syncPolicy']
