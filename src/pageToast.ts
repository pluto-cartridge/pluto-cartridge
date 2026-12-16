/**
 * The in-page result popover (top right, 320 px wide) for Fill and Save. It lives in a closed shadow root on its own
 * custom element, so page CSS cannot restyle it and it cannot touch the page. It dismisses itself (showing a subtle
 * hover-pausable progress hairline), and its 되돌리기 morphs the card in-place and restores what the last Fill wrote.
 */
import type { ToastTheme } from './pageTheme';
import { hideTopLayerPopover, resolveTopLayerMountParent, showManualTopLayerPopover } from './popoverTopLayer';
import tokensCss from './ui/tokens.css?raw';
import {
	artBackground,
	bustSvg,
	CART_BODY_PATH,
	PLUTO_LOGO_BG,
	PLUTO_MARK_MASK,
	type ArtPalette,
} from './ui/cartridgeArt';

export interface PageToastSpec {
	title: string;
	/** Muted line under the title, e.g. "한서윤 · 2칸 건너뜀". */
	detail: string;
	/** Label palette of the cartridge; null draws the unnamed-draft label. */
	art: ArtPalette | null;
	/** Offer 되돌리기 for the Fill that just ran. */
	undo: boolean;
	/** The one quiet Pluto line at the bottom. */
	footer: string;
}

export const TOAST_TAG = 'pluto-cartridge-toast';
export const TOAST_DISMISS_MS = 6_000;
const UNDONE_DISMISS_MS = 2_500;
const MIN_RESUME_MS = 1_500;
export const EXIT_ANIM_MS = 160;
export const MORPH_ANIM_MS = 190;

export interface TimerClock {
	setTimeout(fn: () => void, ms: number): unknown;
	clearTimeout(handle: unknown): void;
	now(): number;
}

const realClock: TimerClock = {
	setTimeout: (fn, ms) => setTimeout(fn, ms),
	clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
	now: () => Date.now(),
};

export interface DismissTimer {
	pause(): void;
	resume(): void;
	restart(ms: number): void;
	cancel(): void;
}

/** Fires once after `ms`; pausing (hover) holds it, resuming gives back what was left (at least 1.5 s). */
export function createDismissTimer(ms: number, onDone: () => void, clock: TimerClock = realClock): DismissTimer {
	let handle: unknown = null;
	let remaining = ms;
	let startedAt = 0;
	let done = false;

	const start = (duration: number) => {
		if (done) return;
		if (handle !== null) clock.clearTimeout(handle);
		remaining = duration;
		startedAt = clock.now();
		handle = clock.setTimeout(() => {
			handle = null;
			done = true;
			onDone();
		}, duration);
	};

	start(ms);
	return {
		pause() {
			if (handle === null) return;
			clock.clearTimeout(handle);
			handle = null;
			remaining = Math.max(0, remaining - (clock.now() - startedAt));
		},
		resume() {
			if (handle !== null || done) return;
			start(Math.max(remaining, MIN_RESUME_MS));
		},
		restart(duration) {
			start(duration);
		},
		cancel() {
			if (handle !== null) clock.clearTimeout(handle);
			handle = null;
			done = true;
		},
	};
}

export function escapeHtml(text: string): string {
	return text
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}

const OS_DARK_BLOCK = /@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*:root\s*\{([^}]*)\}\s*\}/;

/** tokens.css for a shadow root: the light palette on `scope`, and the OS dark block keyed to its data-theme instead. */
export function toastTokens(css: string, scope = '.card'): string {
	return css.replace(OS_DARK_BLOCK, (_block, dark: string) => `${scope}[data-theme='dark'] {${dark}}`).replace(/:root/g, scope);
}

const TOAST_CSS = `${toastTokens(tokensCss)}
:host { all: initial; }
:host::backdrop { display: none; }
.card[data-theme='light'] { color-scheme: light; }
.card[data-theme='dark'] { color-scheme: dark; }
@keyframes pluto-slidein {
	from { opacity: 0; transform: translateX(380px); }
	to { opacity: 1; transform: translateX(0); }
}
@keyframes pluto-slideout {
	from { opacity: 1; transform: translateX(0); }
	to { opacity: 0; transform: translateX(28px); }
}
@keyframes pluto-fadein {
	from { opacity: 0; }
	to { opacity: 1; }
}
@keyframes pluto-confirm-flash {
	0% { border-color: var(--brand); box-shadow: var(--popover-shadow), 0 0 0 2px var(--brand-border); }
	100% { border-color: var(--line); box-shadow: var(--popover-shadow); }
}
@keyframes pluto-check-draw {
	from { stroke-dashoffset: 24; }
	to { stroke-dashoffset: 0; }
}
@keyframes pluto-ttl {
	from { transform: scaleX(1); }
	to { transform: scaleX(0); }
}
.card {
	box-sizing: border-box; width: 320px; max-width: 100%; border-radius: 14px; padding: 15px 16px;
	background: var(--surface-pop); color: var(--text); border: 1px solid var(--line); box-shadow: var(--popover-shadow);
	font: 13px/1.45 var(--font); letter-spacing: -0.005em; font-variant-numeric: tabular-nums; word-break: keep-all;
	-webkit-font-smoothing: antialiased; position: relative;
	display: flex; flex-direction: column; gap: 10px;
	--ease-out: cubic-bezier(0.23, 1, 0.32, 1);
	--ease-sine: cubic-bezier(0.61, 1, 0.88, 1);
	--ease-icon: cubic-bezier(0.34, 1.4, 0.64, 1);
	--t-hover: 180ms; --t-feedback: 120ms; --t-press: 80ms;
	animation: pluto-slidein 250ms var(--ease-out) both;
}
.card.is-leaving { animation: pluto-slideout 160ms var(--ease-out) forwards; pointer-events: none; }
.card.is-morphing { overflow: hidden; transition: height 190ms var(--ease-out); }
.card.is-swapped { animation: none; }
.card.is-swapped > * { animation: pluto-fadein 180ms var(--ease-sine) both; }
.card.is-flash { animation: pluto-confirm-flash 600ms ease-out; }
.hd { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.hd-left { display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1; }
.logo { width: 26px; height: 26px; flex: none; display: block; background: ${PLUTO_LOGO_BG} center / contain no-repeat; }
.t {
	margin: 0; font-size: 14.5px; font-weight: 700; letter-spacing: -0.015em;
	min-width: 0; flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.t.is-wrap { font-size: 13.5px; white-space: normal; line-height: 1.4; }
.body { display: flex; align-items: center; gap: 10px; }
.s {
	flex: 1; min-width: 0; font-size: 12px; color: var(--text-2);
	display: flex; align-items: center; gap: 4px; flex-wrap: wrap; line-height: 1.45;
}
.cart { position: relative; width: 28px; height: 37px; flex: none; }
.cart svg.body { position: absolute; inset: 0; width: 100%; height: 100%; filter: drop-shadow(0 1px 2px rgb(16 16 16 / 0.18)); }
.cart svg.body path { fill: var(--ink); stroke: var(--cart-edge); stroke-width: 10; }
.art {
	position: absolute; top: 2px; left: 2px; right: 2px; aspect-ratio: 1;
	overflow: hidden; background: var(--paper); display: grid; place-items: center;
}
.art svg { width: 100%; height: 100%; display: block; }
.mk {
	display: inline-block; flex: none; width: 12px; height: 12px; background-color: var(--brand);
	-webkit-mask: ${PLUTO_MARK_MASK} center / contain no-repeat; mask: ${PLUTO_MARK_MASK} center / contain no-repeat;
}
.done-mark {
	width: 20px; height: 20px; border-radius: 999px; background: var(--ok); color: #ffffff;
	display: inline-flex; align-items: center; justify-content: center; flex: none;
}
.done-mark svg { width: 12px; height: 12px; fill: none; stroke: currentColor; stroke-width: 3; stroke-linecap: round; stroke-linejoin: round; }
.done-mark path { stroke-dasharray: 24; animation: pluto-check-draw 240ms var(--ease-out) both; }
button { font: inherit; cursor: pointer; }
.card button:focus-visible { outline: 2px solid var(--brand); outline-offset: 2px; }
.link {
	border: 0; background: transparent; padding: 1px 4px; border-radius: 5px;
	font-size: 12px; font-weight: 600; color: var(--text);
	transition: background-color var(--t-feedback) ease-out, scale var(--t-press) ease-out;
}
.link:hover { background: var(--tint); }
.link:active { scale: 0.98; }
.x {
	position: relative; isolation: isolate; width: 28px; height: 28px; margin-right: -4px;
	border: 0; border-radius: 8px; background: transparent; color: var(--text-2);
	display: inline-flex; align-items: center; justify-content: center; flex: none; padding: 0;
	transition: color var(--t-feedback) ease-out, scale var(--t-press) ease-out;
}
.x::before {
	content: ''; position: absolute; inset: 0; border-radius: 8px; background: var(--tint);
	opacity: 0; transform: scale(0.8); z-index: -1; pointer-events: none;
	transition: transform var(--t-hover) var(--ease-icon), opacity var(--t-feedback) ease-out;
}
.x:hover::before { opacity: 1; transform: scale(1); }
.x:hover { color: var(--text); }
.x:active:not(:disabled) { scale: 0.95; }
.x:active:not(:disabled)::before { transform: scale(0.92); transition-duration: var(--t-press); }
.x svg { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; }
.foot { padding-top: 9px; border-top: 1px solid var(--line); font-size: 11.5px; color: var(--text-3); line-height: 1.4; }
.ttl { position: absolute; left: 10px; right: 10px; bottom: 0; height: 2px; border-radius: 2px; overflow: hidden; background: var(--line); pointer-events: none; }
.ttl-bar { display: block; height: 100%; background: var(--brand); opacity: 0.72; transform-origin: left center; animation: pluto-ttl var(--ttl-ms, 6000ms) linear forwards; }
.card:hover .ttl-bar { animation-play-state: paused; }
@media (prefers-reduced-motion: reduce) {
	.card, .card.is-leaving, .card.is-swapped > *, .card.is-flash, .done-mark path, .ttl-bar { animation: none !important; }
	.card.is-morphing, .x, .x::before, .link { transition-duration: 0ms !important; }
}
`;

const HEX_COLOR_PATTERN = /^#[0-9a-f]{6}$/i;

function sanitizeArtPalette(art: ArtPalette | null): ArtPalette | null {
	if (!art || !Array.isArray(art) || art.length !== 3) return null;
	return art.every((color) => typeof color === 'string' && HEX_COLOR_PATTERN.test(color)) ? art : null;
}

function cartMarkup(art: ArtPalette | null): string {
	const safeArt = sanitizeArtPalette(art);
	const label = safeArt
		? `<span class="art" style="background:${artBackground(safeArt)}">${bustSvg(safeArt)}</span>`
		: '<span class="art"><span class="mk"></span></span>';
	return `<span class="cart" aria-hidden="true"><svg class="body" viewBox="0 0 300 400"><path d="${CART_BODY_PATH}"/></svg>${label}</span>`;
}

export interface ToastRenderOptions {
	ttlMs?: number;
	undone?: boolean;
}

/** Inner contents of the popover card (used both for initial render and in-place undo morphing); all caller strings are escaped. */
export function renderToastInnerMarkup(spec: PageToastSpec, options: ToastRenderOptions = {}): string {
	const undo = spec.undo ? '<span aria-hidden="true">·</span><button class="link" data-act="undo" type="button">되돌리기</button>' : '';
	const hasBody = Boolean(spec.detail || spec.undo);
	const hasFooter = Boolean(spec.footer);
	const wrapTitle = !hasBody && !hasFooter;
	const leadVisual = options.undone
		? '<span class="done-mark" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 13l4 4L19 7"/></svg></span>'
		: cartMarkup(spec.art);
	const bodyHtml = hasBody
		? `\n\t<div class="body">${leadVisual}<div class="s"><span>${escapeHtml(spec.detail)}</span>${undo}</div></div>`
		: '';
	const footerHtml = hasFooter ? `\n\t<div class="foot">${escapeHtml(spec.footer)}</div>` : '';
	return `<div class="hd">
		<div class="hd-left">
			<span class="logo" aria-hidden="true"></span>
			<div class="t${wrapTitle ? ' is-wrap' : ''}">${escapeHtml(spec.title)}</div>
		</div>
		<button class="x" data-act="close" type="button" aria-label="닫기"><svg viewBox="0 0 24 24"><line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/></svg></button>
	</div>${bodyHtml}${footerHtml}
	<div class="ttl" aria-hidden="true"><span class="ttl-bar"></span></div>`;
}

/** The toast card's markup; every caller string is escaped. */
export function renderToastMarkup(
	spec: PageToastSpec,
	theme: ToastTheme = 'light',
	options: ToastRenderOptions = {},
): string {
	const safeTheme: ToastTheme = theme === 'dark' ? 'dark' : 'light';
	const ttlMs = options.ttlMs ?? TOAST_DISMISS_MS;
	return `<style>${TOAST_CSS}</style>
<div class="card" data-theme="${safeTheme}" role="status" aria-live="polite" style="--ttl-ms:${ttlMs}ms">
	${renderToastInnerMarkup(spec, options)}
</div>`;
}

/** The DOM surface the toast needs; a browser Document satisfies it. */
export interface ToastEventTarget {
	addEventListener(type: string, listener: (ev?: unknown) => void, options?: { once?: boolean }): void;
}
interface ToastDomCard extends ToastEventTarget {
	classList?: { add(...tokens: string[]): void; remove(...tokens: string[]): void };
	style?: { height: string; setProperty?(name: string, value: string): void };
	innerHTML?: string;
	offsetHeight?: number;
	getBoundingClientRect?(): { height: number };
}
export interface ToastShadowRoot {
	innerHTML: string;
	querySelector(selector: string): ToastEventTarget | null;
}
export interface ToastHostElement extends ToastEventTarget {
	setAttribute(name: string, value: string): void;
	attachShadow(init: { mode: 'closed' }): ToastShadowRoot;
	remove(): void;
}
export interface ToastDocument {
	createElement(tagName: typeof TOAST_TAG): ToastHostElement;
	querySelectorAll(selector: string): ArrayLike<{ remove(): void }>;
	documentElement: { appendChild(node: ToastHostElement): unknown };
}

export interface MountedToast {
	dismiss(): void;
}

export const HOST_STYLE =
	'all: initial !important; position: fixed !important; inset: auto !important; top: 15px !important; right: 15px !important; margin: 0 !important; padding: 0 !important; border: 0 !important; background: transparent !important; z-index: 2147483647 !important; display: block !important; max-width: calc(100vw - 30px) !important;';

/**
 * What 되돌리기 put back: how many boxes, and whether the page's lorebook was restored too. `lorebookLeft` counts rows a
 * Fill added that undo could not delete (left for the creator).
 */
export interface UndoOutcome {
	fields: number;
	lorebook: 'none' | 'restored' | 'failed';
	lorebookLeft?: number;
	collections?: 'none' | 'restored' | 'partial' | 'manual';
	collectionsLeft?: number;
}

/** The undone toast's line. */
export function undoDetail(outcome: UndoOutcome): string {
	const { fields, lorebook, lorebookLeft = 0, collections = 'none', collectionsLeft = 0 } = outcome;
	let base: string;
	if (lorebook === 'failed' && lorebookLeft > 0) {
		const left = `로어북 ${lorebookLeft}개는 직접 지워 주세요`;
		base = fields > 0 ? `${fields}칸은 돌려놨어요 · ${left}` : left;
	} else if (lorebook === 'restored') {
		base = fields > 0 ? `${fields}칸과 로어북을 채우기 전으로 돌려놨어요` : '로어북을 채우기 전으로 돌려놨어요';
	} else if (lorebook === 'failed') {
		base = fields > 0 ? `${fields}칸은 돌려놨지만 로어북은 되돌리지 못했어요` : '로어북을 되돌리지 못했어요';
	} else if (fields > 0) {
		base = `${fields}칸을 채우기 전으로 돌려놨어요`;
	} else {
		base = '';
	}

	if (collections === 'none') {
		return base || '되돌릴 내용이 없어요';
	}
	if ((collections === 'partial' || collections === 'manual') && collectionsLeft > 0) {
		const colLeft = `추가 항목 ${collectionsLeft}개는 직접 지워 주세요`;
		return base ? `${base} · ${colLeft}` : colLeft;
	}
	if (collections === 'restored') {
		if (!base) return '추가 항목을 채우기 전으로 돌려놨어요';
		if (lorebook === 'restored' && fields === 0) return '로어북과 추가 항목을 채우기 전으로 돌려놨어요';
		if (lorebook === 'none' && fields > 0) return `${fields}칸과 추가 항목을 채우기 전으로 돌려놨어요`;
		return `${base} · 추가 항목도 되돌렸어요`;
	}
	return base || '되돌릴 내용이 없어요';
}

export interface ToastOptions {
	/** Restores the page and says what it put back (the lorebook answers asynchronously). */
	onUndo?: () => UndoOutcome | Promise<UndoOutcome>;
	/** Reads the page's theme once, after any earlier toast is gone and before this one mounts. */
	theme?: () => ToastTheme;
}

function prefersReducedMotion(): boolean {
	try {
		return typeof globalThis.matchMedia === 'function' && Boolean(globalThis.matchMedia('(prefers-reduced-motion: reduce)')?.matches);
	} catch {
		return false;
	}
}

/** Shows the popover toast, replacing any earlier one; the undo result morphs in place and keeps the theme it opened with. */
export function mountToast(
	doc: ToastDocument,
	spec: PageToastSpec,
	options: ToastOptions = {},
	clock: TimerClock = realClock,
): MountedToast {
	const earlier = doc.querySelectorAll(TOAST_TAG);
	for (let i = 0; i < earlier.length; i += 1) {
		hideTopLayerPopover(earlier[i]);
		earlier[i]?.remove();
	}
	const theme = options.theme?.() ?? 'light';

	const host = doc.createElement(TOAST_TAG);
	host.setAttribute('style', HOST_STYLE);
	const root = host.attachShadow({ mode: 'closed' });
	let leaving = false;

	const removeHost = () => {
		hideTopLayerPopover(host);
		host.remove();
	};

	const dismissWithMotion = () => {
		if (leaving) return;
		leaving = true;
		timer.cancel();
		const card = root.querySelector('.card') as ToastDomCard | null;
		if (!card?.classList || prefersReducedMotion()) {
			removeHost();
			return;
		}
		card.classList.remove('is-flash', 'is-morphing');
		card.classList.add('is-leaving');
		clock.setTimeout(removeHost, EXIT_ANIM_MS);
	};

	const timer = createDismissTimer(TOAST_DISMISS_MS, dismissWithMotion, clock);

	const bindActions = (current: PageToastSpec) => {
		root.querySelector('[data-act="close"]')?.addEventListener('click', dismissWithMotion);
		root.querySelector('[data-act="undo"]')?.addEventListener('click', () => {
			const applyUndo = (outcome: UndoOutcome) => {
				const next: PageToastSpec = { ...current, title: '되돌렸어요', detail: undoDetail(outcome), undo: false };
				const card = root.querySelector('.card') as ToastDomCard | null;
				if (
					card?.classList &&
					card.style &&
					typeof card.getBoundingClientRect === 'function' &&
					!prefersReducedMotion()
				) {
					const oldH = card.getBoundingClientRect().height;
					card.classList.remove('is-flash', 'is-swapped', 'is-leaving');
					card.style.height = `${oldH}px`;
					card.classList.add('is-morphing');
					card.innerHTML = renderToastInnerMarkup(next, { ttlMs: UNDONE_DISMISS_MS, undone: true });
					card.style.setProperty?.('--ttl-ms', `${UNDONE_DISMISS_MS}ms`);
					card.style.height = 'auto';
					const newH = card.getBoundingClientRect().height;
					card.style.height = `${oldH}px`;
					void card.offsetHeight;
					card.classList.add('is-swapped');
					card.style.height = `${newH}px`;
					bindActions(next);

					let cleaned = false;
					const finishMorph = () => {
						if (cleaned) return;
						cleaned = true;
						card.classList?.remove('is-morphing');
						if (card.style) card.style.height = '';
						card.classList?.add('is-flash');
						clock.setTimeout(() => card.classList?.remove('is-flash'), 620);
					};
					card.addEventListener?.(
						'transitionend',
						(ev) => {
							const info = ev as { target?: unknown; propertyName?: string } | undefined;
							if ((!info?.target || info.target === card) && (!info?.propertyName || info.propertyName === 'height')) {
								finishMorph();
							}
						},
						{ once: true },
					);
					clock.setTimeout(finishMorph, MORPH_ANIM_MS + 40);
				} else {
					render(next, UNDONE_DISMISS_MS, true);
				}
				timer.restart(UNDONE_DISMISS_MS);
			};
			const outcome = options.onUndo?.() ?? { fields: 0, lorebook: 'none' };
			if (outcome instanceof Promise) void outcome.then(applyUndo);
			else applyUndo(outcome);
		});
	};

	const render = (current: PageToastSpec, ttlMs = TOAST_DISMISS_MS, undone = false) => {
		root.innerHTML = renderToastMarkup(current, theme, { ttlMs, undone });
		bindActions(current);
	};

	render(spec);
	host.addEventListener('mouseenter', () => timer.pause());
	host.addEventListener('mouseleave', () => timer.resume());
	const mountParent = resolveTopLayerMountParent(doc);
	mountParent.appendChild(host as never);
	showManualTopLayerPopover(host);

	return {
		dismiss() {
			leaving = true;
			timer.cancel();
			removeHost();
		},
	};
}
