/** Files imported as text with `?raw`: Vite in tests, the esbuild plugin in extension/build.mjs for the bundle. */
declare module '*.svg?raw' {
	const text: string;
	export default text;
}

declare module '*.css?raw' {
	const text: string;
	export default text;
}

declare module '*.png?inline' {
	const dataUrl: string;
	export default dataUrl;
}

declare module '*.txt' {
	const text: string;
	export default text;
}
