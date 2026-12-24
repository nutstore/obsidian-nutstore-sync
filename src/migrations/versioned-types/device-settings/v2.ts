import * as z from 'zod/mini'
import { settingsSchema } from '../settings/v3'
import { moduleStateSchema, syncPolicySchema } from './v0'
const credentials = z.object({ account: z.string(), password: z.string() })
export const webDavCredentialsSchema = z.object({
	username: z.string().check(z.regex(/\S/)),
	userid: z.string().check(z.regex(/\S/)),
	access_token: z.string().check(z.regex(/\S/)),
})
export const deviceSettingsSchema = z.object({
	nutstoreEnterpriseBaseUrl: z.string(),
	remoteDir: z.string(),
	conflictStrategy: settingsSchema.shape.conflictStrategy,
	loginMode: settingsSchema.shape.loginMode,
	confirmBeforeSync: z.boolean(),
	confirmBeforeDeleteInAutoSync: z.boolean(),
	filterRules: settingsSchema.shape.filterRules,
	skipLargeFiles: settingsSchema.shape.skipLargeFiles,
	mobileAppDownloadFileChunkSize: z.string(),
	realtimeSync: z.boolean(),
	startupSyncDelaySeconds: z.number(),
	autoSyncIntervalSeconds: z.number(),
	language: z.optional(z.enum(['zh', 'en'])),
	configDirSyncMode: settingsSchema.shape.configDirSyncMode,
	syncPolicy: syncPolicySchema,
	modules: z.object({ sync: moduleStateSchema }),
	ssoCredentials: z.optional(webDavCredentialsSchema),
	manualWebDavCredentials: z.optional(credentials),
})
export type DeviceSettings = z.infer<typeof deviceSettingsSchema> & {
	ai: {
		chatboxLocation: 'sidebar' | 'editor'
		sessionAppOpenMode: 'automatic' | 'manual'
	}
}
export type WebDavCredentials = z.infer<typeof webDavCredentialsSchema>
export type ManualWebDavCredentials = z.infer<typeof credentials>
export type FeatureModule = 'sync' | 'ai'
export type SyncPolicy = DeviceSettings['syncPolicy']
