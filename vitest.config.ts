import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import type { Plugin } from 'vite'
import { defineConfig } from 'vitest/config'
import solid from 'unplugin-solid/vite'
import { justBashBrowserPlugin } from './scripts/esbuild/plugins/just-bash-browser.mjs'

const LAZY_JSON_SUFFIX = '?lazy'
const LAZY_JSON_PREFIX = '\0lazy-json:'

/** Run the same browser shell in tests without aliasing Node built-ins in Vitest. */
function justBashForTests(): Plugin {
	const id = '\0just-bash/browser'
	return {
		name: 'just-bash-browser',
		enforce: 'pre',
		resolveId(source) {
			if (source === 'just-bash/browser') return id
		},
		async load(source) {
			if (source !== id) return
			const { outputFiles, metafile } = await build({
				entryPoints: ['just-bash/browser'],
				plugins: [justBashBrowserPlugin()],
				platform: 'browser',
				format: 'esm',
				target: 'es2018',
				bundle: true,
				metafile: true,
				write: false,
			})
			for (const file of Object.keys(metafile.inputs)) {
				if (!file.startsWith('node_modules/')) this.addWatchFile(resolve(file))
			}
			return outputFiles[0].text
		},
	}
}

/** Mirrors the production esbuild lazy-JSON loader so tests never parse eagerly. */
function lazyJsonPlugin(): Plugin {
	return {
		name: 'lazy-json',
		enforce: 'pre',
		async resolveId(source, importer) {
			if (!source.endsWith(`.json${LAZY_JSON_SUFFIX}`)) return null
			const resolved = await this.resolve(
				source.slice(0, -LAZY_JSON_SUFFIX.length),
				importer,
				{ skipSelf: true },
			)
			if (!resolved || resolved.external) return resolved
			return `${LAZY_JSON_PREFIX}${resolved.id}.lazy`
		},
		load(id) {
			if (!id.startsWith(LAZY_JSON_PREFIX) || !id.endsWith('.lazy')) return null
			const filePath = id.slice(LAZY_JSON_PREFIX.length, -'.lazy'.length)
			const text = readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '')
			JSON.parse(text)
			return `let value;\nexport default function load() {\n\tif (value === undefined) value = JSON.parse(${JSON.stringify(text)});\n\treturn value;\n}\n`
		},
	}
}

const UI_TEST_PATTERNS = [
	'src/**/*.test.tsx',
	'src/components/*.test.ts',
	'src/views/app.view.test.ts',
	'src/views/chatbox.view.test.ts',
	'src/ai/apps/runtime.test.ts',
	'src/ai/apps/source.test.ts',
	'src/ai/apps/theme.test.ts',
	'src/ai/apps/workspaces.test.ts',
	'src/utils/scoped-ribbon-icon.test.ts',
]

const BUILD_TEST_PATTERNS = [
	'scripts/esbuild/**/*.test.{ts,mjs}',
	'test/build/**/*.build.test.ts',
]

const SIM_TEST_PATTERNS = ['test/sim/**/*.sim.test.ts']

export default defineConfig({
	plugins: [justBashForTests(), lazyJsonPlugin(), solid({ hot: false })],
	resolve: {
		alias: {
			'~': new URL('./src', import.meta.url).pathname,
			'@test': new URL('./test', import.meta.url).pathname,
			obsidian: new URL('./test/obsidian-runtime.ts', import.meta.url).pathname,
		},
	},
	test: {
		pool: 'threads',
		environment: 'node',
		// Match the package, not our src/components/solid-js directory.
		server: { deps: { external: [/^solid-js(?:\/|$)/] } },
		setupFiles: ['./test/vitest.setup.ts'],
		benchmark: {
			include: ['test/bench/**/*.bench.ts'],
		},
		projects: [
			{
				extends: true,
				test: {
					name: 'unit',
					environment: 'node',
					isolate: false,
					include: ['src/**/*.test.ts', 'packages/lsm/src/**/*.test.ts'],
					exclude: [...UI_TEST_PATTERNS, '**/node_modules/**'],
				},
			},
			{
				extends: true,
				test: {
					name: 'ui',
					environment: 'jsdom',
					isolate: false,
					include: UI_TEST_PATTERNS,
				},
			},
			{
				extends: true,
				test: {
					name: 'sim',
					environment: 'node',
					env: {
						NS_DAV_ENDPOINT: 'https://nutstore.sim.test/dav',
						NS_NSDAV_ENDPOINT: 'https://nutstore.sim.test/nsdav',
					},
					include: SIM_TEST_PATTERNS,
					testTimeout: 30_000,
				},
			},
			{
				extends: true,
				test: {
					name: 'build',
					environment: 'node',
					include: BUILD_TEST_PATTERNS,
					testTimeout: 30_000,
				},
			},
		],
	},
})
