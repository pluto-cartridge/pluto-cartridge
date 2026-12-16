/** The UI's whole state, its starting value and the preference keys it keeps in chrome.storage.local. */
import type { CartridgeDraft } from '../cartridgeEdit';
import { sortPinnedFirst } from '../cartridgeOrganize';
import {
	DEFAULT_VAULT_ID,
	DEFAULT_VAULT_NAME,
	isTrashedItem,
	itemKind,
	itemVaultId,
	TRASH_VAULT_ID,
	type ManualBase,
	type LocalCartridge,
	type LocalCartridgeSummary,
	type LocalVaultFolder,
	type UserNoteScope,
	type VaultItemKind,
} from '../localVault';
import type {
	ExtensionCharacterSpec,
	ExtensionLorebookEntry,
	ExtensionPlatformId,
	LorebookFillMode,
	LorebookOverLimit,
	PageExtractionResult,
	PageFormInspection,
	PlatformFormMap,
} from '../types';
import { INITIAL_ACCOUNT, type AccountState } from './account';
import { buildFillPlan, type FillChoice, type FillPlan } from './fillPlan';
import type { FillOutcome } from './fillResult';
import { OPEN_ITEM_PREF } from '../inlineSaveProtocol';
import type { InlineStateView } from '../inlineSites';
import type { AccountHint } from './nudges';

export type Layout = 'popup' | 'panel' | 'window';
export type Screen = 'intro' | 'ack' | 'home' | 'save' | 'saved' | 'picker' | 'fill' | 'vault' | 'account' | 'inline';

export const PREF_ONBOARDED = 'pluto_ui_onboarded_v1';
/** The one-time first-use confirmation; local to this browser, never synced or exported. */
export const PREF_FIRST_USE_ACK = 'plutoFirstUseAck';
/** Version of the confirmation copy; raising it asks every browser again. */
export const FIRST_USE_ACK_VERSION = 1;

export interface FirstUseAck {
	version: number;
	/** ISO time of the confirmation. */
	at: string;
}

export function isFirstUseAcked(value: unknown): boolean {
	if (typeof value !== 'object' || value === null) return false;
	const { version } = value as Partial<FirstUseAck>;
	return typeof version === 'number' && version >= FIRST_USE_ACK_VERSION;
}
/** The cartridge being carried to the next page or the next form tab. */
export const PREF_CARRY = 'pluto_ui_carry_v1';
/** The cartridge the last Save went into, so the next tab's Save can join it. */
export const PREF_LAST_SAVE = 'pluto_ui_last_save_v1';
/** A nudge a Fill earned after the popup closed; shown on the next open. */
export const PREF_PENDING_NUDGE = 'pluto_ui_pending_nudge_v1';
export const PREF_NUDGE_SNOOZE = 'pluto_ui_nudge_snooze_v1';
/** The cartridge the in-page save prompt's 열기 asked for: `{ id, at }` (ms), read once by the next panel. */
export const PREF_OPEN_ITEM = OPEN_ITEM_PREF;
/** How long 열기's request stays good for the panel it opened. */
export const OPEN_ITEM_TTL_MS = 15_000;
/** When this browser last sent its vault to Pluto (ms). */
export const PREF_LAST_SYNC = 'pluto_ui_last_sync_v1';

/** How long a carried cartridge or a joinable Save stays current. */
export const CARRY_TTL_MS = 2 * 60 * 60 * 1000;

export interface CarryPref {
	cartridgeId: string;
	/** Platform the cartridge is being filled into; null when it was picked for "any other page". */
	platformId: ExtensionPlatformId | null;
	/** Hostname for auto-detected unknown platforms so unrelated unknown domains never merge. */
	autoDetectHost?: string;
	at: number;
}

export interface PageState {
	status: 'loading' | 'ready' | 'unsupported' | 'error';
	inspection: PageFormInspection | null;
	extraction: PageExtractionResult | null;
	error: string | null;
	autoDetectMessage?: string | null;
}

export interface SaveState {
	name: string;
	vaultId: string;
	/** Existing cartridge to add this page to (a later tab of the same form), or null for a new one. */
	mergeInto: LocalCartridgeSummary | null;
	/** Existing collection item counts keyed by collection key when merging into a same-platform cartridge. */
	mergeCollectionCounts: Record<string, number>;
	busy: boolean;
	error: string | null;
	/** The lorebook row is open to its entry titles. */
	lorebookOpen: boolean;
	carrying: boolean;
	saved: { cartridge: LocalCartridgeSummary; fields: number; chars: number; lorebook: number; collections?: number } | null;
}

export interface FillState {
	cartridge: LocalCartridgeSummary | null;
	spec: ExtensionCharacterSpec | null;
	choices: Record<string, FillChoice>;
	/** The creator's choice for a page that already has lorebook entries; null keeps the default (이어 붙이기). */
	lorebookChoice: LorebookFillMode | null;
	/** Entries over the page's content box (pages written through their own rows): left out, or their first part. */
	lorebookOverLimit: LorebookOverLimit;
	whyOpen: string | null;
	fitOpen: boolean;
	busy: boolean;
	pickerMounted: boolean;
	error: string | null;
	result: FillOutcome | null;
}

/** Long detail rows the popup clamps until opened. */
export type ExpandableField = 'prompt' | 'first' | 'intro' | 'description' | 'examples' | `greeting:${number}` | `custom:${string}`;
export type VaultTypeFilter = 'all' | VaultItemKind;
export type VaultSort = 'recent' | 'name' | 'oldest';
export type HeaderMenu = 'drawer' | 'vault' | 'quick' | 'type' | 'sort' | 'detailMore' | 'moveVault' | null;

export type ItemEditorDraft =
	| {
			mode: 'create' | 'edit';
			base?: ManualBase;
			kind: 'persona';
			id: string | null;
			vaultId: string;
			personaName: string;
			appearance: string;
			personality: string;
			background: string;
			extra: string;
			tags: string[];
			tagDraft: string;
			busy: boolean;
			error: string | null;
	  }
	| {
			mode: 'create' | 'edit';
			base?: ManualBase;
			kind: 'usernote';
			id: string | null;
			vaultId: string;
			title: string;
			content: string;
			applyScope: UserNoteScope;
			keywords: string[];
			keywordDraft: string;
			tags: string[];
			tagDraft: string;
			busy: boolean;
			error: string | null;
	  };

/** The cartridge content editor (CartridgeEditor.tsx) over the detail pane; actions in cartEditActions.ts. */
export interface CartEditorState {
	id: string;
	/** `updatedAt` of the stored cartridge the draft started from. */
	baseUpdatedAt: string;
	initial: CartridgeDraft;
	draft: CartridgeDraft;
	initialVaultId: string;
	vaultId: string;
	titleTouched: boolean;
	/** Uncommitted text in each chip input, by chip target. */
	chipText: Record<string, string>;
	addMenuOpen: boolean;
	confirmDiscard: boolean;
	/** The draft came back from storage after the popup closed. */
	restored: boolean;
	busy: boolean;
	failed: boolean;
	/** The input to focus next (`data-ce-focus`); `seq` makes a repeat request a new one. */
	focus: { target: string; select: boolean; seq: number } | null;
	addedKey: string | null;
	removingKeys: string[];
	closing: boolean;
	/** An item picked in the list while the draft was dirty; selected once the draft is discarded. */
	pendingSelectId: string | null;
}

export function cartEditorDirty(editor: CartEditorState): boolean {
	return editor.vaultId !== editor.initialVaultId || JSON.stringify(editor.draft) !== JSON.stringify(editor.initial);
}

export function cartEditorValid(editor: CartEditorState): boolean {
	return editor.draft.name.trim().length > 0;
}

export const DEFAULT_VAULT_FOLDERS: LocalVaultFolder[] = [
	{
		id: DEFAULT_VAULT_ID,
		name: DEFAULT_VAULT_NAME,
		color: 'sage',
		createdAt: new Date(0).toISOString(),
		updatedAt: new Date(0).toISOString(),
	},
];

export interface VaultUiState {
	query: string;
	selectedId: string | null;
	selectedSpec: ExtensionCharacterSpec | null;
	selectedItem: LocalCartridge | null;
	vaultFilter: string;
	typeFilter: VaultTypeFilter;
	sort: VaultSort;
	openMenu: HeaderMenu;
	bulkMode: boolean;
	bulkIds: string[];
	copiedKey: string | null;
	lorebookPreviewOpen: boolean;
	expandedField: ExpandableField | null;
	menuId: string | null;
	renamingId: string | null;
	renameDraft: string;
	confirmDeleteId: string | null;
	creatingVault: boolean;
	newVaultName: string;
	editor: ItemEditorDraft | null;
	cartEditor: CartEditorState | null;
	/** A short confirmation over the detail pane (저장했어요). */
	toast: string | null;
	historyOpen: boolean;
	historyRevId: string | null;
	panelDetailOpen: boolean;
	message: string | null;
}

export interface UiState {
	layout: Layout;
	ready: boolean;
	screen: Screen;
	history: Screen[];
	page: PageState;
	maps: PlatformFormMap[];
	vault: LocalCartridgeSummary[];
	vaultFolders: LocalVaultFolder[];
	nudge: AccountHint | null;
	save: SaveState;
	pickerQuery: string;
	pickerId: string | null;
	fill: FillState;
	vaultUi: VaultUiState;
	account: AccountState;
	inline: InlineUiState;
}

/** The in-page field icon's sites and switch, as the background reports them. */
export interface InlineUiState {
	view: InlineStateView | null;
	busy: boolean;
	error: string | null;
}

export const INITIAL_INLINE: InlineUiState = { view: null, busy: false, error: null };

export const EMPTY_FILL: FillState = {
	cartridge: null,
	spec: null,
	choices: {},
	lorebookChoice: null,
	lorebookOverLimit: 'skip',
	whyOpen: null,
	fitOpen: false,
	busy: false,
	pickerMounted: false,
	error: null,
	result: null,
};

export const EMPTY_VAULT_UI: VaultUiState = {
	query: '',
	selectedId: null,
	selectedSpec: null,
	selectedItem: null,
	vaultFilter: 'all',
	typeFilter: 'all',
	sort: 'recent',
	openMenu: null,
	bulkMode: false,
	bulkIds: [],
	copiedKey: null,
	lorebookPreviewOpen: false,
	expandedField: null,
	menuId: null,
	renamingId: null,
	renameDraft: '',
	confirmDeleteId: null,
	creatingVault: false,
	newVaultName: '',
	editor: null,
	cartEditor: null,
	toast: null,
	historyOpen: false,
	historyRevId: null,
	panelDetailOpen: false,
	message: null,
};

export function initialState(layout: Layout): UiState {
	return {
		layout,
		ready: false,
		screen: 'home',
		history: [],
		page: { status: 'loading', inspection: null, extraction: null, error: null, autoDetectMessage: null },
		maps: [],
		vault: [],
		vaultFolders: [...DEFAULT_VAULT_FOLDERS],
		nudge: null,
		save: {
			name: '',
			vaultId: DEFAULT_VAULT_ID,
			mergeInto: null,
			mergeCollectionCounts: {},
			busy: false,
			error: null,
			lorebookOpen: false,
			carrying: false,
			saved: null,
		},
		pickerQuery: '',
		pickerId: null,
		fill: EMPTY_FILL,
		vaultUi: EMPTY_VAULT_UI,
		account: INITIAL_ACCOUNT,
		inline: INITIAL_INLINE,
	};
}

export function pageSupported(state: UiState): boolean {
	return state.page.status === 'ready' && state.page.inspection?.supported === true;
}

/** Boxes on the open tab that already hold something (the Save case). */
export function pageContent(state: UiState): { fields: number; chars: number } {
	if (state.page.extraction) {
		const filled = state.page.extraction.extractedFields.filter((field) => field.length > 0);
		return { fields: filled.length, chars: filled.reduce((sum, field) => sum + field.length, 0) };
	}
	const inspected =
		state.page.inspection?.fields.filter(
			(field) => field.presentInDom && field.kind !== 'lorebook' && field.kind !== 'collection' && field.currentLength > 0,
		) ?? [];
	return { fields: inspected.length, chars: inspected.reduce((sum, field) => sum + field.currentLength, 0) };
}

/**
 * The open page's lorebook as Save sees it: `absent` when the platform has no lorebook field, `elsewhere` when it sits
 * on a tab that is not open (`tab` names it), `unsupported` when Save cannot read it here, else the entries Save keeps.
 */
export function pageLorebook(state: UiState): {
	status: 'absent' | 'unsupported' | 'elsewhere' | 'read';
	entries: ExtensionLorebookEntry[];
	tab?: string;
} {
	const extraction = state.page.extraction;
	if (!extraction?.lorebook) return { status: 'absent', entries: [] };
	if (!extraction.lorebook.supported) {
		const { tab } = extraction.lorebook;
		return tab ? { status: 'elsewhere', entries: [], tab: tab.label } : { status: 'unsupported', entries: [] };
	}
	return { status: 'read', entries: (extraction.importPayload.fields.lorebooks ?? []).flatMap((book) => book.entries) };
}

/** Extracted structured collections on the active tab, plus cleared counts on same-platform merge and closed-tab labels. */
export function pageCollections(state: UiState): {
	entries: Array<{ key: string; label: string; count: number }>;
	clearing: Array<{ key: string; label: string; previousCount: number }>;
	totalItems: number;
	elsewhereTabs: string[];
} {
	const extraction = state.page.extraction;
	const raw = extraction?.importPayload.fields.collections ?? {};
	const states = extraction?.collections ?? [];
	const entries: Array<{ key: string; label: string; count: number }> = [];
	const clearing: Array<{ key: string; label: string; previousCount: number }> = [];
	const elsewhereSet = new Set<string>();
	const platformId = state.page.inspection?.platformId ?? null;
	const canClearMerged =
		state.save.mergeInto !== null &&
		platformId !== null &&
		state.save.mergeInto.sourcePlatform === platformId;
	for (const st of states) {
		if (st.closedTab) elsewhereSet.add(st.tabLabel);
		const items = raw[st.key];
		if (Array.isArray(items)) {
			if (items.length > 0) {
				entries.push({ key: st.key, label: st.label, count: items.length });
			} else if (canClearMerged) {
				const previousCount = state.save.mergeCollectionCounts[st.key] ?? 0;
				if (previousCount > 0) clearing.push({ key: st.key, label: st.label, previousCount });
			}
		}
	}
	for (const [key, items] of Object.entries(raw)) {
		if (!Array.isArray(items) || items.length === 0) continue;
		if (!entries.some((e) => e.key === key)) {
			entries.push({ key, label: key, count: items.length });
		}
	}
	const totalItems = entries.reduce((sum, e) => sum + e.count, 0);
	return { entries, clearing, totalItems, elsewhereTabs: Array.from(elsewhereSet) };
}

export function selectFillPlan(state: UiState): FillPlan | null {
	const { inspection } = state.page;
	if (!inspection?.supported || !state.fill.spec) return null;
	return buildFillPlan({
		inspection,
		maps: state.maps,
		spec: state.fill.spec,
		choices: state.fill.choices,
		lorebookChoice: state.fill.lorebookChoice,
		lorebookOverLimit: state.fill.lorebookOverLimit,
	});
}

/** Builds a non-destructive compatibility preview plan for the active page and the currently selected cartridge. */
export function selectDetailFillPlan(state: UiState): FillPlan | null {
	const { inspection } = state.page;
	const spec = state.fill.spec ?? state.vaultUi.selectedSpec;
	if (!inspection?.supported || !spec) return null;
	return buildFillPlan({
		inspection,
		maps: state.maps,
		spec,
		choices: state.fill.choices,
		lorebookChoice: state.fill.lorebookChoice,
		lorebookOverLimit: state.fill.lorebookOverLimit,
	});
}

/** Search over name, one-line description, and usernote keywords. */
export function filterCartridges(items: readonly LocalCartridgeSummary[], query: string): LocalCartridgeSummary[] {
	const needle = query.trim().toLowerCase();
	if (!needle) return [...items];
	return items.filter((item) => {
		const keywords = (item.keywords ?? []).join(' ');
		return `${item.name} ${item.shortDescription} ${keywords}`.toLowerCase().includes(needle);
	});
}

export function countByVault(items: readonly LocalCartridgeSummary[], vaultFilter: string): number {
	if (vaultFilter === TRASH_VAULT_ID) {
		return items.filter((item) => isTrashedItem(item)).length;
	}
	if (vaultFilter === 'all') {
		return items.filter((item) => !isTrashedItem(item)).length;
	}
	return items.filter((item) => !isTrashedItem(item) && itemVaultId(item) === vaultFilter).length;
}

export function vaultLabel(vaultFilter: string, folders: readonly LocalVaultFolder[]): string {
	if (vaultFilter === 'all') return '전체 항목';
	if (vaultFilter === TRASH_VAULT_ID) return '휴지통';
	return folders.find((f) => f.id === vaultFilter)?.name ?? DEFAULT_VAULT_NAME;
}

/** Applies 2-axis Vault + Type filters, search query, and sort order (pinned first) without touching stored records. */
export function visibleCartridges(items: readonly LocalCartridgeSummary[], ui: VaultUiState): LocalCartridgeSummary[] {
	const searched = filterCartridges(items, ui.query);
	const inVault = searched.filter((item) => {
		if (ui.vaultFilter === TRASH_VAULT_ID) return isTrashedItem(item);
		if (isTrashedItem(item)) return false;
		if (ui.vaultFilter === 'all') return true;
		return itemVaultId(item) === ui.vaultFilter;
	});
	const typed = inVault.filter((item) => {
		if (ui.typeFilter === 'all') return true;
		return itemKind(item) === ui.typeFilter;
	});
	return sortPinnedFirst(typed, (a, b) => {
		if (ui.sort === 'name') return a.name.localeCompare(b.name, 'ko');
		if (ui.sort === 'oldest') return Date.parse(a.updatedAt) - Date.parse(b.updatedAt);
		return Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
	});
}

export function isFresh(pref: { at: number } | undefined, now: number): boolean {
	return pref !== undefined && now - pref.at < CARRY_TTL_MS;
}
