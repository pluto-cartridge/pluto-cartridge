/**
 * The in-page list's rules as plain functions, shared by the content script, the list frame and the tests: when the
 * list opens by itself, how keys move the active row (IME composition never acts), where the list sits against its
 * field, what each row's second line says and how the name filter matches.
 */
import type { Rect } from './inlineGeometry';
import type { InlineFillScope, InlineListRow } from './inlineProtocol';

export const LIST_WIDTH = 312;
export const LIST_GAP = 6;
export const ROW_HEIGHT = 56;
export const VISIBLE_ROWS = 4;
/** Kept between the list and the viewport's edges. */
export const VIEWPORT_MARGIN = 8;
/** Room around the list inside its frame for the shadow; the frame is this much larger on every side. */
export const LIST_FRAME_PAD = 12;
const PREVIEW_CHARS = 48;

export interface AutoOpenInput {
	/** The creator's auto-open switch. */
	autoOpen: boolean;
	cartridges: number;
	/** The field has no text. */
	fieldEmpty: boolean;
	/** The last write into this field was a Pluto Fill (until the creator edits it). */
	filledByUs: boolean;
	/** The creator closed the list on this field since it was focused. */
	dismissed: boolean;
}

/** Whether focusing a field opens the list without a click. */
export function autoOpens(input: AutoOpenInput): boolean {
	return input.autoOpen && input.cartridges > 0 && input.fieldEmpty && !input.filledByUs && !input.dismissed;
}

export interface ListState {
	/** Rows on screen after the filter. */
	count: number;
	active: number;
	menu: boolean;
	menuCount: number;
	menuActive: number;
}

export type ListKey = 'ArrowDown' | 'ArrowUp' | 'Enter' | 'Escape' | 'Tab';

export type ListEffect =
	| { type: 'choose'; index: number }
	| { type: 'menu-choose'; index: number }
	| { type: 'close' }
	| null;

const LIST_KEYS: ReadonlySet<string> = new Set<ListKey>(['ArrowDown', 'ArrowUp', 'Enter', 'Escape', 'Tab']);

export function isListKey(key: string): key is ListKey {
	return LIST_KEYS.has(key);
}

export function initialListState(count: number, menuCount: number): ListState {
	return { count, active: 0, menu: false, menuCount, menuActive: 0 };
}

function wrap(index: number, count: number): number {
	return count === 0 ? 0 : (index + count) % count;
}

/**
 * One key on the open list. While an IME is composing nothing happens, so Enter that commits a Hangul syllable never
 * fills. Esc closes the menu before the list; Tab closes everything and lets focus move on.
 */
export function listKey(state: ListState, key: ListKey, composing: boolean): { state: ListState; effect: ListEffect } {
	if (composing) return { state, effect: null };
	if (key === 'Tab') return { state: { ...state, menu: false }, effect: { type: 'close' } };
	if (key === 'Escape') {
		if (state.menu) return { state: { ...state, menu: false }, effect: null };
		return { state, effect: { type: 'close' } };
	}
	if (state.menu) {
		const at = state.menuActive;
		switch (key) {
			case 'ArrowDown':
				return { state: { ...state, menuActive: wrap(at + 1, state.menuCount) }, effect: null };
			case 'ArrowUp':
				return { state: { ...state, menuActive: wrap(at - 1, state.menuCount) }, effect: null };
			case 'Enter':
				return { state: { ...state, menu: false }, effect: { type: 'menu-choose', index: at } };
		}
	}
	switch (key) {
		case 'ArrowDown':
			return { state: { ...state, active: wrap(state.active + 1, state.count) }, effect: null };
		case 'ArrowUp':
			return { state: { ...state, active: wrap(state.active - 1, state.count) }, effect: null };
		case 'Enter':
			return { state, effect: state.count > 0 ? { type: 'choose', index: state.active } : null };
	}
}

/** The mouse and the keys share one active row. */
export function hoverRow(state: ListState, index: number): ListState {
	return index >= 0 && index < state.count ? { ...state, active: index } : state;
}

/** A new filter result: the first row becomes active again. */
export function withCount(state: ListState, count: number): ListState {
	return { ...state, count, active: 0 };
}

export function toggleMenu(state: ListState, open = !state.menu): ListState {
	return { ...state, menu: open, menuActive: 0 };
}

export interface ListPlacementInput {
	/** The field's visual box. */
	box: Rect;
	viewport: { width: number; height: number };
	/** The list's height. */
	height: number;
	width?: number;
}

/** Which side of the field the list opens on, and how tall it may grow there. */
export interface ListSide {
	/** Opened upward because the room below was too small. */
	above: boolean;
	/** The height the list can take on that side before it leaves the viewport. */
	room: number;
}

export interface ListPlacement extends ListSide {
	left: number;
	top: number;
}

/** Right-aligned with the field, 6 px below it, or above when it does not fit below and there is more room above. */
export function listPlacement({ box, viewport, height, width = LIST_WIDTH }: ListPlacementInput): ListPlacement {
	const right = box.left + box.width;
	const maxLeft = viewport.width - width - VIEWPORT_MARGIN;
	const left = Math.max(VIEWPORT_MARGIN, Math.min(right - width, maxLeft));
	const below = viewport.height - VIEWPORT_MARGIN - (box.top + box.height + LIST_GAP);
	const aboveRoom = box.top - LIST_GAP - VIEWPORT_MARGIN;
	const above = below < height && aboveRoom > below;
	const top = above ? box.top - LIST_GAP - height : box.top + box.height + LIST_GAP;
	return { left: Math.round(left), top: Math.round(top), above, room: Math.max(0, Math.floor(above ? aboveRoom : below)) };
}

/** How many rows fit in `room` px of list beside `chrome` px of header, footer and padding: one to four. */
export function rowsThatFit(room: number, chrome: number): number {
	return Math.max(1, Math.min(VISIBLE_ROWS, Math.floor((room - chrome) / ROW_HEIGHT)));
}

/** One line of a value: whitespace collapsed, cut with an ellipsis. */
export function valuePreview(value: string, max = PREVIEW_CHARS): string {
	const line = value.replace(/\s+/g, ' ').trim();
	const chars = Array.from(line);
	return chars.length > max ? `${chars.slice(0, max - 1).join('')}…` : line;
}

export interface SubtitleInput {
	fieldLabel: string;
	/** The field is the character's name: the row shows the cartridge's short line instead of the name again. */
	nameField: boolean;
	/** What this cartridge would write into the field. */
	value: string;
	shortLine: string;
}

/** The second line of a cartridge that has nothing for an extra-field box. */
export const EXTRA_EMPTY_TEXT = '이 칸 내용 없음';

export function rowSubtitle({ fieldLabel, nameField, value, shortLine }: SubtitleInput): string {
	if (nameField) return valuePreview(shortLine) || '한 줄 소개 없음';
	const preview = valuePreview(value);
	return `${fieldLabel} · ${preview || '비어 있음'}`;
}

export interface NameMatch {
	start: number;
	end: number;
}

function fold(text: string): string {
	return text.normalize('NFC').toLocaleLowerCase('ko');
}

/** Where the typed text appears in a cartridge's name, or null. An empty query matches every name. */
export function matchName(name: string, query: string): NameMatch | null {
	const q = fold(query.trim());
	if (!q) return { start: 0, end: 0 };
	const shown = name.normalize('NFC');
	const folded = fold(shown);
	const start = folded.indexOf(q);
	if (start < 0) return null;
	// A fold that changes length (rare letters such as İ) still matches, just without a highlight.
	return folded.length === shown.length ? { start, end: start + q.length } : { start: 0, end: 0 };
}

export function countText(count: number, query: string): string {
	return query.trim() ? `${count}개 찾음` : `${count}개`;
}

export function footerText(scope: InlineFillScope, fields: number, fieldLabel: string): string {
	return scope === 'all' ? `이 화면 ${fields}칸을 한 번에 채워요` : `‘${fieldLabel}’ 칸만 채워요`;
}

export function noMatchText(query: string): string {
	return `‘${query.trim()}’ 이름의 카트리지가 없어요`;
}

export const LIST_TITLE = '카트리지로 채우기';
export const EMPTY_TITLE = '아직 카트리지가 없어요';
export const EMPTY_BODY = '이 화면에 쓴 내용을 카트리지로 저장해 두면 다음엔 여기서 바로 채워요.';
export const EMPTY_ACTION = '이 화면을 카트리지로 저장';
export const SCOPE_FIELD_LABEL = '이 칸만';
export const SCOPE_ALL_LABEL = '전체 칸';

export const MENU_ITEMS = [
	{ action: 'sidepanel', label: '사이드패널에서 열기' },
	{ action: 'auto-off', label: '칸을 누를 때 자동으로 열지 않기' },
	{ action: 'pause-site', label: '이 사이트에서 아이콘 끄기' },
] as const;

export type InlineMenuAction = (typeof MENU_ITEMS)[number]['action'];

export interface VisibleRow {
	row: InlineListRow;
	/** The typed text inside the name, for the amber highlight; empty when nothing is typed. */
	match: NameMatch;
}

export type ListAction =
	| { type: 'request-save' }
	| { type: 'choose'; cartridgeId: string; scope: InlineFillScope }
	| { type: 'menu'; action: InlineMenuAction }
	| { type: 'close' };

/**
 * The list frame's state: rows, the name filter, the shared active row, the menu and the Fill's scope. Rows that
 * cannot be chosen come after the others, and the keys and the pointer move only among the choosable ones.
 */
export class ListModel {
	query = '';
	private selectedScope: InlineFillScope = 'all';
	get scope(): InlineFillScope { return this.selectedScope; }
	set scope(scope: InlineFillScope) {
		const previous = this.activeRow?.row.id;
		this.selectedScope = scope;
		this.setQuery(this.query);
		const index = this.shown.findIndex(({ row }) => row.id === previous);
		if (index >= 0 && index < this.choosable) this.hover(index);
	}
	state: ListState;
	private shown: VisibleRow[] = [];

	constructor(
		readonly rows: readonly InlineListRow[],
		query = '',
	) {
		this.state = initialListState(0, MENU_ITEMS.length + 1);
		this.setQuery(query);
	}

	get visible(): readonly VisibleRow[] {
		return this.shown;
	}

	get activeRow(): VisibleRow | null {
		return this.state.count > 0 ? (this.shown[this.state.active] ?? null) : null;
	}

	/** Rows after the filter that can be chosen; they lead `visible`. */
	get choosable(): number {
		return this.state.count;
	}

	setQuery(query: string): void {
		this.query = query;
		const open: VisibleRow[] = [];
		const greyed: VisibleRow[] = [];
		for (const row of this.rows) {
			const match = matchName(row.name, query);
			if (!match) continue;
			const disabled = row.disabled || row.fillCount === 0 || (this.scope === 'field' && row.fieldEmpty);
			if (disabled) greyed.push({ row: { ...row, disabled: true, subtitle: EXTRA_EMPTY_TEXT }, match });
			else open.push({ row, match });
		}
		this.shown = [...open, ...greyed];
		this.state = withCount(this.state, open.length);
	}

	hover(index: number): void {
		this.state = hoverRow(this.state, index);
	}

	toggleMenu(open?: boolean): void {
		this.state = toggleMenu(this.state, open);
	}

	key(key: ListKey, composing: boolean): ListAction | null {
		const next = listKey(this.state, key, composing);
		this.state = next.state;
		const effect = next.effect;
		if (!effect) return null;
		if (effect.type === 'close') return effect;
		if (effect.type === 'menu-choose') {
			const item = MENU_ITEMS[effect.index];
			return item ? { type: 'menu', action: item.action } : { type: 'request-save' };
		}
		return this.choose(effect.index);
	}

	choose(index: number): ListAction | null {
		const row = this.shown[index]?.row;
		return row && !row.disabled ? { type: 'choose', cartridgeId: row.id, scope: this.scope } : null;
	}
}
