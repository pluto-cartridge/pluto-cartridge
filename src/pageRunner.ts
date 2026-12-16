/**
 * On-demand page runner injected via chrome.scripting.executeScript ONLY when the user
 * clicks the extension popup to inspect, save, or autofill the active tab.
 * Never registered as a passive content_script in manifest.json.
 */

import {
	allCollectionRules,
	collectionRows,
	type AddedCollectionItem,
	type ResolvedCollectionRule,
} from './collectionRows';
import {
	applyCollectionsToImportPayload,
	completePendingChipFills,
	extractAutoDetectedFields,
	extractFields,
	fillAutoDetectedPageForm,
	fillPageForm,
	inspectPageForm,
	mapCartridgeToFillValues,
	mapCollectionItemsForFill,
	restoreFillSnapshot,
	restoreRemainingChips,
	tabsForUrl,
	UNKNOWN_PLATFORM_EMPTY_MAP,
	type DocumentLike,
	type FillSnapshotEntry,
	type FillValuesMap,
} from './domEngine';
import { detectKoreanAuthoringForm } from './koreanAutoDetect';
import {
	autoDetectDisplayName,
	autoDetectScopeKey,
	type AutoDetectSlotsByScope,
} from './koreanAutoDetectStore';
import {
	cartridgeLorebookEntries,
	domLorebookBridge,
	entryFromBridge,
	lorebookRule,
	readPageLorebook,
	restorePageLorebook,
	writePageLorebook,
	type BridgeEntry,
	type LorebookBridge,
	type PageLorebookRead,
} from './lorebookBridge';
import {
	lorebookRows,
	parseRowsMap,
	ROW_TIMING,
	type AddedRow,
	type LorebookRows,
	type RowTiming,
} from './lorebookRows';
import {
	matchExistingEntries,
	mountLorebookPicker,
	PICKER_DISARM_KEY,
	unmountExistingPickers,
	type LorebookPickerOptions,
	type SavedCardSignature,
} from './pageLorebookPicker';
import { PAGE_FORM_CHANGED } from './messages';
import { watchFormStructure } from './pageFormWatch';
import { pageTheme } from './pageTheme';
import { mountToast, type PageToastSpec, type ToastDocument, type UndoOutcome } from './pageToast';
import { fillPersonaOnPage, fillUserNoteOnPage, type FillItemPageResult } from './personaNoteFill';
import { findPlatformMapByUrl } from './platformMaps';
import type { PersonaData, UserNoteData } from './localVault';
import { fillOutcome, fillToast, type FillToastContext } from './ui/fillResult';
import { detectUniversalLorebook, type UniversalLorebookDetection } from './universalLorebook';
import type {
	CollectionFillResult,
	ExtensionCharacterSpec,
	ExtensionCollections,
	ExtensionLorebookEntry,
	FillPageResult,
	LorebookFillMode,
	LorebookOverLimit,
	PageCollectionState,
	PageExtractionResult,
	PageFormInspection,
	PageLorebook,
	PlatformFormMap,
} from './types';

/** The creator's per-box choice for a value over the box's limit: leave the box alone, or write only the first part. */
export type FillOverride = { mode: 'skip' } | { mode: 'head'; maxChars: number };
export type FillOverrides = Record<string, FillOverride>;

export type PageRunnerCommand =
	| { action: 'inspect'; maps: PlatformFormMap[]; savedAutoMappingsByScope?: AutoDetectSlotsByScope }
	| { action: 'extract'; maps: PlatformFormMap[]; savedAutoMappingsByScope?: AutoDetectSlotsByScope }
	| {
			action: 'fill';
			maps: PlatformFormMap[];
			savedAutoMappingsByScope?: AutoDetectSlotsByScope;
			spec: ExtensionCharacterSpec;
			overrides?: FillOverrides;
			/** What to do with the page's lorebook; `append` when absent. */
			lorebook?: LorebookFillMode;
			/** Rows only: an entry over the page's content box is left out (default) or cut to it. */
			lorebookOverLimit?: LorebookOverLimit;
			/** The result toast's context: with rows the Fill can outlast the popup, so the runner shows the toast. */
			toast?: FillToastContext;
			/** Write the form's value boxes only, never the lorebook or structured collections (the in-page icon). */
			valuesOnly?: boolean;
	  }
	| {
			action: 'fill_item';
			kind: 'persona' | 'usernote';
			title: string;
			persona?: PersonaData;
			usernote?: UserNoteData;
			toast?: PageToastSpec;
	  }
	| { action: 'toast'; toast: PageToastSpec }
	| {
			action: 'mountLorebookPicker';
			maps: PlatformFormMap[];
			savedAutoMappingsByScope?: AutoDetectSlotsByScope;
			cartridgeName: string;
			entries: ExtensionLorebookEntry[];
			autoRemount?: boolean;
			reloadPersistent?: boolean;
	  }
	| { action: 'unmountLorebookPicker' };

export type PageRunnerResponse =
	| { ok: true; action: 'inspect'; inspection: PageFormInspection }
	| { ok: true; action: 'extract'; extraction: PageExtractionResult }
	| { ok: true; action: 'fill'; fillResult: FillPageResult; pageUrl?: string }
	| { ok: true; action: 'fill_item'; fillItemResult: FillItemPageResult; pageUrl?: string }
	| { ok: true; action: 'toast' }
	| { ok: true; action: 'mountLorebookPicker'; mounted: boolean; remaining: number; total: number; disarmed?: true }
	| { ok: true; action: 'unmountLorebookPicker'; unmounted: boolean }
	| { ok: false; error: string; busy?: boolean };

export interface FillUndoRecord {
	fill: FillSnapshotEntry[];
	lorebook?: BridgeEntry[];
	rows?: { url: string; map: PlatformFormMap; added: AddedRow[] };
	collections?: {
		url: string;
		map: PlatformFormMap;
		batches: Array<{ key: string; added: AddedCollectionItem[] }>;
	};
	undone: boolean;
}

const MAX_UNDO_STACK = 5;

/** Page state that outlives one injection: what each Fill overwrote, lock state, how to show the toast, the lorebook bridge. */
export interface PageSession {
	busy?: 'fill' | 'extract' | 'undo' | null;
	undoStack?: FillUndoRecord[];
	showToast?(toast: PageToastSpec, undo: () => UndoOutcome | Promise<UndoOutcome>): void;
	mountPicker?(options: LorebookPickerOptions): boolean;
	unmountPicker?(): void;
	bridge?: LorebookBridge;
	/** How long each row-driver step may take; tests shorten it. */
	rowTiming?: RowTiming;
	/** Stops the form watcher started on the first injection; later injections reuse it. */
	stopFormWatch?(): void;
}

/** Collection drivers scoped to tabs valid for the current URL path. */
function collectionsInUrlScope(url: string, map: PlatformFormMap): ResolvedCollectionRule[] {
	const validTabs = new Set(tabsForUrl(url, map).map((tab) => tab.id));
	return allCollectionRules(map).filter((item) => validTabs.has(item.tabId));
}

async function readCollections(
	doc: DocumentLike,
	url: string,
	map: PlatformFormMap,
	session: PageSession,
	full: boolean,
): Promise<{ states: PageCollectionState[]; collections: ExtensionCollections }> {
	const timing = session.rowTiming ?? ROW_TIMING;
	const resolved = collectionsInUrlScope(url, map);
	if (resolved.length === 0) return { states: [], collections: {} };
	const states: PageCollectionState[] = [];
	const collections: ExtensionCollections = {};
	for (const item of resolved) {
		const driver = collectionRows(doc, url, map, item, timing);
		if (!full) {
			states.push(await driver.inspect());
			continue;
		}
		const res = await driver.read(true);
		states.push(res.state);
		if (res.state.supported) {
			if (res.items.length > 0) {
				collections[item.key] = res.items;
			} else if (!res.state.readOnly && res.state.confirmedEmpty) {
				collections[item.key] = [];
			}
		}
	}
	return { states, collections };
}

/** The row driver for this page's lorebook field, when its map describes rows (else the bridge is the way in). */
function rowsFor(doc: DocumentLike, url: string, map: PlatformFormMap, session: PageSession): LorebookRows | null {
	const rule = lorebookRule(map, url);
	return rule?.rows ? lorebookRows(doc, url, map, rule, session.rowTiming ?? ROW_TIMING) : null;
}

function savedCardSignatures(
	entries: readonly { title?: string | null; content?: string | null }[],
): SavedCardSignature[] {
	return entries.map((entry) => ({ title: entry.title ?? '', content: entry.content ?? '' }));
}

/** The page's lorebook, through its own rows when the map describes them, else through the bridge. */
async function readLorebook(
	doc: DocumentLike,
	url: string,
	map: PlatformFormMap,
	session: PageSession,
	full: boolean,
): Promise<PageLorebookRead | null> {
	const rows = rowsFor(doc, url, map, session);
	return rows ? rows.read(full) : readPageLorebook(map, session.bridge, url);
}

export function applyFillOverrides(values: FillValuesMap, overrides: FillOverrides | undefined): FillValuesMap {
	if (!overrides) return values;
	const next: FillValuesMap = { ...values };
	for (const [key, override] of Object.entries(overrides)) {
		const value = next[key];
		if (override.mode === 'skip') delete next[key];
		else if (typeof value === 'string') next[key] = value.slice(0, Math.max(0, override.maxChars));
	}
	return next;
}

/** Puts back what one Fill record changed: the boxes at once, then the lorebook and structured collections. */
export function undoFillRecord(
	doc: DocumentLike,
	session: PageSession,
	record: FillUndoRecord,
): UndoOutcome | Promise<UndoOutcome> {
	if (record.undone) return { fields: 0, lorebook: 'none' };
	if (session.busy) return { fields: 0, lorebook: 'failed' };
	record.undone = true;
	session.busy = 'undo';
	let handedOffToAsync = false;
	try {
		const snap = record.fill;
		const fields = restoreFillSnapshot(doc, snap);
		const hasAddedChips = snap.some((entry) => Boolean(entry.addedChips && entry.addedChips.tags.length > 0));
		const previous = record.lorebook;
		const added = record.rows;
		const addedCols = record.collections;
		const timing = session.rowTiming ?? ROW_TIMING;
		const finishUndo = async (): Promise<UndoOutcome> => {
			if (hasAddedChips) await restoreRemainingChips(doc, snap, timing);
			let lorebook: UndoOutcome['lorebook'] = 'none';
			let lorebookLeft: number | undefined;
			if (added) {
				const rows = rowsFor(doc, added.url, added.map, session);
				if (!rows) {
					lorebook = 'failed';
					lorebookLeft = added.added.length;
				} else {
					const { left } = await rows.undo(added.added);
					if (left === 0) lorebook = 'restored';
					else {
						lorebook = 'failed';
						lorebookLeft = left;
					}
				}
			} else if (previous && session.bridge) {
				const restored = await restorePageLorebook(session.bridge, previous);
				lorebook = restored ? 'restored' : 'failed';
			}

			let collections: UndoOutcome['collections'] = 'none';
			let collectionsLeft = 0;
			let anyManual = false;
			if (addedCols && addedCols.batches.length > 0) {
				const rules = allCollectionRules(addedCols.map);
				let anyAttempted = false;
				for (const batch of addedCols.batches) {
					anyAttempted = true;
					const resolved = rules.find((item) => item.key === batch.key);
					if (!resolved) {
						collectionsLeft += batch.added.length;
						continue;
					}
					const undone = await collectionRows(doc, addedCols.url, addedCols.map, resolved, timing).undo(batch.added);
					collectionsLeft += undone.left;
					if (undone.manual) anyManual = true;
				}
				if (anyAttempted) {
					collections = anyManual ? 'manual' : collectionsLeft > 0 ? 'partial' : 'restored';
				}
			}

			return {
				fields,
				lorebook,
				...(lorebookLeft !== undefined ? { lorebookLeft } : {}),
				...(collections !== 'none' ? { collections } : {}),
				...(collectionsLeft > 0 ? { collectionsLeft } : {}),
			};
		};
		if (hasAddedChips || added || addedCols || (previous && session.bridge)) {
			handedOffToAsync = true;
			return finishUndo().finally(() => {
				session.busy = null;
			});
		}
		return { fields, lorebook: 'none' };
	} finally {
		if (!handedOffToAsync) session.busy = null;
	}
}

function pushUndoRecord(session: PageSession, record: FillUndoRecord): void {
	const stack = (session.undoStack ??= []);
	stack.push(record);
	if (stack.length > MAX_UNDO_STACK) stack.shift();
}

function currentPickerPageKey(rawUrl: string): string {
	try {
		const parsed = new URL(rawUrl);
		return `${parsed.pathname}${parsed.search}`;
	} catch {
		return rawUrl;
	}
}

function safeSessionStorage(doc: DocumentLike): Storage | null {
	try {
		const view = (doc.defaultView ?? (typeof window !== 'undefined' ? window : undefined)) as unknown as { sessionStorage?: Storage } | undefined;
		return view?.sessionStorage ?? null;
	} catch {
		return null;
	}
}

function toUniversalPageLorebook(ul: UniversalLorebookDetection): PageLorebook {
	return {
		supported: true,
		channel: 'rows',
		editor: 'saved',
		...(ul.draftControls ? { hasDraftForm: true as const } : {}),
		...(ul.bookTitle ? { bookTitle: ul.bookTitle } : {}),
		count: ul.entries.length,
		limits: {
			maxEntries: null,
			maxContentChars: ul.maxContentChars,
			maxKeywords: null,
			maxKeywordChars: null,
			alwaysOn: ul.hasAlwaysOn,
		},
	};
}

function attachUniversalLorebookToExtraction(
	extraction: PageExtractionResult,
	ul: UniversalLorebookDetection,
): PageExtractionResult {
	if (!ul.detected) return extraction;
	const pageLorebookState = toUniversalPageLorebook(ul);
	if (ul.entries.length === 0) {
		return { ...extraction, lorebook: pageLorebookState };
	}
	const bookTitle = ul.bookTitle || '로어북';
	return {
		...extraction,
		lorebook: pageLorebookState,
		importPayload: {
			...extraction.importPayload,
			fields: {
				...extraction.importPayload.fields,
				lorebooks: [{ title: bookTitle, entries: ul.entries }],
			},
		},
	};
}

function isSplitNonStudioForm(url: string): boolean {
	try {
		const parsed = new URL(url);
		return parsed.pathname === '/studio' && !parsed.searchParams.has('new') && !parsed.searchParams.has('edit');
	} catch {
		return false;
	}
}

/** Runs one popup command against a page; the values to fill come from the map that matched this page. */
export async function runPageCommand(
	doc: DocumentLike,
	currentUrl: string,
	command: PageRunnerCommand,
	session: PageSession = {},
): Promise<PageRunnerResponse> {
	if (command.action === 'toast') {
		const record = session.undoStack?.at(-1);
		session.showToast?.(command.toast, () =>
			record ? undoFillRecord(doc, session, record) : { fields: 0, lorebook: 'none' },
		);
		return { ok: true, action: 'toast' };
	}

	if (command.action === 'unmountLorebookPicker') {
		session.unmountPicker?.();
		session.unmountPicker = undefined;
		unmountExistingPickers(doc);
		const store = safeSessionStorage(doc);
		try {
			store?.setItem(PICKER_DISARM_KEY, currentPickerPageKey(currentUrl));
		} catch {
			// Ignore sessionStorage denial in restricted frames.
		}
		return { ok: true, action: 'unmountLorebookPicker', unmounted: true };
	}

	if (command.action === 'mountLorebookPicker') {
		const pickerMap = findPlatformMapByUrl(currentUrl, command.maps);
		const pickerScope = autoDetectScopeKey(currentUrl);
		const pickerSavedSlots = pickerScope ? command.savedAutoMappingsByScope?.[pickerScope] : undefined;
		const preferUniversalPicker = Boolean(
			pickerMap && pickerMap.id !== 'split' && pickerSavedSlots && Object.keys(pickerSavedSlots).length > 0,
		);

		const loreRule =
			pickerMap && !preferUniversalPicker
				? tabsForUrl(currentUrl, pickerMap)
						.flatMap((tab) => tab.fields)
						.find((field) => field.kind === 'lorebook' && field.rows)
				: undefined;
		const parsedRows = loreRule?.rows ? parseRowsMap(loreRule.rows) : null;
		const useBuiltinReadonly = Boolean(
			pickerMap && parsedRows && parsedRows.layout === 'readonly' && parsedRows.draftForm,
		);
		const universalLore = useBuiltinReadonly ? null : detectUniversalLorebook(doc);

		if (!useBuiltinReadonly && (!universalLore?.detected || !universalLore.draftControls)) {
			return { ok: true, action: 'mountLorebookPicker', mounted: false, remaining: 0, total: command.entries.length };
		}

		const pageKey = currentPickerPageKey(currentUrl);
		const store = safeSessionStorage(doc);
		if (command.autoRemount) {
			try {
				if (store?.getItem(PICKER_DISARM_KEY) === pageKey) {
					return {
						ok: true,
						action: 'mountLorebookPicker',
						mounted: false,
						remaining: 0,
						total: command.entries.length,
						disarmed: true,
					};
				}
			} catch {
				// Ignore storage access failures.
			}
		} else {
			try {
				if (store?.getItem(PICKER_DISARM_KEY) === pageKey) store.removeItem(PICKER_DISARM_KEY);
			} catch {
				// Ignore storage access failures.
			}
		}

		let savedCards: SavedCardSignature[] = [];
		let maxContentChars: number | null = null;
		let pickerOpts: LorebookPickerOptions;
		const onDisarm = () => {
			try {
				store?.setItem(PICKER_DISARM_KEY, pageKey);
			} catch {
				// Ignore storage errors.
			}
		};

		if (useBuiltinReadonly && pickerMap && parsedRows?.draftForm) {
			const loreRead = await readLorebook(doc, currentUrl, pickerMap, session, true);
			savedCards = savedCardSignatures(loreRead?.entries ?? []);
			maxContentChars =
				loreRead?.state.supported && loreRead.state.channel === 'rows'
					? loreRead.state.limits.maxContentChars
					: parsedRows.limits.maxContentChars;
			pickerOpts = {
				map: pickerMap,
				draftForm: parsedRows.draftForm,
				cartridgeName: command.cartridgeName,
				entries: command.entries,
				savedCards,
				readSavedCards: async () =>
					savedCardSignatures((await readLorebook(doc, currentUrl, pickerMap, session, true))?.entries ?? []),
				maxContentChars,
				initialOpen: !command.autoRemount,
				reloadPersistent: command.reloadPersistent,
				onDisarm,
			};
		} else {
			const ul = universalLore!;
			savedCards = savedCardSignatures(ul.entries);
			maxContentChars = ul.maxContentChars;
			pickerOpts = {
				map: pickerMap ?? UNKNOWN_PLATFORM_EMPTY_MAP,
				resolveControls: () => detectUniversalLorebook(doc).draftControls,
				...(ul.addButtonHint ? { addButtonHint: ul.addButtonHint } : {}),
				cartridgeName: command.cartridgeName,
				entries: command.entries,
				savedCards,
				readSavedCards: () => savedCardSignatures(detectUniversalLorebook(doc).entries),
				maxContentChars,
				initialOpen: !command.autoRemount,
				reloadPersistent: command.reloadPersistent,
				onDisarm,
			};
		}

		let mountedOk = false;
		if (session.mountPicker) {
			mountedOk = session.mountPicker(pickerOpts);
		} else if (doc.defaultView) {
			const mounted = mountLorebookPicker(doc, doc.defaultView as unknown as Parameters<typeof mountLorebookPicker>[1], pickerOpts);
			if (mounted) {
				session.unmountPicker = () => mounted.unmount();
				mountedOk = true;
			}
		}

		if (!mountedOk) {
			return { ok: true, action: 'mountLorebookPicker', mounted: false, remaining: 0, total: command.entries.length };
		}
		const remaining = matchExistingEntries(command.entries, savedCards, maxContentChars).filter((item) => !item.added).length;
		return {
			ok: true,
			action: 'mountLorebookPicker',
			mounted: true,
			remaining,
			total: command.entries.length,
		};
	}

	if (session.busy) {
		return {
			ok: false,
			busy: true,
			error: '페이지 작업이 진행 중이에요. 잠시 후 다시 시도해 주세요.',
		};
	}

	if (command.action === 'fill_item') {
		session.busy = 'fill';
		try {
			const snapshot: FillSnapshotEntry[] = [];
			const fillItemResult =
				command.kind === 'persona' && command.persona
					? fillPersonaOnPage(doc, command.persona, snapshot)
					: command.kind === 'usernote' && command.usernote
						? fillUserNoteOnPage(doc, command.usernote, snapshot)
						: { kind: command.kind, filled: [], fallbackCombined: false, clickedAnyButton: false as const };
			if (fillItemResult.filled.length > 0) {
				const undoRecord: FillUndoRecord = { fill: snapshot, undone: false };
				pushUndoRecord(session, undoRecord);
				if (command.toast && session.showToast) {
					session.showToast(command.toast, () => undoFillRecord(doc, session, undoRecord));
				}
			}
			return { ok: true, action: 'fill_item', fillItemResult, pageUrl: currentUrl };
		} finally {
			session.busy = null;
		}
	}

	const map = findPlatformMapByUrl(currentUrl, command.maps);
	const autoScope = autoDetectScopeKey(currentUrl);
	const savedAutoSlots = autoScope ? command.savedAutoMappingsByScope?.[autoScope] : undefined;
	const hasSavedAutoOverride = Boolean(map && map.id !== 'split' && savedAutoSlots && Object.keys(savedAutoSlots).length > 0);
	session.busy = command.action === 'fill' ? 'fill' : 'extract';
	try {
		if (command.action === 'inspect') {
			const inspection = inspectPageForm(doc, currentUrl, command.maps, savedAutoSlots);
			if (!inspection.supported) {
				if (map?.id === 'split' && isSplitNonStudioForm(currentUrl)) {
					return { ok: true, action: 'inspect', inspection };
				}
				const ul = detectUniversalLorebook(doc);
				if (ul.detected && (ul.draftControls || ul.entries.length > 0)) {
					return {
						ok: true,
						action: 'inspect',
						inspection: {
							supported: true,
							url: currentUrl,
							platformId: null,
							platformDisplayName: map?.displayName ?? autoDetectDisplayName(currentUrl),
							activeTabId: 'auto',
							activeTabLabel: '자동 감지 · 로어북',
							fields: [],
							autoDetected: true,
							...(autoScope ? { autoDetectScope: autoScope } : {}),
							lorebook: toUniversalPageLorebook(ul),
						},
					};
				}
				return { ok: true, action: 'inspect', inspection };
			}
			if (inspection.autoDetected) {
				if (map && !hasSavedAutoOverride) {
					const lorebook = await readLorebook(doc, currentUrl, map, session, false);
					const colRead = await readCollections(doc, currentUrl, map, session, false);
					const hasLiveStructured = Boolean(lorebook?.state.supported || colRead.states.some((c) => c.supported));
					if (hasLiveStructured) {
						const presetInspection = inspectPageForm(doc, currentUrl, command.maps, savedAutoSlots, false);
						return {
							ok: true,
							action: 'inspect',
							inspection: {
								...presetInspection,
								...(lorebook ? { lorebook: lorebook.state } : {}),
								...(colRead.states.length > 0 ? { collections: colRead.states } : {}),
							},
						};
					}
				}
				const ul = detectUniversalLorebook(doc);
				return {
					ok: true,
					action: 'inspect',
					inspection:
						ul.detected && (ul.draftControls || ul.entries.length > 0)
							? { ...inspection, lorebook: toUniversalPageLorebook(ul) }
							: inspection,
				};
			}
			const lorebook = map ? await readLorebook(doc, currentUrl, map, session, false) : null;
			const colRead = map ? await readCollections(doc, currentUrl, map, session, false) : { states: [], collections: {} };
			const nextInspection: PageFormInspection = {
				...inspection,
				...(lorebook ? { lorebook: lorebook.state } : {}),
				...(colRead.states.length > 0 ? { collections: colRead.states } : {}),
			};
			return { ok: true, action: 'inspect', inspection: nextInspection };
		}

		let useAutoDetect = !map || hasSavedAutoOverride;
		if (map && !useAutoDetect) {
			const probe = inspectPageForm(doc, currentUrl, command.maps, savedAutoSlots);
			if (probe.autoDetected) {
				const lorebookProbe = await readLorebook(doc, currentUrl, map, session, false);
				const colProbe = await readCollections(doc, currentUrl, map, session, false);
				if (!lorebookProbe?.state.supported && !colProbe.states.some((c) => c.supported)) {
					useAutoDetect = true;
				}
			}
		}

		if (useAutoDetect) {
			if (command.action === 'extract') {
				const autoExtraction = extractAutoDetectedFields(doc, currentUrl, savedAutoSlots, map?.displayName);
				const ul = detectUniversalLorebook(doc);
				const hasUniversalLorebook = ul.detected && (ul.draftControls !== null || ul.entries.length > 0);
				if (!autoExtraction && !hasUniversalLorebook) {
					return {
						ok: false,
						error: '현재 탭은 지원하는 캐릭터 제작/편집 페이지가 아니에요.',
					};
				}
				const baseExtraction: PageExtractionResult = autoExtraction ?? {
					platformId: 'unknown',
					platformDisplayName: map?.displayName ?? autoDetectDisplayName(currentUrl),
					activeTabId: 'auto',
					activeTabLabel: '자동 감지 · 로어북',
					extractedFields: [],
					importPayload: {
						sourcePlatform: 'unknown',
						...(currentUrl ? { sourceUrl: currentUrl } : {}),
						fields: {},
					},
					autoDetected: true,
				};
				return {
					ok: true,
					action: 'extract',
					extraction: hasUniversalLorebook ? attachUniversalLorebookToExtraction(baseExtraction, ul) : baseExtraction,
				};
			}

			const detected = detectKoreanAuthoringForm(doc, savedAutoSlots);
			if (!detected.isLikelyAuthoringPage) {
				return {
					ok: false,
					error: '현재 탭은 지원하는 캐릭터 제작/편집 페이지가 아니에요.',
				};
			}
			const snapshot: FillSnapshotEntry[] = [];
			const autoFillResult = fillAutoDetectedPageForm(
				doc,
				command.spec,
				command.overrides,
				currentUrl,
				savedAutoSlots,
				snapshot,
			);
			pushUndoRecord(session, { fill: snapshot, undone: false });
			return { ok: true, action: 'fill', fillResult: autoFillResult, pageUrl: currentUrl };
		}

		if (!map) {
			return {
				ok: false,
				error: '현재 탭은 지원하는 캐릭터 제작/편집 페이지가 아니에요.',
			};
		}

		if (command.action === 'extract') {
			const extraction = extractFields(doc, map, currentUrl);
			const lorebook = await readLorebook(doc, currentUrl, map, session, true);
			const colRead = await readCollections(doc, currentUrl, map, session, true);
			let nextPayload = applyCollectionsToImportPayload(extraction.importPayload, colRead.collections);
			if (lorebook && lorebook.entries.length > 0) {
				const bookTitle =
					lorebook.state.supported && lorebook.state.channel === 'rows' && lorebook.state.bookTitle
						? lorebook.state.bookTitle
						: '로어북';
				nextPayload = {
					...nextPayload,
					fields: {
						...nextPayload.fields,
						lorebooks: [{ title: bookTitle, entries: lorebook.entries.map(entryFromBridge) }],
					},
				};
			}
			const nextExtraction: PageExtractionResult = {
				...extraction,
				importPayload: nextPayload,
				...(lorebook ? { lorebook: lorebook.state } : {}),
				...(colRead.states.length > 0 ? { collections: colRead.states } : {}),
			};
			return { ok: true, action: 'extract', extraction: nextExtraction };
		}

		const values = applyFillOverrides(mapCartridgeToFillValues(command.spec, map.id, map), command.overrides);
		const snapshot: FillSnapshotEntry[] = [];
		const fillResult = fillPageForm(doc, map, values, currentUrl, snapshot);
		const timing = session.rowTiming ?? ROW_TIMING;
		await completePendingChipFills(doc, snapshot, fillResult, timing);
		const undoRecord: FillUndoRecord = { fill: snapshot, undone: false };

		let result: FillPageResult = fillResult;
		let wroteThroughPageControls = false;

		const entries = command.valuesOnly ? [] : cartridgeLorebookEntries(command.spec);
		if (entries.length > 0) {
			const mode = command.lorebook ?? 'append';
			const rows = rowsFor(doc, currentUrl, map, session);
			if (rows) {
				const written = await rows.write(entries, mode, command.lorebookOverLimit ?? 'skip');
				if (written.added.length > 0) undoRecord.rows = { url: currentUrl, map, added: written.added };
				result = { ...result, lorebook: written.result };
				wroteThroughPageControls = true;
			} else {
				const written = await writePageLorebook(map, session.bridge, entries, mode, currentUrl);
				if (written.previous) undoRecord.lorebook = written.previous;
				result = { ...result, lorebook: written.result };
			}
		}

		const colRules = command.valuesOnly ? [] : collectionsInUrlScope(currentUrl, map);
		if (colRules.length > 0) {
			const colResults: CollectionFillResult[] = [];
			const batches: Array<{ key: string; added: AddedCollectionItem[] }> = [];
			for (const resolved of colRules) {
				const items = mapCollectionItemsForFill(command.spec, resolved.key);
				if (items.length === 0) continue;
				const written = await collectionRows(doc, currentUrl, map, resolved, timing).write(items);
				colResults.push(written.result);
				if (written.added.length > 0) batches.push({ key: resolved.key, added: written.added });
				if (written.result.status === 'written' || written.result.status === 'stopped') {
					wroteThroughPageControls = true;
				}
			}
			if (batches.length > 0) undoRecord.collections = { url: currentUrl, map, batches };
			if (colResults.length > 0) result = { ...result, collections: colResults };
		}

		pushUndoRecord(session, undoRecord);

		if (!wroteThroughPageControls || !command.toast || !session.showToast) {
			return { ok: true, action: 'fill', fillResult: result, pageUrl: currentUrl };
		}
		session.showToast(fillToast(command.toast, fillOutcome(command.toast, result)), () =>
			undoFillRecord(doc, session, undoRecord),
		);
		return { ok: true, action: 'fill', fillResult: { ...result, toastShown: true }, pageUrl: currentUrl };
	} finally {
		session.busy = null;
	}
}

/** The runner's isolated world reaches the extension only to say the form changed; it needs no permission. */
declare const chrome: { runtime: { sendMessage(message: { type: typeof PAGE_FORM_CHANGED }): Promise<unknown> } };

declare global {
	interface Window {
		__plutoCartridgeRun?: (command: PageRunnerCommand) => Promise<PageRunnerResponse>;
		/** Survives re-injection: every popup action injects this file again into the same isolated world. */
		__plutoCartridgeSession?: PageSession;
	}
}

/**
 * Sets the runner up in the page: the session's toast and picker, the command entry the background calls, and the form
 * watcher. Only the injected runner (pageRunnerMain.ts) calls it; the inline content script imports this module for
 * its Fill and must not start a watcher on every page it is declared for.
 */
export function installPageRunner(): void {
	if (typeof window === 'undefined' || typeof document === 'undefined') return;
	const session = (window.__plutoCartridgeSession ??= {});
	session.showToast = (toast, undo) => {
		mountToast(document as unknown as ToastDocument, toast, { onUndo: undo, theme: () => pageTheme(window) });
	};
	session.mountPicker = (pickerOpts) => {
		const mounted = mountLorebookPicker(document as unknown as DocumentLike, window, pickerOpts);
		if (!mounted) return false;
		session.unmountPicker = () => mounted.unmount();
		return true;
	};
	session.bridge ??= domLorebookBridge(document, {
		createEvent: (type, detail) => new CustomEvent(type, { detail }),
	});
	window.__plutoCartridgeRun = (command) => runPageCommand(document, window.location.href, command, session);
	session.stopFormWatch ??= watchFormStructure(document as unknown as DocumentLike, window, () => {
		try {
			void chrome.runtime.sendMessage({ type: PAGE_FORM_CHANGED }).catch(() => undefined);
		} catch {
			// The extension was reloaded or updated: this copy of the runner can no longer reach it.
			session.stopFormWatch?.();
		}
	});
}
