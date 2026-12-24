import { describe, expect, it } from 'vitest'
import {
	createFullAccessPermissionGuard,
	createPermissionGuard,
	createReadonlyPermissionGuard,
	getPermissionRequestOperationSignature,
	withPermissionPurpose,
} from './permission-guard'

describe('permission request signatures and purpose', () => {
	it('derives signatures from the operation, never from purpose text', () => {
		expect(
			getPermissionRequestOperationSignature({
				type: 'fs',
				fs: { kind: 'write', path: 'notes/中性🌱.md' },
				purpose: '更新中性备注 🌱',
			}),
		).toBe('write')
		expect(
			getPermissionRequestOperationSignature({
				type: 'fs',
				fs: { kind: 'move', src: 'a.md', dest: 'b.md' },
			}),
		).toBe('move')
		expect(
			getPermissionRequestOperationSignature({
				type: 'settings',
				settings: { action: 'update', summary: 'realtimeSync', changes: {} },
			}),
		).toBe('settings:update')
	})

	it('binds a purpose to every request and preserves undefined guards', async () => {
		expect(withPermissionPurpose(undefined, 'purpose')).toBeUndefined()
		const seen: string[] = []
		const bound = withPermissionPurpose(async (request) => {
			seen.push(request.purpose ?? '')
		}, '更新中性备注 🌱')
		await bound?.({ type: 'fs', fs: { kind: 'write', path: 'a.md' } })
		expect(seen).toEqual(['更新中性备注 🌱'])
	})
})

describe('permission guard policies', () => {
	it('auto-approves before opening any modal when the operation is stored', async () => {
		const guard = createPermissionGuard(
			{} as never,
			{
				has: async () => true,
				add: () => {},
			},
			{ scope: 'app' },
		)
		await expect(
			guard({ type: 'fs', fs: { kind: 'write', path: '日记/今天🌱.md' } }),
		).resolves.toBeUndefined()
	})

	it('rejects writes without calling a modal in read-only mode', async () => {
		await expect(
			createReadonlyPermissionGuard()({
				type: 'fs',
				fs: { kind: 'write', path: 'notes/a.md' },
			}),
		).rejects.toThrow(/read-only/i)
	})

	it('allows operations in full-access mode', async () => {
		const guard = createFullAccessPermissionGuard()
		await expect(
			guard({
				type: 'fs',
				fs: { kind: 'move', src: 'notes/a.md', dest: 'notes/b.md' },
			}),
		).resolves.toBeUndefined()
	})
})

describe('revoked tool approval', () => {
	it('aborts before inspecting the auto-approval store when already cancelled', async () => {
		const controller = new AbortController()
		controller.abort()
		const guard = createPermissionGuard({} as never, undefined, {
			signal: controller.signal,
		})
		await expect(
			guard({ type: 'fs', fs: { kind: 'write', path: '笔记/取消🌱.md' } }),
		).rejects.toMatchObject({ name: 'AbortError' })
	})
})
