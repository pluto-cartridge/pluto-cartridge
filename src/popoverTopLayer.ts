/**
 * Defensive helpers for promoting injected extension Shadow DOM hosts into the browser's
 * native Top Layer (`popover="manual"`) while respecting open modal `<dialog>` inertness.
 * Falls back cleanly in lightweight test DOMs lacking the Popover API or `:popover-open`.
 */

interface PopoverCapable {
	popover?: string;
	getAttribute?(name: string): string | null;
	setAttribute?(name: string, value: string): void;
	matches?(selector: string): boolean;
	showPopover?(): void;
	hidePopover?(): void;
}

interface AncestorElement {
	tagName?: string;
	parentElement?: AncestorElement | null;
	getAttribute?(name: string): string | null;
	closest?(selector: string): unknown;
}

interface TopLayerMountParent {
	appendChild(node: never): unknown;
}

interface TopLayerDocLike {
	documentElement: TopLayerMountParent;
	querySelectorAll?(selector: string): ArrayLike<unknown>;
}

/** Finds an enclosing open `<dialog>` so modal sibling inertness never blocks clicks. */
export function resolveTopLayerMountParent(doc: unknown, anchor?: unknown): TopLayerMountParent {
	const d = doc as TopLayerDocLike;
	const el = anchor as AncestorElement | null | undefined;
	if (el) {
		try {
			const dialog = el.closest?.('dialog[open]') as TopLayerMountParent | null | undefined;
			if (dialog) return dialog;
		} catch {
			// Ignore mock nodes whose closest() throws or is absent.
		}
		for (let cur = el.parentElement ?? null; cur; cur = cur.parentElement ?? null) {
			if (cur.tagName?.toUpperCase() === 'DIALOG' && cur.getAttribute?.('open') !== null) {
				return cur as unknown as TopLayerMountParent;
			}
		}
		return d.documentElement;
	}
	try {
		const openDialogs = d.querySelectorAll?.('dialog[open]');
		if (openDialogs && openDialogs.length > 0) {
			return openDialogs[openDialogs.length - 1] as TopLayerMountParent;
		}
	} catch {
		// Ignore unsupported selector engines in mock DOMs.
	}
	return d.documentElement;
}

/** Promotes a host element to `popover="manual"` top layer when supported by the browser. */
export function showManualTopLayerPopover(host: unknown): void {
	const pop = host as PopoverCapable | null | undefined;
	if (!pop || (!('popover' in pop) && typeof pop.showPopover !== 'function')) return;
	try {
		if (pop.getAttribute?.('popover') !== 'manual') pop.setAttribute?.('popover', 'manual');
	} catch {
		// Ignore read-only mock attributes.
	}
	try {
		const alreadyOpen = typeof pop.matches === 'function' ? pop.matches(':popover-open') : false;
		if (!alreadyOpen) pop.showPopover?.();
	} catch {
		// Ignore detached or non-HTML mock hosts.
	}
}

/** Safely closes a manual top-layer popover before host removal or re-parenting. */
export function hideTopLayerPopover(host: unknown): void {
	const pop = host as PopoverCapable | null | undefined;
	if (!pop || typeof pop.hidePopover !== 'function') return;
	try {
		const open = typeof pop.matches === 'function' ? pop.matches(':popover-open') : true;
		if (open) pop.hidePopover();
	} catch {
		// Ignore already closed or detached hosts.
	}
}
