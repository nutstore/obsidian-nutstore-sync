import type { Plugin } from 'obsidian'
import { migrateChatSessions } from '~/migrations/lsm/chat/migration'
import { migrateChatboxInputHeight } from '~/migrations/lsm/chat-input-height/migration'
import { migrateSync } from '~/migrations/lsm/sync/migration'
import logger from '~/utils/logger'
import { BaseService } from './service.interface'

/** Runs all persistence migrations before any other plugin service starts. */
export default class MigrationService extends BaseService {
	constructor(private readonly plugin: Plugin) {
		super()
	}

	override async onload() {
		try {
			await migrateSync(this.plugin)
		} catch (error) {
			logger.warn('Sync migration did not complete', error)
		}
		try {
			await migrateChatboxInputHeight()
		} catch (error) {
			logger.warn('Chatbox input height migration did not complete', error)
		}
		try {
			await migrateChatSessions(this.plugin.app)
		} catch (error) {
			logger.warn('Chatbox session migration did not complete', error)
		}
	}
}
