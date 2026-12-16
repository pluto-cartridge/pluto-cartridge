/**
 * The in-page list: an extension page the inline content script frames next to the focused box. Cartridge names and
 * previews exist only here, out of the site's reach; the site's own document never holds them. The frame lets itself
 * in with the one-time pass in its URL, gets its rows from the background, and asks for a Fill only from a real click
 * here or from a key the content script saw on the box (a trusted keydown) and passed on.
 */
import {
	countText,
	EMPTY_ACTION,
	EMPTY_BODY,
	EMPTY_TITLE,
	footerText,
	isListKey,
	LIST_TITLE,
	ListModel,
	noMatchText,
	rowsThatFit,
	SCOPE_ALL_LABEL,
	SCOPE_FIELD_LABEL,
	VISIBLE_ROWS,
	type ListAction,
	type VisibleRow,
} from '../inlineList';
import type { LoreKey } from '../inlineLoreList';
import { INLINE_LIST_PORT, isInlineToList, type InlineToList } from '../inlineProtocol';
import { LoreFrame } from './loreFrame';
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

declare const chrome: {
	runtime: { connect(info: { name: string }): ListPort };
};

type Init = Extract<InlineToList, { type: 'init' }>;

class ListFrame {
	private readonly model: ListModel;
	private readonly root: HTMLDivElement;
	private readonly card: HTMLDivElement;
	private readonly search: HTMLInputElement;
	private readonly status: HTMLDivElement;
	private confirming = false;
	private pending = false;
	private readonly count: HTMLSpanElement;
	private readonly more: HTMLButtonElement;
	private readonly menu: HTMLDivElement;
	private readonly body: HTMLDivElement;
	private readonly foot: HTMLDivElement;
	private readonly footAll: HTMLSpanElement;
	private readonly footField: HTMLSpanElement;
	private readonly scopeButtons: HTMLButtonElement[] = [];
	private rowsBox: HTMLDivElement | null = null;
	private rowEls: HTMLDivElement[] = [];
	private placed = false;
	/** Rows shown before the list scrolls: four, fewer when the window is short. */
	private fit = VISIBLE_ROWS;
	private sizeTimer: ReturnType<typeof setTimeout> | null = null;

	constructor(
		private readonly doc: Document,
		private readonly port: ListPort,
		private readonly init: Init,
	) {
		this.model = new ListModel(init.rows, init.query);
		const style = doc.createElement('style');
		style.textContent = LIST_CSS;
		doc.head.append(style);

		this.root = el(doc, 'div', 'pl');
		this.root.dataset.theme = init.theme;
		this.card = el(doc, 'div', 'card');

		const head = el(doc, 'div', 'head');
		this.count = el(doc, 'span', 'count');
		this.more = moreButton(doc);
		head.append(el(doc, 'span', 'title', LIST_TITLE), this.count, this.more);

		this.menu = menuElement(
			doc,
			(action) => this.act({ type: 'menu', action }),
			(index) => {
				if (this.model.state.menuActive === index) return;
				this.model.state = { ...this.model.state, menuActive: index };
				this.renderMenu();
			},
		);

		const saveItem = el(doc, 'button', '', EMPTY_ACTION);
		saveItem.setAttribute('role', 'menuitem');
		saveItem.tabIndex = -1;
		saveItem.addEventListener('click', event => {
			if (event.isTrusted) this.act({ type: 'request-save' });
		});
		saveItem.addEventListener('pointermove', () => {
			this.model.state = { ...this.model.state, menuActive: this.menu.children.length - 1 };
			this.renderMenu();
		});
		this.menu.append(saveItem);
		this.search = el(doc, 'input', 'filter');
		this.search.type = 'search';
		this.search.placeholder = '카트리지 이름 검색';
		this.search.setAttribute('aria-label', '카트리지 이름 검색');
		this.search.value = init.query;
		this.search.addEventListener('input', () => this.query(this.search.value));
		this.body = el(doc, 'div', 'body');
		this.status = el(doc, 'div', 'no-hit');
		this.status.setAttribute('role', 'status');
		this.status.hidden = true;
		this.foot = el(doc, 'div', 'foot');
		const ftxt = el(doc, 'span', 'ftxt');
		this.footAll = el(doc, 'span', '', footerText('all', init.fields, init.field.label));
		this.footField = el(doc, 'span', '', footerText('field', init.fields, init.field.label));
		ftxt.append(this.footAll, this.footField);
		const seg = el(doc, 'div', 'seg');
		seg.setAttribute('role', 'radiogroup');
		seg.setAttribute('aria-label', '채울 범위');
		for (const [scope, label] of [
			['field', SCOPE_FIELD_LABEL],
			['all', SCOPE_ALL_LABEL],
		] as const) {
			const button = el(doc, 'button', '', label);
			button.type = 'button';
			button.tabIndex = -1;
			button.setAttribute('role', 'radio');
			button.dataset.scope = scope;
			button.addEventListener('click', (event) => {
				if (!event.isTrusted) return;
				this.model.scope = scope;
				this.renderScope();
				this.renderBody();
			});
			this.scopeButtons.push(button);
			seg.append(button);
		}
		this.foot.append(ftxt, seg);

		this.card.append(head, this.search, this.body, this.status, this.foot, this.menu);
		this.root.append(this.card);
		doc.body.append(this.root);

		this.more.addEventListener('click', (event) => {
			if (!event.isTrusted) return;
			this.model.toggleMenu();
			this.renderMenu();
		});
		// Keep focus where it is: a press in the list must not take the caret out of the site's box.
		doc.addEventListener('mousedown', (event) => {
			if (!event.isTrusted || event.target === this.search || this.confirming) return;
			event.preventDefault();
			if (!this.card.contains(event.target as Node)) this.act({ type: 'close' });
			else if (this.model.state.menu && !this.menu.contains(event.target as Node) && event.target !== this.more && !this.more.contains(event.target as Node)) {
				this.model.toggleMenu(false);
				this.renderMenu();
			}
		});
		// When the frame does have focus (after a click), keys act here as they do from the box.
		doc.addEventListener('keydown', (event) => {
			if (!event.isTrusted || !isListKey(event.key) || event.isComposing || event.keyCode === 229) return;
			if (this.confirming && event.key !== 'Escape') return;
			if (event.target === this.search && event.key === 'Tab') return;
			if (event.key !== 'Tab') event.preventDefault();
			this.key(event.key, event.isComposing);
		});

		this.renderScope();
		this.renderBody();
		this.renderMenu();
		watchCardSize(this.card, () => this.reportSize());
	}

	/** The fields list takes only the list's own keys; ← → and Backspace stay with the box. */
	key(key: LoreKey, composing: boolean): void {
		if (!isListKey(key)) return;
		if (this.confirming) {
			if (key === 'Escape') this.renderBody();
			return;
		}
		const wasMenu = this.model.state.menu;
		const action = this.model.key(key, composing);
		if (wasMenu || this.model.state.menu) this.renderMenu();
		this.renderActive(true);
		if (action) this.act(action);
	}

	query(query: string): void {
		if (query === this.model.query) return;
		this.search.value = query;
		this.model.setQuery(query);
		this.renderBody();
	}

	place(above: boolean, room: number): void {
		this.card.classList.toggle('above', above);
		const fit = rowsThatFit(room, CARD_CHROME + this.search.offsetHeight + this.status.offsetHeight);
		if (fit !== this.fit) {
			this.fit = fit;
			if (this.rowsBox) {
				this.rowsBox.style.height = this.rowsHeight();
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

	private act(action: ListAction): void {
		if (action.type === 'request-save') {
			if (this.pending) return;
			this.pending = true;
			this.model.toggleMenu(false);
			this.renderMenu();
			this.showStatus('화면을 읽고 있어요.');
		}
		if (action.type === 'choose') {
			const row = this.model.rows.find(item => item.id === action.cartridgeId);
			const changes = action.scope === 'field' ? Number(row?.fieldOccupied ?? false) : row?.replaceCount;
			if (changes && row) {
				this.confirming = true;
				const box = el(this.doc, 'div', 'empty-state');
				const cancel = el(this.doc, 'button', 'cancel', '취소');
				const apply = el(this.doc, 'button', 'save', '바꾸기');
				const buttons = el(this.doc, 'div', 'choices');
				cancel.onclick = event => { if (event.isTrusted) this.renderBody(); };
				apply.onclick = event => {
					if (event.isTrusted && this.confirming) {
						this.confirming = false;
						this.port.postMessage(action);
					}
				};
				buttons.append(cancel, apply);
				box.append(el(this.doc, 'div', 'empty-title', '작성한 ' + changes + '칸을 바꿀까요?'),
					el(this.doc, 'div', 'empty-body', '‘' + row.name + '’의 내용으로 채워요.'), buttons);
				this.body.replaceChildren(box);
				this.rowsBox = null;
				this.rowEls = [];
				this.search.hidden = this.foot.hidden = this.status.hidden = true;
				this.more.hidden = true;
				this.reportSize();
				cancel.focus();
				return;
			}
		}
		if (action.type === 'menu' && action.action === 'sidepanel') {
			openSidePanel(this.port, this.init.windowId);
			return;
		}
		this.port.postMessage(action);
	}

	feedback(text: string): void {
		this.pending = false;
		this.showStatus(text);
	}

	private showStatus(text: string): void {
		const status = this.status;
		const button = this.body.querySelector<HTMLButtonElement>('.save');
		if (button) button.disabled = this.pending;
		status.hidden = false;
		status.textContent = text;
		this.reportSize();
	}

	private renderBody(): void {
		this.confirming = false;
		this.more.hidden = false;
		this.status.hidden = true;
		this.search.hidden = this.model.rows.length === 0;
		const visible = this.model.visible;
		const query = this.model.query;
		this.count.textContent = countText(visible.length, query);
		this.body.replaceChildren();
		this.rowsBox = null;
		this.rowEls = [];
		if (visible.length === 0) {
			const empty = el(this.doc, 'div', 'empty-state');
			const save = el(this.doc, 'button', 'save', EMPTY_ACTION);
			save.type = 'button';
			save.addEventListener('click', event => {
				if (event.isTrusted) this.act({ type: 'request-save' });
			});
			if (this.model.rows.length) {
				const showAll = el(this.doc, 'button', 'cancel', '전체 보기');
				showAll.onclick = event => { if (event.isTrusted) this.query(''); };
				const actions = el(this.doc, 'div', 'choices');
				actions.append(showAll, save);
				empty.append(el(this.doc, 'div', 'empty-title', noMatchText(query)), actions);
			} else {
				empty.append(el(this.doc, 'div', 'empty-title', EMPTY_TITLE), el(this.doc, 'div', 'empty-body', EMPTY_BODY), save);
			}
			this.body.append(empty);
			this.foot.hidden = true;
		} else {
			this.foot.hidden = false;
			const rows = el(this.doc, 'div', 'rows');
			rows.setAttribute('role', 'listbox');
			rows.setAttribute('aria-label', '카트리지');
			rows.style.height = this.rowsHeight();
			visible.forEach((item, index) => rows.append(this.row(item, index)));
			rows.addEventListener('scroll', () => renderFade(rows), { passive: true });
			this.rowsBox = rows;
			this.body.append(rows);
			renderFade(rows);
		}
		this.renderActive(true);
		this.reportSize();
	}

	private row(item: VisibleRow, index: number): HTMLDivElement {
		const row = el(this.doc, 'div', 'row');
		row.id = `row-${index}`;
		row.setAttribute('role', 'option');
		if (item.row.disabled) row.setAttribute('aria-disabled', 'true');
		row.style.setProperty('--i', String(Math.min(index, VISIBLE_ROWS)));
		const art = cartridgeArt(this.doc, item.row.id, item.row.name);
		const txt = el(this.doc, 'span', 'txt');
		txt.append(markedText(this.doc, 'nm', item.row.name, item.match), el(this.doc, 'span', 'sub', item.row.subtitle));
		const enter = el(this.doc, 'span', 'enter', '↵');
		enter.setAttribute('aria-hidden', 'true');
		row.append(art, txt, enter);
		row.addEventListener('pointermove', () => {
			if (this.model.state.active === index) return;
			this.model.hover(index);
			this.renderActive(false);
		});
		row.addEventListener('click', (event) => {
			if (!event.isTrusted) return;
			const action = this.model.choose(index);
			if (action) this.act(action);
		});
		this.rowEls.push(row);
		return row;
	}

	private rowsHeight(): string {
		return rowsHeight(this.model.visible.length, this.fit);
	}

	private renderActive(scroll: boolean): void {
		const active = this.model.choosable > 0 ? this.model.state.active : -1;
		this.rowEls.forEach((row, index) => row.setAttribute('aria-selected', String(index === active)));
		const selected = this.model.activeRow?.row;
		this.footAll.textContent = selected?.fillCount === undefined
			? '채울 내용이 없어요'
			: this.init.fields + '칸 중 ' + selected.fillCount + '칸' + (selected.replaceCount ? ' · ' + selected.replaceCount + '칸 변경' : ' 채우기');
		this.footField.textContent = active < 0 ? '이 칸 내용 없음' : footerText('field', 1, this.init.field.label);
		const row = this.rowEls[active];
		if (row) this.rowsBox?.setAttribute('aria-activedescendant', row.id);
		if (scroll && row) row.scrollIntoView({ block: 'nearest' });
	}

	private renderMenu(): void {
		renderMenu({ card: this.card, more: this.more, menu: this.menu }, this.model.state.menu, this.model.state.menuActive);
		this.reportSize();
	}

	private renderScope(): void {
		const scope = this.model.scope;
		for (const button of this.scopeButtons) button.setAttribute('aria-checked', String(button.dataset.scope === scope));
		this.footAll.hidden = scope !== 'all';
		this.footField.hidden = scope !== 'field';
	}

	/** The frame's height for the content script: the card at its final size, or the open menu if it reaches lower. */
	private reportSize(): void {
		if (this.sizeTimer) return;
		// Not requestAnimationFrame: Chrome pauses frames in a hidden cross-origin iframe, and the frame stays hidden
		// until its first size arrives.
		this.sizeTimer = setTimeout(() => {
			this.sizeTimer = null;
			const menu = this.model.state.menu;
			this.port.postMessage({
				type: 'size',
				size: { height: frameHeight(this.card, this.rowsBox, menu ? this.menu : null), rows: this.confirming ? 0 : this.model.choosable, menu },
			});
		}, 0);
	}
}

function start(): void {
	const nonce = location.hash.slice(1);
	if (!nonce) return;
	const connection = chrome.runtime.connect({ name: INLINE_LIST_PORT });
	// Removing the card on disconnect triggers a final ResizeObserver callback.
	let connected = true;
	const port: ListPort = {
		onMessage: connection.onMessage,
		onDisconnect: connection.onDisconnect,
		disconnect: () => connection.disconnect(),
		postMessage: (message) => {
			if (connected) connection.postMessage(message);
		},
	};
	let frame: ListFrame | LoreFrame | null = null;
	port.onMessage.addListener((message) => {
		if (!isInlineToList(message)) return;
		if (message.type === 'init') {
			frame ??= new ListFrame(document, port, message);
			return;
		}
		if (message.type === 'lore-init') {
			frame ??= new LoreFrame(document, port, message);
			return;
		}
		if (!frame) return;
		if (message.type === 'feedback') {
			if (frame instanceof ListFrame) frame.feedback(message.text);
		} else if (message.type === 'key') frame.key(message.key, message.composing);
		else if (message.type === 'query') frame.query(message.query);
		else frame.place(message.above, message.room);
	});
	port.onDisconnect.addListener(() => {
		connected = false;
		document.body.replaceChildren();
	});
	port.postMessage({ type: 'hello', nonce });
	// The pass is spent; keep it out of the frame's history.
	history.replaceState(null, '', location.pathname);
}

start();
