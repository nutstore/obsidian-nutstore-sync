import { normalizeVaultPath } from '~/utils/normalize-vault-path'
/**
 * Canonical cross-OS collision key: NFC -> lowercase -> NFC.
 * Re-applying NFC after lowercasing catches sequences such as `J\u030c` vs `ǰ`
 * whose lowercased forms only converge under a second NFC pass.
 * Used strictly for collision detection — never as a write path.
 */
export function getPathCollisionKey(path: string): string {
	return normalizeVaultPath(path)
		.normalize('NFC')
		.toLowerCase()
		.normalize('NFC')
}
