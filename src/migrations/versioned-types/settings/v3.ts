import * as z from 'zod/mini'
import {
	chatboxLocationSchema,
	moduleStateSchema,
	sessionAppOpenModeSchema,
} from '../device-settings/v0'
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
export const monthlyClaimMonthSchema = z
	.string()
	.check(z.length(7), z.regex(/^[0-9]{4}-(0[1-9]|1[0-2])$/))
const gateway = z.object({
	accessToken: z.optional(z.string()),
	refreshToken: z.optional(z.string()),
	accessTokenExpiresAt: z.optional(z.number()),
	refreshTokenExpiresAt: z.optional(z.number()),
	pendingAuthorization: z.optional(pendingAuthorization),
	lastClaimedMonth: z.catch(z.optional(monthlyClaimMonthSchema), undefined),
})
export const aiSettingsSchema = z.object({
	providers: aiProviderConfigsSchema,
	defaultModel: z.optional(model),
	yolo: z.optional(z.boolean()),
	subagents: z.object({ explorer: subagent }),
	memory,
	disabledSkills: z.array(z.string()),
	nutstoreLlmGateway: z.optional(gateway),
	chatboxLocation: chatboxLocationSchema,
	sessionAppOpenMode: sessionAppOpenModeSchema,
	moduleState: z.optional(moduleStateSchema),
})
const partialAi = z.extend(z.partial(aiSettingsSchema), {
	providers: z.optional(z.json()),
	defaultModel: z.catch(z.optional(model), undefined),
	yolo: z.catch(z.optional(z.boolean()), undefined),
	disabledSkills: z.catch(z.optional(z.array(z.string())), undefined),
	nutstoreLlmGateway: z.catch(z.optional(gateway), undefined),
	subagents: z.optional(
		z.object({ explorer: z.optional(z.partial(subagent)) }),
	),
	memory: z.optional(z.partial(memory)),
	chatboxLocation: z.catch(
		z.optional(aiSettingsSchema.shape.chatboxLocation),
		undefined,
	),
	sessionAppOpenMode: z.catch(
		z.optional(aiSettingsSchema.shape.sessionAppOpenMode),
		undefined,
	),
	moduleState: z.catch(
		z.optional(aiSettingsSchema.shape.moduleState),
		undefined,
	),
})
const filters = z.object({ rules: z.array(filterRule) })
const conflictStrategy = z.enum([
	'ns-conflict',
	'local-priority',
	'server-priority',
])

/** Complete runtime settings. Sync fields are persisted by device-settings/v2. */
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
	ai: aiSettingsSchema,
	configDirSyncMode: z.enum(['none', 'bookmarks', 'all']),
})

/** Only the AI projection is allowed in plugin data.json. */
export const syncedSettingsSchema = z.object({ ai: z.optional(partialAi) })
export type Settings = z.infer<typeof syncedSettingsSchema> &
	Record<string, unknown>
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
