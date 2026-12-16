/**
 * The parts both of the list frame's views share: the card's pieces, a cartridge's art, the ⋯ menu, opening the side
 * panel from a click, and the height the frame reports to the content script.
 */
import { tryPanel } from '../openVault';
import { LIST_FRAME_PAD, MENU_ITEMS, ROW_HEIGHT, type InlineMenuAction, type NameMatch } from '../inlineList';
import type { InlineFromList } from '../inlineProtocol';
import { artBackground, bustSvg, cartridgePalette, PLUTO_MARK_MASK } from '../ui/cartridgeArt';
import { LIST_FOOT_HEIGHT, LIST_HEAD_HEIGHT, ROWS_PAD } from './styles';

/** The card's height besides its rows: header, footer, the rows' padding and the border. */
export const CARD_CHROME = LIST_HEAD_HEIGHT + LIST_FOOT_HEIGHT + ROWS_PAD * 2 + 2;

export interface ListPort {
	postMessage(message: InlineFromList): void;
	disconnect(): void;
	onMessage: { addListener(listener: (message: unknown) => void): void };
	onDisconnect: { addListener(listener: () => void): void };
}

declare const chrome: {
	sidePanel?: { open(options: { windowId: number }): Promise<void> };
};

const MORE_ICON =
	'<svg viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="3.5" r="1.4" fill="currentColor"/><circle cx="8" cy="8" r="1.4" fill="currentColor"/><circle cx="8" cy="12.5" r="1.4" fill="currentColor"/></svg>';

export function el<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
	const node = doc.createElement(tag);
	node.className = className;
	if (text !== undefined) node.textContent = text;
	return node;
}

/** The cartridge's bust on its colours, or Pluto's mark when it has none. */
export function cartridgeArt(doc: Document, id: string, name: string): HTMLSpanElement {
	const palette = cartridgePalette(id, name);
	const art = el(doc, 'span', palette ? 'art' : 'art empty');
	art.setAttribute('aria-hidden', 'true');
	if (palette) {
		art.style.background = artBackground(palette);
		art.innerHTML = bustSvg(palette);
	} else {
		const mark = el(doc, 'span', 'mark');
		mark.style.maskImage = PLUTO_MARK_MASK;
		mark.style.setProperty('-webkit-mask-image', PLUTO_MARK_MASK);
		art.append(mark);
	}
	return art;
}

/** `text` with the filter's match in amber. */
export function markedText(doc: Document, className: string, text: string, match: NameMatch): HTMLSpanElement {
	const node = el(doc, 'span', className);
	const { start, end } = match;
	if (end > start) node.append(text.slice(0, start), el(doc, 'mark', '', text.slice(start, end)), text.slice(end));
	else node.textContent = text;
	return node;
}

export function moreButton(doc: Document): HTMLButtonElement {
	const more = el(doc, 'button', 'more');
	more.type = 'button';
	more.setAttribute('aria-label', '더 보기');
	more.setAttribute('aria-haspopup', 'menu');
	more.setAttribute('aria-expanded', 'false');
	more.innerHTML = MORE_ICON;
	return more;
}

/** The ⋯ menu; a real click picks an item, the pointer moves the active one. */
export function menuElement(doc: Document, pick: (action: InlineMenuAction) => void, hover: (index: number) => void): HTMLDivElement {
	const menu = el(doc, 'div', 'menu');
	menu.setAttribute('role', 'menu');
	MENU_ITEMS.forEach((item, index) => {
		const button = el(doc, 'button', '', item.label);
		button.type = 'button';
		button.setAttribute('role', 'menuitem');
		button.tabIndex = -1;
		button.addEventListener('click', (event) => {
			if (event.isTrusted) pick(item.action);
		});
		button.addEventListener('pointermove', () => hover(index));
		menu.append(button);
	});
	return menu;
}

export function renderMenu(parts: { card: HTMLElement; more: HTMLElement; menu: HTMLElement }, open: boolean, active: number): void {
	parts.menu.classList.toggle('open', open);
	parts.card.classList.toggle('menu-open', open);
	parts.more.setAttribute('aria-expanded', String(open));
	[...parts.menu.children].forEach((item, index) => item.classList.toggle('active', open && index === active));
}

/** The side panel opens from this click (Chrome wants a user gesture); the background tries the popup if it cannot. */
export function openSidePanel(port: ListPort, windowId: number | null): void {
	void tryPanel(chrome, windowId).then((opened) =>
		port.postMessage(opened ? { type: 'close' } : { type: 'menu', action: 'sidepanel' }),
	);
}

export function rowsHeight(shown: number, fit: number): string {
	return `${Math.min(shown, fit) * ROW_HEIGHT + ROWS_PAD * 2}px`;
}

/** The frame's height: the card at its final size (the rows may still be animating), or the open menu if it reaches lower. */
export function frameHeight(card: HTMLElement, rows: HTMLElement | null, menu: HTMLElement | null): number {
	const settling = rows ? Number.parseFloat(rows.style.height) - rows.offsetHeight : 0;
	const cardHeight = card.offsetHeight + settling;
	const menuBottom = menu ? menu.offsetTop + menu.offsetHeight + 8 : 0;
	return Math.ceil(Math.max(cardHeight, menuBottom)) + LIST_FRAME_PAD * 2;
}

/**
 * Reports the size again whenever the card's laid-out size changes. A size taken before the frame document had layout
 * reads the card as zero high, and the frame would stay clipped until the next render.
 */
export function watchCardSize(card: HTMLElement, report: () => void): void {
	new ResizeObserver(report).observe(card);
}

export function renderFade(rows: HTMLElement | null): void {
	if (!rows) return;
	rows.classList.toggle('fade-top', rows.scrollTop > 1);
	rows.classList.toggle('fade-bottom', rows.scrollTop + rows.clientHeight < rows.scrollHeight - 1);
}
