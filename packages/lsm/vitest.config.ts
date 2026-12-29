import { defineConfig } from 'vitest/config'

// Keep standalone runs independent of the plugin's Obsidian test environment.
export default defineConfig({
	test: { include: ['src/**/*.test.ts'] },
})
