import { describe, expect, it } from 'vitest'
import { parsePropfindXml } from '~/api/webdav'
import { hasKnownFileSize } from '~/model/stat.model'
import { SyncLocalState } from '~/sync/local-state'
import { SyncRecord } from '~/sync/record'
import { buildConflictCopyPath } from '~/sync/core/conflict-copy'
import ConflictResolveTask, {
	ConflictStrategy,
} from '~/sync/tasks/conflict-resolve.task'
import {
	computeEffectiveFilterRulesFromParts,
	getConfigDirSystemTraversalRules,
} from '~/utils/config-dir-rules'
import { fileStatToStatModel } from '~/utils/file-stat-to-stat-model'
import { compileFilterRules, isPathIncluded } from '~/utils/glob-match'
import { sha256Hex } from '~/utils/sha256'
import { statWebDAVItem } from '~/utils/stat-webdav-item'
import { createMemoryClock, MemoryVault } from '@test/harness/memory-vault'
import { MemoryWebDAV } from '@test/harness/memory-webdav'

const REMOTE_BASE_DIR = '/Vault'
const logger = { info() {}, debug() {}, warn() {}, error() {} }
const records = (vault: MemoryVault) =>
	new SyncRecord(
		new SyncLocalState(
			vault.app,
			'账号🌱',
			'https://example.test/dav',
			REMOTE_BASE_DIR,
		),
	)

describe('PR1 safety guards: config exclusions, strict UTF-8, and unknown PROPFIND size', () => {
	it('excludes workspace-mobile.json and workspace.json case-insensitively in custom CJK/Emoji configDir', () => {
		const configDir = '.配置-🌿'
		const effective = computeEffectiveFilterRulesFromParts(configDir, 'all', {
			rules: [],
		})
		const compiled = compileFilterRules(effective.rules)

		expect(isPathIncluded(`${configDir}/workspace.json`, compiled)).toBe(false)
		expect(isPathIncluded(`${configDir}/WORKSPACE.JSON`, compiled)).toBe(false)
		expect(isPathIncluded(`${configDir}/workspace-mobile.json`, compiled)).toBe(
			false,
		)
		expect(isPathIncluded(`${configDir}/Workspace-Mobile.json`, compiled)).toBe(
			false,
		)
		expect(isPathIncluded(`${configDir}/app.json`, compiled)).toBe(true)

		const traversalRules = getConfigDirSystemTraversalRules(configDir)
		expect(
			traversalRules.find(
				(rule) => rule.expr === `${configDir}/workspace-mobile.json`,
			)?.options?.caseSensitive,
		).toBe(false)
	})

	it('preserves invalid UTF-8 bytes in a conflict copy instead of collapsing them to U+FFFD', async () => {
		const clock = createMemoryClock()
		const vault = new MemoryVault({ clock })
		const remote = new MemoryWebDAV({ clock })
		remote.seedDir(REMOTE_BASE_DIR)

		const filePath = '笔记/编码样本-🧪.txt'
		const prefix = new TextEncoder().encode('编码样本 🧪')
		const localBytes = new Uint8Array([...prefix, 0x80])
		const remoteBytes = new Uint8Array([...prefix, 0x81])
		const copyPath = buildConflictCopyPath(
			filePath,
			await sha256Hex(localBytes),
		)

		vault.seedFile(filePath, localBytes)
		remote.seedFile(`${REMOTE_BASE_DIR}/${filePath}`, remoteBytes)

		const task = new ConflictResolveTask({
			vault: vault.vault,
			webdav: remote.client,
			syncRecord: records(vault),
			logger,
			remoteBaseDir: REMOTE_BASE_DIR,
			localPath: filePath,
			remotePath: filePath,
			strategy: ConflictStrategy.NSConflict,
		})

		const result = await task.exec()
		expect(result.success).toBe(true)
		expect(new Uint8Array(await vault.adapter.readBinary(filePath))).toEqual(
			remoteBytes,
		)
		expect(remote.readBytesDirect(`${REMOTE_BASE_DIR}/${filePath}`)).toEqual(
			remoteBytes,
		)
		expect(new Uint8Array(await vault.adapter.readBinary(copyPath))).toEqual(
			localBytes,
		)
		expect(remote.readBytesDirect(`${REMOTE_BASE_DIR}/${copyPath}`)).toEqual(
			localBytes,
		)
	})

	it('degrades corrupt non-UTF-8 base blob cleanly without injecting U+FFFD into valid UTF-8 merge', async () => {
		const clock = createMemoryClock()
		const vault = new MemoryVault({ clock })
		const remote = new MemoryWebDAV({ clock })
		remote.seedDir(REMOTE_BASE_DIR)

		const filePath = '配置/样本-🌿.json'
		const localText = JSON.stringify({ title: '本地 🌿' }, null, 2)
		const remoteText = JSON.stringify(
			{ title: '远端 📘', extra: true },
			null,
			2,
		)
		const syncRecord = records(vault)
		const corruptBase = await syncRecord.storage.storeBase(
			new Uint8Array([0xff, 0xfe, 0x80]).buffer,
		)

		vault.seedFile(filePath, localText)
		remote.seedFile(`${REMOTE_BASE_DIR}/${filePath}`, remoteText)

		const task = new ConflictResolveTask({
			vault: vault.vault,
			webdav: remote.client,
			syncRecord,
			logger,
			remoteBaseDir: REMOTE_BASE_DIR,
			localPath: filePath,
			remotePath: filePath,
			strategy: ConflictStrategy.NSConflict,
			record: {
				local: {
					path: filePath,
					basename: '样本-🌿.json',
					isDir: false,
					isDeleted: false,
					size: 3,
					mtime: clock.now() - 5000,
				},
				remote: {
					path: filePath,
					basename: '样本-🌿.json',
					isDir: false,
					isDeleted: false,
					size: 3,
					mtime: clock.now() - 5000,
					etag: 'old-etag',
				},
				base: { key: corruptBase },
			},
		})

		const result = await task.exec()
		expect(result.success).toBe(true)
		const merged = JSON.parse(await vault.adapter.read(filePath))
		expect(merged).toEqual({ title: '远端 📘', extra: true })
	})

	it('distinguishes missing PROPFIND getcontentlength from true 0-byte files and avoids false 0-byte short-circuit', async () => {
		const xml = `<?xml version="1.0" encoding="utf-8"?>
<d:multistatus xmlns:d="DAV:">
  <d:response>
    <d:href>/dav/Vault/%E6%97%A0%E9%95%BF%E5%BA%A6-%F0%9F%8C%B1.md</d:href>
    <d:propstat>
      <d:prop>
        <d:resourcetype/>
        <d:getlastmodified>Mon, 07 Dec 2026 06:00:00 GMT</d:getlastmodified>
        <d:getetag>etag-missing-len</d:getetag>
      </d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
  <d:response>
    <d:href>/dav/Vault/empty.md</d:href>
    <d:propstat>
      <d:prop>
        <d:resourcetype/>
        <d:getcontentlength>0</d:getcontentlength>
        <d:getlastmodified>Mon, 07 Dec 2026 06:00:00 GMT</d:getlastmodified>
        <d:getetag>etag-zero</d:getetag>
      </d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
</d:multistatus>`

		const parsed = parsePropfindXml(xml, '/dav').map(fileStatToStatModel)
		const unknownLen = parsed.find((s) => s.path.includes('无长度-🌱.md'))
		const trueZero = parsed.find((s) => s.path.endsWith('empty.md'))

		expect(unknownLen && !unknownLen.isDir).toBe(true)
		expect(trueZero && !trueZero.isDir).toBe(true)
		if (!unknownLen || unknownLen.isDir || !trueZero || trueZero.isDir) {
			throw new Error('expected file stats')
		}

		expect(unknownLen.sizeUnknown).toBe(true)
		expect(hasKnownFileSize(unknownLen)).toBe(false)
		expect(trueZero.sizeUnknown).toBeUndefined()
		expect(hasKnownFileSize(trueZero)).toBe(true)
		expect(trueZero.size).toBe(0)

		// ConflictResolveTask must NOT short-circuit when local is 0 bytes and remote size is unknown
		const clock = createMemoryClock()
		const vault = new MemoryVault({ clock })
		const remote = new MemoryWebDAV({ clock })
		remote.seedDir(REMOTE_BASE_DIR)
		const filePath = '无长度-🌱.md'
		const remoteText = '远端非空内容 📘\n'
		vault.seedFile(filePath, '')
		remote.seedFile(`${REMOTE_BASE_DIR}/${filePath}`, remoteText)
		const realRemote = await statWebDAVItem(
			remote.client,
			`${REMOTE_BASE_DIR}/${filePath}`,
		)
		expect(realRemote.isDir).toBe(false)
		if (realRemote.isDir) throw new Error('expected file')

		const task = new ConflictResolveTask({
			vault: vault.vault,
			webdav: remote.client,
			syncRecord: records(vault),
			logger,
			remoteBaseDir: REMOTE_BASE_DIR,
			localPath: filePath,
			remotePath: filePath,
			strategy: ConflictStrategy.ServerPriority,
			remoteStat: {
				...realRemote,
				path: filePath,
				size: 0,
				sizeUnknown: true,
			},
		})

		const result = await task.exec()
		expect(result.success).toBe(true)
		expect(await vault.adapter.read(filePath)).toBe(remoteText)
	})

	it('resolves a scheduled conflict by downloading and comparing remote bytes', async () => {
		const clock = createMemoryClock()
		const vault = new MemoryVault({ clock })
		const remote = new MemoryWebDAV({ clock })
		remote.seedDir(REMOTE_BASE_DIR)
		const filePath = '冲突一致 🌱.md'
		const content = '双方一致正文 🌿\n'
		vault.seedFile(filePath, content)
		remote.seedFile(`${REMOTE_BASE_DIR}/${filePath}`, content)
		const remoteStat = await statWebDAVItem(
			remote.client,
			`${REMOTE_BASE_DIR}/${filePath}`,
		)
		if (remoteStat.isDir) throw new Error('expected file')
		remote.clearOps()
		const task = new ConflictResolveTask({
			vault: vault.vault,
			webdav: remote.client,
			syncRecord: records(vault),
			logger,
			remoteBaseDir: REMOTE_BASE_DIR,
			localPath: filePath,
			remotePath: filePath,
			strategy: ConflictStrategy.NSConflict,
			remoteStat,
		})

		const result = await task.exec()
		expect(result.success).toBe(true)
		expect(vault.readTextDirect(filePath)).toBe(content)
		expect(remote.ops.filter((op) => op.op === 'get')).toHaveLength(1)
		expect(remote.mutatingOps).toEqual([])
		expect(
			vault.mutations.some(({ path }) => path.includes('NSConflict')),
		).toBe(false)
	})
})
