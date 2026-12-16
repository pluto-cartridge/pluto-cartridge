/**
 * The in-page field icon runs on every web page by default (a static content script in manifest.json). It stays idle
 * until a text box gets focus (inlineBoot.ts) and the background lets it in: the global switch 「칸 옆 아이콘」 is on
 * and the site is not on the paused list 「아이콘을 끈 사이트」. This module keeps those settings and tells open tabs
 * when they change.
 *
 * The icon used to be a per-site opt-in with one dynamic registration per granted origin. `migrate` drops those
 * registrations (the static script covers every site now) and keeps the sites the creator had paused.
 */

/** chrome.storage.local key for the switch, the paused sites and the auto-open switch. */
export const INLINE_SETTINGS_KEY = 'pluto_inline_sites_v1';
/** The bundle the manifest declares for every page, also injected into tabs open at install. */
export const INLINE_SCRIPT_FILE = 'inline.js';
/** Ids of the per-site registrations the opt-in used: `<prefix><origin>`. Only migration reads them now. */
export const LEGACY_SCRIPT_ID_PREFIX = 'pluto-inline:';
/** Sent to tabs when the icon stops there (a pause, or the global switch off); the page's copy goes idle. */
export const INLINE_STOP_MESSAGE = 'PLUTO_INLINE_STOP';
/** Sent to tabs when the icon may run there again (resume, or the global switch on); an idle copy listens again. */
export const INLINE_WAKE_MESSAGE = 'PLUTO_INLINE_WAKE';
/** Sent to one tab that loaded a new page right after a save on the site: connect now, a save prompt is waiting. */
export const INLINE_PROMPT_MESSAGE = 'PLUTO_INLINE_PROMPT';

/** Pluto's own site: the extension talks to it through its API, never through the page. The icon never runs there. */
const EXCLUDED_HOSTS = ['thepluto.dev'];

export interface InlineSettings {
	/** The global switch 「칸 옆 아이콘」. */
	enabled: boolean;
	/** Sites where the icon is off (「이 사이트에서 아이콘 끄기」), oldest first. */
	paused: string[];
	/** Open the cartridge list when an empty recognised field gets focus. */
	autoOpen: boolean;
	/** Sites where the creator chose 「이 사이트에서 묻지 않기」 on the save prompt. */
	noAsk: string[];
}

export const DEFAULT_INLINE_SETTINGS: InlineSettings = { enabled: true, paused: [], autoOpen: true, noAsk: [] };

/** What the popup and side panel show. */
export interface InlineStateView {
	noAsk: string[];
	enabled: boolean;
	paused: string[];
	autoOpen: boolean;
}

/** `origin` is null for every site (the global switch). */
export interface InlineSignalMessage {
	type: typeof INLINE_STOP_MESSAGE | typeof INLINE_WAKE_MESSAGE | typeof INLINE_PROMPT_MESSAGE;
	origin: string | null;
}

export function isInlineSignalMessage(value: unknown): value is InlineSignalMessage {
	if (typeof value !== 'object' || value === null) return false;
	const candidate = value as { type?: unknown; origin?: unknown };
	return (
		(candidate.type === INLINE_STOP_MESSAGE || candidate.type === INLINE_WAKE_MESSAGE || candidate.type === INLINE_PROMPT_MESSAGE) &&
		(candidate.origin === null || typeof candidate.origin === 'string')
	);
}

/** Whether a signal is meant for a page on `origin`. */
export function signalFor(message: InlineSignalMessage, origin: string): boolean {
	return message.origin === null || message.origin === origin;
}

/** The page origin of a plain http(s) page, or null. */
export function inlineOriginFromUrl(rawUrl: string | null | undefined): string | null {
	if (!rawUrl) return null;
	try {
		const parsed = new URL(rawUrl);
		if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
		if (!parsed.hostname) return null;
		return parsed.origin;
	} catch {
		return null;
	}
}

/** `https://example.com` -> `https://example.com/*`. */
export function originPattern(origin: string): string {
	return `${origin}/*`;
}

/** Pluto's own pages (and its subdomains) never get the icon. */
export function isExcludedOrigin(origin: string): boolean {
	try {
		const host = new URL(origin).hostname.toLowerCase();
		return EXCLUDED_HOSTS.some((excluded) => host === excluded || host.endsWith(`.${excluded}`));
	} catch {
		return true;
	}
}

function uniqueOrigins(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	const seen = new Set<string>();
	for (const item of value) {
		const origin = typeof item === 'string' ? inlineOriginFromUrl(item) : null;
		if (origin && origin === item) seen.add(origin);
	}
	return [...seen];
}

/**
 * Reads stored settings, old or new. The opt-in's `sites` list is dropped (every site is on now); its `paused` list is
 * kept, so a site the creator turned off stays off.
 */
export function parseInlineSettings(raw: unknown): InlineSettings {
	if (typeof raw !== 'object' || raw === null) return { ...DEFAULT_INLINE_SETTINGS, paused: [], noAsk: [] };
	const value = raw as Partial<Record<keyof InlineSettings, unknown>>;
	return {
		enabled: typeof value.enabled === 'boolean' ? value.enabled : DEFAULT_INLINE_SETTINGS.enabled,
		paused: uniqueOrigins(value.paused),
		autoOpen: typeof value.autoOpen === 'boolean' ? value.autoOpen : DEFAULT_INLINE_SETTINGS.autoOpen,
		noAsk: uniqueOrigins(value.noAsk),
	};
}

export interface InlineSettingsStorage {
	get(keys: string | string[]): Promise<Record<string, unknown>>;
	set(items: Record<string, unknown>): Promise<void>;
}

export async function readInlineSettings(storage: InlineSettingsStorage): Promise<InlineSettings> {
	const stored = await storage.get(INLINE_SETTINGS_KEY);
	return parseInlineSettings(stored[INLINE_SETTINGS_KEY]);
}

export async function writeInlineSettings(storage: InlineSettingsStorage, settings: InlineSettings): Promise<void> {
	await storage.set({ [INLINE_SETTINGS_KEY]: parseInlineSettings(settings) });
}

/** Whether the icon may run on `origin` now. */
export function isInlineSiteActive(settings: InlineSettings, origin: string): boolean {
	return settings.enabled && !settings.paused.includes(origin) && !isExcludedOrigin(origin);
}

export interface RegisteredScriptLike {
	id: string;
}

/** The chrome surface the settings need, so tests drive it with fakes. */
export interface InlineChromeApi {
	storage: InlineSettingsStorage;
	scripting: {
		unregisterContentScripts(filter: { ids: string[] }): Promise<void>;
		getRegisteredContentScripts(filter?: { ids?: string[] }): Promise<RegisteredScriptLike[]>;
		executeScript(injection: { target: { tabId: number }; files: string[] }): Promise<unknown>;
	};
	tabs: {
		query(queryInfo: { url?: string | string[] }): Promise<Array<{ id?: number; url?: string }>>;
		sendMessage(tabId: number, message: InlineSignalMessage): Promise<unknown>;
	};
}

const WEB_PAGES = ['https://*/*', 'http://*/*'];

/** The icon's settings and the signals that keep open tabs in step with them. */
export class InlineSites {
	constructor(private readonly api: InlineChromeApi) {}

	async state(): Promise<InlineStateView> {
		const settings = await readInlineSettings(this.api.storage);
		return { noAsk: settings.noAsk, enabled: settings.enabled, paused: settings.paused, autoOpen: settings.autoOpen };
	}

	/** The global switch: off stops every page's copy; on lets idle copies listen again. */
	async setEnabled(enabled: boolean): Promise<void> {
		const settings = await readInlineSettings(this.api.storage);
		await writeInlineSettings(this.api.storage, { ...settings, enabled });
		await this.signal(enabled ? INLINE_WAKE_MESSAGE : INLINE_STOP_MESSAGE, null);
	}

	/** 「이 사이트에서 아이콘 끄기」 and its 되돌리기, and 다시 켜기 in settings. */
	async setPaused(origin: string, paused: boolean): Promise<void> {
		const settings = await readInlineSettings(this.api.storage);
		const rest = settings.paused.filter((item) => item !== origin);
		await writeInlineSettings(this.api.storage, { ...settings, paused: paused ? [...rest, origin] : rest });
		await this.signal(paused ? INLINE_STOP_MESSAGE : INLINE_WAKE_MESSAGE, origin);
	}

	async setAutoOpen(autoOpen: boolean): Promise<void> {
		const settings = await readInlineSettings(this.api.storage);
		await writeInlineSettings(this.api.storage, { ...settings, autoOpen });
	}

	/** The save prompt's 「이 사이트에서 묻지 않기」. */
	async setNoAsk(origin: string, noAsk: boolean): Promise<void> {
		const settings = await readInlineSettings(this.api.storage);
		const rest = settings.noAsk.filter((item) => item !== origin);
		await writeInlineSettings(this.api.storage, { ...settings, noAsk: noAsk ? [...rest, origin] : rest });
	}

	/**
	 * runtime.onInstalled / onStartup: drop the opt-in's per-site registrations (the manifest's script covers every
	 * site, and a second copy would only find the first and stop) and store the settings in the current shape.
	 */
	async migrate(): Promise<{ unregistered: string[] }> {
		const stored = (await this.api.storage.get(INLINE_SETTINGS_KEY))[INLINE_SETTINGS_KEY];
		const settings = parseInlineSettings(stored);
		if (stored !== undefined && JSON.stringify(stored) !== JSON.stringify(settings)) {
			await writeInlineSettings(this.api.storage, settings);
		}
		const legacy = (await this.api.scripting.getRegisteredContentScripts().catch((): RegisteredScriptLike[] => []))
			.map((script) => script.id)
			.filter((id) => id.startsWith(LEGACY_SCRIPT_ID_PREFIX));
		if (legacy.length > 0) await this.api.scripting.unregisterContentScripts({ ids: legacy }).catch(() => undefined);
		return { unregistered: legacy.map((id) => id.slice(LEGACY_SCRIPT_ID_PREFIX.length)) };
	}

	/**
	 * runtime.onInstalled: Chrome runs manifest scripts only in pages loaded after install, so the tabs already open
	 * get the script now. It stays idle there until a text box gets focus.
	 */
	async injectOpenTabs(): Promise<void> {
		const tabs = await this.api.tabs.query({ url: WEB_PAGES }).catch((): Array<{ id?: number; url?: string }> => []);
		for (const tab of tabs) {
			if (typeof tab.id !== 'number') continue;
			const origin = inlineOriginFromUrl(tab.url);
			if (origin && isExcludedOrigin(origin)) continue;
			await this.api.scripting.executeScript({ target: { tabId: tab.id }, files: [INLINE_SCRIPT_FILE] }).catch(() => undefined);
		}
	}

	private async signal(type: InlineSignalMessage['type'], origin: string | null): Promise<void> {
		const tabs = await this.api.tabs
			.query({ url: origin === null ? WEB_PAGES : originPattern(origin) })
			.catch((): Array<{ id?: number }> => []);
		const message: InlineSignalMessage = { type, origin };
		await Promise.all(
			tabs.map((tab) => (typeof tab.id === 'number' ? this.api.tabs.sendMessage(tab.id, message).catch(() => undefined) : undefined)),
		);
	}
}
