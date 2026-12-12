/**
 * Links from the extension into Pluto. They open a Pluto tab and send nothing from the extension itself, so they work
 * with no account: Pluto handles sign-up on its side.
 */
import { DEFAULT_PLUTO_API_ORIGIN } from '../plutoOrigin';
import type { ShortenWithAiHint } from '../hints';

/** Pluto's extension connect page (/extension/connect): it makes the extension key and lands a shorten request. */
const EXTENSION_PAGE = '/extension/connect';

/** Where the creator makes the extension key the account screen asks for. */
export function extensionKeyPageUrl(apiOrigin: string): string {
	return new URL(EXTENSION_PAGE, apiOrigin || DEFAULT_PLUTO_API_ORIGIN).toString();
}

/** Pluto's extension page, asked to shorten one over-limit box to the page's limit, from the shorten_with_ai hint context. */
export function shortenInPlutoUrl(apiOrigin: string, hint: ShortenWithAiHint, key: string): string | null {
	const field = hint.context.fields.find((item) => item.key === key);
	if (!field) return null;
	const url = new URL(EXTENSION_PAGE, apiOrigin || DEFAULT_PLUTO_API_ORIGIN);
	url.searchParams.set('from', 'extension');
	url.searchParams.set('intent', hint.reason);
	url.searchParams.set('platform', hint.context.converterPlatformId ?? hint.context.platformId);
	url.searchParams.set('field', field.specKey ?? field.key);
	url.searchParams.set('chars', String(field.currentLength));
	url.searchParams.set('limit', String(field.liveLimit));
	return url.toString();
}
