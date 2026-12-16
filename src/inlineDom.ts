/**
 * The in-page icon's footprint in the page: elements with a random custom tag, each holding a closed shadow root, so
 * page scripts and CSS cannot find, read or restyle what is inside. Nothing inside ever holds a cartridge's values;
 * the only vault string is the chosen cartridge's name in the toast.
 */
import { hideTopLayerPopover, resolveTopLayerMountParent, showManualTopLayerPopover } from './popoverTopLayer';
import type { ToastTheme } from './pageTheme';
import { FLOAT_CSS, FLOAT_HOST_STYLE } from './inlineStyles';

const LETTERS = 'abcdefghijklmnopqrstuvwxyz';

/** A valid custom element name nobody else uses, e.g. `qzk-rmwpteha`. */
export function randomTagName(random: (n: number) => Uint8Array = (n) => crypto.getRandomValues(new Uint8Array(n))): string {
	const bytes = random(11);
	const word = (from: number, to: number) =>
		Array.from(bytes.slice(from, to), (byte) => LETTERS[byte % LETTERS.length]).join('');
	return `${word(0, 3)}-${word(3, 11)}`;
}

const ownHosts = new WeakSet<Node>();

/** Whether a node is one of the hosts made here (page mutation watchers skip them). */
export function isOwnHost(node: unknown): boolean {
	return typeof node === 'object' && node !== null && ownHosts.has(node as Node);
}

export interface ShadowHost {
	host: HTMLElement;
	/** The themed root inside the closed shadow root; everything Pluto draws goes in here. */
	scope: HTMLDivElement;
}

export function createShadowHost(doc: Document, hostStyle: string, css: string, theme: ToastTheme): ShadowHost {
	const host = doc.createElement(randomTagName());
	host.setAttribute('style', hostStyle);
	const root = host.attachShadow({ mode: 'closed' });
	const style = doc.createElement('style');
	style.textContent = css;
	const scope = doc.createElement('div');
	scope.className = 'pl';
	scope.dataset.theme = theme;
	root.append(style, scope);
	ownHosts.add(host);
	return { host, scope };
}

/** The container a focus trap keeps focus in: an open dialog or a modal, else none. */
export function closestTrap(el: Element): Element | null {
	return el.closest('dialog[open], [aria-modal="true"], [role="dialog"]');
}

export interface FloatLayers {
	toast: HTMLDivElement;
	menu: HTMLDivElement;
	tip: HTMLDivElement;
}

/**
 * The floating sheet over the viewport for the tooltip, labels, list frame and toast. It is a manual popover
 * in the top layer, so no site z-index covers it, mounted inside the field's dialog or focus trap so the modal's
 * inertness does not swallow its clicks. Layer order inside: toast < list < tooltip.
 */
export class FloatLayer {
	private current: (ShadowHost & { layers: FloatLayers; parent: Node }) | null = null;

	constructor(private readonly doc: Document) {}

	layers(anchor: Element | null, theme: ToastTheme): FloatLayers {
		const parent: Node = (anchor && closestTrap(anchor)) ?? (resolveTopLayerMountParent(this.doc, anchor ?? undefined) as unknown as Node);
		if (this.current && this.current.parent === parent && this.current.host.isConnected) {
			this.current.scope.dataset.theme = theme;
			return this.current.layers;
		}
		this.remove();
		const shadow = createShadowHost(this.doc, FLOAT_HOST_STYLE, FLOAT_CSS, theme);
		const make = (className: string) => {
			const layer = this.doc.createElement('div');
			layer.className = className;
			shadow.scope.append(layer);
			return layer;
		};
		const layers: FloatLayers = { toast: make('toast-layer'), menu: make('menu-layer'), tip: make('tip-layer') };
		parent.appendChild(shadow.host);
		showManualTopLayerPopover(shadow.host);
		this.current = { ...shadow, layers, parent };
		return layers;
	}

	/** Whether a node (say, the page's focused element) is this sheet's host. */
	owns(node: unknown): boolean {
		return Boolean(this.current && node === this.current.host);
	}

	/** Brings the sheet back above popovers the page opened after it. */
	raise(): void {
		if (!this.current) return;
		hideTopLayerPopover(this.current.host);
		showManualTopLayerPopover(this.current.host);
	}

	remove(): void {
		if (!this.current) return;
		hideTopLayerPopover(this.current.host);
		this.current.host.remove();
		this.current = null;
	}
}
