declare global {
	/** `build.mjs --store` sets this for the Chrome Web Store build, which cannot reach a local Pluto. */
	var __PLUTO_STORE__: boolean | undefined;
}

/** Pluto production (wrangler.jsonc CUSTOM_DOMAIN); manifest host_permissions allow it and its subdomains. */
export const PLUTO_HOST = 'thepluto.dev';
export const DEFAULT_PLUTO_API_ORIGIN = `https://${PLUTO_HOST}`;

/** Pluto production or one of its subdomains (e.g. staging). */
export function isPlutoHost(host: string): boolean {
	return host === PLUTO_HOST || host.endsWith(`.${PLUTO_HOST}`);
}
