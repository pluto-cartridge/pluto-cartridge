/**
 * The Chrome Web Store manifest: the dev manifest without its local-development host permission, so the store package
 * keeps HTTP(S) access for inline controls and restricts API connections to production. Shared by build.mjs and the tests.
 */

/** The package summary's languages; `_locales/<locale>/messages.json` ships in every build. */
export const LOCALES = ['en', 'ko'];

/** Locale files every build and store zip must contain, so Chrome can resolve the manifest's `__MSG_` strings. */
export const LOCALE_FILES = LOCALES.map((locale) => `_locales/${locale}/messages.json`);

/** Host permissions only the dev build needs (localhost plus non-production subdomains). */
export const DEV_HOST_PERMISSIONS = ['https://*.thepluto.dev/*', 'http://localhost:*/*'];

/** No frame-ancestors: sites must be able to frame the in-page list and save prompt (the manifest's web-accessible pages). */
export const STORE_EXTENSION_PAGES_CSP =
	"script-src 'self'; object-src 'none'; base-uri 'none'; connect-src 'self' https://thepluto.dev";

/**
 * @template {{ host_permissions?: string[]; content_security_policy?: { extension_pages?: string } }} T
 * @param {T} manifest
 * @returns {T}
 */
export function storeManifest(manifest) {
	const hosts = manifest.host_permissions ?? [];
	return {
		...manifest,
		host_permissions: hosts.filter((host) => !DEV_HOST_PERMISSIONS.includes(host)),
		content_security_policy: {
			...(manifest.content_security_policy ?? {}),
			extension_pages: STORE_EXTENSION_PAGES_CSP,
		},
	};
}
