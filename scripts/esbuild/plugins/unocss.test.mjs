import { describe, expect, it } from 'vitest'
import { finalizeUnoCss } from './unocss.mjs'

describe('finalizeUnoCss atomic compilation', () => {
	it('deduplicates shared utilities into ns-u* atomic classes and preserves custom classes, variants, and template expressions', async () => {
		const js = [
			`const a = ':uno: custom-card flex items-center gap-2 p-2 px-4 hover:bg-[var(--background-modifier-hover)] [&_svg]:w-4'`,
			`const b = ':uno: flex items-center gap-1'`,
			'const c = `:uno: ns-badge ${active ? "is-active" : ""} text-xs`',
			`const label = '示例 笔记 🌿'`,
		].join('\n')

		const result = await finalizeUnoCss({
			js,
			css: '@unocss;\n.custom-card{color:var(--text-normal)}',
			prod: true,
			cssPath: 'styles.css',
		})

		expect(result.js).not.toContain(':uno:')
		expect(result.js).toContain('custom-card')
		expect(result.js).toContain('ns-badge')
		expect(result.js).toContain('${active ? "is-active" : ""}')
		expect(result.js).toContain('示例 笔记 🌿')

		// Every generated utility class is scoped under .ns-u* (no global .flex/.gap-2 leakage).
		expect(result.css).not.toMatch(/\.(flex|items-center|gap-2|text-xs)[{,:]/)
		// `display:flex` is emitted once across both components.
		expect(result.css.match(/display:flex/g)).toHaveLength(1)
		// Variant selectors are rewritten to the atomic class and retain pseudo/descendant selectors.
		expect(result.css).toMatch(
			/\.ns-u[a-z0-9]+:hover\{background-color:var\(--background-modifier-hover\)\}/,
		)
		expect(result.css).toMatch(/\.ns-u[a-z0-9]+ svg\{width:1rem\}/)
		// Native UnoCSS cascade order stays intact: `p-2` precedes `px-4`.
		expect(result.css.indexOf('padding:.5rem')).toBeLessThan(
			result.css.indexOf('padding-left:1rem'),
		)
	})

	it('keeps class-name text glued to template expressions intact', async () => {
		const js = [
			`const PREFIX = 'sample-card'`,
			'const a = `:uno: ${PREFIX}__body flex py-2`',
			'const b = `:uno: panel-card status-${state()} grid gap-1`',
			'const c = `:uno: media-card media-card--${side}${selected ? " is-selected" : ""} p-2`',
			`const label = '示例 笔记 🌿'`,
		].join('\n')

		const result = await finalizeUnoCss({
			js,
			css: '@unocss;',
			prod: true,
			cssPath: 'styles.css',
		})

		expect(result.js).not.toContain(':uno:')
		expect(result.js).toContain('${PREFIX}__body')
		expect(result.js).not.toContain('${PREFIX} __body')
		expect(result.js).toContain('status-${state()}')
		expect(result.js).not.toContain('status- ${state()}')
		expect(result.js).toContain(
			'media-card--${side}${selected ? " is-selected" : ""}',
		)
		expect(result.js).toContain('示例 笔记 🌿')
		expect(result.js).toMatch(/ns-u[a-z0-9]+/)
		expect(result.css).not.toMatch(/\.(flex|py-2|grid|gap-1|p-2)[{,:]/)
		expect(result.css).toContain('display:flex')
	})

	it('handles nested template expressions and utilities adjacent to expressions', async () => {
		const js = [
			"const card = `:uno: ncr-media-card ${props.class ? `${props.class} ` : ''}flex flex-col border border-solid bg-[var(--background-secondary)]`",
			'const waiting = `:uno: ${icon} text-[var(--color-yellow)]`',
		].join('\n')

		const result = await finalizeUnoCss({
			js,
			css: '@unocss;',
			prod: true,
			cssPath: 'styles.css',
		})

		expect(result.js).not.toContain(':uno:')
		expect(result.js).toContain("${props.class ? `${props.class} ` : ''}ns-u")
		expect(result.css).toContain('display:flex')
		expect(result.css).toContain('flex-direction:column')
		expect(result.css).toContain('color:var(--color-yellow)')
		expect(result.css).not.toMatch(
			/\.(flex|flex-col|border|text-\[var\(--color-yellow\)\])[{,:]/,
		)
	})

	it('rewrites :uno: class attributes inside Solid static HTML template strings', async () => {
		const js = [
			`const tpl = '<div class=":uno: flex gap-2 custom"><span class=":uno: text-xs"></span></div>'`,
		].join('\n')

		const result = await finalizeUnoCss({
			js,
			css: '@unocss;',
			prod: true,
			cssPath: 'styles.css',
		})

		expect(result.js).not.toContain(':uno:')
		expect(result.js).toContain('custom')
		expect(result.css).toContain('display:flex')
		expect(result.css).toContain('gap:.5rem')
		expect(result.css).toContain('font-size:.75rem')
		expect(result.css).not.toMatch(/\.(flex|gap-2|text-xs)[{,:]/)
	})

	it('deduplicates repeated icons and factors shared icon mask rules', async () => {
		const js = [
			`const one = ':uno: i-lucide-check size-4'`,
			`const two = ':uno: i-lucide-check size-5'`,
			`const three = ':uno: i-lucide-x size-4'`,
		].join('\n')

		const result = await finalizeUnoCss({
			js,
			css: '@unocss;',
			prod: true,
			cssPath: 'styles.css',
		})

		// Two unique icons => two SVG data URIs (check is not duplicated), one shared mask rule.
		expect(result.css.match(/--un-icon:url\(/g)).toHaveLength(2)
		expect(result.css.match(/(?<![a-z-])mask-size:100% 100%/g)).toHaveLength(1)
	})
})
