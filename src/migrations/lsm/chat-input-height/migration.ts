import { defineMigration } from '@nutstore/lsm'
import { trackMigration } from '~/events/migration-progress'

const inputHeight = 'nutstore-sync.chatbox.input-height'
const desktopHeight = 'nutstore-sync.chatbox.desktop-input-height'

const height = defineMigration({
	detect(storage: Storage) {
		if (storage.getItem(desktopHeight) !== null) return 0
		return storage.getItem(inputHeight) === null ? 'empty' : 1
	},
	versions: [
		{ version: 0 },
		{
			version: 1,
			upgrade(storage) {
				if (storage.getItem(inputHeight) === null) {
					const value = storage.getItem(desktopHeight)
					if (!value || !Number.isFinite(Number(value))) return 'pause'
					trackMigration('settings', 1, () =>
						storage.setItem(inputHeight, value),
					)
					if (storage.getItem(inputHeight) !== value) return 'pause'
				}
				storage.removeItem(desktopHeight)
			},
		},
	],
})

export async function migrateChatboxInputHeight() {
	if (typeof window !== 'undefined' && window.localStorage)
		await height.run(window.localStorage)
}
