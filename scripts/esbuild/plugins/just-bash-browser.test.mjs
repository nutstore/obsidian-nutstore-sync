import { build } from 'esbuild'
import { expect, it } from 'vitest'
import { justBashBrowserPlugin } from './just-bash-browser.mjs'

it('builds the browser shell from source without archive readers', async () => {
	const { metafile } = await build({
		entryPoints: ['just-bash/browser'],
		plugins: [justBashBrowserPlugin()],
		platform: 'browser',
		format: 'cjs',
		target: 'es2018',
		bundle: true,
		metafile: true,
		write: false,
		minify: true,
	})

	const inputs = Object.keys(metafile.inputs)
	expect(inputs).toContainEqual(
		expect.stringMatching(/\/just-bash-src\/browser\.ts$/),
	)
	expect(inputs).toContain('src/shims/file-type.ts')
	expect(inputs).not.toContainEqual(
		expect.stringMatching(
			/(?:^|\/)node_modules\/(?:just-bash\/dist|file-type|@tokenizer\/inflate)\//,
		),
	)
})
