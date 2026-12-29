import * as z from 'zod/mini'
export const AI_FILE_OPERATIONS = [
	'copy',
	'delete',
	'edit',
	'mkdir',
	'move',
	'read',
	'write',
] as const
export type AIFileOperation = (typeof AI_FILE_OPERATIONS)[number]
export const PERMISSION_OPERATION_SIGNATURES = [
	...AI_FILE_OPERATIONS,
	'settings:update',
] as const
export type PermissionOperationSignature =
	(typeof PERMISSION_OPERATION_SIGNATURES)[number]

export const appManifestSchema = z.object({
	schemaVersion: z.literal(1),
	title: z.string().check(z.minLength(1)),
	iconSvg: z.string().check(z.minLength(1)),
	/** V1 keeps a stable JSON data contract across code upgrades. */
	dataVersion: z.literal(1),
})
export type AppManifest = z.infer<typeof appManifestSchema>
export const appDataFileSchema = z.object({
	schemaVersion: z.literal(1),
	kv: z.record(z.string(), z.unknown()),
})

export const appStateSchema = z.object({
	schemaVersion: z.literal(1),
	pinned: z.boolean(),
	createdAt: z.number(),
	updatedAt: z.number(),
})
export type AppState = z.infer<typeof appStateSchema>
export const appPermissionsSchema = z.object({
	schemaVersion: z.literal(1),
	autoApprovedOperations: z.array(z.enum(PERMISSION_OPERATION_SIGNATURES)),
	updatedAt: z.number(),
})
export type AppPermissions = z.infer<typeof appPermissionsSchema>
