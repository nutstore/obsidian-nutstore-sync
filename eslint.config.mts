import css from '@eslint/css'
import json from '@eslint/json'
import markdown from '@eslint/markdown'
import obsidianmd from 'eslint-plugin-obsidianmd'
import solid from 'eslint-plugin-solid/configs/typescript'
import unusedImports from 'eslint-plugin-unused-imports'
import type { Config } from 'eslint/config'
import { defineConfig } from 'eslint/config'
import globals from 'globals'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const codeFiles = ['**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}']
const typedFiles = ['**/*.{ts,mts,cts,tsx}']
const testFiles = ['**/*.test.{ts,mts,cts,tsx}', 'test/**/*.{ts,mts,cts,tsx}']
const tsconfigFiles = ['**/tsconfig*.json']

const nodeFiles = [
	'scripts/**/*.{js,mjs,cjs,ts,mts,cts}',
	'*.config.{js,mjs,cjs,ts,mts,cts}',
	'version-bump.mjs',
]

const configDir = dirname(fileURLToPath(import.meta.url))

// eslint-plugin-obsidianmd intentionally exposes browser globals globally.
// Tooling files run under Node instead, so explicitly remove browser globals
// before enabling the Node environment for those files.
const disabledBrowserGlobals: Record<string, 'off'> = {}
for (const name of Object.keys(globals.browser)) {
	disabledBrowserGlobals[name] = 'off'
}

// eslint-plugin-obsidianmd currently embeds @eslint/js/recommended without a
// files restriction. Scope it to JavaScript/TypeScript-family files so its
// JavaScript rules do not leak into ESLint language plugins such as JSON,
// Markdown, and CSS.
//
// Fail loudly if the upstream config shape changes instead of silently
// applying JavaScript rules to every language.
let foundJsRecommended = false
const obsidianRecommended = obsidianmd.configs.recommended.map(
	(config): Config => {
		if (config.name !== '@eslint/js/recommended') {
			return config
		}

		foundJsRecommended = true
		return {
			...config,
			files: codeFiles,
		}
	},
)

if (!foundJsRecommended) {
	throw new Error(
		'eslint-plugin-obsidianmd no longer exposes @eslint/js/recommended in the expected shape',
	)
}

// eslint-plugin-obsidianmd rules describe code that runs inside Obsidian.
// Tooling runs under Node and tests run under a simulated host, so neither
// loads these rules' subject. Derived from the plugin config rather than
// listed here so new upstream rules stay out of non-runtime files.
const disabledObsidianRules: Record<string, 'off'> = {}
for (const config of obsidianRecommended) {
	for (const rule of Object.keys(config.rules ?? {})) {
		if (rule.startsWith('obsidianmd/')) {
			disabledObsidianRules[rule] = 'off'
		}
	}
}

// These plugins still publish ESLint 9-compatible rule types. Their runtime
// interfaces are exercised by `pnpm lint`; keep compatibility assertions at
// the declaration boundary while this project runs ESLint 10.
const solidConfig = solid as unknown as Config
const markdownPlugin = markdown as unknown as NonNullable<
	Config['plugins']
>[string]

export default defineConfig([
	{
		ignores: [
			'node_modules/**',
			'**/dist/**',
			'main.js',
			'styles.css',
			'coverage/**',
			'.cache/**',
			// Device-local settings and sync snapshots are generated at runtime.
			'.local/**',
			'data.local.json',
		],
	},

	...obsidianRecommended,

	// Tooling executes in Node, not in Obsidian's browser-like runtime.
	{
		files: nodeFiles,
		languageOptions: {
			globals: {
				...disabledBrowserGlobals,
				...globals.node,
			},
		},
		rules: {
			...disabledObsidianRules,
			'@typescript-eslint/no-require-imports': 'off',
			'no-restricted-globals': 'off',
		},
	},

	// Use one TypeScript project so all source files share ambient declarations.
	{
		files: typedFiles,
		languageOptions: {
			parserOptions: {
				project: './tsconfig.json',
				tsconfigRootDir: configDir,
			},
		},
		plugins: {
			'unused-imports': unusedImports,
		},
		rules: {
			'no-undef': 'off',

			// unused-imports handles both imports and variables without duplicate reports.
			'@typescript-eslint/no-unused-vars': 'off',
			'@typescript-eslint/no-unsafe-assignment': 'off',
			'@typescript-eslint/no-unsafe-argument': 'off',

			'unused-imports/no-unused-imports': 'error',
			'unused-imports/no-unused-vars': [
				'error',
				{
					vars: 'all',
					varsIgnorePattern: '^_',
					args: 'after-used',
					argsIgnorePattern: '^_',
					caughtErrors: 'all',
					caughtErrorsIgnorePattern: '^_',
					ignoreRestSiblings: true,
				},
			],

			'@typescript-eslint/ban-ts-comment': 'error',
			'@typescript-eslint/no-explicit-any': [
				'error',
				{
					fixToUnknown: true,
				},
			],
		},
	},

	{
		...solidConfig,
		files: ['**/*.tsx'],
		rules: {
			...solidConfig.rules,
			// Core ESLint cannot see assignments performed by Solid JSX ref bindings.
			'no-unassigned-vars': 'off',
		},
	},

	// Zod's named `z` export is an ordinary object that includes every locale.
	// A namespace import keeps the same property access (`z.object`) while
	// letting esbuild tree-shake the unused locale modules.
	{
		files: ['src/**/*.{ts,tsx}'],
		rules: {
			'no-restricted-syntax': [
				'error',
				{
					selector:
						"ImportDeclaration[source.value=/^zod(\\/(?:v4|mini|v4-mini))?$/] > ImportSpecifier[imported.name='z']",
					message:
						"Use `import * as z from 'zod/mini'` (or the matching zod entry) so esbuild can tree-shake zod locales.",
				},
			],
		},
	},

	// Runtime code consumes the canonical current schema through the package
	// entrypoint. Historical version modules are migration-only dependencies.
	{
		files: ['src/**/*.{ts,tsx}'],
		ignores: [
			'src/migrations/**/*',
			'src/services/migration.service.ts',
			...testFiles,
		],
		rules: {
			'@typescript-eslint/no-restricted-imports': [
				'error',
				{
					patterns: [
						{
							group: ['**/migrations/lsm/**'],
							message:
								'Only MigrationService may invoke persistence migrations.',
						},
						{
							group: [
								'**/versioned-types/*/v[0-9]*',
								'**/versioned-types/chat-session/fragments',
							],
							message:
								'Business code must import types from `~/migrations/versioned-types`; historical versions belong to migration code.',
						},
					],
				},
			],
		},
	},

	// This function is serialized into an opaque-origin iframe. A value import
	// would type-check in the host but disappear from its serialized source.
	{
		files: ['src/ai/apps/sandbox.ts'],
		rules: {
			// The iframe document is a separate realm without Obsidian's DOM
			// extensions, so `createEl` does not exist there.
			'obsidianmd/prefer-create-el': 'off',
			'@typescript-eslint/no-restricted-imports': [
				'error',
				{
					patterns: [
						{
							group: ['**'],
							allowTypeImports: true,
							message:
								'Sandbox dependencies must be passed explicitly; only type imports survive the serialization boundary.',
						},
					],
				},
			],
		},
	},

	// `Platform` reports the OS and host kind, never the WebView engine or its
	// version. This module reads the UA only to report that engine for issue
	// diagnostics, so the rule's premise (OS detection) does not hold here.
	// OS and host facts stay with `Platform` at their display sites.
	{
		files: ['src/utils/webview-runtime-info.ts'],
		rules: {
			'obsidianmd/platform': 'off',
		},
	},

	// Tests intentionally trade some static strictness for practical mocking
	// and compatibility assertions.
	{
		files: testFiles,
		rules: {
			...disabledObsidianRules,
			'@typescript-eslint/no-deprecated': 'off',
			'@typescript-eslint/no-explicit-any': 'off',
			'@typescript-eslint/await-thenable': 'off',
			'@typescript-eslint/no-unnecessary-type-assertion': 'off',
			'@typescript-eslint/no-unsafe-call': 'off',
			'@typescript-eslint/no-unsafe-member-access': 'off',
			'@typescript-eslint/no-unsafe-return': 'off',
			'@typescript-eslint/only-throw-error': 'off',
			'@typescript-eslint/unbound-method': 'off',
		},
	},

	// Strict JSON. package.json is excluded because obsidianmd already owns it;
	// tsconfig files use JSONC semantics below.
	{
		files: ['**/*.json'],
		ignores: ['package.json', ...tsconfigFiles],
		plugins: {
			json,
		},
		language: 'json/json',
		extends: ['json/recommended'],
	},

	// TypeScript config files are JSONC and officially permit trailing commas.
	{
		files: tsconfigFiles,
		plugins: {
			json,
		},
		language: 'json/jsonc',
		languageOptions: {
			allowTrailingCommas: true,
		},
		extends: ['json/recommended'],
	},

	{
		files: ['**/*.jsonc'],
		plugins: {
			json,
		},
		language: 'json/jsonc',
		extends: ['json/recommended'],
	},

	{
		files: ['**/*.json5'],
		plugins: {
			json,
		},
		language: 'json/json5',
		extends: ['json/recommended'],
	},

	// Obsidian Markdown commonly contains YAML frontmatter.
	{
		files: ['**/*.md'],
		plugins: {
			markdown: markdownPlugin,
		},
		language: 'markdown/gfm',
		languageOptions: {
			frontmatter: 'yaml',
		},
		extends: ['markdown/recommended'],
		rules: {
			'markdown/fenced-code-language': 'off',
			'markdown/no-missing-label-refs': 'off',
		},
	},

	{
		files: ['**/*.css'],
		plugins: {
			css,
		},
		language: 'css/css',
		extends: ['css/recommended'],
		rules: {
			// Obsidian/plugin styles intentionally use host-specific CSS features
			// outside the generic CSS validator's model.
			'css/no-invalid-at-rules': 'off',
			'css/no-invalid-properties': 'off',
			'css/no-important': 'error',
			'css/use-baseline': 'off',
		},
	},
])
