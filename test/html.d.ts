/** Fixture pages, imported with Vite's `?raw` as their text. */
declare module '*.htm?raw' {
	const html: string;
	export default html;
}
