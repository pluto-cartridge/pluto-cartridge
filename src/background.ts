/**
 * Chrome MV3 Background Service Worker for Pluto Cartridge.
 * Strictly pull-based: only inspects, extracts, or fills the active tab in response
 * to explicit popup actions initiated by the user.
 */

import {
	PlutoClient,
	configView,
	fetchCartridges,
	fetchCartridgeSpec,
	importCartridgeToPluto,
	isConnected,
	isValidExtensionKey,
	loadExtensionConfig,
	revokeExtensionKey,
	saveExtensionConfig,
	type ExtensionConfig,
	type SessionTokenStorage,
} from './apiClient';
import { isCartridgeDraft } from './cartridgeEdit';
import { evaluateCompatibility } from './compatibility';
import { HintGate, compatibilityHints, editInPlutoHint, multiPlatformHint, type PlutoHint } from './hints';
import { noteDevice, noteLocalFillSucceeded, vaultUsageHint } from './limits';
import {
	exportAutoDetectMappings,
	importAutoDetectMappings,
	loadAutoDetectMappings,
	resetDomainAutoDetectScope,
	saveDomainAutoDetectSlot,
	toSlotsByScope,
} from './koreanAutoDetectStore';
import {
	LocalVault,
	VAULT_INDEX_KEY,
	VaultError,
	cartridgeSyncFingerprint,
	isTrashedItem,
	itemKind,
	localCartridgeToSpec,
	type LocalCartridge,
	type VaultImportResult,
	type VaultStorage,
	type VaultWriteResult,
} from './localVault';
import { InlineHub, type InlinePortLike } from './inlineHub';
import { InlineSaveHub, type SaveStage, type SaveStageStore } from './inlineSaveHub';
import { openPanelOrTab } from './openVault';
import { OPEN_ITEM_PREF } from './inlineSaveProtocol';
import type {
	InlineConfig,
	InlineFillSource,
	InlineListField,
	InlineListRow,
	InlineLoreCartridge,
	InlineLoreSignature,
} from './inlineProtocol';
import { listRows, loreCartridges } from './inlineRows';
import {
	INLINE_PROMPT_MESSAGE,
	InlineSites,
	INLINE_SETTINGS_KEY,
	inlineOriginFromUrl,
	readInlineSettings,
	type InlineChromeApi,
	type InlineSignalMessage,
} from './inlineSites';
import { isPageFormChangedMessage, type ExtensionRequest, type ExtensionResponse, type VaultSyncResult } from './messages';
import { cartridgeLorebookEntries } from './lorebookBridge';
import type { PageRunnerCommand, PageRunnerResponse } from './pageRunner';
import {
	loadPlatformMaps,
	PLATFORM_MAPS_STORAGE_KEY,
	type LoadedPlatformMaps,
	type LoadPlatformMapsOptions,
	type StorageLike,
} from './platformMaps';
import { specToCartridgeFields } from './specFields';
import type { ExtensionCollections, ExtensionLorebookEntry } from './types';

interface ChromeTabLike {
	id?: number;
	url?: string;
}

interface ChromeApiLike {
	storage: {
		local: VaultStorage;
		sync: StorageLike;
		session?: SessionTokenStorage;
		onChanged?: { addListener(listener: (changes: Record<string, unknown>, area: string) => void): void };
	};
	sidePanel?: { open(options: { windowId: number }): Promise<void> };
	tabs: {
		create(options: { url: string }): Promise<unknown>;
		query(queryInfo: { active: boolean; currentWindow: boolean }): Promise<ChromeTabLike[]>;
		onUpdated?: {
			addListener(listener: (tabId: number, changeInfo: { status?: string; url?: string }, tab: ChromeTabLike) => void): void;
		};
		onRemoved?: {
			addListener(listener: (tabId: number) => void): void;
		};
	};
	scripting: {
		executeScript<Args extends unknown[], Result>(injection: {
			target: { tabId: number };
			files?: string[];
			func?: (...args: Args) => Result | Promise<Result>;
			args?: Args;
		}): Promise<Array<{ result?: Result }>>;
	};
	runtime: {
		getURL(path: string): string;
		id?: string;
		onStartup?: { addListener(listener: () => void): void };
		onInstalled?: { addListener(listener: () => void): void };
		onConnect?: { addListener(listener: (port: InlinePortLike) => void): void };
		onMessage: {
			addListener(
				listener: (
					message: ExtensionRequest,
					sender: unknown,
					sendResponse: (response: ExtensionResponse) => void,
				) => boolean | void,
			): void;
		};
	};
}

declare const chrome: ChromeApiLike;

/** The extension's own UI pages: the popup (also opened as a full tab, `?view=window`) and the side panel. */
const TRUSTED_UI_PAGES: ReadonlySet<string> = new Set(['/popup.html', '/sidepanel.html']);

/**
 * Only accept runtime messages from this extension's own UI pages (popup or side panel), never from web pages,
 * injected tab contexts or the in-page list frame (an extension page inside a site, which speaks only over its port).
 * A sender with a tab is one of those pages only when it is the tab's top document.
 */
export function isTrustedExtensionSender(sender: unknown, runtimeId: string | undefined): boolean {
	if (!sender || typeof sender !== 'object' || !runtimeId) return false;
	const candidate = sender as { id?: unknown; tab?: unknown; url?: unknown; frameId?: unknown };
	if (candidate.id !== runtimeId) return false;
	if (candidate.url !== undefined && typeof candidate.url !== 'string') return false;
	const page = typeof candidate.url === 'string' ? extensionPagePath(candidate.url, runtimeId) : null;
	if (typeof candidate.url === 'string' && page === null) return false;
	if (candidate.tab === undefined) return true;
	return candidate.frameId === 0 && page !== null && TRUSTED_UI_PAGES.has(page);
}

function extensionPagePath(url: string, runtimeId: string): string | null {
	try {
		const parsed = new URL(url);
		return parsed.protocol === 'chrome-extension:' && parsed.host === runtimeId ? parsed.pathname : null;
	} catch {
		return null;
	}
}

function getStorage(): VaultStorage {
	return {
		get: (keys) => chrome.storage.local.get(keys),
		set: (items) => chrome.storage.local.set(items),
		remove: (keys) => chrome.storage.local.remove(keys),
	};
}

async function getActiveTab(): Promise<{ tabId: number; url: string }> {
	const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
	const active = tabs[0];
	if (!active || typeof active.id !== 'number') {
		throw new Error('활성 탭을 찾지 못했어요.');
	}
	return { tabId: active.id, url: active.url ?? '' };
}

async function runInTab(tabId: number, url: string, command: PageRunnerCommand): Promise<PageRunnerResponse> {
	if (!url || (!url.startsWith('http://') && !url.startsWith('https://'))) {
		return {
			ok: false,
			error: '웹 페이지 탭에서만 사용할 수 있어요.',
		};
	}

	const invokeExisting = async (cmd: PageRunnerCommand) =>
		chrome.scripting.executeScript({
			target: { tabId },
			func: async (
				c: PageRunnerCommand,
			): Promise<{ loaded: true; response: PageRunnerResponse } | { loaded: false }> => {
				const runner = (window as unknown as { __plutoCartridgeRun?: (cmd: PageRunnerCommand) => Promise<PageRunnerResponse> })
					.__plutoCartridgeRun;
				if (typeof runner !== 'function') return { loaded: false };
				return { loaded: true, response: await runner(c) };
			},
			args: [cmd],
		});

	const firstTry = (await invokeExisting(command))[0]?.result;
	if (firstTry?.loaded) {
		return firstTry.response;
	}

	await chrome.scripting.executeScript({
		target: { tabId },
		files: ['pageRunner.js'],
	});

	const secondTry = (await invokeExisting(command))[0]?.result;
	if (!secondTry?.loaded) {
		return { ok: false, error: '페이지 스크립트를 초기화하지 못했어요.' };
	}
	return secondTry.response;
}

async function runInActiveTab(command: PageRunnerCommand): Promise<PageRunnerResponse> {
	const { tabId, url } = await getActiveTab();
	return runInTab(tabId, url, command);
}

export const ARMED_PICKER_STORAGE_KEY = 'pluto_armed_lorebook_picker_v1';
export const ARMED_PICKER_TTL_MS = 60 * 60 * 1000;
const MAX_ARMED_PICKER_TABS = 5;

export interface ArmedLorebookPickerEntry {
	origin: string;
	pathPrefix: string;
	cartridgeName: string;
	entries: ExtensionLorebookEntry[];
	armedAt: number;
}

type ArmedPickerMap = Record<string, ArmedLorebookPickerEntry>;

function parseArmedOriginAndPrefix(rawUrl: string): { origin: string; pathPrefix: string } | null {
	try {
		const parsed = new URL(rawUrl);
		if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
		if (!parsed.pathname.startsWith('/lorebook/edit')) return null;
		return { origin: parsed.origin, pathPrefix: '/lorebook/edit' };
	} catch {
		return null;
	}
}

async function readArmedPickers(sessionStorage?: SessionTokenStorage): Promise<ArmedPickerMap> {
	if (!sessionStorage) return {};
	try {
		const stored = await sessionStorage.get(ARMED_PICKER_STORAGE_KEY);
		const raw = stored[ARMED_PICKER_STORAGE_KEY];
		if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
		return { ...(raw as ArmedPickerMap) };
	} catch {
		return {};
	}
}

async function writeArmedPickers(sessionStorage: SessionTokenStorage | undefined, map: ArmedPickerMap): Promise<void> {
	if (!sessionStorage) return;
	try {
		await sessionStorage.set({ [ARMED_PICKER_STORAGE_KEY]: map });
	} catch {
		// Ignore transient session storage failures.
	}
}

export async function saveArmedPickerTab(
	sessionStorage: SessionTokenStorage | undefined,
	tabId: number,
	url: string,
	cartridgeName: string,
	entries: readonly ExtensionLorebookEntry[],
	now: () => number = () => Date.now(),
): Promise<boolean> {
	if (!sessionStorage) return false;
	const scope = parseArmedOriginAndPrefix(url);
	if (!scope) return false;
	const currentTime = now();
	const current = await readArmedPickers(sessionStorage);
	const pruned: ArmedPickerMap = {};
	const valid = Object.entries(current)
		.filter(([id, item]) => id !== String(tabId) && currentTime - item.armedAt <= ARMED_PICKER_TTL_MS)
		.sort((a, b) => b[1].armedAt - a[1].armedAt)
		.slice(0, MAX_ARMED_PICKER_TABS - 1);
	for (const [id, item] of valid) pruned[id] = item;
	pruned[String(tabId)] = {
		origin: scope.origin,
		pathPrefix: scope.pathPrefix,
		cartridgeName,
		entries: [...entries],
		armedAt: currentTime,
	};
	await writeArmedPickers(sessionStorage, pruned);
	return true;
}

export async function clearArmedPickerTab(sessionStorage: SessionTokenStorage | undefined, tabId: number): Promise<void> {
	if (!sessionStorage) return;
	const current = await readArmedPickers(sessionStorage);
	if (!Object.hasOwn(current, String(tabId))) return;
	delete current[String(tabId)];
	await writeArmedPickers(sessionStorage, current);
}

export async function handleArmedTabRemoved(tabId: number, sessionStorage: SessionTokenStorage | undefined): Promise<void> {
	await clearArmedPickerTab(sessionStorage, tabId);
}

export async function handleArmedTabUpdated(
	tabId: number,
	url: string,
	deps: {
		storage: VaultStorage;
		sessionStorage?: SessionTokenStorage;
		fetchImpl?: typeof fetch;
		loadMaps?: (options: LoadPlatformMapsOptions) => Promise<LoadedPlatformMaps>;
		runInTab(tabId: number, url: string, command: PageRunnerCommand): Promise<PageRunnerResponse>;
		now?: () => number;
	},
): Promise<{ handled: boolean; remounted?: boolean; disarmed?: boolean; reason?: string }> {
	const now = deps.now ?? (() => Date.now());
	const map = await readArmedPickers(deps.sessionStorage);
	const armed = map[String(tabId)];
	if (!armed) return { handled: false, reason: 'not_armed' };
	if (now() - armed.armedAt > ARMED_PICKER_TTL_MS) {
		await clearArmedPickerTab(deps.sessionStorage, tabId);
		return { handled: false, reason: 'expired' };
	}
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		await clearArmedPickerTab(deps.sessionStorage, tabId);
		return { handled: false, reason: 'invalid_url' };
	}
	if (parsed.origin !== armed.origin || !parsed.pathname.startsWith(armed.pathPrefix)) {
		await clearArmedPickerTab(deps.sessionStorage, tabId);
		return { handled: false, reason: 'left_scope' };
	}

	const config = await loadExtensionConfig(deps.storage);
	const loaded = await (deps.loadMaps ?? loadPlatformMaps)({
		apiOrigin: config.apiOrigin,
		storage: deps.storage,
		fetchImpl: deps.fetchImpl,
	});
	const savedAutoMappingsByScope = toSlotsByScope(await loadAutoDetectMappings(deps.storage));
	try {
		const res = await deps.runInTab(tabId, url, {
			action: 'mountLorebookPicker',
			maps: loaded.platforms,
			savedAutoMappingsByScope,
			cartridgeName: armed.cartridgeName,
			entries: armed.entries,
			autoRemount: true,
			reloadPersistent: true,
		});
		if (res.ok && res.action === 'mountLorebookPicker' && res.disarmed) {
			await clearArmedPickerTab(deps.sessionStorage, tabId);
			return { handled: true, remounted: false, disarmed: true };
		}
		if (res.ok && res.action === 'mountLorebookPicker' && res.mounted) {
			await saveArmedPickerTab(deps.sessionStorage, tabId, url, armed.cartridgeName, armed.entries, now);
			return { handled: true, remounted: true };
		}
		return { handled: true, remounted: false };
	} catch {
		await clearArmedPickerTab(deps.sessionStorage, tabId);
		return { handled: false, reason: 'inject_failed' };
	}
}

export interface MessageHandlerDeps {
	storage: VaultStorage;
	/** chrome.storage.sync: only the anonymous install list for the sync_devices hint lives there. */
	syncStorage: StorageLike;
	sessionStorage?: SessionTokenStorage;
	runInActiveTab(command: PageRunnerCommand): Promise<PageRunnerResponse>;
	getActiveTab?: () => Promise<{ tabId: number; url: string }>;
	runInTab?: (tabId: number, url: string, command: PageRunnerCommand) => Promise<PageRunnerResponse>;
	fetchImpl?: typeof fetch;
	loadMaps?: (options: LoadPlatformMapsOptions) => Promise<LoadedPlatformMaps>;
	sleep?: (ms: number) => Promise<void>;
	now?: () => number;
	/** The in-page icon's switches and paused sites. */
	inlineSites?: InlineSites;
	/** The ports of pages that run the in-page icon. */
	inlineHub?: InlineHub;
}

const MAX_RATE_LIMIT_WAIT_SECONDS = 90;
const MAX_RATE_LIMIT_WAITS = 3;
const REMOTE_CARTRIDGE_PAGE_LIMIT = 200;
const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function cartridgeIdempotencyKey(cartridgeId: string, fingerprint: string): string {
	return cartridgeId.length <= 122 ? `vault:${cartridgeId}` : `vault:${fingerprint.slice(0, 40)}`;
}

async function sendImportWithRateRetry(
	client: PlutoClient,
	config: ExtensionConfig,
	payload: Parameters<typeof importCartridgeToPluto>[2],
	idempotencyKey: string | undefined,
	sleep: (ms: number) => Promise<void>,
	waitsState: { used: number },
) {
	const options = idempotencyKey ? { idempotencyKey } : undefined;
	let imported = await importCartridgeToPluto(client, config, payload, options);
	while (
		!imported.ok &&
		imported.authenticated &&
		imported.status === 429 &&
		typeof imported.retryAfterSeconds === 'number' &&
		imported.retryAfterSeconds > 0 &&
		imported.retryAfterSeconds <= MAX_RATE_LIMIT_WAIT_SECONDS &&
		waitsState.used < MAX_RATE_LIMIT_WAITS
	) {
		waitsState.used += 1;
		await sleep(imported.retryAfterSeconds * 1000);
		imported = await importCartridgeToPluto(client, config, payload, options);
	}
	return imported;
}

function errorMessage(error: unknown, fallback: string): string {
	return error instanceof VaultError ? error.message : fallback;
}

/**
 * Sends local cartridges to Pluto with bulk-sync starvation protection:
 * 1) When syncing the whole vault, verifies live remote ids once and skips unchanged linked cartridges.
 * 2) Prioritizes unlinked / remotely-deleted / dirty cartridges ahead of any unverified linked items.
 * 3) Retries transient per-minute 429 responses using retryAfterSeconds and attaches deterministic Idempotency-Key.
 */
async function syncToPluto(
	client: PlutoClient,
	config: ExtensionConfig,
	vault: LocalVault,
	ids: readonly string[],
	explicitIds: boolean,
	sleep: (ms: number) => Promise<void>,
): Promise<VaultSyncResult> {
	const result: VaultSyncResult = { synced: [], failed: [], authenticated: true };
	const items: Array<{ id: string; cartridge: LocalCartridge; fingerprint: string }> = [];
	for (const id of ids) {
		const cartridge = await vault.get(id);
		if (!cartridge) {
			result.failed.push({ id, error: '카트리지를 찾지 못했어요.' });
			continue;
		}
		items.push({ id, cartridge, fingerprint: await cartridgeSyncFingerprint(cartridge) });
	}
	if (items.length === 0) return result;

	let liveRemoteIds: Set<string> | null = null;
	let remoteListComplete = false;
	if (!explicitIds && items.some((item) => Boolean(item.cartridge.plutoAppId && item.cartridge.syncedHash === item.fingerprint))) {
		const listed = await fetchCartridges(client, config);
		if (!listed.ok) {
			if (!listed.authenticated) {
				result.failed.push({ id: items[0].id, error: listed.error });
				result.authenticated = false;
				return result;
			}
		} else {
			liveRemoteIds = new Set(listed.data.map((entry) => entry.id));
			remoteListComplete = listed.data.length < REMOTE_CARTRIDGE_PAGE_LIMIT;
		}
	}

	let skipped = 0;
	interface QueuedSync {
		item: { id: string; cartridge: LocalCartridge; fingerprint: string };
		tier: 1 | 2 | 3;
		targetAppId?: string;
	}
	const queued: QueuedSync[] = [];
	for (const item of items) {
		const { cartridge, fingerprint } = item;
		const appId = cartridge.plutoAppId;
		if (!appId) {
			queued.push({ item, tier: 1 });
			continue;
		}
		if (!explicitIds && liveRemoteIds) {
			if (liveRemoteIds.has(appId)) {
				if (cartridge.syncedHash === fingerprint) {
					skipped += 1;
					continue;
				}
				queued.push({ item, tier: 2, targetAppId: appId });
				continue;
			}
			if (remoteListComplete) {
				// Linked app was deleted on Pluto: recreate directly without hitting a wasted 404.
				queued.push({ item, tier: 1 });
				continue;
			}
		}
		queued.push({
			item,
			tier: cartridge.syncedHash === fingerprint ? 3 : 2,
			targetAppId: appId,
		});
	}
	queued.sort((a, b) => a.tier - b.tier);

	const waitsState = { used: 0 };
	let dailyCreateExhausted = false;
	let dailyCreateError = '';
	for (const entry of queued) {
		const { id, cartridge, fingerprint } = entry.item;
		if (!entry.targetAppId && dailyCreateExhausted) {
			result.failed.push({ id, error: dailyCreateError });
			continue;
		}
		const sentDeletedKeys = (cartridge.deletedCollections ?? []).filter(
			(key) => !cartridge.fields.collections?.[key]?.length,
		);
		const hasDeletedCollections = sentDeletedKeys.length > 0;
		const syncCollections: ExtensionCollections | undefined = hasDeletedCollections
			? {
					...(cartridge.fields.collections ?? {}),
					...Object.fromEntries(sentDeletedKeys.map((key) => [key, []])),
				}
			: cartridge.fields.collections;
		const syncFields =
			syncCollections !== undefined ? { ...cartridge.fields, collections: syncCollections } : cartridge.fields;
		const payload = {
			sourcePlatform: cartridge.sourcePlatform,
			...(cartridge.sourceUrl ? { sourceUrl: cartridge.sourceUrl } : {}),
			fields: syncFields,
		};
		const idempotencyKey = cartridgeIdempotencyKey(id, fingerprint);
		let createdViaKey = !entry.targetAppId;
		let imported = await sendImportWithRateRetry(
			client,
			config,
			{ ...payload, ...(entry.targetAppId ? { appId: entry.targetAppId } : {}) },
			createdViaKey ? idempotencyKey : undefined,
			sleep,
			waitsState,
		);
		if (!imported.ok && imported.authenticated && imported.status === 404 && entry.targetAppId) {
			createdViaKey = true;
			imported = await sendImportWithRateRetry(client, config, payload, idempotencyKey, sleep, waitsState);
		}
		if (imported.ok && createdViaKey && !imported.data.created) {
			const replayedAppId = imported.data.appId;
			const updated = await sendImportWithRateRetry(
				client,
				config,
				{ ...payload, appId: replayedAppId },
				undefined,
				sleep,
				waitsState,
			);
			if (!updated.ok) {
				// Preserve the discovered app link without syncedHash so the next sync re-uploads local edits (R-1).
				await vault.linkToPluto(id, replayedAppId, null);
				result.failed.push({ id, error: updated.error });
				if (!updated.authenticated) {
					result.authenticated = false;
					break;
				}
				continue;
			}
			imported = updated;
		}
		if (!imported.ok) {
			if (
				imported.authenticated &&
				imported.status === 429 &&
				createdViaKey &&
				typeof imported.retryAfterSeconds === 'number' &&
				imported.retryAfterSeconds > MAX_RATE_LIMIT_WAIT_SECONDS
			) {
				dailyCreateExhausted = true;
				dailyCreateError = imported.error;
			}
			result.failed.push({ id, error: imported.error });
			if (!imported.authenticated) {
				result.authenticated = false;
				break;
			}
			continue;
		}
		const cleanFingerprint = hasDeletedCollections
			? await cartridgeSyncFingerprint({
					sourcePlatform: cartridge.sourcePlatform,
					...(cartridge.sourceUrl ? { sourceUrl: cartridge.sourceUrl } : {}),
					fields: cartridge.fields,
				})
			: fingerprint;
		await vault.linkToPluto(id, imported.data.appId, cleanFingerprint, {
			...(hasDeletedCollections ? { clearDeletedCollections: sentDeletedKeys } : {}),
		});
		result.synced.push({ id, appId: imported.data.appId, created: imported.data.created });
	}
	if (skipped > 0) result.skipped = skipped;
	return result;
}

/** Handles one popup request. Save, Fill and the local vault never need a Pluto account or the network. */
export function createMessageHandler(deps: MessageHandlerDeps): (request: ExtensionRequest) => Promise<ExtensionResponse> {
	const { storage } = deps;
	const client = new PlutoClient(deps.fetchImpl, undefined, deps.sessionStorage);
	const loadMapsFn = deps.loadMaps ?? loadPlatformMaps;
	const maps = (config: ExtensionConfig, forceRefresh?: boolean) =>
		loadMapsFn({ apiOrigin: config.apiOrigin, storage, forceRefresh, fetchImpl: deps.fetchImpl });
	const vault = new LocalVault(storage);
	const hints = new HintGate(storage);

	return async (request) => {
		const config = await loadExtensionConfig(storage);
		const offerHints = async (candidates: ReadonlyArray<PlutoHint | null>) =>
			hints.offer((await maps(config)).limits, candidates, { connected: isConnected(config) }).catch((): PlutoHint[] => []);

		switch (request.type) {
			case 'GET_CONFIG':
				return { ok: true, config: configView(config) };

			case 'SET_API_ORIGIN': {
				try {
					const updated = await saveExtensionConfig(storage, { apiOrigin: request.apiOrigin });
					if (updated.apiOrigin !== config.apiOrigin) {
						await client.forget();
						await storage.remove(PLATFORM_MAPS_STORAGE_KEY).catch(() => undefined);
					}
					return { ok: true, config: configView(updated) };
				} catch (error) {
					return {
						ok: false,
						error: error instanceof Error ? error.message : '주소를 저장하지 못했어요.',
					};
				}
			}

			case 'CONNECT_PLUTO': {
				const key = request.key.trim();
				if (!isValidExtensionKey(key)) {
					return { ok: false, error: '확장 키 형식이 아니에요. 플루토에서 받은 키를 그대로 붙여 넣어 주세요.' };
				}
				await client.forget();
				const verified = await client.verify({ apiOrigin: config.apiOrigin, extensionKey: key });
				if (!verified.ok) return { ok: false, error: verified.error };
				return { ok: true, config: configView(await saveExtensionConfig(storage, { extensionKey: key })) };
			}

			case 'DISCONNECT_PLUTO': {
				const revoked = isConnected(config)
					? await revokeExtensionKey(client, config).then((res) => res.ok && res.data.revoked, () => false)
					: false;
				await client.forget();
				return { ok: true, config: configView(await saveExtensionConfig(storage, { extensionKey: null })), revoked };
			}

			case 'GET_PLATFORM_MAPS': {
				const loaded = await maps(config, request.forceRefresh);
				return { ok: true, maps: loaded.platforms, version: loaded.version, source: loaded.source };
			}

			case 'INSPECT_ACTIVE_TAB': {
				const loaded = await maps(config);
				const savedAutoMappingsByScope = toSlotsByScope(await loadAutoDetectMappings(storage));
				try {
					const res = await deps.runInActiveTab({
						action: 'inspect',
						maps: loaded.platforms,
						savedAutoMappingsByScope,
					});
					if (!res.ok) return { ok: false, error: res.error, ...(res.busy ? { busy: true } : {}) };
					if (res.action !== 'inspect') return { ok: false, error: '응답 형식이 올바르지 않아요.' };
					return { ok: true, inspection: res.inspection };
				} catch {
					return { ok: false, error: '현재 탭을 읽을 수 없어요. 제작/편집 페이지를 새로고침한 뒤 다시 눌러 주세요.' };
				}
			}

			case 'EXTRACT_ACTIVE_TAB': {
				const loaded = await maps(config);
				const savedAutoMappingsByScope = toSlotsByScope(await loadAutoDetectMappings(storage));
				try {
					const res = await deps.runInActiveTab({
						action: 'extract',
						maps: loaded.platforms,
						savedAutoMappingsByScope,
					});
					if (!res.ok) return { ok: false, error: res.error, ...(res.busy ? { busy: true } : {}) };
					if (res.action !== 'extract') return { ok: false, error: '응답 형식이 올바르지 않아요.' };
					return { ok: true, extraction: res.extraction };
				} catch {
					return { ok: false, error: '현재 탭에서 필드를 가져오지 못했어요.' };
				}
			}

			case 'FILL_ACTIVE_TAB': {
				const loaded = await maps(config);
				const savedAutoMappingsByScope = toSlotsByScope(await loadAutoDetectMappings(storage));
				const { inspection, res } = await hints.during(async () => {
					const inspected = await deps
						.runInActiveTab({ action: 'inspect', maps: loaded.platforms, savedAutoMappingsByScope })
						.catch(() => null);
					const filled = await deps
						.runInActiveTab({
							action: 'fill',
							maps: loaded.platforms,
							savedAutoMappingsByScope,
							spec: request.spec,
							...(request.overrides ? { overrides: request.overrides } : {}),
							...(request.lorebook ? { lorebook: request.lorebook } : {}),
							...(request.lorebookOverLimit ? { lorebookOverLimit: request.lorebookOverLimit } : {}),
							...(request.toast ? { toast: request.toast } : {}),
						})
						.catch((): PageRunnerResponse | null => null);
					return { inspection: inspected?.ok && inspected.action === 'inspect' ? inspected.inspection : null, res: filled };
				});
				if (!res) return { ok: false, error: '현재 탭에 내용을 채우지 못했어요.' };
				if (!res.ok) return { ok: false, error: res.error, ...(res.busy ? { busy: true } : {}) };
				if (res.action !== 'fill') return { ok: false, error: '응답 형식이 올바르지 않아요.' };

				const candidates: Array<PlutoHint | null> = [];
				if (inspection?.supported) {
					const targetMap = inspection.platformId
						? loaded.platforms.find((m) => m.id === inspection.platformId)
						: undefined;
					const report = evaluateCompatibility(request.spec, inspection.fields, {
						platformId: inspection.platformId,
						targetMap,
					});
					candidates.push(...compatibilityHints(report, inspection.fields));
				}
				if (request.source === 'local') {
					const cartridge = request.cartridgeId ? await vault.get(request.cartridgeId) : null;
					if (cartridge) candidates.push(multiPlatformHint(cartridge, res.fillResult.platformId));
					if (res.fillResult.filled.length > 0) {
						candidates.push(await noteLocalFillSucceeded(storage, loaded.limits, await vault.usage()));
						if (request.cartridgeId) {
							const activeUrl = res.pageUrl ?? inspection?.url;
							await vault.recordActivity(request.cartridgeId, { ...(activeUrl ? { website: activeUrl } : {}), autofill: true }).catch(() => null);
						}
					}
				}
				return { ok: true, fillResult: res.fillResult, hints: await offerHints(candidates) };
			}

			case 'SHOW_PAGE_TOAST': {
				try {
					const res = await deps.runInActiveTab({ action: 'toast', toast: request.toast });
					return res.ok ? { ok: true, toastShown: true } : { ok: false, error: res.error };
				} catch {
					return { ok: false, error: '현재 탭에 결과를 띄우지 못했어요.' };
				}
			}

			case 'MOUNT_LOREBOOK_PICKER': {
				const entries = cartridgeLorebookEntries(request.spec);
				const active = deps.getActiveTab ? await deps.getActiveTab().catch(() => null) : null;
				// Where the field icon runs, its lorebook list takes over: the page focuses the editor and opens the list.
				if (active && deps.inlineHub?.has(active.tabId) && (await deps.inlineHub.focusLorebook(active.tabId))) {
					await clearArmedPickerTab(deps.sessionStorage, active.tabId);
					return { ok: true, pickerMounted: false, inlineList: true, remaining: entries.length, total: entries.length, reloadPersistent: false };
				}
				const loaded = await maps(config);
				const savedAutoMappingsByScope = toSlotsByScope(await loadAutoDetectMappings(storage));
				const cmd: PageRunnerCommand = {
					action: 'mountLorebookPicker',
					maps: loaded.platforms,
					savedAutoMappingsByScope,
					cartridgeName: request.cartridgeName,
					entries,
					autoRemount: false,
					reloadPersistent: Boolean(request.persistOnReload),
				};
				try {
					const res =
						active && deps.runInTab
							? await deps.runInTab(active.tabId, active.url, cmd)
							: await deps.runInActiveTab(cmd);
					if (!res.ok) return { ok: false, error: res.error, ...(res.busy ? { busy: true } : {}) };
					if (res.action !== 'mountLorebookPicker') return { ok: false, error: '응답 형식이 올바르지 않아요.' };
					let reloadPersistent = false;
					if (res.mounted && request.persistOnReload && active) {
						reloadPersistent = await saveArmedPickerTab(
							deps.sessionStorage,
							active.tabId,
							active.url,
							request.cartridgeName,
							entries,
							deps.now,
						);
					} else if (active) {
						await clearArmedPickerTab(deps.sessionStorage, active.tabId);
					}
					return {
						ok: true,
						pickerMounted: res.mounted,
						remaining: res.remaining,
						total: res.total,
						reloadPersistent,
					};
				} catch {
					return { ok: false, error: '이 페이지에 드롭다운 도우미를 띄우지 못했어요.' };
				}
			}

			case 'UNMOUNT_LOREBOOK_PICKER': {
				const active = deps.getActiveTab ? await deps.getActiveTab().catch(() => null) : null;
				if (active) await clearArmedPickerTab(deps.sessionStorage, active.tabId);
				try {
					const cmd: PageRunnerCommand = { action: 'unmountLorebookPicker' };
					const res =
						active && deps.runInTab
							? await deps.runInTab(active.tabId, active.url, cmd)
							: await deps.runInActiveTab(cmd);
					if (!res.ok) return { ok: false, error: res.error };
					return { ok: true, pickerUnmounted: true };
				} catch {
					return { ok: false, error: '드롭다운 도우미를 닫지 못했어요.' };
				}
			}

			case 'LIST_LOCAL_CARTRIDGES': {
				const [localCartridges, vaultFolders] = await Promise.all([vault.list(), vault.listFolders()]);
				const secondInstall = await noteDevice(storage, deps.syncStorage, (await maps(config)).limits).catch(() => null);
				return { ok: true, localCartridges, vaultFolders, connected: isConnected(config), hints: await offerHints([secondInstall]) };
			}

			case 'LIST_VAULT_FOLDERS':
				return { ok: true, vaultFolders: await vault.listFolders() };

			case 'CREATE_VAULT_FOLDER': {
				try {
					await vault.createFolder(request.name, request.color);
					return { ok: true, vaultFolders: await vault.listFolders() };
				} catch (error) {
					return { ok: false, error: errorMessage(error, '보관함을 만들지 못했어요.') };
				}
			}

			case 'RENAME_VAULT_FOLDER': {
				try {
					await vault.renameFolder(request.id, request.name);
					return { ok: true, vaultFolders: await vault.listFolders() };
				} catch (error) {
					return { ok: false, error: errorMessage(error, '보관함 이름을 바꾸지 못했어요.') };
				}
			}

			case 'DELETE_VAULT_FOLDER': {
				try {
					const vaultFolders = await vault.deleteFolder(request.id);
					return { ok: true, vaultFolders };
				} catch (error) {
					return { ok: false, error: errorMessage(error, '보관함을 삭제하지 못했어요.') };
				}
			}

			case 'SAVE_LOCAL_CARTRIDGE': {
				let localSaved: VaultWriteResult;
				try {
					localSaved = await hints.during(() =>
						vault.saveCapture(request.payload, request.cartridgeId, request.vaultId ? { vaultId: request.vaultId } : undefined),
					);
				} catch (error) {
					return { ok: false, error: errorMessage(error, '이 브라우저에 저장하지 못했어요.') };
				}
				const { cartridge } = localSaved;
				const edit = editInPlutoHint(
					cartridge.plutoAppId
						? { kind: 'pluto_app', appId: cartridge.plutoAppId }
						: { kind: 'local_cartridge', cartridgeId: cartridge.id },
				);
				const backup = vaultUsageHint((await maps(config)).limits, localSaved.usage);
				return { ok: true, localSaved, hints: await offerHints([edit, backup]) };
			}

			case 'SAVE_MANUAL_ITEM': {
				let localSaved: VaultWriteResult;
				try {
					localSaved = await hints.during(() => vault.saveManualItem(request.input));
				} catch (error) {
					return { ok: false, error: errorMessage(error, '항목을 저장하지 못했어요.') };
				}
				const backup = vaultUsageHint((await maps(config)).limits, localSaved.usage);
				return { ok: true, localSaved, hints: await offerHints([backup]) };
			}

			case 'GET_LOCAL_CARTRIDGE': {
				const cartridge = await vault.get(request.id);
				if (!cartridge) return { ok: false, error: '카트리지를 찾지 못했어요.' };
				return { ok: true, localSpec: localCartridgeToSpec(cartridge), localId: cartridge.id, localItem: cartridge };
			}

			case 'RENAME_LOCAL_CARTRIDGE': {
				try {
					await vault.rename(request.id, request.name);
					return { ok: true, localRenamed: await vault.list() };
				} catch (error) {
					return { ok: false, error: errorMessage(error, '이름을 바꾸지 못했어요.') };
				}
			}

			case 'UPDATE_LOCAL_CARTRIDGE': {
				if (!isCartridgeDraft(request.draft)) return { ok: false, error: '저장할 내용을 읽지 못했어요.' };
				try {
					const localItem = await vault.updateCartridge(request.id, request.draft);
					return { ok: true, localItem, localCartridges: await vault.list() };
				} catch (error) {
					return { ok: false, error: errorMessage(error, '카트리지를 저장하지 못했어요.') };
				}
			}

			case 'DUPLICATE_LOCAL_CARTRIDGE': {
				try {
					const { cartridge: localItem } = await vault.duplicate(request.id);
					return { ok: true, localItem, localCartridges: await vault.list() };
				} catch (error) {
					return { ok: false, error: errorMessage(error, '복제하지 못했어요.') };
				}
			}

			case 'SET_LOCAL_CARTRIDGE_PINNED': {
				if (typeof request.pinned !== 'boolean') return { ok: false, error: '고정 상태를 읽지 못했어요.' };
				try {
					const localItem = await vault.setPinned(request.id, request.pinned);
					return { ok: true, localItem, localCartridges: await vault.list() };
				} catch (error) {
					return { ok: false, error: errorMessage(error, '고정하지 못했어요.') };
				}
			}

			case 'MOVE_ITEM_TO_VAULT': {
				try {
					const localItem = await vault.moveToVault(request.id, request.vaultId);
					return { ok: true, localItem, localCartridges: await vault.list() };
				} catch (error) {
					return { ok: false, error: errorMessage(error, '보관함을 옮기지 못했어요.') };
				}
			}

			case 'TRASH_LOCAL_ITEM': {
				try {
					const localItem = await vault.trash(request.id);
					return { ok: true, localItem, localCartridges: await vault.list() };
				} catch (error) {
					return { ok: false, error: errorMessage(error, '휴지통으로 옮기지 못했어요.') };
				}
			}

			case 'RESTORE_LOCAL_ITEM': {
				try {
					const localItem = await vault.restore(request.id);
					return { ok: true, localItem, localCartridges: await vault.list() };
				} catch (error) {
					return { ok: false, error: errorMessage(error, '항목을 복원하지 못했어요.') };
				}
			}

			case 'DELETE_LOCAL_CARTRIDGE':
				return { ok: true, localDeleted: await vault.remove(request.id) };

			case 'RECORD_ITEM_ACTIVITY': {
				const updated = await vault.recordActivity(request.id, {
					...(request.website ? { website: request.website } : {}),
					...(request.autofill ? { autofill: true } : {}),
				});
				if (!updated) return { ok: false, error: '항목을 찾지 못했어요.' };
				return { ok: true, localItem: updated, localCartridges: await vault.list() };
			}

			case 'RESTORE_ITEM_REVISION': {
				try {
					const localItem = await vault.restoreRevision(request.id, request.revisionId);
					return { ok: true, localItem, localCartridges: await vault.list() };
				} catch (error) {
					return { ok: false, error: errorMessage(error, '이전 버전을 복원하지 못했어요.') };
				}
			}

			case 'FILL_ITEM_ACTIVE_TAB': {
				const item = await vault.get(request.id);
				if (!item) return { ok: false, error: '채울 항목을 찾지 못했어요.' };
				const kind = itemKind(item);
				if (kind !== 'persona' && kind !== 'usernote') {
					return { ok: false, error: '페르소나 또는 유저 노트만 채울 수 있어요.' };
				}
				let res: PageRunnerResponse;
				try {
					res = await deps.runInActiveTab({
						action: 'fill_item',
						kind,
						title: item.name,
						...(kind === 'persona' && item.persona ? { persona: item.persona } : {}),
						...(kind === 'usernote' && item.usernote ? { usernote: item.usernote } : {}),
						...(request.toast ? { toast: request.toast } : {}),
					});
				} catch {
					return { ok: false, error: '현재 탭에 내용을 채우지 못했어요.' };
				}
				if (!res.ok) return { ok: false, error: res.error, ...(res.busy ? { busy: true } : {}) };
				if (res.action !== 'fill_item') return { ok: false, error: '응답 형식이 올바르지 않아요.' };
				if (res.fillItemResult.filled.length > 0) {
					await vault
						.recordActivity(item.id, { ...(res.pageUrl ? { website: res.pageUrl } : {}), autofill: true })
						.catch(() => null);
				}
				return {
					ok: true,
					fillItemResult: res.fillItemResult,
					localCartridges: await vault.list(),
					...(res.pageUrl ? { pageUrl: res.pageUrl } : {}),
				};
			}

			case 'EXPORT_LOCAL_VAULT':
				return { ok: true, vaultJson: JSON.stringify(await vault.exportAll(), null, 2) };

			case 'IMPORT_LOCAL_VAULT': {
				let vaultImported: VaultImportResult;
				try {
					vaultImported = await vault.importAll(request.text);
				} catch (error) {
					return { ok: false, error: errorMessage(error, '백업을 가져오지 못했어요.') };
				}
				const backup = vaultUsageHint((await maps(config)).limits, vaultImported.usage);
				return { ok: true, vaultImported, hints: await offerHints([backup]) };
			}

			case 'LIST_CARTRIDGES':
				return { ok: true, cartridgesResult: await fetchCartridges(client, config) };

			case 'GET_CARTRIDGE_SPEC':
				return { ok: true, specResult: await fetchCartridgeSpec(client, config, request.appId) };

			case 'IMPORT_CARTRIDGE': {
				const importResult = await hints.during(() => importCartridgeToPluto(client, config, request.payload));
				const edit = importResult.ok ? editInPlutoHint({ kind: 'pluto_app', appId: importResult.data.appId }) : null;
				return { ok: true, importResult, hints: await offerHints([edit]) };
			}

			case 'SYNC_LOCAL_CARTRIDGES': {
				const explicitIds = Array.isArray(request.ids);
				const ids =
					request.ids ??
					(await vault.list())
						.filter((item) => itemKind(item) === 'cartridge' && !isTrashedItem(item))
						.map((item) => item.id);
				return { ok: true, syncResult: await syncToPluto(client, config, vault, ids, explicitIds, deps.sleep ?? defaultSleep) };
			}

			case 'PULL_PLUTO_CARTRIDGE': {
				const spec = await fetchCartridgeSpec(client, config, request.appId);
				if (!spec.ok) return { ok: true, pullResult: spec };
				try {
					const linked = (await vault.list()).find((item) => item.plutoAppId === request.appId);
					const saved = await vault.replaceFromPluto(
						{ sourcePlatform: linked?.sourcePlatform ?? 'unknown', fields: specToCartridgeFields(spec.data) },
						linked?.id,
					);
					const hash = await cartridgeSyncFingerprint(saved.cartridge);
					const cartridge = await vault.linkToPluto(saved.cartridge.id, request.appId, hash);
					return { ok: true, pullResult: { ok: true, data: { ...saved, cartridge } } };
				} catch (error) {
					return { ok: false, error: errorMessage(error, '이 브라우저에 저장하지 못했어요.') };
				}
			}

			case 'SAVE_AUTO_DETECT_MAPPING': {
				await saveDomainAutoDetectSlot(storage, request.scope, request.fingerprint, request.slot);
				return { ok: true, autoMappingsSaved: true };
			}

			case 'RESET_AUTO_DETECT_MAPPING': {
				await resetDomainAutoDetectScope(storage, request.scope);
				return { ok: true, autoMappingsSaved: true };
			}

			case 'EXPORT_AUTO_DETECT_MAPPINGS': {
				const exported = await exportAutoDetectMappings(storage, {
					...(request.scope ? { scope: request.scope } : {}),
					...(deps.now ? { now: deps.now } : {}),
				});
				return { ok: true, mappingsJson: exported.json, scopeCount: exported.scopeCount };
			}

			case 'IMPORT_AUTO_DETECT_MAPPINGS': {
				try {
					const mappingsImported = await importAutoDetectMappings(storage, request.text, deps.now);
					return { ok: true, mappingsImported };
				} catch (error) {
					return {
						ok: false,
						error: error instanceof Error ? error.message : '폼 매핑 파일을 가져오지 못했어요.',
					};
				}
			}

			case 'GET_INLINE_STATE':
			case 'SET_INLINE_ENABLED':
			case 'RESUME_SAVE_PROMPTS':
			case 'SET_INLINE_SITE_PAUSED':
			case 'SET_INLINE_AUTO_OPEN':
				return handleInlineRequest(deps.inlineSites, request);

			case 'INLINE_FILL': {
				if (!deps.inlineHub) return { ok: false, error: '이 브라우저에서는 칸 옆 아이콘을 쓸 수 없어요.' };
				const filled = await deps.inlineHub.fill({
					tabId: request.tabId,
					cartridgeId: request.cartridgeId,
					scope: request.scope,
					fieldKey: request.fieldKey ?? null,
				});
				return filled.ok ? { ok: true, inlineFilled: { name: filled.name, report: filled.report } } : filled;
			}
		}
	};
}

type InlineRequest = Extract<
	ExtensionRequest,
	{ type: 'GET_INLINE_STATE' | 'SET_INLINE_ENABLED' | 'RESUME_SAVE_PROMPTS' | 'SET_INLINE_SITE_PAUSED' | 'SET_INLINE_AUTO_OPEN' }
>;

async function handleInlineRequest(sites: InlineSites | undefined, request: InlineRequest): Promise<ExtensionResponse> {
	if (!sites) return { ok: false, error: '이 브라우저에서는 칸 옆 아이콘을 쓸 수 없어요.' };
	try {
		switch (request.type) {
			case 'GET_INLINE_STATE':
				break;
			case 'SET_INLINE_ENABLED':
				await sites.setEnabled(request.enabled);
				break;
			case 'RESUME_SAVE_PROMPTS':
			case 'SET_INLINE_SITE_PAUSED': {
				const origin = inlineOriginFromUrl(request.origin);
				if (!origin) return { ok: false, error: '웹 페이지 주소에서만 켤 수 있어요.' };
				if (request.type === 'RESUME_SAVE_PROMPTS') await sites.setNoAsk(origin, false);
				else await sites.setPaused(origin, request.paused);
				break;
			}
			case 'SET_INLINE_AUTO_OPEN':
				await sites.setAutoOpen(request.autoOpen);
				break;
		}
		return { ok: true, inline: await sites.state() };
	} catch (error) {
		return { ok: false, error: errorMessage(error, '칸 옆 아이콘 설정을 바꾸지 못했어요.') };
	}
}

if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
	const bgStorage = getStorage();
	// The vault never reaches page-side scripts: the inline content script asks the worker for what it may show.
	void (chrome.storage.local as { setAccessLevel?(options: { accessLevel: 'TRUSTED_CONTEXTS' }): Promise<void> })
		.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' })
		?.catch(() => undefined);
	const inlineSites = chromeInlineSites();
	const saveStages = sessionSaveStages(chrome.storage.session);
	const inlineSave = inlineSites ? chromeInlineSave(bgStorage, inlineSites, saveStages) : undefined;
	const inlineHub = inlineSites ? chromeInlineHub(bgStorage, inlineSites, inlineSave) : undefined;
	const handleExtensionMessage = createMessageHandler({
		inlineSites,
		inlineHub,
		storage: bgStorage,
		syncStorage: {
			get: (keys) => chrome.storage.sync.get(keys),
			set: (items) => chrome.storage.sync.set(items),
		},
		sessionStorage: chrome.storage.session,
		runInActiveTab,
		getActiveTab,
		runInTab,
	});
	chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
		// The page's form-change note is for an open side panel; the worker neither answers nor acts on it.
		if (isPageFormChangedMessage(message)) return false;
		if (!isTrustedExtensionSender(sender, chrome.runtime.id)) {
			sendResponse({ ok: false, error: '허용되지 않은 요청 출처예요.' });
			return false;
		}
		void handleExtensionMessage(message)
			.then(sendResponse)
			.catch((error: unknown) => {
				sendResponse({
					ok: false,
					error: error instanceof Error ? error.message : '알 수 없는 오류가 발생했어요.',
				});
			});
		return true;
	});
	chrome.tabs?.onUpdated?.addListener((tabId, changeInfo, tab) => {
		if (changeInfo.status !== 'complete' || !tab.url) return;
		void handleArmedTabUpdated(tabId, tab.url, {
			storage: bgStorage,
			sessionStorage: chrome.storage.session,
			runInTab,
		});
		// A save on the previous page waits to be offered on this one.
		void inlineSave?.onTabLoaded(tabId).catch(() => undefined);
	});
	chrome.tabs?.onRemoved?.addListener((tabId) => {
		void handleArmedTabRemoved(tabId, chrome.storage.session);
		void saveStages.delete(tabId).catch(() => undefined);
	});
	if (inlineSites) {
		chrome.runtime.onStartup?.addListener(() => void inlineSites.migrate().catch(() => undefined));
		chrome.runtime.onInstalled?.addListener(
			() =>
				void inlineSites
					.migrate()
					.then(() => inlineSites.injectOpenTabs())
					.catch(() => undefined),
		);
	}
	if (inlineHub) {
		chrome.runtime.onConnect?.addListener((port) => void inlineHub.accept(port).catch(() => port.disconnect()));
		// A page learns of a new switch value or an emptied vault at once; nothing it is sent names a cartridge.
		chrome.storage.onChanged?.addListener((changes, area) => {
			if (area !== 'local' || !(VAULT_INDEX_KEY in changes || INLINE_SETTINGS_KEY in changes)) return;
			void inlineHub.refreshConfig().catch(() => undefined);
		});
	}
}

/**
 * The in-page icon's ports, with the config every page is sent (public maps, the switch and the vault's size) and the
 * rows only the list frame is sent.
 */
function chromeInlineHub(storage: VaultStorage, sites: InlineSites, save: InlineSaveHub | undefined): InlineHub {
	const vault = new LocalVault(storage);
	const platformMaps = async () => (await loadPlatformMaps({ apiOrigin: (await loadExtensionConfig(storage)).apiOrigin, storage })).platforms;
	const cartridges = async () => (await vault.list()).filter((item) => itemKind(item) === 'cartridge' && !isTrashedItem(item));
	const config = async (): Promise<InlineConfig> => {
		const [maps, mappings, settings, items] = await Promise.all([
			platformMaps(),
			loadAutoDetectMappings(storage),
			readInlineSettings(storage),
			cartridges(),
		]);
		return {
			maps,
			savedAutoMappingsByScope: toSlotsByScope(mappings),
			autoOpen: settings.autoOpen,
			cartridges: items.length,
		};
	};
	const rows = async (field: InlineListField, source: InlineFillSource, boxes?: import('./inlineProtocol').InlineBox[]): Promise<InlineListRow[]> => {
		const [maps, items] = await Promise.all([platformMaps(), cartridges()]);
		const loaded = await Promise.all(items.map((item) => vault.get(item.id)));
		return listRows({ cartridges: loaded.filter((item): item is LocalCartridge => item !== null), maps, field, source, boxes });
	};
	const loreRows = async (onPage: InlineLoreSignature[]): Promise<InlineLoreCartridge[]> => {
		const loaded = await Promise.all((await cartridges()).map((item) => vault.get(item.id)));
		const sources = loaded
			.filter((item): item is LocalCartridge => item !== null)
			.map((item) => ({ id: item.id, name: item.name, entries: cartridgeLorebookEntries(localCartridgeToSpec(item)) }));
		return loreCartridges(sources, onPage);
	};
	return new InlineHub({ runtimeId: chrome.runtime.id, storage, config, vault, rows, loreRows, sites, openPanel: chromeOpenPanel, save });
}

function chromeOpenPanel(windowId: number | null, selectedId?: string): Promise<void> {
	return openPanelOrTab(chrome, windowId, selectedId);
}

const SAVE_STAGE_PREFIX = 'pluto_inline_stage_';

/** Staged forms per tab in session storage: they outlive a page that navigates and the worker going to sleep. */
function sessionSaveStages(session: SessionTokenStorage | undefined): SaveStageStore {
	const store = session as unknown as
		| { get(key: string): Promise<Record<string, unknown>>; set(items: Record<string, unknown>): Promise<void>; remove(key: string): Promise<void> }
		| undefined;
	return {
		async get(tabId) {
			if (!store) return null;
			const value = (await store.get(`${SAVE_STAGE_PREFIX}${tabId}`))[`${SAVE_STAGE_PREFIX}${tabId}`];
			return value && typeof value === 'object' ? (value as SaveStage) : null;
		},
		async set(tabId, stage) {
			await store?.set({ [`${SAVE_STAGE_PREFIX}${tabId}`]: stage });
		},
		async delete(tabId) {
			await store?.remove(`${SAVE_STAGE_PREFIX}${tabId}`);
		},
	};
}

/** The save prompt's background end over the vault, the settings and the tabs. */
function chromeInlineSave(storage: VaultStorage, sites: InlineSites, stages: SaveStageStore): InlineSaveHub {
	const vault = new LocalVault(storage);
	return new InlineSaveHub({
		runtimeId: chrome.runtime.id,
		storage,
		stages,
		async candidates() {
			const items = (await vault.list()).filter((item) => itemKind(item) === 'cartridge' && !isTrashedItem(item));
			const loaded = await Promise.all(items.map((item) => vault.get(item.id)));
			return loaded
				.filter((item): item is LocalCartridge => item !== null)
				.map((item) => ({
					id: item.id,
					name: item.name,
					...(item.websites ? { websites: item.websites } : {}),
					...(item.sourceUrl ? { sourceUrl: item.sourceUrl } : {}),
					fields: item.fields,
				}));
		},
		async save(payload, cartridgeId) {
			const saved = await vault.saveCapture(payload, cartridgeId ?? undefined);
			return { id: saved.cartridge.id };
		},
		async rename(id, name) {
			await vault.rename(id, name);
		},
		setNoAsk: (origin) => sites.setNoAsk(origin, true),
		async openItem(id, windowId, opened) {
			await storage.set({ [OPEN_ITEM_PREF]: { id, at: Date.now() } });
			if (!opened) await chromeOpenPanel(windowId, id);
		},
		async signal(tabId) {
			const message: InlineSignalMessage = { type: INLINE_PROMPT_MESSAGE, origin: null };
			await (chrome.tabs as unknown as { sendMessage(tabId: number, message: unknown): Promise<unknown> }).sendMessage(tabId, message);
		},
	});
}

/** The icon's settings over the real chrome APIs. */
function chromeInlineSites(): InlineSites | undefined {
	const { scripting, tabs } = chrome as unknown as Partial<InlineChromeApi>;
	if (!scripting || !tabs?.sendMessage) return undefined;
	return new InlineSites({ storage: getStorage(), scripting, tabs });
}
