/**
 * What the in-page icon, the list frame and the background say over their ports. The content script runs in the
 * page's tab and is the least trusted part of the extension: it learns the platform maps (public), the auto-open
 * switch and how many cartridges the vault holds, never a cartridge. Names and previews go only to the list frame, an
 * extension page the page cannot read; a cartridge's values reach the content script only inside a `fill`, which the
 * background sends after a choice in that frame.
 *
 * On a lorebook editor the list opens in lorebook mode: the page sends the titles and contents of the entries it
 * already holds (its own text), the frame gets the cartridges' entries, and the page learns an entry only inside the
 * `lore-fill` that follows a choice.
 */
import type { InlineMenuAction } from './inlineList';
import { isListKey, MENU_ITEMS } from './inlineList';
import { isLoreNavKey, LORE_SIGNATURE_MAX, type LoreKey } from './inlineLoreList';
import { isSaveFromPage, isSaveToPage, type SaveFromPage, type SaveToPage } from './inlineSaveProtocol';
import type { AutoDetectSlotsByScope } from './koreanAutoDetectStore';
import type { ToastTheme } from './pageTheme';
import type { ExtensionCharacterSpec, ExtensionLorebookEntry, PlatformFormMap } from './types';

/** `chrome.runtime.connect` name of the content script's port. */
export const INLINE_PAGE_PORT = 'pluto-inline-page';
/** `chrome.runtime.connect` name of the list frame's port. */
export const INLINE_LIST_PORT = 'pluto-inline-list';
/** The list frame's page, web-accessible (with the save prompt's, inlineSaveProtocol.ts). */
export const INLINE_LIST_PAGE = 'inline-dropdown.html';

/** Fill every recognised field, or only the one the icon sits on. */
export type InlineFillScope = 'all' | 'field';

export interface InlineConfig {
	maps: PlatformFormMap[];
	savedAutoMappingsByScope?: AutoDetectSlotsByScope;
	autoOpen: boolean;
	/** Cartridges in the vault; the list never opens by itself on an empty vault. */
	cartridges: number;
}

/** A box the Fill cut to the page's limit. */
export interface InlineTruncation {
	key: string;
	limit: number;
}

export interface InlineFillReport {
	filled: number;
	truncated: InlineTruncation[];
}

/** How the page's Fill finds its values: through a platform map, or through the auto-detector's slots. */
export type InlineFillSource = { kind: 'map'; mapId: string } | { kind: 'auto'; slots: string[] };

/** The box the list opened on. */
export interface InlineBox { key: string; occupied: boolean }

export interface InlineListField {
	key: string;
	label: string;
}

/** What the list frame reports about itself. */
export interface InlineListSize {
	height: number;
	/** Rows after the filter. */
	rows: number;
	menu: boolean;
	/** Lorebook mode: the level on screen, which decides whether ← → and Backspace belong to the list or the box. */
	level?: 1 | 2;
}

/** How a lorebook editor takes entries: one 새 항목 form, rows edited in place, or the page's bridge. */
export type InlineLoreLayout = 'draft' | 'rows' | 'bridge';

/** One entry the page already holds, for 추가됨. */
export interface InlineLoreSignature {
	title: string;
	content: string;
}

/** One entry on level 2: what the frame shows; `index` is its place in the cartridge's entries. */
export interface InlineLoreEntryRow {
	index: number;
	title: string;
	detail: string;
	added: boolean;
}

/** One cartridge on level 1. */
export interface InlineLoreCartridge {
	id: string;
	name: string;
	total: number;
	/** Entries the page already holds. */
	onPage: number;
	entries: InlineLoreEntryRow[];
}

/** A lorebook Fill writes the entry into the box's own row or draft, or every missing entry. */
export type InlineLoreTarget = 'focused' | 'all';

/** One cartridge row: what the list frame shows, never sent to the page. */
export interface InlineListRow {
	id: string;
	name: string;
	subtitle: string;
	/** Listed greyed and not choosable: the cartridge has nothing for this box. */
	disabled?: boolean;
	fieldEmpty?: boolean;
	fillCount?: number;
	replaceCount?: number;
	fieldOccupied?: boolean;
}

export type InlineToPage =
	| { type: 'config'; config: InlineConfig }
	/** The list for `id` may load: the frame's one-time pass. */
	| { type: 'list-session'; id: number; nonce: string }
	| { type: 'list-size'; id: number; size: InlineListSize }
	/** The frame closed the list (Esc, a menu item, a click on its empty edge). */
	| { type: 'list-closed'; id: number }
	/** The creator turned the icon off here from the list's menu; the page shows the toast with 되돌리기. */
	| { type: 'paused' }
	| { type: 'pause-failed' }
	| { type: 'resumed'; ok: boolean }
	| {
			type: 'fill';
			id: number;
			spec: ExtensionCharacterSpec;
			name: string;
			scope: InlineFillScope;
			/** The field the icon sits on; with `scope: 'field'` the only one written. */
			fieldKey: string | null;
	  }
	| { type: 'lore-fill'; id: number; name: string; entries: ExtensionLorebookEntry[]; target: InlineLoreTarget }
	/** The panel's lorebook helper, handed to the icon: focus the editor's first box and open the list there. */
	| { type: 'lore-focus'; id: number }
	| SaveToPage;

export type InlineFromPage =
	| { type: 'hello' }
	| { type: 'list-open'; id: number; field: InlineListField; source: InlineFillSource; boxes?: InlineBox[]; fields: number; query: string; theme: ToastTheme }
	| { type: 'lore-open'; id: number; layout: InlineLoreLayout; onPage: InlineLoreSignature[]; query: string; theme: ToastTheme }
	| { type: 'list-key'; id: number; key: LoreKey; composing: boolean }
	| { type: 'list-query'; id: number; query: string }
	| { type: 'list-placed'; id: number; above: boolean; room: number }
	| { type: 'list-close'; id: number }
	/** 되돌리기 on the pause toast. */
	| { type: 'resume' }
	| { type: 'fill-result'; id: number; ok: true; report: InlineFillReport }
	| { type: 'fill-result'; id: number; ok: false; error: string }
	| { type: 'lore-focus-result'; id: number; ok: boolean }
	| SaveFromPage;

function record(value: unknown): Record<string, unknown> | null {
	return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : null;
}

function isRoom(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isTheme(value: unknown): value is ToastTheme {
	return value === 'light' || value === 'dark';
}

function isFillSource(value: unknown): value is InlineFillSource {
	const source = record(value);
	if (!source) return false;
	if (source.kind === 'map') return typeof source.mapId === 'string';
	return source.kind === 'auto' && Array.isArray(source.slots) && source.slots.every((slot) => typeof slot === 'string');
}

function isListSize(value: unknown): value is InlineListSize {
	const size = record(value);
	return (
		size !== null &&
		typeof size.height === 'number' &&
		typeof size.rows === 'number' &&
		typeof size.menu === 'boolean' &&
		(size.level === undefined || size.level === 1 || size.level === 2)
	);
}

function isKey(value: unknown): value is LoreKey {
	return typeof value === 'string' && (isListKey(value) || isLoreNavKey(value));
}

function isLoreLayout(value: unknown): value is InlineLoreLayout {
	return value === 'draft' || value === 'rows' || value === 'bridge';
}

function isSignatures(value: unknown): value is InlineLoreSignature[] {
	return (
		Array.isArray(value) &&
		value.length <= LORE_SIGNATURE_MAX &&
		value.every((item) => {
			const signature = record(item);
			return signature !== null && typeof signature.title === 'string' && typeof signature.content === 'string';
		})
	);
}

function isLoreEntry(value: unknown): value is ExtensionLorebookEntry {
	const entry = record(value);
	return (
		entry !== null &&
		typeof entry.title === 'string' &&
		typeof entry.content === 'string' &&
		Array.isArray(entry.keywords) &&
		entry.keywords.every((keyword) => typeof keyword === 'string')
	);
}

function isLoreCartridge(value: unknown): value is InlineLoreCartridge {
	const cartridge = record(value);
	return (
		cartridge !== null &&
		typeof cartridge.id === 'string' &&
		typeof cartridge.name === 'string' &&
		typeof cartridge.total === 'number' &&
		typeof cartridge.onPage === 'number' &&
		Array.isArray(cartridge.entries) &&
		cartridge.entries.every((item) => {
			const entry = record(item);
			return (
				entry !== null &&
				typeof entry.index === 'number' &&
				typeof entry.title === 'string' &&
				typeof entry.detail === 'string' &&
				typeof entry.added === 'boolean'
			);
		})
	);
}

function isListMessage(msg: Record<string, unknown>): boolean {
	if (typeof msg.id !== 'number') return false;
	switch (msg.type) {
		case 'list-open': {
			const field = record(msg.field);
			return (
				field !== null &&
				typeof field.key === 'string' &&
				typeof field.label === 'string' &&
				isFillSource(msg.source) &&
				(msg.boxes === undefined || (Array.isArray(msg.boxes) && msg.boxes.every(box =>
					typeof record(box)?.key === 'string' && typeof record(box)?.occupied === 'boolean'))) &&
				typeof msg.fields === 'number' &&
				typeof msg.query === 'string' &&
				isTheme(msg.theme)
			);
		}
		case 'lore-open':
			return isLoreLayout(msg.layout) && isSignatures(msg.onPage) && typeof msg.query === 'string' && isTheme(msg.theme);
		case 'list-key':
			return isKey(msg.key) && typeof msg.composing === 'boolean';
		case 'list-query':
			return typeof msg.query === 'string';
		case 'list-placed':
			return typeof msg.above === 'boolean' && isRoom(msg.room);
		case 'list-close':
			return true;
		default:
			return false;
	}
}

export function isInlineFromPage(value: unknown): value is InlineFromPage {
	const msg = record(value);
	if (!msg) return false;
	if (msg.type === 'hello' || msg.type === 'resume') return true;
	if (typeof msg.type === 'string' && msg.type.startsWith('save-')) return isSaveFromPage(msg);
	if (msg.type === 'lore-open' || (typeof msg.type === 'string' && msg.type.startsWith('list-'))) return isListMessage(msg);
	if (msg.type === 'lore-focus-result') return typeof msg.id === 'number' && typeof msg.ok === 'boolean';
	if (msg.type !== 'fill-result' || typeof msg.id !== 'number') return false;
	if (msg.ok === false) return typeof msg.error === 'string';
	const report = record(msg.report);
	return (
		msg.ok === true &&
		report !== null &&
		typeof report.filled === 'number' &&
		Array.isArray(report.truncated) &&
		report.truncated.every((item) => {
			const cut = record(item);
			return cut !== null && typeof cut.key === 'string' && typeof cut.limit === 'number';
		})
	);
}

export function isInlineToPage(value: unknown): value is InlineToPage {
	const msg = record(value);
	if (!msg) return false;
	if (typeof msg.type === 'string' && msg.type.startsWith('save-')) return isSaveToPage(msg);
	switch (msg.type) {
		case 'config': {
			const config = record(msg.config);
			return config !== null && Array.isArray(config.maps) && typeof config.autoOpen === 'boolean' && typeof config.cartridges === 'number';
		}
		case 'list-session':
			return typeof msg.id === 'number' && typeof msg.nonce === 'string';
		case 'list-size':
			return typeof msg.id === 'number' && isListSize(msg.size);
		case 'list-closed':
			return typeof msg.id === 'number';
		case 'pause-failed':
		case 'paused':
			return true;
		case 'resumed':
			return typeof msg.ok === 'boolean';
		case 'lore-fill':
			return (
				typeof msg.id === 'number' &&
				typeof msg.name === 'string' &&
				Array.isArray(msg.entries) &&
				msg.entries.every(isLoreEntry) &&
				(msg.target === 'focused' || msg.target === 'all')
			);
		case 'lore-focus':
			return typeof msg.id === 'number';
	}
	return (
		msg.type === 'fill' &&
		typeof msg.id === 'number' &&
		record(msg.spec) !== null &&
		typeof msg.name === 'string' &&
		(msg.scope === 'all' || msg.scope === 'field') &&
		(msg.fieldKey === null || typeof msg.fieldKey === 'string')
	);
}

/** What the background tells the list frame. */
export type InlineToList =
	| { type: 'feedback'; text: string }
	| {
			type: 'init';
			rows: InlineListRow[];
			field: InlineListField;
			fields: number;
			query: string;
			theme: ToastTheme;
			/** The tab's window, for opening the side panel from a click in the frame. */
			windowId: number | null;
	  }
	| {
			type: 'lore-init';
			cartridges: InlineLoreCartridge[];
			layout: InlineLoreLayout;
			query: string;
			theme: ToastTheme;
			windowId: number | null;
	  }
	| { type: 'key'; key: LoreKey; composing: boolean }
	| { type: 'query'; query: string }
	| { type: 'placed'; above: boolean; room: number };

/** What the list frame tells the background. */
export type InlineFromList =
	| { type: 'request-save' }
	| { type: 'hello'; nonce: string }
	| { type: 'size'; size: InlineListSize }
	| { type: 'choose'; cartridgeId: string; scope: InlineFillScope }
	| { type: 'lore-choose'; cartridgeId: string; entryIndex: number }
	| { type: 'lore-all'; cartridgeId: string }
	| { type: 'close' }
	| { type: 'menu'; action: InlineMenuAction };

const MENU_ACTIONS: ReadonlySet<string> = new Set(MENU_ITEMS.map((item) => item.action));

export function isInlineFromList(value: unknown): value is InlineFromList {
	const msg = record(value);
	if (!msg) return false;
	switch (msg.type) {
		case 'hello':
			return typeof msg.nonce === 'string';
		case 'size':
			return isListSize(msg.size);
		case 'choose':
			return typeof msg.cartridgeId === 'string' && (msg.scope === 'all' || msg.scope === 'field');
		case 'lore-choose':
			return typeof msg.cartridgeId === 'string' && Number.isSafeInteger(msg.entryIndex) && Number(msg.entryIndex) >= 0;
		case 'lore-all':
			return typeof msg.cartridgeId === 'string';
		case 'request-save':
		case 'close':
			return true;
		case 'menu':
			return typeof msg.action === 'string' && MENU_ACTIONS.has(msg.action);
		default:
			return false;
	}
}

export function isInlineToList(value: unknown): value is InlineToList {
	const msg = record(value);
	if (!msg) return false;
	switch (msg.type) {
		case 'feedback':
			return typeof msg.text === 'string';
		case 'init': {
			const field = record(msg.field);
			return (
				Array.isArray(msg.rows) &&
				msg.rows.every((item) => {
					const row = record(item);
					return (
						row !== null &&
						typeof row.id === 'string' &&
						typeof row.name === 'string' &&
						typeof row.subtitle === 'string' &&
						(row.disabled === undefined || typeof row.disabled === 'boolean')
					);
				}) &&
				field !== null &&
				typeof field.key === 'string' &&
				typeof field.label === 'string' &&
				typeof msg.fields === 'number' &&
				typeof msg.query === 'string' &&
				isTheme(msg.theme) &&
				(msg.windowId === null || typeof msg.windowId === 'number')
			);
		}
		case 'lore-init':
			return (
				Array.isArray(msg.cartridges) &&
				msg.cartridges.every(isLoreCartridge) &&
				isLoreLayout(msg.layout) &&
				typeof msg.query === 'string' &&
				isTheme(msg.theme) &&
				(msg.windowId === null || typeof msg.windowId === 'number')
			);
		case 'key':
			return isKey(msg.key) && typeof msg.composing === 'boolean';
		case 'query':
			return typeof msg.query === 'string';
		case 'placed':
			return typeof msg.above === 'boolean' && isRoom(msg.room);
		default:
			return false;
	}
}
