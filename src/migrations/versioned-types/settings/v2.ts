import * as z from 'zod/mini'
import { aiProviderConfigsSchema } from '../providers/v1'

const glob = z.object({
	expr: z.string(),
	options: z.object({ caseSensitive: z.boolean() }),
})
const filterRule = z.extend(glob, {
	type: z.enum(['include', 'exclude']),
	disabled: z.optional(z.boolean()),
})
const model = z.object({ providerId: z.string(), modelId: z.string() })
const subagent = z.object({ enabled: z.boolean(), model: z.optional(model) })
const memory = z.object({ enabled: z.boolean(), path: z.string() })
const pendingAuthorization = z.object({
	clientId: z.string(),
	deviceCode: z.string(),
	userCode: z.string(),
	verificationUri: z.string(),
	verificationUrl: z.string(),
	intervalMs: z.number(),
	expiresAt: z.number(),
})
const gateway = z.object({
	accessToken: z.optional(z.string()),
	refreshToken: z.optional(z.string()),
	accessTokenExpiresAt: z.optional(z.number()),
	refreshTokenExpiresAt: z.optional(z.number()),
	pendingAuthorization: z.optional(pendingAuthorization),
})
const ai = z.object({
	providers: aiProviderConfigsSchema,
	defaultModel: z.optional(model),
	yolo: z.optional(z.boolean()),
	subagents: z.object({ explorer: subagent }),
	memory,
	disabledSkills: z.array(z.string()),
	nutstoreLlmGateway: z.optional(gateway),
})
const filters = z.object({ rules: z.array(filterRule) })
const conflictStrategy = z.enum([
	'ns-conflict',
	'local-priority',
	'server-priority',
])
export const settingsSchema = z.object({
	nutstoreEnterpriseBaseUrl: z.string(),
	remoteDir: z.string(),
	conflictStrategy,
	loginMode: z.enum(['manual', 'sso']),
	confirmBeforeSync: z.boolean(),
	confirmBeforeDeleteInAutoSync: z.boolean(),
	filterRules: filters,
	skipLargeFiles: z.object({ maxSize: z.string() }),
	mobileAppDownloadFileChunkSize: z.string(),
	realtimeSync: z.boolean(),
	startupSyncDelaySeconds: z.number(),
	autoSyncIntervalSeconds: z.number(),
	language: z.optional(z.enum(['zh', 'en'])),
	ai,
	configDirSyncMode: z.enum(['none', 'bookmarks', 'all']),
})

// Partial documents are valid on disk. Keep defaults out of the migration.
const partialAi = z.extend(z.partial(ai), {
	// Preserve malformed provider JSON until an explicit edit. The catalog
	// validates provider inputs separately before exposing them to the runtime.
	providers: z.optional(z.json()),
	defaultModel: z.catch(z.optional(model), undefined),
	yolo: z.catch(z.optional(z.boolean()), undefined),
	disabledSkills: z.catch(z.optional(z.array(z.string())), undefined),
	nutstoreLlmGateway: z.catch(z.optional(gateway), undefined),
	subagents: z.optional(
		z.object({ explorer: z.optional(z.partial(subagent)) }),
	),
	memory: z.optional(z.partial(memory)),
})
export const syncedSettingsSchema = z.extend(z.partial(settingsSchema), {
	ai: z.optional(partialAi),
	filterRules: z.catch(z.optional(filters), undefined),
	remoteDir: z.catch(z.optional(z.string()), undefined),
	conflictStrategy: z.catch(z.optional(conflictStrategy), undefined),
	configDirSyncMode: z.catch(
		z.optional(settingsSchema.shape.configDirSyncMode),
		undefined,
	),
	skipLargeFiles: z.catch(
		z.optional(settingsSchema.shape.skipLargeFiles),
		undefined,
	),
})
export type Settings = z.infer<typeof syncedSettingsSchema> & {
	account?: never
	credential?: never
	oauthResponseText?: never
	ssoCredentials?: never
	manualWebDavCredentials?: never
}
export type ResolvedSettings = z.infer<typeof settingsSchema>
export type ConflictStrategyValue = z.infer<typeof conflictStrategy>
export type FilterRules = z.infer<typeof filters>
export type GlobMatchOptions = z.infer<typeof glob>
export type GlobMatchUserOptions = GlobMatchOptions['options']
export type GlobFilterRule = z.infer<typeof filterRule>
export type FilterRuleType = GlobFilterRule['type']
export type SubagentSettings = z.infer<typeof subagent>
export type MemorySettings = z.infer<typeof memory>
export type NutstoreLlmGatewayAuthSettings = z.infer<typeof gateway>
export type NutstoreLlmGatewayPendingAuthorization = z.infer<
	typeof pendingAuthorization
>
