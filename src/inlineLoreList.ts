/**
 * The list's lorebook mode, as plain rules shared by the background, the list frame and the tests. Level 1 lists the
 * cartridges that hold lorebook entries; level 2 lists one cartridge's entries, with the ones the page already holds
 * dimmed under 추가됨 and out of reach of the keys. → or Enter goes in, ← or Backspace on an empty filter comes back.
 * IME composition never acts.
 */
import { matchName, MENU_ITEMS, type InlineMenuAction, type NameMatch } from './inlineList';
import type { InlineLoreCartridge, InlineLoreEntryRow, InlineLoreLayout } from './inlineProtocol';

export const LORE_TITLE = '로어북 넣기';
export const LORE_EMPTY_TITLE = '로어북 항목이 있는 카트리지가 없어요';
export const LORE_EMPTY_BODY = '로어북을 담은 카트리지를 저장해 두면 여기서 항목을 골라 넣어요.';
export const LORE_ADDED = '추가됨';
export const LORE_ALL = '모두 넣기';
export const LORE_BACK = '카트리지 목록으로';
/** Signatures of the page's entries the list compares against; more are ignored. */
export const LORE_SIGNATURE_MAX = 500;

/** Keys the lorebook list takes besides the list's own: in and out of a cartridge. */
export type LoreNavKey = 'ArrowRight' | 'ArrowLeft' | 'Backspace';
export type LoreKey = 'ArrowDown' | 'ArrowUp' | 'Enter' | 'Escape' | 'Tab' | LoreNavKey;

const NAV_KEYS: ReadonlySet<string> = new Set<LoreNavKey>(['ArrowRight', 'ArrowLeft', 'Backspace']);

export function isLoreNavKey(key: string): key is LoreNavKey {
	return NAV_KEYS.has(key);
}

export type LoreLevel = 1 | 2;

export function loreCountText(count: number, query: string): string {
	return query.trim() ? `${count}개 찾음` : `${count}개`;
}

/** Level 1's second line: 「로어북 12개 · 이 화면에 3개 있음」. */
export function loreCartridgeSubtitle(total: number, onPage: number): string {
	return onPage > 0 ? `로어북 ${total}개 · 이 화면에 ${onPage}개 있음` : `로어북 ${total}개`;
}

export function loreFootText(layout: InlineLoreLayout, level: LoreLevel): string {
	if (layout === 'draft') return '새 항목 칸에 채워요 · 추가 버튼은 직접 눌러요';
	if (layout === 'rows') return level === 1 ? '고른 항목은 이 줄에, 모두 넣기는 빈 줄에' : '고른 항목을 이 줄에 채워요';
	return '고른 항목을 로어북 목록에 넣어요';
}

export function loreNoMatchText(level: LoreLevel, query: string): string {
	return level === 1 ? `‘${query.trim()}’ 이름의 카트리지나 항목이 없어요` : `‘${query.trim()}’ 제목의 항목이 없어요`;
}

export interface VisibleCartridge {
	cartridge: InlineLoreCartridge;
	match: NameMatch;
}

export interface VisibleEntry {
	entry: InlineLoreEntryRow;
	match: NameMatch;
}

export type LoreAction =
	| { type: 'choose'; cartridgeId: string; entryIndex: number }
	| { type: 'all'; cartridgeId: string }
	| { type: 'menu'; action: InlineMenuAction }
	| { type: 'close' };

export interface LoreKeyResult {
	action: LoreAction | null;
	/** The level changed: forward into a cartridge, or back to the list of cartridges. */
	moved: 'forward' | 'back' | null;
}

const NO_MATCH: NameMatch = { start: 0, end: 0 };

function wrap(index: number, count: number): number {
	return count === 0 ? 0 : (index + count) % count;
}

/**
 * The lorebook list's state. One filter serves both levels: on level 1 it keeps cartridges whose name or any entry
 * title holds the typed text, on level 2 the entries whose title does. Going back keeps the cartridge that was open
 * active.
 */
export class LoreModel {
	query = '';
	level: LoreLevel = 1;
	active = 0;
	menu = false;
	menuActive = 0;
	private open: InlineLoreCartridge | null = null;
	private level1: VisibleCartridge[] = [];
	private level2: VisibleEntry[] = [];
	private level2Open = 0;

	constructor(
		readonly cartridges: readonly InlineLoreCartridge[],
		query = '',
	) {
		this.setQuery(query);
	}

	/** The cartridge open on level 2. */
	get cartridge(): InlineLoreCartridge | null {
		return this.open;
	}

	get cartridgesShown(): readonly VisibleCartridge[] {
		return this.level1;
	}

	get entriesShown(): readonly VisibleEntry[] {
		return this.level2;
	}

	/** Rows on screen at this level. */
	get shown(): number {
		return this.level === 1 ? this.level1.length : this.level2.length;
	}

	/** Rows the keys and the pointer can reach; on level 2 the entries not added yet, which lead the list. */
	get choosable(): number {
		return this.level === 1 ? this.level1.length : this.level2Open;
	}

	setQuery(query: string): void {
		this.query = query;
		this.level1 = [];
		for (const cartridge of this.cartridges) {
			const match = matchName(cartridge.name, query);
			if (match) this.level1.push({ cartridge, match });
			else if (cartridge.entries.some((entry) => matchName(entry.title, query))) this.level1.push({ cartridge, match: NO_MATCH });
		}
		this.filterEntries();
		this.active = 0;
	}

	hover(index: number): void {
		if (index >= 0 && index < this.choosable) this.active = index;
	}

	toggleMenu(open = !this.menu): void {
		this.menu = open;
		this.menuActive = 0;
	}

	/** Level 2 for the cartridge at `index` on level 1. */
	enter(index: number): boolean {
		const item = this.level1[index];
		if (this.level !== 1 || !item) return false;
		this.open = item.cartridge;
		this.level = 2;
		this.filterEntries();
		this.active = 0;
		return true;
	}

	back(): boolean {
		if (this.level !== 2) return false;
		const open = this.open;
		this.level = 1;
		this.open = null;
		this.level2 = [];
		this.level2Open = 0;
		const at = this.level1.findIndex((item) => item.cartridge === open);
		this.active = Math.max(0, at);
		return true;
	}

	key(key: LoreKey, composing: boolean): LoreKeyResult {
		const none: LoreKeyResult = { action: null, moved: null };
		if (composing) return none;
		if (key === 'Tab') {
			this.menu = false;
			return { action: { type: 'close' }, moved: null };
		}
		if (key === 'Escape') {
			if (this.menu) {
				this.menu = false;
				return none;
			}
			return { action: { type: 'close' }, moved: null };
		}
		if (this.menu) {
			if (key === 'ArrowDown') this.menuActive = wrap(this.menuActive + 1, MENU_ITEMS.length);
			else if (key === 'ArrowUp') this.menuActive = wrap(this.menuActive - 1, MENU_ITEMS.length);
			else if (key === 'Enter') {
				this.menu = false;
				const item = MENU_ITEMS[this.menuActive];
				return { action: item ? { type: 'menu', action: item.action } : null, moved: null };
			}
			return none;
		}
		switch (key) {
			case 'ArrowDown':
				this.active = wrap(this.active + 1, this.choosable);
				return none;
			case 'ArrowUp':
				this.active = wrap(this.active - 1, this.choosable);
				return none;
			case 'ArrowRight':
				return this.level === 1 && this.enter(this.active) ? { action: null, moved: 'forward' } : none;
			case 'ArrowLeft':
				return this.back() ? { action: null, moved: 'back' } : none;
			case 'Backspace':
				return !this.query && this.back() ? { action: null, moved: 'back' } : none;
			case 'Enter':
				if (this.level === 1) return this.enter(this.active) ? { action: null, moved: 'forward' } : none;
				return { action: this.choose(this.active), moved: null };
		}
	}

	/** The entry at `index` on level 2, when it is not on the page yet. */
	choose(index: number): LoreAction | null {
		const open = this.open;
		const item = this.level2[index];
		if (this.level !== 2 || !open || !item || item.entry.added) return null;
		return { type: 'choose', cartridgeId: open.id, entryIndex: item.entry.index };
	}

	/** 모두 넣기 on a level-1 row. */
	all(index: number): LoreAction | null {
		const item = this.level1[index];
		return this.level === 1 && item ? { type: 'all', cartridgeId: item.cartridge.id } : null;
	}

	private filterEntries(): void {
		const open: VisibleEntry[] = [];
		const added: VisibleEntry[] = [];
		for (const entry of this.open?.entries ?? []) {
			const match = matchName(entry.title, this.query);
			if (match) (entry.added ? added : open).push({ entry, match });
		}
		this.level2 = [...open, ...added];
		this.level2Open = open.length;
	}
}
