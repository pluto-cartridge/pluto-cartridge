/**
 * Inline dropdown helper for readonly/server-saved lorebook editors.
 * Mounts in a closed shadow root right-aligned to the draft subject input, detects already-added `.item-card` rows,
 * and fills local draft inputs in 1 click without ever clicking the host page's Add/Save buttons or hitting APIs.
 */
import type { DocumentLike, ElementLike } from './domEngine';
import { resolveDraftControls, type ResolvedDraftControls } from './lorebookRows';
import {
	fillDraftControls,
	fillDraftEntry,
	graphemeLength,
	matchExistingEntries,
	normalizePickerText,
	type DraftFillOutcome,
	type MatchedEntryState,
	type SavedCardSignature,
} from './pageLorebookPickerLogic';
import { PICKER_CSS, PICKER_HOST_STYLE } from './pageLorebookPickerStyles';
import { pageTheme, parseCssColor, relativeLuminance, type ThemeElement, type ThemeWindow, type ToastTheme } from './pageTheme';
import { escapeHtml } from './pageToast';
import { hideTopLayerPopover, resolveTopLayerMountParent, showManualTopLayerPopover } from './popoverTopLayer';
import { formatChars } from './ui/format';
import type { ExtensionLorebookEntry, LorebookDraftFormMap, PlatformFormMap } from './types';

export const PICKER_TAG = 'pluto-cartridge-picker';
export const PICKER_DISARM_KEY = 'pluto_lorebook_picker_disarmed';

const HOST_STYLE = PICKER_HOST_STYLE;
const PANEL_WIDTH = 304;
const BOTTOM_SAFE_GAP = 84;
const TRACK_FPS_INTERVAL_MS = 1000 / 24;
const TRACK_EPSILON_PX = 0.1;
const TRACK_DEFAULT_MAX_MS = 500;
const LIST_HEIGHT_MS = 155;
const RECOUNT_DEBOUNCE_MS = 250;

const MORE_DOTS_SVG =
	'<svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="8" cy="3.2" r="1.35"/><circle cx="8" cy="8" r="1.35"/><circle cx="8" cy="12.8" r="1.35"/></svg>';
const SEARCH_ICON_SVG =
	'<svg class="search-ic" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5 14 14"/></svg>';

export {
	fillDraftControls,
	fillDraftEntry,
	graphemeLength,
	matchExistingEntries,
	normalizePickerText,
	type DraftFillOutcome,
	type MatchedEntryState,
	type SavedCardSignature,
};

export interface LorebookPickerOptions {
	map: PlatformFormMap;
	draftForm?: LorebookDraftFormMap;
	resolveControls?: () => ResolvedDraftControls | null;
	addButtonHint?: string;
	cartridgeName: string;
	entries: readonly ExtensionLorebookEntry[];
	savedCards: readonly SavedCardSignature[];
	/** Reads the rows the page holds now; the helper recounts with it on every open and whenever the page changes. */
	readSavedCards?: () => readonly SavedCardSignature[] | Promise<readonly SavedCardSignature[]>;
	maxContentChars: number | null;
	initialOpen?: boolean;
	reloadPersistent?: boolean;
	onDisarm?: () => void;
	onPicked?: (entry: ExtensionLorebookEntry, index: number, outcome: DraftFillOutcome) => void;
}

export interface MountedLorebookPicker {
	unmount(): void;
	isOpen(): boolean;
	open(): void;
	close(): void;
}

interface PickerWindowLike extends ThemeWindow {
	innerWidth: number;
	innerHeight: number;
	addEventListener?(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions): void;
	removeEventListener?(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions): void;
	setTimeout?(fn: () => void, ms: number): unknown;
	clearTimeout?(handle: unknown): void;
	matchMedia?(query: string): { matches: boolean };
	requestAnimationFrame?(callback: FrameRequestCallback): number;
	cancelAnimationFrame?(handle: number): void;
	ResizeObserver?: new (callback: () => void) => { observe(target: unknown): void; disconnect(): void };
	MutationObserver?: new (callback: () => void) => {
		observe(target: unknown, init: { childList?: boolean; subtree?: boolean }): void;
		disconnect(): void;
	};
}

interface RectLike {
	top: number;
	left: number;
	right: number;
	bottom: number;
	width: number;
	height: number;
}

interface HtmlStyleTarget {
	style: Record<string, string>;
	dataset?: Record<string, string>;
	classList?: { toggle(name: string, force?: boolean): void };
	getBoundingClientRect?(): RectLike;
	focus?(): void;
}

const activeUnmounts = new WeakMap<object, () => void>();

function detectAnchorTheme(win: PickerWindowLike, anchor: ElementLike): ToastTheme {
	try {
		for (let node: ElementLike | null = anchor; node; node = node.parentElement) {
			const style = win.getComputedStyle?.(node as unknown as ThemeElement);
			const rgba = style?.backgroundColor ? parseCssColor(style.backgroundColor) : null;
			if (rgba && rgba[3] > 0.5) return relativeLuminance(rgba) > 0.5 ? 'light' : 'dark';
		}
	} catch {
		// Fall back to pageTheme probe below.
	}
	try {
		return pageTheme(win);
	} catch {
		return 'light';
	}
}

function clamp(val: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, val));
}

function containsNode(root: ElementLike, target: unknown): boolean {
	for (let cur = target as ElementLike | null; cur; cur = cur.parentElement ?? null) {
		if (cur === root) return true;
	}
	return false;
}

function rectChanged(a: RectLike | null, b: RectLike | null): boolean {
	if (!a || !b) return a !== b;
	return (
		Math.abs(a.top - b.top) > TRACK_EPSILON_PX ||
		Math.abs(a.left - b.left) > TRACK_EPSILON_PX ||
		Math.abs(a.width - b.width) > TRACK_EPSILON_PX ||
		Math.abs(a.height - b.height) > TRACK_EPSILON_PX
	);
}

function formatSnippet(entry: ExtensionLorebookEntry): string {
	const rawTitle = (entry.title ?? '').trim();
	const rawContent = normalizePickerText(entry.content ?? '');
	if (rawTitle) return rawTitle;
	return rawContent.length > 36 ? `${rawContent.slice(0, 36)}…` : rawContent || '(제목 없음)';
}

function formatRowMeta(item: MatchedEntryState): string {
	const kw = (item.entry.keywords ?? [])
		.map((k) => k.trim())
		.filter(Boolean)
		.slice(0, 3)
		.join(', ');
	const contentPreview = normalizePickerText(item.entry.content ?? '');
	const parts: string[] = [];
	if (kw) parts.push(`키워드: ${kw}`);
	if (contentPreview) parts.push(contentPreview);
	return parts.join(' · ') || '내용 없음';
}

function matchesSearch(item: MatchedEntryState, needle: string): boolean {
	if (!needle) return true;
	const haystack = `${item.entry.title ?? ''} ${(item.entry.keywords ?? []).join(' ')} ${item.entry.content ?? ''}`.toLowerCase();
	return haystack.includes(needle);
}

/** Removes any previously mounted picker instance cleanly, including its global listeners. */
export function unmountExistingPickers(doc: DocumentLike): number {
	const nodes = Array.from(doc.querySelectorAll(PICKER_TAG));
	for (const node of nodes) {
		const cleanup = activeUnmounts.get(node);
		if (cleanup) cleanup();
		else {
			hideTopLayerPopover(node);
			(node as unknown as { remove?: () => void }).remove?.();
		}
	}
	return nodes.length;
}

/**
 * Mounts the closed Shadow DOM badge and dropdown right-aligned to `draftForm.anchorSelector`.
 */
export function mountLorebookPicker(
	doc: DocumentLike,
	win: PickerWindowLike,
	options: LorebookPickerOptions,
): MountedLorebookPicker | null {
	const getControls = (): ResolvedDraftControls | null => {
		if (options.resolveControls) return options.resolveControls();
		return options.draftForm ? resolveDraftControls(doc, options.map, options.draftForm) : null;
	};
	const controls = getControls();
	if (!controls) return null;

	unmountExistingPickers(doc);

	const browserDoc = doc as unknown as Document;
	if (typeof browserDoc.createElement !== 'function' || !browserDoc.documentElement) return null;

	const theme = detectAnchorTheme(win, controls.anchor);
	let matched = matchExistingEntries(options.entries, options.savedCards, options.maxContentChars);
	const remainingCount = matched.filter((item) => !item.added).length;
	const totalCount = matched.length;
	const showSearch = totalCount > 8;
	const complete = remainingCount === 0 && totalCount > 0;

	const host = browserDoc.createElement(PICKER_TAG);
	host.setAttribute('style', HOST_STYLE);
	const shadow = host.attachShadow({ mode: 'closed' });

	const addLabel = options.draftForm?.addButtonHint ?? options.addButtonHint ?? '항목 추가';
	const footerHint = escapeHtml(addLabel);
	const reloadHint =
		options.reloadPersistent === false
			? '<div class="foot-sub">새로고침 후에는 확장 팝업에서 다시 켜 주세요</div>'
			: '';

	shadow.innerHTML = `<style>${PICKER_CSS}</style>
<div class="pluto-picker-root" data-theme="${theme}">
	<button type="button" class="badge-btn" data-role="badge" data-complete="${complete ? 'true' : 'false'}" aria-expanded="false" aria-label="Pluto 로어북 도우미 열기">
		<span class="mk" aria-hidden="true"></span>
		<span data-role="badge-text">${complete ? '✓' : String(remainingCount)}</span>
	</button>
	<div class="picked-chip hidden" data-role="picked-chip" role="status" aria-live="polite"></div>
	<div class="panel hidden" data-role="panel" role="dialog" aria-label="Pluto 로어북 입력 도우미">
		<div class="hd">
			<span class="mk" aria-hidden="true"></span>
			<span class="hd-title">${escapeHtml(options.cartridgeName || '로어북')}</span>
			<span class="hd-count" data-role="hd-count" data-complete="${complete ? 'true' : 'false'}">${
				complete ? '모두 추가됨' : `${remainingCount} / ${totalCount}`
			}</span>
			<button type="button" class="more-btn" data-role="more" aria-expanded="false" aria-haspopup="menu" aria-label="도우미 메뉴">${MORE_DOTS_SVG}</button>
			<div class="more-menu hidden" data-role="more-menu" role="menu">
				<button type="button" class="more-item" role="menuitem" data-act="next">
					<span>다음 항목 채우기</span>
					<span class="more-sub" data-role="next-sub"></span>
				</button>
				<button type="button" class="more-item" role="menuitem" data-act="off" data-danger="true">이 페이지에서 도우미 끄기</button>
			</div>
		</div>
		${
			showSearch
				? `<div class="search-wrap"><div class="search-box">${SEARCH_ICON_SVG}<input type="search" class="search-inp" data-role="search" placeholder="로어북 검색 (${totalCount}개)" aria-label="로어북 항목 검색" /></div></div>`
				: ''
		}
		<div class="list" data-role="list" role="listbox"></div>
		<div class="foot">
			<div class="foot-row"><span class="mk" aria-hidden="true"></span><span>칸만 채워요 · '${footerHint}' 버튼은 직접 눌러 주세요</span></div>
			${reloadHint}
		</div>
	</div>
</div>`;

	const badgeEl = shadow.querySelector('[data-role="badge"]') as unknown as HTMLButtonElement & HtmlStyleTarget;
	const panelEl = shadow.querySelector('[data-role="panel"]') as unknown as HTMLElement & HtmlStyleTarget;
	const moreBtnEl = shadow.querySelector('[data-role="more"]') as unknown as HTMLButtonElement | null;
	const moreMenuEl = shadow.querySelector('[data-role="more-menu"]') as unknown as HTMLElement | null;
	const nextBtnEl = shadow.querySelector('[data-act="next"]') as unknown as HTMLButtonElement | null;
	const nextSubEl = shadow.querySelector('[data-role="next-sub"]') as unknown as HTMLElement | null;
	const offBtnEl = shadow.querySelector('[data-act="off"]') as unknown as HTMLButtonElement | null;
	const searchEl = shadow.querySelector('[data-role="search"]') as unknown as HTMLInputElement | null;
	const listEl = shadow.querySelector('[data-role="list"]') as unknown as HTMLElement;
	const pickedChipEl = shadow.querySelector('[data-role="picked-chip"]') as unknown as HTMLElement & HtmlStyleTarget;
	const badgeTextEl = shadow.querySelector('[data-role="badge-text"]') as unknown as HTMLElement | null;
	const hdCountEl = shadow.querySelector('[data-role="hd-count"]') as unknown as HTMLElement | null;

	let openState = Boolean(options.initialOpen);
	let moreOpen = false;
	let query = '';
	let activeRowPos = 0;
	let lastPickedIndex: number | null = null;
	let visibleItems: MatchedEntryState[] = [];
	let chipTimer: unknown = null;
	let listHeightTimer: unknown = null;
	let renderedListOnce = false;
	let rafId: number | null = null;
	let unmounted = false;
	let recountSeq = 0;
	let recountTimer: unknown = null;
	let currentMountParent = resolveTopLayerMountParent(browserDoc, controls.anchor);

	const reducedMotion = () => win.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;

	const stopPositionTrack = () => {
		if (rafId !== null) {
			win.cancelAnimationFrame?.(rafId);
			rafId = null;
		}
	};

	const syncHostTopLayer = (reopenOnTop = false) => {
		const nextParent = resolveTopLayerMountParent(browserDoc, controls.anchor);
		if (nextParent !== currentMountParent) {
			hideTopLayerPopover(host);
			currentMountParent = nextParent;
			nextParent.appendChild(host as never);
		} else if (reopenOnTop) {
			hideTopLayerPopover(host);
		}
		showManualTopLayerPopover(host);
	};

	const applyListMarkup = (html: string) => {
		const listTarget = listEl as unknown as HtmlStyleTarget & { innerHTML: string; offsetHeight?: number };
		const shouldAnimateHeight =
			renderedListOnce && openState && !reducedMotion() && typeof listTarget.getBoundingClientRect === 'function';
		if (!shouldAnimateHeight) {
			listTarget.innerHTML = html;
			renderedListOnce = true;
			return;
		}
		const oldH = listTarget.getBoundingClientRect!().height;
		listTarget.innerHTML = html;
		renderedListOnce = true;
		if (oldH <= 0) {
			listTarget.style.height = '';
			return;
		}
		listTarget.style.height = 'auto';
		const newH = listTarget.getBoundingClientRect!().height;
		if (newH > 0 && Math.abs(newH - oldH) > 1) {
			if (listHeightTimer !== null) win.clearTimeout?.(listHeightTimer);
			listTarget.style.height = `${oldH}px`;
			void listTarget.offsetHeight;
			listTarget.style.height = `${newH}px`;
			listHeightTimer =
				win.setTimeout?.(() => {
					listHeightTimer = null;
					if (!unmounted) listTarget.style.height = '';
				}, LIST_HEIGHT_MS + 25) ?? null;
		} else {
			listTarget.style.height = '';
		}
	};

	const firstUnadded = () => matched.find((item) => !item.added) ?? null;

	const setMoreOpen = (next: boolean) => {
		moreOpen = Boolean(next && openState);
		moreMenuEl?.classList.toggle('hidden', !moreOpen);
		moreBtnEl?.setAttribute('aria-expanded', moreOpen ? 'true' : 'false');
	};

	const refreshNextMenu = () => {
		const nextItem = firstUnadded();
		if (!nextItem) {
			nextBtnEl?.classList.add('hidden');
			return;
		}
		nextBtnEl?.classList.remove('hidden');
		if (nextSubEl) nextSubEl.textContent = `#${nextItem.index + 1} ${formatSnippet(nextItem.entry)}`;
	};

	const renderRowHtml = (item: MatchedEntryState, pos: number, nextUnaddedIndex: number | null): string => {
		const title = escapeHtml(formatSnippet(item.entry));
		const meta = escapeHtml(formatRowMeta(item));
		const isNext = !query.trim() && item.index === nextUnaddedIndex;
		const idxLabel = item.added ? '✓' : `#${item.index + 1}`;
		const badges: string[] = [];
		if (item.entry.isAlwaysOn) badges.push('<span class="pill always">항상</span>');
		if (item.index === lastPickedIndex) badges.push('<span class="pill just">방금 채움</span>');
		if (item.overLimit && options.maxContentChars) {
			badges.push(`<span class="pill over">${escapeHtml(formatChars(options.maxContentChars))}자 초과</span>`);
		}

		return `<button type="button" class="row-btn" role="option" data-idx="${item.index}" data-pos="${pos}" data-added="${item.added ? 'true' : 'false'}" data-next="${isNext ? 'true' : 'false'}" data-active="${pos === activeRowPos ? 'true' : 'false'}">
	<span class="idx">${idxLabel}</span>
	<span class="row-main">
		<span class="row-top">
			<span class="row-title">${title}</span>
			<span class="row-chars" data-over="${item.overLimit ? 'true' : 'false'}">${escapeHtml(formatChars(item.chars))}자</span>
		</span>
		<span class="row-sub">${meta}</span>
		${badges.length > 0 ? `<span class="row-badges">${badges.join('')}</span>` : ''}
	</span>
</button>`;
	};

	const renderList = () => {
		const needle = query.trim().toLowerCase();
		const nextUnaddedIndex = needle ? null : (firstUnadded()?.index ?? null);
		const filtered = matched.filter((item) => matchesSearch(item, needle));
		const unadded = filtered.filter((item) => !item.added);
		const added = filtered.filter((item) => item.added);
		visibleItems = [...unadded, ...added];
		if (activeRowPos >= visibleItems.length) activeRowPos = Math.max(0, visibleItems.length - 1);

		if (visibleItems.length === 0) {
			applyListMarkup(
				`<div class="empty">${
					totalCount === 0 ? '이 카트리지에 로어북 항목이 없어요.' : '검색과 맞는 로어북 항목이 없어요.'
				}</div>`,
			);
			return;
		}

		let html = '';
		let pos = 0;
		for (const item of unadded) {
			html += renderRowHtml(item, pos, nextUnaddedIndex);
			pos += 1;
		}
		if (added.length > 0) {
			html += `<div class="sec-lbl"><span>이미 추가됨</span><span>${added.length}개</span></div>`;
			for (const item of added) {
				html += renderRowHtml(item, pos, nextUnaddedIndex);
				pos += 1;
			}
		}
		applyListMarkup(html);
	};

	const applySavedCards = (cards: readonly SavedCardSignature[]) => {
		matched = matchExistingEntries(options.entries, cards, options.maxContentChars);
		const remaining = matched.filter((item) => !item.added).length;
		const done = remaining === 0 && totalCount > 0;
		const doneAttr = done ? 'true' : 'false';
		badgeEl.setAttribute('data-complete', doneAttr);
		if (badgeTextEl) badgeTextEl.textContent = done ? '✓' : String(remaining);
		hdCountEl?.setAttribute('data-complete', doneAttr);
		if (hdCountEl) hdCountEl.textContent = done ? '모두 추가됨' : `${remaining} / ${totalCount}`;
		refreshNextMenu();
		if (openState) renderList();
	};

	/** The page adds or deletes rows on its own, so the added state is read again rather than kept from mount. */
	const recount = () => {
		const read = options.readSavedCards;
		if (!read || unmounted) return;
		const seq = ++recountSeq;
		const apply = (cards: readonly SavedCardSignature[]) => {
			if (!unmounted && seq === recountSeq) applySavedCards(cards);
		};
		try {
			const cards = read();
			if (Array.isArray(cards)) apply(cards);
			else
				void Promise.resolve(cards).then(apply, () => {
					// Keep the last count when the page cannot be read.
				});
		} catch {
			// Keep the last count when the page cannot be read.
		}
	};

	const scheduleRecount = () => {
		if (unmounted) return;
		if (typeof win.setTimeout !== 'function') {
			recount();
			return;
		}
		if (recountTimer !== null) win.clearTimeout?.(recountTimer);
		recountTimer = win.setTimeout(() => {
			recountTimer = null;
			recount();
		}, RECOUNT_DEBOUNCE_MS);
	};

	const updatePositions = () => {
		if (unmounted) return;
		const anchorObj = controls.anchor as unknown as HtmlStyleTarget;
		const rect = anchorObj.getBoundingClientRect?.();
		if (!rect || rect.width <= 0 || rect.height <= 0 || rect.bottom < 0 || rect.top > win.innerHeight) {
			badgeEl.classList.remove('visible');
			badgeEl.classList.add('hidden');
			panelEl.classList.add('hidden');
			pickedChipEl.classList.add('hidden');
			return;
		}

		const badgeRect = badgeEl.getBoundingClientRect?.();
		const badgeW = badgeRect && badgeRect.width > 0 ? badgeRect.width : 48;
		const badgeH = badgeRect && badgeRect.height > 0 ? badgeRect.height : 26;
		badgeEl.style.left = `${Math.round(clamp(rect.right - badgeW - 8, 8, win.innerWidth - badgeW - 8))}px`;
		badgeEl.style.top = `${Math.round(rect.top + (rect.height - badgeH) / 2)}px`;
		badgeEl.classList.remove('hidden');
		badgeEl.classList.add('visible');

		if (!pickedChipEl.classList.contains('hidden')) {
			const chipRect = pickedChipEl.getBoundingClientRect?.();
			const chipW = chipRect && chipRect.width > 0 ? chipRect.width : 240;
			const chipH = chipRect && chipRect.height > 0 ? chipRect.height : 26;
			pickedChipEl.style.left = `${Math.round(clamp(rect.right - chipW, 12, win.innerWidth - chipW - 12))}px`;
			const aboveTop = rect.top - chipH - 6;
			pickedChipEl.style.top = `${Math.round(aboveTop >= 8 ? aboveTop : rect.bottom + 6)}px`;
		}

		panelEl.classList.toggle('hidden', !openState);
		badgeEl.setAttribute('aria-expanded', openState ? 'true' : 'false');
		if (!openState) return;

		const panelW = Math.round(clamp(PANEL_WIDTH, 268, Math.min(312, win.innerWidth - 24)));
		panelEl.style.width = `${panelW}px`;
		panelEl.style.left = `${Math.round(clamp(rect.right - panelW, 12, win.innerWidth - panelW - 12))}px`;

		const panelRect = panelEl.getBoundingClientRect?.();
		const panelH = panelRect && panelRect.height > 0 ? panelRect.height : 340;
		const spaceBelow = win.innerHeight - rect.bottom - BOTTOM_SAFE_GAP;
		const spaceAbove = rect.top - 12;
		const placeAbove = spaceBelow < Math.min(panelH, 240) && spaceAbove > spaceBelow;
		if (panelEl.dataset) panelEl.dataset.place = placeAbove ? 'above' : 'below';
		const maxPanelHeight = Math.max(200, placeAbove ? spaceAbove : spaceBelow);
		const listRect = listEl.getBoundingClientRect?.();
		const chromeH =
			panelRect && listRect && panelRect.height > listRect.height
				? Math.max(96, panelRect.height - listRect.height)
				: 120;
		listEl.style.maxHeight = `${Math.min(240, Math.max(116, maxPanelHeight - chromeH))}px`;

		const measuredAfter = panelEl.getBoundingClientRect?.();
		const finalH = measuredAfter && measuredAfter.height > 0 ? measuredAfter.height : Math.min(panelH, maxPanelHeight);
		const top = placeAbove
			? Math.max(12, rect.top - finalH - 6)
			: Math.min(rect.bottom + 6, Math.max(12, win.innerHeight - finalH - BOTTOM_SAFE_GAP));
		panelEl.style.top = `${Math.round(top)}px`;
	};

	const startPositionTrack = (maxDuration = TRACK_DEFAULT_MAX_MS) => {
		stopPositionTrack();
		if (unmounted || typeof win.requestAnimationFrame !== 'function') return;
		const anchorObj = controls.anchor as unknown as HtmlStyleTarget;
		const startedAt = Date.now();
		let lastTick = 0;
		let lastAnchorRect = anchorObj.getBoundingClientRect?.() ?? null;
		let lastPanelH = openState ? (panelEl.getBoundingClientRect?.()?.height ?? 0) : 0;

		const step = () => {
			if (unmounted) {
				rafId = null;
				return;
			}
			const now = Date.now();
			if (now - startedAt >= maxDuration) {
				rafId = null;
				return;
			}
			if (lastTick === 0 || now - lastTick >= TRACK_FPS_INTERVAL_MS) {
				lastTick = now;
				const nextAnchorRect = anchorObj.getBoundingClientRect?.() ?? null;
				const nextPanelH = openState ? (panelEl.getBoundingClientRect?.()?.height ?? 0) : 0;
				if (rectChanged(lastAnchorRect, nextAnchorRect) || Math.abs(nextPanelH - lastPanelH) > TRACK_EPSILON_PX) {
					lastAnchorRect = nextAnchorRect;
					lastPanelH = nextPanelH;
					updatePositions();
				}
			}
			rafId = win.requestAnimationFrame?.(step) ?? null;
		};

		rafId = win.requestAnimationFrame(step);
	};

	const setOpen = (next: boolean) => {
		if (unmounted) return;
		openState = next;
		if (!openState) setMoreOpen(false);
		else {
			syncHostTopLayer(true);
			recount();
			renderList();
			refreshNextMenu();
		}
		updatePositions();
		if (openState) startPositionTrack(280);
	};

	const showPickedChip = (entry: ExtensionLorebookEntry, outcome: DraftFillOutcome) => {
		if (chipTimer !== null) win.clearTimeout?.(chipTimer);
		const title = formatSnippet(entry);
		pickedChipEl.dataset.warn = outcome.overLimit ? 'true' : 'false';
		pickedChipEl.textContent = outcome.overLimit && options.maxContentChars
			? `'${title}' 채움 (${formatChars(outcome.chars)}자 · ${formatChars(options.maxContentChars)}자 초과)`
			: `'${title}' 채움 · 아래 '${addLabel}' 버튼을 눌러 주세요`;
		pickedChipEl.classList.remove('hidden');
		updatePositions();
		if (typeof win.setTimeout === 'function') {
			chipTimer = win.setTimeout(() => {
				if (unmounted) return;
				pickedChipEl.classList.add('hidden');
			}, 3_500);
		}
	};

	const pickItem = (item: MatchedEntryState) => {
		const outcome = options.resolveControls
			? (() => {
					const live = getControls();
					return live
						? fillDraftControls(doc, live, item.entry, options.maxContentChars)
						: { ok: false, chars: 0, overLimit: false, wroteKeywords: false, wroteAlways: false };
				})()
			: options.draftForm
				? fillDraftEntry(doc, options.map, options.draftForm, item.entry, options.maxContentChars)
				: { ok: false, chars: 0, overLimit: false, wroteKeywords: false, wroteAlways: false };
		if (!outcome.ok) return;
		lastPickedIndex = item.index;
		setOpen(false);
		showPickedChip(item.entry, outcome);
		options.onPicked?.(item.entry, item.index, outcome);
	};

	badgeEl.addEventListener('click', (event) => {
		event.stopPropagation();
		setOpen(!openState);
	});

	moreBtnEl?.addEventListener('click', (event) => {
		event.stopPropagation();
		setMoreOpen(!moreOpen);
	});

	nextBtnEl?.addEventListener('click', (event) => {
		event.stopPropagation();
		setMoreOpen(false);
		const nextItem = firstUnadded();
		if (nextItem) pickItem(nextItem);
	});

	listEl.addEventListener('click', (event) => {
		setMoreOpen(false);
		const target = event.target as HTMLElement | null;
		const row = target?.closest?.('[data-idx]') as HTMLElement | null;
		const rawIdx = row?.getAttribute('data-idx');
		if (rawIdx === null || rawIdx === undefined) return;
		const item = matched[Number(rawIdx)];
		if (item) pickItem(item);
	});

	offBtnEl?.addEventListener('click', (event) => {
		event.stopPropagation();
		options.onDisarm?.();
		unmount();
	});

	searchEl?.addEventListener('input', () => {
		setMoreOpen(false);
		query = searchEl.value;
		activeRowPos = 0;
		renderList();
		updatePositions();
		if (openState) startPositionTrack(240);
	});

	panelEl.addEventListener?.('click', (event) => {
		if (!moreOpen) return;
		const target = event.target as { closest?: (sel: string) => unknown } | null;
		if (target === moreBtnEl || target?.closest?.('.more-btn') || target?.closest?.('.more-menu')) return;
		setMoreOpen(false);
	});

	const handlePanelKeydown = (event: Event) => {
		const ke = event as KeyboardEvent;
		if (ke.isComposing) return;
		if (ke.key === 'Escape') {
			ke.stopPropagation();
			if (moreOpen) setMoreOpen(false);
			else setOpen(false);
			return;
		}
		if (ke.key === 'ArrowDown' || ke.key === 'ArrowUp') {
			if (visibleItems.length === 0) return;
			ke.preventDefault();
			activeRowPos =
				ke.key === 'ArrowDown'
					? (activeRowPos + 1) % visibleItems.length
					: (activeRowPos - 1 + visibleItems.length) % visibleItems.length;
			renderList();
			const activeEl = listEl.querySelector(`[data-pos="${activeRowPos}"]`) as { scrollIntoView?(opts?: unknown): void } | null;
			activeEl?.scrollIntoView?.({ block: 'nearest' });
			return;
		}
		if (ke.key === 'Enter' && visibleItems.length > 0) {
			const shadowActive = (shadow as unknown as { activeElement?: unknown }).activeElement;
			if (shadowActive === moreBtnEl || shadowActive === offBtnEl || shadowActive === nextBtnEl) return;
			ke.preventDefault();
			const picked = visibleItems[activeRowPos];
			if (picked) pickItem(picked);
		}
	};
	panelEl.addEventListener('keydown', handlePanelKeydown);

	const onAnchorActivate = () => {
		setOpen(true);
		startPositionTrack(TRACK_DEFAULT_MAX_MS);
	};
	const anchorEvents = controls.anchor as unknown as {
		addEventListener?(type: string, listener: EventListener): void;
		removeEventListener?(type: string, listener: EventListener): void;
	};
	anchorEvents.addEventListener?.('focus', onAnchorActivate);
	anchorEvents.addEventListener?.('click', onAnchorActivate);

	const onDocPointerDown = (event: Event) => {
		if (!openState) return;
		const target = event.target as unknown;
		if (target === host) return;
		if (containsNode(controls.anchor, target)) return;
		setOpen(false);
	};

	const onDocKeydown = (event: Event) => {
		const ke = event as KeyboardEvent;
		if (openState && ke.key === 'Escape' && !ke.isComposing) {
			if (moreOpen) setMoreOpen(false);
			else setOpen(false);
		}
	};

	const onViewportChange = () => {
		updatePositions();
		startPositionTrack(TRACK_DEFAULT_MAX_MS);
	};

	browserDoc.addEventListener?.('pointerdown', onDocPointerDown, true);
	browserDoc.addEventListener?.('keydown', onDocKeydown, true);
	win.addEventListener?.('scroll', onViewportChange, true);
	win.addEventListener?.('resize', onViewportChange);

	let resizeObs: { observe(target: unknown): void; disconnect(): void } | null = null;
	if (typeof win.ResizeObserver === 'function') {
		resizeObs = new win.ResizeObserver(onViewportChange);
		resizeObs.observe(controls.anchor);
	}

	let rowsObs: { disconnect(): void } | null = null;
	const observeRoot = (browserDoc as unknown as { body?: unknown }).body ?? browserDoc.documentElement;
	if (options.readSavedCards && typeof win.MutationObserver === 'function' && observeRoot) {
		const observer = new win.MutationObserver(scheduleRecount);
		observer.observe(observeRoot, { childList: true, subtree: true });
		rowsObs = observer;
	}

	const unmount = () => {
		if (unmounted) return;
		unmounted = true;
		if (chipTimer !== null) win.clearTimeout?.(chipTimer);
		if (listHeightTimer !== null) win.clearTimeout?.(listHeightTimer);
		if (recountTimer !== null) win.clearTimeout?.(recountTimer);
		stopPositionTrack();
		browserDoc.removeEventListener?.('pointerdown', onDocPointerDown, true);
		browserDoc.removeEventListener?.('keydown', onDocKeydown, true);
		win.removeEventListener?.('scroll', onViewportChange, true);
		win.removeEventListener?.('resize', onViewportChange);
		resizeObs?.disconnect();
		rowsObs?.disconnect();
		anchorEvents.removeEventListener?.('focus', onAnchorActivate);
		anchorEvents.removeEventListener?.('click', onAnchorActivate);
		activeUnmounts.delete(host);
		hideTopLayerPopover(host);
		host.remove();
	};

	activeUnmounts.set(host, unmount);
	currentMountParent.appendChild(host as never);
	showManualTopLayerPopover(host);
	refreshNextMenu();
	renderList();
	updatePositions();
	startPositionTrack(TRACK_DEFAULT_MAX_MS);

	return {
		unmount,
		isOpen: () => openState,
		open: () => setOpen(true),
		close: () => setOpen(false),
	};
}
