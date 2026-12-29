import { createRequire } from 'node:module'
import { dirname, join, sep } from 'node:path'

// Pin just-bash-src to the commit tagged just-bash@<npm version>. The npm
// browser bundle inlines file-type, so only use that package for its types
// and dependency graph. Build the matching browser entry from source.
const { resolve } = createRequire(import.meta.url)
const entry = resolve('just-bash-src/browser.ts')
const sourceDir = dirname(entry) + sep
const npmDir = dirname(resolve('just-bash'))
const unsupported = join(sourceDir, 'shims/browser-unsupported.js')
const shims = new Map([
	['node:async_hooks', unsupported],
	['node:dns', unsupported],
	['node:module', unsupported],
	['node:zlib', resolve('../../../src/shims/node-zlib.ts')],
	['file-type', resolve('../../../src/shims/file-type.ts')],
])

/** @returns {import('esbuild').Plugin} */
export function justBashBrowserPlugin() {
	return {
		name: 'just-bash-browser',
		setup(build) {
			// Match the upstream browser build, including its Node-only branch guards.
			build.initialOptions.define = {
				...build.initialOptions.define,
				__BROWSER__: 'true',
			}
			build.onResolve({ filter: /^just-bash\/browser$/ }, () => ({
				path: entry,
			}))
			build.onResolve({ filter: /^[\w@]/ }, ({ importer, path, kind }) => {
				if (!importer.startsWith(sourceDir)) return
				const shim = shims.get(path)
				if (shim) return { path: shim }

				// The Git src/ subdirectory has no package.json of its own.
				return build.resolve(path, { kind, resolveDir: npmDir })
			})
		},
	}
}
