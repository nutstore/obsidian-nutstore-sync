const releaseFiles = {
	plugins: ['main.js', 'styles.css', 'manifest.json'],
	themes: ['theme.css', 'manifest.json'],
} as const

export type ReleaseKind = keyof typeof releaseFiles

/** Only the installed release belongs to a version. Settings sync independently. */
export function releasePath(path: string, configDir: string) {
	if (!path.startsWith(configDir + '/')) return
	const parts = path.slice(configDir.length + 1).split('/')
	const [kind, name, file] = parts
	if (
		parts.length !== 3 ||
		!name ||
		(kind !== 'plugins' && kind !== 'themes') ||
		!releaseFiles[kind].some((entry) => entry === file)
	)
		return
	return {
		kind,
		name,
		dir: path.slice(0, -file.length - 1),
		files: releaseFiles[kind],
	} as const
}

export function manifestVersion(text: string): string | undefined {
	try {
		const manifest: unknown = JSON.parse(text)
		if (
			manifest &&
			typeof manifest === 'object' &&
			'version' in manifest &&
			typeof manifest.version === 'string'
		)
			return manifest.version.trim() || undefined
	} catch {
		// A missing or malformed version must never decide the direction.
	}
}
