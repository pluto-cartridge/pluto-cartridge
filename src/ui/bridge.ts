/**
 * Everything the extension UI asks of Chrome, behind one interface so the views and the controller run unchanged in
 * the popup, the side panel and the tests. Engine work goes to the background worker as typed messages.
 */
import type { ItemEditorDraft } from './state';
import { openPanelOrTab, openVaultTab } from '../openVault';
import { normalizeAllowedApiOrigin } from '../apiClient';
import { isPageFormChangedMessage, type ExtensionRequest, type ExtensionResponse } from '../messages';

export function isSafeExternalTabUrl(rawUrl: string): boolean {
	return normalizeAllowedApiOrigin(rawUrl) !== null;
}

type OkResponse = Extract<ExtensionResponse, { ok: true }>;
export type ResponseKey = Exclude<OkResponse extends infer R ? (R extends unknown ? keyof R : never) : never, 'ok'>;
export type ResponseValue<K extends ResponseKey> = Extract<OkResponse, Record<K, unknown>>[K];

export type Picked<T> = { ok: true; value: T } | { ok: false; error: string; busy?: boolean };

/** Narrows a background response to the payload under `key`, or the error to show. */
export function pickResponse<K extends ResponseKey>(res: ExtensionResponse, key: K, fallback: string): Picked<ResponseValue<K>> {
	if (!res.ok) return { ok: false, error: res.error, ...(res.busy ? { busy: true } : {}) };
	if (!(key in res)) return { ok: false, error: fallback };
	return { ok: true, value: (res as Record<K, unknown>)[key] as ResponseValue<K> };
}

export interface ExtensionBridge {
	send(request: ExtensionRequest): Promise<ExtensionResponse>;
	/** UI preferences in chrome.storage.local (first run, snoozed nudges, the cartridge being filled across tabs). */
	readPref<T>(key: string): Promise<T | undefined>;
	writePref(key: string, value: unknown): Promise<void>;
	removePref(key: string): Promise<void>;
	/** Pins the same UI to the side panel. Call it straight from the click: Chrome only opens it for a user gesture. */
	openSidePanel(): void;
	/** Opens the full 3-pane browser-tab vault manager (`popup.html?view=window`). */
	openLargerWindow(selectedId?: string | null, draft?: ItemEditorDraft): void;
	/** Closes the popup (a no-op in the side panel or full window tab). */
	close(): void;
	download(filename: string, text: string): void;
	/** Opens a Pluto page in a new browser tab. */
	openTab(url: string): void;
	/** Requests optional host permission for an already-open tab inside a user gesture (e.g. reload persistence). */
	requestHostPermission?(originPattern: string): Promise<boolean>;
	/** Called when the creator switches or reloads the browser tab (side panel). */
	onActiveTabChange(listener: () => void): () => void;
	/** Called when the active tab's visible fields change without a URL change (wizard steps, in-app sections). */
	onPageFormChange(listener: () => void): () => void;
	/** Called with the new value when another part of the extension writes this preference. */
	onPrefChange?(key: string, listener: (value: unknown) => void): () => void;
}

interface ChromeEvent<Args extends unknown[]> {
	addListener(listener: (...args: Args) => void): void;
	removeListener(listener: (...args: Args) => void): void;
}

export interface RuntimeMessageSender {
	id?: string;
	tab?: { id?: number; active?: boolean; windowId?: number };
}

/** A form-change note counts only from this extension's runner in the tab the creator is looking at in this window. */
export function isActiveTabFormChange(
	message: unknown,
	sender: RuntimeMessageSender,
	runtimeId: string | undefined,
	windowId: number | null,
): boolean {
	if (!isPageFormChangedMessage(message)) return false;
	if (!runtimeId || sender.id !== runtimeId) return false;
	const tab = sender.tab;
	if (!tab || tab.active !== true) return false;
	return windowId === null || tab.windowId === undefined || tab.windowId === windowId;
}

export interface ChromeUiApi {
	runtime: {
		id?: string;
		sendMessage(message: ExtensionRequest): Promise<ExtensionResponse>;
		getURL?(path: string): string;
		onMessage?: ChromeEvent<[unknown, RuntimeMessageSender]>;
	};
	storage: {
		session?: ChromeUiApi['storage']['local'];
		local: {
			get(keys: string | string[]): Promise<Record<string, unknown>>;
			set(items: Record<string, unknown>): Promise<void>;
			remove(keys: string | string[]): Promise<void>;
		};
		onChanged?: ChromeEvent<[Record<string, { newValue?: unknown }>, string]>;
	};
	sidePanel?: { open(options: { windowId: number }): Promise<void> };
	windows: { getCurrent(): Promise<{ id?: number }> };
	permissions?: {
		contains(permissions: { origins: string[] }): Promise<boolean>;
		request(permissions: { origins: string[] }): Promise<boolean>;
	};
	tabs: {
		create(properties: { url: string }): Promise<unknown>;
		onActivated: ChromeEvent<[unknown]>;
		onUpdated: ChromeEvent<[number, { status?: string; url?: string }]>;
	};
}

export interface ChromeBridgeOptions {
	chrome: ChromeUiApi;
	windowId: number | null;
	closeWindow: () => void;
	download: (filename: string, text: string) => void;
}

export function createChromeBridge(options: ChromeBridgeOptions): ExtensionBridge {
	const { chrome, windowId } = options;
	return {
		send: (request) => chrome.runtime.sendMessage(request),
		async readPref<T>(key: string) {
			const stored = await chrome.storage.local.get(key);
			return stored[key] as T | undefined;
		},
		writePref: (key, value) => chrome.storage.local.set({ [key]: value }),
		removePref: (key) => chrome.storage.local.remove(key),
		openSidePanel() {
			void openPanelOrTab(chrome, windowId).then(options.closeWindow, () => window.alert('보관함을 열지 못했어요. 다시 시도해 주세요.'));
		},
		async openLargerWindow(selectedId, draft) {
			try {
				if (draft) {
					// Transfer through trusted session storage. Only a random reference goes in the URL.
					const token = crypto.randomUUID();
					if (!chrome.storage.session) throw new Error('session');
					await chrome.storage.session.set({ ['manual:' + token]: draft });
					await openVaultTab(chrome, selectedId, token);
				} else {
					await openVaultTab(chrome, selectedId);
				}
				options.closeWindow();
			} catch {
				window.alert('넓은 화면을 열지 못했어요. 여기서 계속 작성해 주세요.');
			}
		},
		close: options.closeWindow,
		download: options.download,
		openTab(url) {
			if (!isSafeExternalTabUrl(url)) return;
			void chrome.tabs.create({ url }).catch(() => window.alert('새 탭을 열지 못했어요. 다시 시도해 주세요.'));
		},
		async requestHostPermission(originPattern) {
			if (!chrome.permissions) return false;
			try {
				if (await chrome.permissions.contains({ origins: [originPattern] })) return true;
				return await chrome.permissions.request({ origins: [originPattern] });
			} catch {
				return false;
			}
		},
		onActiveTabChange(listener) {
			const onActivated = () => listener();
			const onUpdated = (_tabId: number, info: { status?: string; url?: string }) => {
				if (info.status === 'complete' || info.url !== undefined) listener();
			};
			chrome.tabs.onActivated.addListener(onActivated);
			chrome.tabs.onUpdated.addListener(onUpdated);
			return () => {
				chrome.tabs.onActivated.removeListener(onActivated);
				chrome.tabs.onUpdated.removeListener(onUpdated);
			};
		},
		onPrefChange(key, listener) {
			const events = chrome.storage.onChanged;
			if (!events) return () => undefined;
			const onChanged = (changes: Record<string, { newValue?: unknown }>, area: string) => {
				if (area === 'local' && key in changes) listener(changes[key]?.newValue);
			};
			events.addListener(onChanged);
			return () => events.removeListener(onChanged);
		},
		onPageFormChange(listener) {
			const events = chrome.runtime.onMessage;
			if (!events) return () => undefined;
			const onMessage = (message: unknown, sender: RuntimeMessageSender) => {
				if (isActiveTabFormChange(message, sender, chrome.runtime.id, windowId)) listener();
			};
			events.addListener(onMessage);
			return () => events.removeListener(onMessage);
		},
	};
}

/** Saves text as a file through a temporary object URL (the vault backup). */
export function downloadText(filename: string, text: string): void {
	const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
	const link = document.createElement('a');
	link.href = url;
	link.download = filename;
	link.click();
	URL.revokeObjectURL(url);
}
