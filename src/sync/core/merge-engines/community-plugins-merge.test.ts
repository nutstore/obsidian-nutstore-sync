import { describe, expect, it } from 'vitest'
import { resolveAutoMerge } from '../merge-utils'
import { communityPluginsMergeEngine } from './community-plugins-merge'
import { matchMergeEngine } from './router'

describe('communityPluginsMergeEngine', () => {
	const configDir = '.配置-🌿'
	const path = `${configDir}/community-plugins.json`

	it('matches community-plugins.json in default and custom CJK/Emoji config directories', () => {
		expect(
			matchMergeEngine('.obsidian/community-plugins.json', '.obsidian')?.id,
		).toBe(communityPluginsMergeEngine.id)
		expect(matchMergeEngine(path, configDir)?.id).toBe(
			communityPluginsMergeEngine.id,
		)
		expect(
			matchMergeEngine('notes/community-plugins.json', configDir)?.id,
		).toBe('json')
	})

	it('performs 3-way string-set merge preserving concurrent enables and single-side disables', () => {
		const base = JSON.stringify(
			['nutstore-sync', 'plugin-a', 'plugin-b'],
			null,
			2,
		)
		const local = JSON.stringify(
			['nutstore-sync', 'plugin-a', '插件-本地-🌿'],
			null,
			2,
		)
		const remote = JSON.stringify(
			['nutstore-sync', 'plugin-b', '插件-远端-📘'],
			null,
			2,
		)

		const result = resolveAutoMerge({
			filePath: path,
			configDir,
			baseContentText: base,
			localContentText: `${local}\n`,
			remoteContentText: `${remote}\n`,
			hasBase: true,
		})

		expect(result.success).toBe(true)
		expect(JSON.parse(result.mergedText!)).toEqual([
			'nutstore-sync',
			'插件-本地-🌿',
			'插件-远端-📘',
		])
	})

	it('takes ordered union when base is absent and rejects non-string arrays or invalid JSON', () => {
		const unionRes = communityPluginsMergeEngine.merge({
			filePath: path,
			configDir,
			baseContentText: '',
			localContentText: '["nutstore-sync", "local-a"]',
			remoteContentText: '["nutstore-sync", "remote-b"]',
			hasBase: false,
		})
		expect(unionRes.success).toBe(true)
		expect(JSON.parse(unionRes.mergedText!)).toEqual([
			'nutstore-sync',
			'local-a',
			'remote-b',
		])

		const invalidRes = communityPluginsMergeEngine.merge({
			filePath: path,
			configDir,
			baseContentText: '[]',
			localContentText: '[123]',
			remoteContentText: '["nutstore-sync"]',
			hasBase: true,
		})
		expect(invalidRes.success).toBe(false)
		expect(invalidRes.conflictReason).toBe('invalid-syntax')
	})
})
