/**
 * Watches the page's form after the first injection so the side panel can read it again when a wizard step or an
 * in-app section swaps the fields (the URL often stays the same). The watcher only reads the DOM: it never writes,
 * clicks or keeps values, and it tells the panel nothing but that the set of visible fields changed.
 */
import type { DocumentLike, ElementLike } from './domEngine';
import { buildBaseFingerprint, collectVisibleTextControls } from './koreanAutoDetect';

/** Quiet time after the last DOM change before the form is compared again. */
export const FORM_WATCH_DEBOUNCE_MS = 450;

/** Attributes that show, hide or retype a field without adding or removing nodes. */
const STRUCTURE_ATTRIBUTES = ['class', 'style', 'hidden', 'aria-hidden', 'open', 'disabled', 'readonly', 'type'];

interface WatchObserver {
	observe(
		target: unknown,
		init: { childList?: boolean; subtree?: boolean; attributes?: boolean; attributeFilter?: string[] },
	): void;
	disconnect(): void;
}

export interface FormWatchWindow {
	MutationObserver?: new (callback: () => void) => WatchObserver;
	setTimeout(fn: () => void, ms: number): unknown;
	clearTimeout(handle: unknown): void;
}

function rendered(el: ElementLike): boolean {
	const probe = el as unknown as { checkVisibility?: () => boolean };
	return typeof probe.checkVisibility === 'function' ? probe.checkVisibility() : true;
}

/** Which fields the creator can see now: one fingerprint per visible text control, in document order. */
export function formStructureSignature(doc: DocumentLike): string {
	return collectVisibleTextControls(doc)
		.filter(rendered)
		.map((el, index) =>
			buildBaseFingerprint(el, index, (el.getAttribute('placeholder') ?? '').trim(), (el.getAttribute('aria-label') ?? '').trim()),
		)
		.join('\n');
}

/**
 * Calls `onChange` once the visible fields differ from the last ones seen, at most once per quiet period. Value edits
 * and text that does not add, remove or reveal a field never call it. Returns the stop function.
 */
export function watchFormStructure(doc: DocumentLike, win: FormWatchWindow, onChange: () => void): () => void {
	const root = (doc as unknown as { documentElement?: unknown }).documentElement;
	if (typeof win.MutationObserver !== 'function' || !root) return () => undefined;
	let last = formStructureSignature(doc);
	let timer: unknown = null;
	let stopped = false;

	const compare = () => {
		timer = null;
		if (stopped) return;
		const next = formStructureSignature(doc);
		if (next === last) return;
		last = next;
		onChange();
	};
	const observer = new win.MutationObserver(() => {
		if (stopped) return;
		if (timer !== null) win.clearTimeout(timer);
		timer = win.setTimeout(compare, FORM_WATCH_DEBOUNCE_MS);
	});
	observer.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: STRUCTURE_ATTRIBUTES });

	return () => {
		stopped = true;
		if (timer !== null) win.clearTimeout(timer);
		observer.disconnect();
	};
}
