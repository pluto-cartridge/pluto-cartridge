/**
 * Platform form maps for the extension: the server's maps (shared/extension/platformMaps.ts) are built in as the
 * offline default, refreshed from GET /api/extension/platform-maps with a 1-hour chrome.storage.local cache.
 * Remote maps can add never-click selectors but never remove the safety floor.
 */

import { PLATFORM_FORM_MAPS, PLATFORM_MAPS_VERSION, findPlatformMapByUrl as findSharedMapByUrl } from '../shared/extension/platformMaps';
import { isExtensionPlatformId } from '../shared/extension/types';
import { resolveExtensionLimits } from '../shared/extension/limits';
import { isPlutoHost } from './plutoOrigin';
import type {
	ChipFieldMap,
	CollectionFieldSpec,
	CollectionRowsMap,
	ExtensionLimits,
	ExtensionPlatformId,
	LorebookRowsButton,
	LorebookRowsMap,
	PlatformFormMap,
	PlatformMapsResponse,
} from './types';

type PlatformFormTab = PlatformFormMap['tabs'][number];

export const BUILTIN_PLATFORM_MAPS_VERSION = PLATFORM_MAPS_VERSION;
export const PLATFORM_MAPS_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
export const PLATFORM_MAPS_STALE_MAX_AGE_MS = 24 * 60 * 60 * 1000; // 24 hours
export const PLATFORM_MAPS_STORAGE_KEY = 'pluto_platform_maps_cache_v1';

/**
 * Safety floor: selectors that must never be clicked on any platform.
 * Even if a remote map omits them, mergePlatformMapsWithSafety keeps them enforced.
 */
export const GLOBAL_NEVER_CLICK_SELECTORS: readonly string[] = [
	'button[type="submit"]',
	'input[type="submit"]',
	'[data-action="publish"]',
	'[data-action="register"]',
	'[data-action="submit"]',
	'[data-action="complete"]',
];

export const BUILTIN_PLATFORM_MAPS: readonly PlatformFormMap[] = PLATFORM_FORM_MAPS;

/**
 * Matches a browser tab URL against known platform form maps.
 * Returns null for Pluto itself, non-web schemes, or unrelated URLs.
 */
export function findPlatformMapByUrl(
	rawUrl: string,
	maps: readonly PlatformFormMap[] = BUILTIN_PLATFORM_MAPS,
): PlatformFormMap | null {
	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch {
		return null;
	}
	if (parsed.protocol !== 'https:') return null;
	const host = parsed.hostname.toLowerCase();
	// Pluto's own pages are never a form target.
	if (isPlutoHost(host)) return null;
	return findSharedMapByUrl(rawUrl, maps);
}

export function getBuiltinPlatformMap(id: ExtensionPlatformId): PlatformFormMap {
	const found = BUILTIN_PLATFORM_MAPS.find((m) => m.id === id);
	if (!found) {
		throw new Error(`Unknown platform map id: ${id}`);
	}
	return found;
}

export interface StorageLike {
	get(keys: string | string[]): Promise<Record<string, unknown>>;
	set(items: Record<string, unknown>): Promise<void>;
}

interface CachedPlatformMaps {
	apiOrigin?: string;
	version: string;
	fetchedAt: number;
	platforms: PlatformFormMap[];
	limits?: Partial<ExtensionLimits>;
}

function hasValidMapShape(value: unknown): value is PlatformFormMap {
	if (!value || typeof value !== 'object') return false;
	const candidate = value as Partial<PlatformFormMap>;
	return (
		typeof candidate.id === 'string' &&
		typeof candidate.displayName === 'string' &&
		Array.isArray(candidate.hostPatterns) &&
		Array.isArray(candidate.createUrlPatterns) &&
		Array.isArray(candidate.tabs)
	);
}

function isValidPlatformMap(value: unknown): value is PlatformFormMap {
	return hasValidMapShape(value) && isExtensionPlatformId(value.id);
}

const MAP_VERSION_RE = /^(\d{4})-(\d{2})-(\d{2})\.(\d+)$/;

/** Compares `YYYY-MM-DD.N` map versions; invalid versions sort below valid ones so downgrades fail closed. */
export function compareMapVersions(a: string, b: string): number {
	const parse = (raw: string): [number, number, number, number] | null => {
		const m = MAP_VERSION_RE.exec(raw.trim());
		if (!m) return null;
		return [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
	};
	const pa = parse(a);
	const pb = parse(b);
	if (!pa && !pb) return 0;
	if (!pa) return -1;
	if (!pb) return 1;
	for (let i = 0; i < 4; i += 1) {
		if (pa[i]! !== pb[i]!) return pa[i]! < pb[i]! ? -1 : 1;
	}
	return 0;
}

function hasButtonTextAnchor(btn: LorebookRowsButton): boolean {
	return Boolean(
		btn.text !== undefined ||
			btn.textContains !== undefined ||
			btn.ariaLabel !== undefined ||
			btn.ariaLabelEndsWith !== undefined,
	);
}

function anchorButton(remoteBtn: LorebookRowsButton | undefined, builtinBtn: LorebookRowsButton): LorebookRowsButton {
	// Text/aria-less buttons (e.g. positional nth icon buttons) keep their selector locked to built-in so remote cannot aim elsewhere.
	const allowRemoteSelector = hasButtonTextAnchor(builtinBtn);
	const selector =
		allowRemoteSelector && typeof remoteBtn?.selector === 'string' && remoteBtn.selector.trim()
			? remoteBtn.selector
			: builtinBtn.selector;
	return {
		...(builtinBtn.text !== undefined ? { text: builtinBtn.text } : {}),
		...(builtinBtn.textContains !== undefined ? { textContains: builtinBtn.textContains } : {}),
		...(builtinBtn.ariaLabel !== undefined ? { ariaLabel: builtinBtn.ariaLabel } : {}),
		...(builtinBtn.ariaLabelEndsWith !== undefined ? { ariaLabelEndsWith: builtinBtn.ariaLabelEndsWith } : {}),
		...(selector !== undefined ? { selector } : {}),
		...(builtinBtn.nth !== undefined ? { nth: builtinBtn.nth } : {}),
		...(builtinBtn.pointerDown !== undefined ? { pointerDown: builtinBtn.pointerDown } : {}),
	};
}

function anchorOptionalButton(
	remoteBtn: LorebookRowsButton | undefined,
	builtinBtn: LorebookRowsButton | undefined,
): LorebookRowsButton | undefined {
	return builtinBtn ? anchorButton(remoteBtn, builtinBtn) : undefined;
}

function parseOptionalPositiveInt(value: unknown, fallback: number | null | undefined): number | null | undefined {
	if (value === null) return null;
	if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value;
	return fallback;
}

function sanitizeRemoteChips(
	remoteChips: ChipFieldMap | undefined,
	builtinChips: ChipFieldMap | undefined,
): ChipFieldMap | undefined {
	if (!remoteChips || !builtinChips) return undefined;
	const maxChips = parseOptionalPositiveInt(remoteChips.maxChips, builtinChips.maxChips);
	const maxTagChars = parseOptionalPositiveInt(remoteChips.maxTagChars, builtinChips.maxTagChars);
	return {
		containerDepth: builtinChips.containerDepth,
		...(builtinChips.containerSelector !== undefined ? { containerSelector: builtinChips.containerSelector } : {}),
		chipSelector: builtinChips.chipSelector,
		...(builtinChips.chipTextSelector !== undefined ? { chipTextSelector: builtinChips.chipTextSelector } : {}),
		...(builtinChips.removeSelector !== undefined ? { removeSelector: builtinChips.removeSelector } : {}),
		...(builtinChips.chipPrefix !== undefined ? { chipPrefix: builtinChips.chipPrefix } : {}),
		...(maxChips !== undefined ? { maxChips } : {}),
		...(maxTagChars !== undefined ? { maxTagChars } : {}),
	};
}

function sanitizeRemoteRows(
	remoteRows: LorebookRowsMap | undefined,
	builtinRows: LorebookRowsMap | undefined,
): LorebookRowsMap | undefined {
	if (!remoteRows || !builtinRows) return undefined;
	const titleEdit = anchorOptionalButton(remoteRows.titleEdit, builtinRows.titleEdit);
	const titleConfirm = anchorOptionalButton(remoteRows.titleConfirm, builtinRows.titleConfirm);
	const keywordAdd = anchorOptionalButton(remoteRows.keywordAdd, builtinRows.keywordAdd);
	const openMarker = anchorOptionalButton(remoteRows.openMarker, builtinRows.openMarker);
	const expand = anchorOptionalButton(remoteRows.expand, builtinRows.expand);
	const collapse = anchorOptionalButton(remoteRows.collapse, builtinRows.collapse);
	const removeMenu = anchorOptionalButton(remoteRows.removeMenu, builtinRows.removeMenu);
	const add = anchorOptionalButton(remoteRows.add, builtinRows.add);
	const remove = anchorOptionalButton(remoteRows.remove, builtinRows.remove);
	const dialogConfirm = anchorOptionalButton(remoteRows.dialogConfirm, builtinRows.dialogConfirm);
	const trigger = builtinRows.trigger
		? {
				basicTab: anchorButton(remoteRows.trigger?.basicTab, builtinRows.trigger.basicTab),
				advancedTab: anchorButton(remoteRows.trigger?.advancedTab, builtinRows.trigger.advancedTab),
				always: anchorButton(remoteRows.trigger?.always, builtinRows.trigger.always),
				selectedClass: builtinRows.trigger.selectedClass,
			}
		: undefined;
	const alwaysSwitchToggle = anchorOptionalButton(remoteRows.alwaysSwitch?.toggle, builtinRows.alwaysSwitch?.toggle);
	const alwaysSwitch = builtinRows.alwaysSwitch
		? {
				...(alwaysSwitchToggle ? { toggle: alwaysSwitchToggle } : {}),
				switchSelector: builtinRows.alwaysSwitch.switchSelector,
			}
		: undefined;
	const rLim = remoteRows.limits && typeof remoteRows.limits === 'object' ? remoteRows.limits : undefined;
	const limits: LorebookRowsMap['limits'] = {
		maxEntries: parseOptionalPositiveInt(rLim?.maxEntries, builtinRows.limits.maxEntries) ?? null,
		maxContentChars: parseOptionalPositiveInt(rLim?.maxContentChars, builtinRows.limits.maxContentChars) ?? null,
		maxKeywords: parseOptionalPositiveInt(rLim?.maxKeywords, builtinRows.limits.maxKeywords) ?? null,
		maxKeywordChars: parseOptionalPositiveInt(rLim?.maxKeywordChars, builtinRows.limits.maxKeywordChars) ?? null,
		...(builtinRows.limits.capacitySelector !== undefined
			? { capacitySelector: builtinRows.limits.capacitySelector }
			: {}),
	};
	return {
		layout: builtinRows.layout,
		rootSelector: builtinRows.rootSelector,
		rowSelector: builtinRows.rowSelector,
		...(builtinRows.rowMarkerSelector !== undefined ? { rowMarkerSelector: builtinRows.rowMarkerSelector } : {}),
		...(builtinRows.openSelector !== undefined ? { openSelector: builtinRows.openSelector } : {}),
		...(builtinRows.itemNameSelector !== undefined ? { itemNameSelector: builtinRows.itemNameSelector } : {}),
		...(builtinRows.headerChildIndex !== undefined ? { headerChildIndex: builtinRows.headerChildIndex } : {}),
		...(expand ? { expand } : {}),
		...(collapse ? { collapse } : {}),
		contentSelector: builtinRows.contentSelector,
		titleSelector: builtinRows.titleSelector,
		...(builtinRows.titleStripSelector !== undefined ? { titleStripSelector: builtinRows.titleStripSelector } : {}),
		...(builtinRows.bookTitleSelector !== undefined ? { bookTitleSelector: builtinRows.bookTitleSelector } : {}),
		...(builtinRows.defaultTitlePattern !== undefined ? { defaultTitlePattern: builtinRows.defaultTitlePattern } : {}),
		...(builtinRows.keywordSelector !== undefined ? { keywordSelector: builtinRows.keywordSelector } : {}),
		...(builtinRows.keywordPrefix !== undefined ? { keywordPrefix: builtinRows.keywordPrefix } : {}),
		...(builtinRows.chipSelector !== undefined ? { chipSelector: builtinRows.chipSelector } : {}),
		...(builtinRows.chipContainerDepth !== undefined ? { chipContainerDepth: builtinRows.chipContainerDepth } : {}),
		...(builtinRows.chipTextSelector !== undefined ? { chipTextSelector: builtinRows.chipTextSelector } : {}),
		...(builtinRows.chipPrefix !== undefined ? { chipPrefix: builtinRows.chipPrefix } : {}),
		...(add ? { add } : {}),
		...(remove ? { remove } : {}),
		...(removeMenu ? { removeMenu } : {}),
		...(builtinRows.dialogSelector !== undefined && dialogConfirm !== undefined
			? { dialogSelector: builtinRows.dialogSelector, dialogConfirm }
			: {}),
		...(openMarker ? { openMarker } : {}),
		...(titleEdit ? { titleEdit } : {}),
		...(titleConfirm ? { titleConfirm } : {}),
		...(keywordAdd ? { keywordAdd } : {}),
		...(trigger ? { trigger } : {}),
		...(alwaysSwitch ? { alwaysSwitch } : {}),
		...(builtinRows.draftForm ? { draftForm: { ...builtinRows.draftForm } } : {}),
		limits,
	};
}

function sanitizeRemoteCollection(
	remoteCol: CollectionRowsMap | undefined,
	builtinCol: CollectionRowsMap | undefined,
): CollectionRowsMap | undefined {
	if (!remoteCol || !builtinCol) return undefined;
	const remoteFields = Array.isArray(remoteCol.fields) ? remoteCol.fields : [];
	const fields: CollectionFieldSpec[] = builtinCol.fields.map((bf) => {
		const rf = remoteFields.find((item) => item && item.key === bf.key);
		const maxLength =
			rf && rf.maxLength !== undefined ? parseOptionalPositiveInt(rf.maxLength, bf.maxLength) : bf.maxLength;
		return {
			key: bf.key,
			label: bf.label,
			selector: bf.selector,
			...(bf.fallbackSelector !== undefined ? { fallbackSelector: bf.fallbackSelector } : {}),
			...(bf.readSelector !== undefined ? { readSelector: bf.readSelector } : {}),
			...(bf.stripSelector !== undefined ? { stripSelector: bf.stripSelector } : {}),
			...(maxLength !== undefined ? { maxLength } : {}),
			...(bf.nth !== undefined ? { nth: bf.nth } : {}),
			...(bf.preserveWhitespace !== undefined ? { preserveWhitespace: bf.preserveWhitespace } : {}),
		};
	});
	const openMarker = anchorOptionalButton(remoteCol.openMarker, builtinCol.openMarker);
	const expand = anchorOptionalButton(remoteCol.expand, builtinCol.expand);
	const collapse = anchorOptionalButton(remoteCol.collapse, builtinCol.collapse);
	const modalConfirm = anchorOptionalButton(remoteCol.modalConfirm, builtinCol.modalConfirm);
	const modalCancel = anchorOptionalButton(remoteCol.modalCancel, builtinCol.modalCancel);
	const editButton = anchorOptionalButton(remoteCol.editButton, builtinCol.editButton);
	const tabLandmark = anchorOptionalButton(remoteCol.tabLandmark, builtinCol.tabLandmark);
	const removeMenu = anchorOptionalButton(remoteCol.removeMenu, builtinCol.removeMenu);
	const dialogConfirm = anchorOptionalButton(remoteCol.dialogConfirm, builtinCol.dialogConfirm);
	const maxItems = parseOptionalPositiveInt(remoteCol.limits?.maxItems, builtinCol.limits.maxItems);
	return {
		layout: builtinCol.layout,
		rootSelector: builtinCol.rootSelector,
		add: anchorButton(remoteCol.add, builtinCol.add),
		rowSelector: builtinCol.rowSelector,
		...(builtinCol.rowMarkerSelector !== undefined ? { rowMarkerSelector: builtinCol.rowMarkerSelector } : {}),
		...(builtinCol.insertPosition !== undefined ? { insertPosition: builtinCol.insertPosition } : {}),
		...(builtinCol.openSelector !== undefined ? { openSelector: builtinCol.openSelector } : {}),
		...(builtinCol.openNth !== undefined ? { openNth: builtinCol.openNth } : {}),
		...(openMarker ? { openMarker } : {}),
		...(builtinCol.itemNameSelector !== undefined ? { itemNameSelector: builtinCol.itemNameSelector } : {}),
		...(builtinCol.headerChildIndex !== undefined ? { headerChildIndex: builtinCol.headerChildIndex } : {}),
		...(expand ? { expand } : {}),
		...(collapse ? { collapse } : {}),
		...(builtinCol.modalSelector !== undefined ? { modalSelector: builtinCol.modalSelector } : {}),
		...(modalConfirm ? { modalConfirm } : {}),
		...(modalCancel ? { modalCancel } : {}),
		...(editButton ? { editButton } : {}),
		...(tabLandmark ? { tabLandmark } : {}),
		fields,
		...(builtinCol.defaultValuePattern !== undefined ? { defaultValuePattern: builtinCol.defaultValuePattern } : {}),
		remove: anchorButton(remoteCol.remove, builtinCol.remove),
		...(builtinCol.removeInRow !== undefined ? { removeInRow: builtinCol.removeInRow } : {}),
		...(removeMenu ? { removeMenu } : {}),
		...(builtinCol.dialogSelector !== undefined && dialogConfirm !== undefined
			? { dialogSelector: builtinCol.dialogSelector, dialogConfirm }
			: {}),
		...(builtinCol.undoManual !== undefined ? { undoManual: builtinCol.undoManual } : {}),
		...(builtinCol.readOnlyUrlPattern !== undefined ? { readOnlyUrlPattern: builtinCol.readOnlyUrlPattern } : {}),
		limits: { maxItems: maxItems ?? null },
	};
}

/**
 * Anchors remote tabs/fields to the built-in definitions: remote cannot add or remove tabs/fields, cannot inject
 * structural/click selectors (`rootSelector`, `rowSelector`, `openSelector`, `dialogSelector`, chip/keyword inputs,
 * or textless button selectors), and may only update value field CSS selectors and positive limits.
 */
function sanitizeRemoteTabs(
	remoteTabs: readonly PlatformFormTab[],
	builtinTabs: readonly PlatformFormTab[],
): PlatformFormTab[] {
	const remoteById = new Map(remoteTabs.filter((t) => t && typeof t.id === 'string').map((t) => [t.id, t]));
	return builtinTabs.map((builtinTab) => {
		const remoteTab = remoteById.get(builtinTab.id);
		const remoteFields = Array.isArray(remoteTab?.fields) ? remoteTab.fields : [];
		return {
			...builtinTab,
			fields: builtinTab.fields.map((builtinField) => {
				const remoteField = remoteFields.find(
					(item) => item && typeof item.key === 'string' && item.key === builtinField.key,
				);
				const rows = sanitizeRemoteRows(remoteField?.rows, builtinField.rows);
				const chips = sanitizeRemoteChips(remoteField?.chips, builtinField.chips);
				const collection = sanitizeRemoteCollection(remoteField?.collection, builtinField.collection);
				const validSelectors =
					!builtinField.chips &&
					remoteField &&
					Array.isArray(remoteField.selectors) &&
					remoteField.selectors.length > 0 &&
					remoteField.selectors.length <= 20 &&
					remoteField.selectors.every((s) => typeof s === 'string' && s.trim().length > 0)
						? remoteField.selectors
						: builtinField.selectors;
				return {
					...builtinField,
					selectors: validSelectors,
					...(rows ? { rows } : {}),
					...(chips ? { chips } : {}),
					...(collection ? { collection } : {}),
				};
			}),
		};
	});
}

/**
 * Merges remote maps with built-in defaults while keeping hostPatterns, createUrlPatterns, neverClickSelectors,
 * and rows button texts/layouts anchored to the built-in definitions so remote maps cannot widen attack surface.
 */
export function mergePlatformMapsWithSafety(
	remotePlatforms: readonly PlatformFormMap[],
	builtins: readonly PlatformFormMap[] = BUILTIN_PLATFORM_MAPS,
): PlatformFormMap[] {
	const byId = new Map<string, PlatformFormMap>();
	for (const builtin of builtins) {
		byId.set(builtin.id, {
			...builtin,
			neverClickSelectors: Array.from(new Set([...GLOBAL_NEVER_CLICK_SELECTORS, ...builtin.neverClickSelectors])),
		});
	}
	for (const remote of remotePlatforms) {
		if (!hasValidMapShape(remote)) continue;
		const builtin = byId.get(remote.id);
		if (!builtin) continue;
		const mergedNeverClick = Array.from(
			new Set([
				...GLOBAL_NEVER_CLICK_SELECTORS,
				...builtin.neverClickSelectors,
				...(Array.isArray(remote.neverClickSelectors) ? remote.neverClickSelectors : []),
			]),
		);
		byId.set(remote.id, {
			...builtin,
			...(typeof remote.version === 'string' && remote.version.trim() ? { version: remote.version.trim() } : {}),
			tabs: sanitizeRemoteTabs(remote.tabs, builtin.tabs),
			neverClickSelectors: mergedNeverClick,
		});
	}
	return Array.from(byId.values());
}

function parseMapsApiResponse(body: unknown): (PlatformMapsResponse & { limits: ExtensionLimits }) | null {
	if (!body || typeof body !== 'object') return null;
	const record = body as Record<string, unknown>;
	const payload =
		record.success === true && record.data && typeof record.data === 'object'
			? (record.data as Record<string, unknown>)
			: record;
	const version = typeof payload.version === 'string' ? payload.version.trim() : '';
	if (!version || compareMapVersions(version, BUILTIN_PLATFORM_MAPS_VERSION) < 0) return null;
	if (!Array.isArray(payload.platforms)) return null;
	const valid = payload.platforms.filter(isValidPlatformMap);
	if (valid.length === 0) return null;
	return {
		version,
		platforms: mergePlatformMapsWithSafety(valid),
		limits: resolveExtensionLimits(payload.limits),
	};
}

export interface LoadPlatformMapsOptions {
	apiOrigin: string;
	storage?: StorageLike;
	fetchImpl?: typeof fetch;
	now?: () => number;
	forceRefresh?: boolean;
}

export interface LoadedPlatformMaps {
	version: string;
	platforms: PlatformFormMap[];
	/** Soft vault limits: the server's override when it sent one, otherwise the unlimited defaults. */
	limits: ExtensionLimits;
	source: 'cache' | 'remote' | 'builtin';
}

export async function loadPlatformMaps(options: LoadPlatformMapsOptions): Promise<LoadedPlatformMaps> {
	const now = options.now ?? (() => Date.now());
	const fetchImpl = options.fetchImpl ?? globalThis.fetch;

	const normalizedOrigin = options.apiOrigin.replace(/\/+$/, '');
	let cached: CachedPlatformMaps | null = null;
	if (options.storage) {
		try {
			const stored = await options.storage.get(PLATFORM_MAPS_STORAGE_KEY);
			const candidate = stored[PLATFORM_MAPS_STORAGE_KEY] as Partial<CachedPlatformMaps> | undefined;
			const ageMs = typeof candidate?.fetchedAt === 'number' ? now() - candidate.fetchedAt : Infinity;
			if (
				candidate &&
				candidate.apiOrigin === normalizedOrigin &&
				typeof candidate.version === 'string' &&
				compareMapVersions(candidate.version, BUILTIN_PLATFORM_MAPS_VERSION) >= 0 &&
				typeof candidate.fetchedAt === 'number' &&
				ageMs >= 0 &&
				ageMs < PLATFORM_MAPS_STALE_MAX_AGE_MS &&
				Array.isArray(candidate.platforms) &&
				candidate.platforms.length > 0
			) {
				cached = {
					apiOrigin: normalizedOrigin,
					version: candidate.version,
					fetchedAt: candidate.fetchedAt,
					platforms: mergePlatformMapsWithSafety(candidate.platforms),
					limits: resolveExtensionLimits(candidate.limits),
				};
				if (!options.forceRefresh && ageMs < PLATFORM_MAPS_CACHE_TTL_MS) {
					return {
						version: cached.version,
						platforms: cached.platforms,
						limits: resolveExtensionLimits(cached.limits),
						source: 'cache',
					};
				}
			}
		} catch {
			// Ignore storage read failure and proceed to remote / builtin.
		}
	}

	if (typeof fetchImpl === 'function') {
		try {
			const endpoint = `${normalizedOrigin}/api/extension/platform-maps`;
			const response = await fetchImpl(endpoint, {
				method: 'GET',
				credentials: 'omit',
				headers: { Accept: 'application/json' },
			});
			if (response.ok) {
				const parsed = parseMapsApiResponse(await response.json());
				if (parsed) {
					if (options.storage) {
						try {
							await options.storage.set({
								[PLATFORM_MAPS_STORAGE_KEY]: {
									apiOrigin: normalizedOrigin,
									version: parsed.version,
									fetchedAt: now(),
									platforms: parsed.platforms,
									limits: parsed.limits,
								} satisfies CachedPlatformMaps,
							});
						} catch {
							// Non-fatal cache write failure.
						}
					}
					return {
						version: parsed.version,
						platforms: parsed.platforms,
						limits: parsed.limits,
						source: 'remote',
					};
				}
			}
		} catch {
			// Offline or unreachable API: fall back to stale cache or built-in defaults.
		}
	}

	if (cached) {
		return {
			version: cached.version,
			platforms: cached.platforms,
			limits: resolveExtensionLimits(cached.limits),
			source: 'cache',
		};
	}

	return {
		version: BUILTIN_PLATFORM_MAPS_VERSION,
		platforms: mergePlatformMapsWithSafety([]),
		limits: resolveExtensionLimits(),
		source: 'builtin',
	};
}
