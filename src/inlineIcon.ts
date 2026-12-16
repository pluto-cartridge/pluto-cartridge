/**
 * The icon on a recognised field. It lives in the field's own stacking context (the page's sticky headers and modals
 * stay above it), follows the field through resizes, scrolls and re-renders, makes room for itself with the field's
 * right padding and gives that padding back when it leaves. Only trusted (real user) events act on it.
 */
import { createShadowHost, closestTrap, isOwnHost, type FloatLayers, type ShadowHost } from './inlineDom';
import {
	fieldFitsIcon,
	iconPlacement,
	paddingToApply,
	scrollbarWidth,
	visualBox,
	type Rect,
} from './inlineGeometry';
import { ICON_CSS, ICON_HOST_STYLE } from './inlineStyles';
import type { ToastTheme } from './pageTheme';

export const ICON_LABEL = 'Pluto Cartridge로 채우기';
export const TOOLTIP_TEXT = 'Pluto Cartridge ↓';
const TOOLTIP_DELAY_MS = 500;
const RESIZE_DEBOUNCE_MS = 150;
const EXIT_MS = 100;
const FRAME_WALK = 3;
/** How many of the frame's elements are looked at for things the icon must not cover. */
const OBSTACLE_SCAN = 60;
/** Ancestors watched for a resize that moves the field without resizing it. */
const LAYOUT_WALK = 16;

export interface IconCallbacks {
	/** A real click on the icon. */
	activate(field: HTMLElement): void;
	theme(field: HTMLElement): ToastTheme;
	/** The floating sheet the tooltip goes on. */
	float(anchor: Element, theme: ToastTheme): FloatLayers;
	/** The icon followed its field to a new spot (a layout change, not the first placement). */
	moved(field: HTMLElement): void;
}

function px(value: string): number {
	const parsed = Number.parseFloat(value);
	return Number.isFinite(parsed) ? parsed : 0;
}

function toRect(rect: DOMRect): Rect {
	return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

export function isMultiline(field: HTMLElement): boolean {
	return field.tagName === 'TEXTAREA' || field.isContentEditable;
}

/** Whether a located element is a box the icon belongs on: text inputs, text areas and rich-text boxes. */
export function takesIcon(el: Element): el is HTMLElement {
	if (el instanceof HTMLTextAreaElement) return !el.readOnly && !el.disabled;
	if (el instanceof HTMLInputElement) {
		return !el.readOnly && !el.disabled && ['text', 'search', 'url', 'email', 'tel', ''].includes(el.type);
	}
	return el instanceof HTMLElement && el.isContentEditable;
}

function framed(style: CSSStyleDeclaration): boolean {
	const border = ['top', 'right', 'bottom', 'left'].some(
		(side) => px(style.getPropertyValue(`border-${side}-width`)) > 0 && style.getPropertyValue(`border-${side}-style`) !== 'none',
	);
	const fill = style.backgroundColor !== 'rgba(0, 0, 0, 0)' && style.backgroundColor !== 'transparent';
	return border || fill || style.boxShadow !== 'none';
}

/** The outermost positioned ancestor's z-index below the mount parent: the icon paints with it, not over the page. */
function stackingZ(field: HTMLElement, parent: Element): string {
	const win = field.ownerDocument.defaultView;
	let z = 'auto';
	for (let node = field.parentElement; node && node !== parent; node = node.parentElement) {
		const style = win?.getComputedStyle(node);
		if (style && style.position !== 'static' && style.zIndex !== 'auto') z = style.zIndex;
	}
	return z;
}

interface Attached {
	field: HTMLElement;
	shadow: ShadowHost;
	button: HTMLButtonElement;
	box: HTMLElement;
	padding: { value: string; priority: string } | null;
	resize: ResizeObserver;
	stop: AbortController;
	/** Where the last placement put the icon, in viewport pixels. */
	spot: { left: number; top: number } | null;
}

export class InlineIcon {
	private attached: Attached | null = null;
	private tipTimer: ReturnType<typeof setTimeout> | null = null;
	private tip: HTMLElement | null = null;
	private resizeTimer: ReturnType<typeof setTimeout> | null = null;
	private frame = 0;

	constructor(
		private readonly win: Window,
		private readonly callbacks: IconCallbacks,
	) {}

	get field(): HTMLElement | null {
		return this.attached?.field ?? null;
	}

	/** The icon's host, to tell its own events and focus apart from the page's. */
	owns(node: unknown): boolean {
		return Boolean(this.attached && node === this.attached.shadow.host);
	}

	attach(field: HTMLElement): void {
		if (this.attached?.field === field && field.isConnected) {
			this.place();
			return;
		}
		this.detach(true);
		if (!field.isConnected || !fieldFitsIcon(toRect(field.getBoundingClientRect()))) return;
		const doc = field.ownerDocument;
		const shadow = createShadowHost(doc, ICON_HOST_STYLE, ICON_CSS, this.callbacks.theme(field));
		const button = doc.createElement('button');
		button.type = 'button';
		button.className = 'ic';
		button.tabIndex = -1;
		button.setAttribute('aria-label', ICON_LABEL);
		button.setAttribute('aria-haspopup', 'listbox');
		button.setAttribute('aria-expanded', 'false');
		const logo = doc.createElement('span');
		logo.className = 'logo';
		logo.setAttribute('aria-hidden', 'true');
		button.append(logo);
		shadow.scope.append(button);

		const parent = closestTrap(field) ?? doc.body;
		shadow.host.style.setProperty('z-index', stackingZ(field, parent), 'important');
		shadow.host.style.setProperty('left', '0px', 'important');
		shadow.host.style.setProperty('top', '0px', 'important');
		parent.appendChild(shadow.host);

		const stop = new AbortController();
		const box = this.frameOf(field);
		const resize = new ResizeObserver(() => this.placeSoon());
		resize.observe(field);
		// A folding sidebar or a centred column that widens moves the field without resizing it: an ancestor resizes
		// instead, or a transition ends.
		let node = field.parentElement;
		for (let i = 0; node && node !== doc.body && i < LAYOUT_WALK; i += 1, node = node.parentElement) resize.observe(node);
		for (const type of ['transitionend', 'animationend']) {
			doc.addEventListener(type, () => this.placeSoon(), { capture: true, passive: true, signal: stop.signal });
		}
		this.attached = { field, shadow, button, box, padding: null, resize, stop, spot: null };
		this.listen(button, stop.signal);
		this.place();
	}

	/** Takes the icon off its field: folds it away (or at once) and gives the field its padding back. */
	detach(immediate = false): void {
		const current = this.attached;
		if (!current) return;
		this.attached = null;
		this.hideTip();
		current.stop.abort();
		current.resize.disconnect();
		if (this.resizeTimer) clearTimeout(this.resizeTimer);
		this.resizeTimer = null;
		this.restorePadding(current);
		if (immediate) {
			current.shadow.host.remove();
			return;
		}
		current.button.classList.add('out');
		setTimeout(() => current.shadow.host.remove(), EXIT_MS);
	}

	/** The field's visual box (its framed wrapper when it has one), for placing the list. */
	visualRect(): Rect | null {
		const current = this.attached;
		return current ? toRect(current.box.getBoundingClientRect()) : null;
	}

	/** Amber while the list is open; screen readers hear it expanded. */
	setOpen(open: boolean): void {
		this.attached?.button.setAttribute('aria-expanded', String(open));
		if (open) this.hideTip();
	}

	/** Re-reads the field's geometry now (after a scroll or layout change). */
	place(): void {
		const current = this.attached;
		if (!current) return;
		if (!current.field.isConnected) {
			this.detach(true);
			return;
		}
		const style = this.win.getComputedStyle(current.field);
		const field = toRect(current.field.getBoundingClientRect());
		const hidden = field.width === 0 || field.height === 0 || style.visibility === 'hidden';
		current.shadow.host.style.setProperty('visibility', hidden ? 'hidden' : 'visible', 'important');
		if (hidden) return;
		const box = current.box === current.field ? field : toRect(current.box.getBoundingClientRect());
		const multiline = isMultiline(current.field);
		const scrollbar = scrollbarWidth({
			multiline,
			offsetWidth: current.field.offsetWidth,
			clientWidth: current.field.clientWidth,
			borderLeft: px(style.borderLeftWidth),
			borderRight: px(style.borderRightWidth),
			scrollHeight: current.field.scrollHeight,
			clientHeight: current.field.clientHeight,
			overflowY: style.overflowY,
		});
		const placement = iconPlacement({
			field,
			box,
			multiline,
			scrollbar,
			obstacles: obstaclesNear(current.field, current.box),
		});

		if (!current.padding && style.boxSizing === 'border-box') {
			const padding = paddingToApply(placement, px(style.paddingRight));
			if (padding !== null) {
				current.padding = {
					value: current.field.style.getPropertyValue('padding-right'),
					priority: current.field.style.getPropertyPriority('padding-right'),
				};
				current.field.style.setProperty('padding-right', `${padding}px`, 'important');
			}
		}

		// Absolute inside whatever containing block the host landed in: move it by the gap between where it is and
		// where it should be, so transforms and scrolled ancestors need no special cases.
		const host = current.shadow.host;
		const at = host.getBoundingClientRect();
		const left = px(host.style.left) + (placement.left - at.left);
		const top = px(host.style.top) + (placement.top - at.top);
		host.style.setProperty('left', `${Math.round(left)}px`, 'important');
		host.style.setProperty('top', `${Math.round(top)}px`, 'important');
		if (this.tip) this.positionTip(this.tip);
		const before = current.spot;
		current.spot = { left: placement.left, top: placement.top };
		if (before && (before.left !== placement.left || before.top !== placement.top)) this.callbacks.moved(current.field);
	}

	/** Next frame, once: scroll events from inner scrollers move the field without resizing it. */
	placeNextFrame(): void {
		if (this.frame) return;
		this.frame = this.win.requestAnimationFrame(() => {
			this.frame = 0;
			this.place();
		});
	}

	private placeSoon(): void {
		if (this.resizeTimer) clearTimeout(this.resizeTimer);
		this.resizeTimer = setTimeout(() => {
			this.resizeTimer = null;
			this.place();
		}, RESIZE_DEBOUNCE_MS);
	}

	private frameOf(field: HTMLElement): HTMLElement {
		const ancestors: Array<{ el: HTMLElement; rect: Rect }> = [];
		let node = field.parentElement;
		for (let i = 0; node && i < FRAME_WALK; i += 1, node = node.parentElement) {
			if (framed(this.win.getComputedStyle(node))) ancestors.push({ el: node, rect: toRect(node.getBoundingClientRect()) });
		}
		const rect = visualBox(toRect(field.getBoundingClientRect()), ancestors.map((item) => item.rect));
		return ancestors.find((item) => item.rect === rect)?.el ?? field;
	}

	private restorePadding(current: Attached): void {
		if (!current.padding) return;
		if (current.padding.value) {
			current.field.style.setProperty('padding-right', current.padding.value, current.padding.priority);
		} else {
			current.field.style.removeProperty('padding-right');
		}
		current.padding = null;
	}

	private listen(button: HTMLButtonElement, signal: AbortSignal): void {
		// Keep the caret in the field: pressing the icon must not blur it.
		button.addEventListener(
			'mousedown',
			(event) => {
				if (event.isTrusted) event.preventDefault();
			},
			{ signal },
		);
		button.addEventListener(
			'click',
			(event) => {
				event.stopPropagation();
				if (!event.isTrusted || !this.attached) return;
				this.hideTip();
				this.callbacks.activate(this.attached.field);
			},
			{ signal },
		);
		button.addEventListener(
			'pointerenter',
			(event) => {
				if (!event.isTrusted || button.getAttribute('aria-expanded') === 'true') return;
				this.hideTip();
				this.tipTimer = setTimeout(() => this.showTip(), TOOLTIP_DELAY_MS);
			},
			{ signal },
		);
		button.addEventListener('pointerleave', () => this.hideTip(), { signal });
	}

	private showTip(): void {
		this.tipTimer = null;
		const current = this.attached;
		if (!current) return;
		const layers = this.callbacks.float(current.field, this.callbacks.theme(current.field));
		const tip = current.field.ownerDocument.createElement('div');
		tip.className = 'tip';
		tip.setAttribute('role', 'tooltip');
		tip.textContent = TOOLTIP_TEXT;
		layers.tip.append(tip);
		this.tip = tip;
		this.positionTip(tip);
	}

	private positionTip(tip: HTMLElement): void {
		const host = this.attached?.shadow.host;
		if (!host) return;
		const icon = host.getBoundingClientRect();
		const below = icon.bottom + 6;
		const fitsBelow = below + tip.offsetHeight <= this.win.innerHeight - 4;
		tip.style.top = `${Math.round(fitsBelow ? below : icon.top - 6 - tip.offsetHeight)}px`;
		tip.style.left = `${Math.round(Math.max(4, icon.right - tip.offsetWidth))}px`;
	}

	private hideTip(): void {
		if (this.tipTimer) clearTimeout(this.tipTimer);
		this.tipTimer = null;
		this.tip?.remove();
		this.tip = null;
	}
}

/**
 * The site's own marks drawn in the field's frame, outside the field: a character counter, a clear button. Leaves
 * only (and buttons or icons whole), so a wrapper's box does not count as one, and only those the creator can see;
 * `iconPlacement` keeps the ones inside the box.
 */
function obstaclesNear(field: HTMLElement, box: HTMLElement): Rect[] {
	const scope = box === field ? field.parentElement : box;
	if (!scope) return [];
	const items = scope.querySelectorAll('*');
	const out: Rect[] = [];
	for (let i = 0; i < items.length && i < OBSTACLE_SCAN; i += 1) {
		const el = items[i];
		if (el === field || el.contains(field) || field.contains(el) || isOwnHost(el)) continue;
		const whole = el.closest('button, svg');
		if (whole ? whole !== el : el.childElementCount > 0) continue;
		if (typeof el.checkVisibility === 'function' && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
		out.push(toRect(el.getBoundingClientRect()));
	}
	return out;
}
