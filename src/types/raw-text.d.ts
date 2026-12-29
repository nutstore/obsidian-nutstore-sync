declare module '*.md?raw' {
	const content: string
	export default content
}

declare module '*.svg?raw' {
	const content: string
	export default content
}

declare module '*.json?lazy' {
	const load: () => unknown
	export default load
}
