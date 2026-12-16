/**
 * The list frame's lorebook view: level 1 lists the cartridges that hold entries, level 2 one cartridge's entries with
 * the ones already on the page dimmed under 추가됨. The content slides between levels while the rows' height follows.
 * Like the fields list, it asks for a Fill only from a real click here or a key the content script passed on.
 */
import { isListKey, rowsThatFit, VISIBLE_ROWS } from '../inlineList';
import {
	isLoreNavKey,
	LORE_ADDED,
	LORE_ALL,
	LORE_BACK,
	LORE_EMPTY_BODY,
	LORE_EMPTY_TITLE,
	LORE_TITLE,
	loreCartridgeSubtitle,
	loreCountText,
	loreFootText,
	LoreModel,
	loreNoMatchText,
	type LoreAction,
	type LoreKey,
	type VisibleCartridge,
	type VisibleEntry,
} from '../inlineLoreList';
import type { InlineToList } from '../inlineProtocol';
import {
	CARD_CHROME,
	cartridgeArt,
	el,
	frameHeight,
	markedText,
	menuElement,
	moreButton,
	openSidePanel,
	renderFade,
	renderMenu,
	rowsHeight,
	watchCardSize,
	type ListPort,
} from './shell';
import { LIST_CSS } from './styles';

type LoreInit = Extract<InlineToList, { type: 'lore-init' }>;
type Motion = 'forward' | 'back' | null;

const BACK_ICON =
	'<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M10 3.5 5.5 8l4.5 4.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>';

export class LoreFrame {
	private readonly model: LoreModel;
	private readonly card: HTMLDivElement;
	private readonly back: HTMLButtonElement;
	private readonly title: HTMLSpanElement;
	private readonly count: HTMLSpanElement;
	private readonly more: HTMLButtonElement;
	private readonly menu: HTMLDivElement;
	private readonly body: HTMLDivElement;
	private readonly foot: HTMLDivElement;
	private readonly footText: HTMLSpanElement;
	private rowsBox: HTMLDivElement | null = null;
	private rowEls: HTMLDivElement[] = [];
	private placed = false;
	private fit = VISIBLE_ROWS;
	private sizeTimer: ReturnType<typeof setTimeout> | null = null;

	constructor(
		private readonly doc: Document,
		private readonly port: ListPort,
		private readonly init: LoreInit,
	) {
		this.model = new LoreModel(init.cartridges, init.query);
		const style = doc.createElement('style');
		style.textContent = LIST_CSS;
		doc.head.append(style);

		const root = el(doc, 'div', 'pl');
		root.dataset.theme = init.theme;
		this.card = el(doc, 'div', 'card lore');

		const head = el(doc, 'div', 'head');
		this.back = el(doc, 'button', 'back');
		this.back.type = 'button';
		this.back.tabIndex = -1;
		this.back.setAttribute('aria-label', LORE_BACK);
		this.back.innerHTML = BACK_ICON;
		this.back.addEventListener('click', (event) => {
			if (event.isTrusted && this.model.back()) this.renderBody('back');
		});
		this.title = el(doc, 'span', 'title', LORE_TITLE);
		this.count = el(doc, 'span', 'count');
		this.more = moreButton(doc);
		head.append(this.back, this.title, this.count, this.more);

		this.menu = menuElement(
			doc,
			(action) => this.act({ type: 'menu', action }),
			(index) => {
				if (this.model.menuActive === index) return;
				this.model.menuActive = index;
				this.renderMenu();
			},
		);

		this.body = el(doc, 'div', 'body');
		this.foot = el(doc, 'div', 'foot');
		const ftxt = el(doc, 'span', 'ftxt');
		this.footText = el(doc, 'span', '');
		ftxt.append(this.footText);
		this.foot.append(ftxt);

		this.card.append(head, this.body, this.foot, this.menu);
		root.append(this.card);
		doc.body.append(root);

		this.more.addEventListener('click', (event) => {
			if (!event.isTrusted) return;
			this.model.toggleMenu();
			this.renderMenu();
		});
		// Keep focus where it is: a press in the list must not take the caret out of the site's box.
		doc.addEventListener('mousedown', (event) => {
			if (!event.isTrusted) return;
			event.preventDefault();
			const target = event.target as Node;
			if (!this.card.contains(target)) this.act({ type: 'close' });
			else if (this.model.menu && !this.menu.contains(target) && target !== this.more && !this.more.contains(target)) {
				this.model.toggleMenu(false);
				this.renderMenu();
			}
		});
		doc.addEventListener('keydown', (event) => {
			if (!event.isTrusted || !(isListKey(event.key) || isLoreNavKey(event.key))) return;
			if (event.key !== 'Tab') event.preventDefault();
			this.key(event.key, event.isComposing);
		});

		this.renderBody(null);
		this.renderMenu();
		watchCardSize(this.card, () => this.reportSize());
	}

	key(key: LoreKey, composing: boolean): void {
		const wasMenu = this.model.menu;
		const result = this.model.key(key, composing);
		if (wasMenu || this.model.menu) this.renderMenu();
		if (result.moved) this.renderBody(result.moved);
		else this.renderActive(true);
		if (result.action) this.act(result.action);
	}

	query(query: string): void {
		if (query === this.model.query) return;
		this.model.setQuery(query);
		this.renderBody(null);
	}

	place(above: boolean, room: number): void {
		this.card.classList.toggle('above', above);
		const fit = rowsThatFit(room, CARD_CHROME);
		if (fit !== this.fit) {
			this.fit = fit;
			if (this.rowsBox) {
				this.rowsBox.style.height = rowsHeight(this.model.shown, this.fit);
				renderFade(this.rowsBox);
				this.renderActive(true);
				this.reportSize();
			}
		}
		if (this.placed) return;
		this.placed = true;
		void this.card.offsetWidth;
		this.card.classList.add('in');
	}

	private act(action: LoreAction): void {
		switch (action.type) {
			case 'choose':
				this.port.postMessage({ type: 'lore-choose', cartridgeId: action.cartridgeId, entryIndex: action.entryIndex });
				return;
			case 'all':
				this.port.postMessage({ type: 'lore-all', cartridgeId: action.cartridgeId });
				return;
			case 'menu':
				if (action.action === 'sidepanel') openSidePanel(this.port, this.init.windowId);
				else this.port.postMessage({ type: 'menu', action: action.action });
				return;
			case 'close':
				this.port.postMessage({ type: 'close' });
				return;
		}
	}

	private renderHead(): void {
		const model = this.model;
		const level = model.level;
		this.back.hidden = level !== 2;
		this.title.textContent = level === 2 ? (model.cartridge?.name ?? LORE_TITLE) : LORE_TITLE;
		this.count.textContent = loreCountText(model.shown, model.query);
		this.footText.textContent = loreFootText(this.init.layout, level);
		this.card.dataset.level = String(level);
	}

	/** The rows for the level on screen; `motion` slides them in from the side the creator went. */
	private renderBody(motion: Motion): void {
		const model = this.model;
		this.renderHead();
		this.rowEls = [];
		if (model.cartridges.length === 0) {
			const empty = el(this.doc, 'div', 'empty-state');
			empty.append(el(this.doc, 'div', 'empty-title', LORE_EMPTY_TITLE), el(this.doc, 'div', 'empty-body', LORE_EMPTY_BODY));
			this.body.replaceChildren(empty);
			this.rowsBox = null;
			this.foot.hidden = true;
		} else if (model.shown === 0) {
			this.body.replaceChildren(el(this.doc, 'div', 'no-hit', loreNoMatchText(model.level, model.query)));
			this.rowsBox = null;
			this.foot.hidden = true;
		} else {
			this.foot.hidden = false;
			// The same box across levels, so its height eases from one level's rows to the other's.
			const rows = this.rowsBox ?? this.newRows();
			const view = el(this.doc, 'div', motion === 'forward' ? 'view slide-fwd' : motion === 'back' ? 'view slide-back' : 'view');
			if (model.level === 1) model.cartridgesShown.forEach((item, index) => view.append(this.cartridgeRow(item, index)));
			else model.entriesShown.forEach((item, index) => view.append(this.entryRow(item, index)));
			rows.replaceChildren(view);
			rows.setAttribute('aria-label', model.level === 1 ? '카트리지' : '로어북 항목');
			rows.style.height = rowsHeight(model.shown, this.fit);
			if (motion) rows.scrollTop = 0;
			if (rows.parentElement !== this.body) this.body.replaceChildren(rows);
			this.rowsBox = rows;
			renderFade(rows);
		}
		this.renderActive(true);
		this.reportSize();
	}

	private newRows(): HTMLDivElement {
		const rows = el(this.doc, 'div', 'rows');
		rows.setAttribute('role', 'listbox');
		rows.addEventListener('scroll', () => renderFade(rows), { passive: true });
		return rows;
	}

	private baseRow(index: number, disabled: boolean): HTMLDivElement {
		const row = el(this.doc, 'div', 'row');
		row.id = `row-${index}`;
		row.setAttribute('role', 'option');
		if (disabled) row.setAttribute('aria-disabled', 'true');
		row.style.setProperty('--i', String(Math.min(index, VISIBLE_ROWS)));
		row.addEventListener('pointermove', () => {
			if (disabled || this.model.active === index) return;
			this.model.hover(index);
			this.renderActive(false);
		});
		this.rowEls.push(row);
		return row;
	}

	private cartridgeRow(item: VisibleCartridge, index: number): HTMLDivElement {
		const cartridge = item.cartridge;
		const row = this.baseRow(index, false);
		const txt = el(this.doc, 'span', 'txt');
		txt.append(
			markedText(this.doc, 'nm', cartridge.name, item.match),
			el(this.doc, 'span', 'sub', loreCartridgeSubtitle(cartridge.total, cartridge.onPage)),
		);
		row.append(cartridgeArt(this.doc, cartridge.id, cartridge.name), txt);
		if (this.init.layout !== 'draft') {
			const all = el(this.doc, 'button', 'all', LORE_ALL);
			all.type = 'button';
			all.tabIndex = -1;
			all.addEventListener('click', (event) => {
				event.stopPropagation();
				if (!event.isTrusted) return;
				const action = this.model.all(index);
				if (action) this.act(action);
			});
			row.append(all);
		}
		const go = el(this.doc, 'span', 'go', '›');
		go.setAttribute('aria-hidden', 'true');
		row.append(go);
		row.addEventListener('click', (event) => {
			if (event.isTrusted && this.model.enter(index)) this.renderBody('forward');
		});
		return row;
	}

	private entryRow(item: VisibleEntry, index: number): HTMLDivElement {
		const entry = item.entry;
		const row = this.baseRow(index, entry.added);
		row.classList.add('entry');
		const txt = el(this.doc, 'span', 'txt');
		txt.append(markedText(this.doc, 'nm', entry.title, item.match), el(this.doc, 'span', 'sub', entry.detail));
		row.append(txt);
		if (entry.added) {
			row.append(el(this.doc, 'span', 'added', LORE_ADDED));
		} else {
			const enter = el(this.doc, 'span', 'enter', '↵');
			enter.setAttribute('aria-hidden', 'true');
			row.append(enter);
		}
		row.addEventListener('click', (event) => {
			if (!event.isTrusted) return;
			const action = this.model.choose(index);
			if (action) this.act(action);
		});
		return row;
	}

	private renderActive(scroll: boolean): void {
		const active = this.model.choosable > 0 ? this.model.active : -1;
		this.rowEls.forEach((row, index) => row.setAttribute('aria-selected', String(index === active)));
		const row = this.rowEls[active];
		if (row) this.rowsBox?.setAttribute('aria-activedescendant', row.id);
		else this.rowsBox?.removeAttribute('aria-activedescendant');
		if (scroll && row) row.scrollIntoView({ block: 'nearest' });
	}

	private renderMenu(): void {
		renderMenu({ card: this.card, more: this.more, menu: this.menu }, this.model.menu, this.model.menuActive);
		this.reportSize();
	}

	/** The frame's height and the level for the content script, which then knows whether ← → belong to the list. */
	private reportSize(): void {
		if (this.sizeTimer) return;
		this.sizeTimer = setTimeout(() => {
			this.sizeTimer = null;
			const menu = this.model.menu;
			this.port.postMessage({
				type: 'size',
				size: {
					height: frameHeight(this.card, this.rowsBox, menu ? this.menu : null),
					rows: this.model.choosable,
					menu,
					level: this.model.level,
				},
			});
		}, 0);
	}
}
