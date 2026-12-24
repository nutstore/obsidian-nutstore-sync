import type { AppManifest } from '~/migrations/versioned-types/apps'
import { APP_DEFAULT_ICON } from './icon'
export function emptyAppManifest(title: string): AppManifest {
	return {
		schemaVersion: 1,
		title,
		iconSvg: APP_DEFAULT_ICON,
		dataVersion: 1,
	}
}
