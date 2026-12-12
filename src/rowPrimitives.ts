/**
 * Shared DOM helpers, button matching, safety guards, and modal-confirmed delete flow shared by
 * `lorebookRows.ts` and `collectionRows.ts` so neither duplicates row-driving logic or weakens click checks.
 */
import { FORBIDDEN_BUTTON_TEXT_PATTERN, type DocumentLike, type ElementLike } from './domEngine';
import { GLOBAL_NEVER_CLICK_SELECTORS } from './platformMaps';
import type { LorebookRowsButton, PlatformFormMap } from './types';

export interface RowTiming {
	timeoutMs: number;
	pollMs: number;
}

export const ROW_TIMING: RowTiming = { timeoutMs: 2_000, pollMs: 40 };

/** Texts of buttons row drivers never press, beyond the engine's publish/submit pattern. */
export const ROW_FORBIDDEN_TEXT = /(저장|다음|불러오기|폴더\s*추가|결제|구매|전체\s*삭제|초기화|탈퇴|로그아웃|임시\s*저장)/;

export const EXACT_FORBIDDEN_OPEN_TEXT_PATTERN =
	/^\s*(작품\s*게시|게시하기|게시|등록하기|등록|임시\s*저장|저장하기|변경사항\s*저장|발행하기|완료하기|완료|발행|출시|결제하기|결제|구매하기|구매|전체\s*삭제|초기화|회원\s*탈퇴|탈퇴|로그아웃|저장|다음|불러오기|폴더\s*추가|삭제|지우기|제거|publish|submit|save|next|import|delete)\s*$/i;

/** Partial substring check applied even when `checkText` is false (custom row items can still hold plain user words like "저장고"). */
export const DANGEROUS_OPEN_SUBSTRING_PATTERN =
	/(작품\s*게시|게시하기|등록하기|임시\s*저장|저장하기|변경사항\s*저장|발행하기|결제하기|구매하기|전체\s*삭제|초기화|회원\s*탈퇴|로그아웃|publish|submit)/i;

const MAX_REGEX_PATTERN_CHARS = 120;
const MAX_REGEX_TARGET_CHARS = 500;
const BACKREFERENCE_RE = /\\[1-9]/;

export type Scope = ElementLike | DocumentLike;

export interface PressOptions {
	pointerDown?: boolean;
	allowMenuItem?: boolean;
	allowAnchor?: boolean;
}

export function isForbiddenRowText(text: string): boolean {
	return FORBIDDEN_BUTTON_TEXT_PATTERN.test(text) || ROW_FORBIDDEN_TEXT.test(text);
}

/** Rejects nested parenthesized quantifiers (e.g. `((a)+)+$`), quantified alternations, and backreferences to prevent ReDoS. */
export function isSafeRegexPattern(pattern: string): boolean {
	if (!pattern || pattern.length > MAX_REGEX_PATTERN_CHARS) return false;
	if (BACKREFERENCE_RE.test(pattern)) return false;
	const groupStack: Array<{ hasInnerQuantifier: boolean; hasAlternation: boolean; depth: number }> = [];
	let inCharClass = false;
	for (let i = 0; i < pattern.length; i += 1) {
		const ch = pattern[i]!;
		if (ch === '\\') {
			i += 1;
			continue;
		}
		if (inCharClass) {
			if (ch === ']') inCharClass = false;
			continue;
		}
		if (ch === '[') {
			inCharClass = true;
			continue;
		}
		if (ch === '(') {
			groupStack.push({ hasInnerQuantifier: false, hasAlternation: false, depth: groupStack.length + 1 });
			continue;
		}
		if (ch === ')') {
			const group = groupStack.pop();
			if (!group) return false;
			const next = pattern[i + 1];
			const quantified = next === '+' || next === '*' || next === '?' || next === '{';
			if (quantified && (group.hasInnerQuantifier || group.hasAlternation)) return false;
			if (groupStack.length > 0 && (quantified || group.hasInnerQuantifier)) {
				groupStack[groupStack.length - 1]!.hasInnerQuantifier = true;
			}
			continue;
		}
		if (groupStack.length > 0) {
			const top = groupStack[groupStack.length - 1]!;
			if (ch === '|') top.hasAlternation = true;
			else if (ch === '+' || ch === '*' || ch === '?' || ch === '{') top.hasInnerQuantifier = true;
		}
	}
	if (inCharClass || groupStack.length > 0) return false;
	try {
		new RegExp(pattern);
		return true;
	} catch {
		return false;
	}
}

export function matchesSafeRegex(pattern: RegExp | null, text: string): boolean {
	if (!pattern || text.length > MAX_REGEX_TARGET_CHARS) return false;
	return pattern.test(text);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export const isText = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;

export function all(scope: Scope, selector: string): ElementLike[] {
	try {
		return Array.from(scope.querySelectorAll?.(selector) ?? []);
	} catch {
		return [];
	}
}

export function first(scope: Scope, selector: string): ElementLike | null {
	if (typeof scope.querySelector === 'function') {
		try {
			return scope.querySelector(selector);
		} catch {
			return null;
		}
	}
	return all(scope, selector)[0] ?? null;
}

function ancestorDepth(el: ElementLike): number {
	let depth = 0;
	for (let p = el.parentElement; p; p = p.parentElement) depth += 1;
	return depth;
}

function isDocRootElement(el: ElementLike): boolean {
	const tag = el.tagName.toUpperCase();
	return tag === 'BODY' || tag === 'HTML';
}

function isDeeperPreferredRoot(current: ElementLike | null, candidate: ElementLike): boolean {
	if (!current) return true;
	const candIsDoc = isDocRootElement(candidate);
	const curIsDoc = isDocRootElement(current);
	if (candIsDoc !== curIsDoc) return !candIsDoc;
	return ancestorDepth(candidate) > ancestorDepth(current);
}

/**
 * Resolves the innermost root container in O(depth) by walking upward from matched add buttons instead of scanning
 * every matching container across the entire document.
 */
export function findRootFromAddButton(
	doc: DocumentLike,
	rootSelector: string,
	add: LorebookRowsButton,
	hasMarker: (node: ElementLike) => boolean | number,
	tabLandmark?: LorebookRowsButton,
	maxPriority = 1,
): ElementLike | null {
	const addButtons = all(doc, add.selector ?? 'button').filter((el) => matchesButtonDescriptor(el, add));
	if (addButtons.length === 0) return null;
	const landmarks = tabLandmark
		? all(doc, tabLandmark.selector ?? 'button').filter((el) => matchesButtonDescriptor(el, tabLandmark))
		: null;

	let bestPriority = 0;
	let bestWithMarker: ElementLike | null = null;
	let bestFallback: ElementLike | null = null;
	for (const addBtn of addButtons) {
		for (let node: ElementLike | null = addBtn.parentElement; node; node = node.parentElement) {
			if (!matches(node, rootSelector)) continue;
			if (add.nth !== undefined && addButtons.filter((b) => contains(node!, b)).length <= add.nth) continue;
			const raw = hasMarker(node);
			const priority = typeof raw === 'number' ? raw : raw ? 1 : 0;
			const hasRows = priority > 0;
			const landmarkOk = !landmarks || hasRows || landmarks.some((lm) => contains(node!, lm));
			if (!landmarkOk) continue;
			if (priority > 0) {
				if (priority > bestPriority || (priority === bestPriority && isDeeperPreferredRoot(bestWithMarker, node))) {
					bestPriority = priority;
					bestWithMarker = node;
				}
				if (priority >= maxPriority) break;
				continue;
			}
			if (bestPriority === 0 && isDeeperPreferredRoot(bestFallback, node)) bestFallback = node;
		}
	}
	return bestWithMarker ?? bestFallback;
}

/**
 * Resolves the root container for readonly/add-less row drivers by walking upward from the first row marker
 * (or fallback title selector when zero rows are present) instead of scanning all matching containers.
 */
export function findReadonlyRoot(
	doc: DocumentLike,
	rootSelector: string,
	markerSelector: string,
	bookTitleSelector?: string,
): ElementLike | null {
	const firstMarker = first(doc, markerSelector);
	if (firstMarker) {
		let bestFallback: ElementLike | null = null;
		for (let node: ElementLike | null = firstMarker.parentElement; node; node = node.parentElement) {
			if (!matches(node, rootSelector)) continue;
			if (!bookTitleSelector || first(node, bookTitleSelector) !== null) return node;
			if (isDeeperPreferredRoot(bestFallback, node)) bestFallback = node;
		}
		if (bestFallback) return bestFallback;
	}
	if (bookTitleSelector) {
		const titleEl = first(doc, bookTitleSelector);
		if (titleEl) {
			for (let node: ElementLike | null = titleEl.parentElement; node; node = node.parentElement) {
				if (matches(node, rootSelector)) return node;
			}
		}
	}
	return null;
}

export function matches(el: ElementLike, selector: string): boolean {
	try {
		return el.matches?.(selector) ?? false;
	} catch {
		return false;
	}
}

export const textOf = (el: ElementLike): string => (el.textContent ?? '').trim();

export function contains(ancestor: ElementLike, el: ElementLike): boolean {
	for (let node: ElementLike | null = el; node; node = node.parentElement) if (node === ancestor) return true;
	return false;
}

/** O(n * depth) filter keeping only innermost elements when candidates nest inside one another. */
export function innermostElements(root: ElementLike, candidates: readonly ElementLike[]): ElementLike[] {
	if (candidates.length <= 1) return [...candidates];
	const set = new Set(candidates);
	const hasInner = new Set<ElementLike>();
	for (const el of candidates) {
		for (let p = el.parentElement; p; p = p.parentElement) {
			if (set.has(p)) hasInner.add(p);
			if (p === root) break;
		}
	}
	return candidates.filter((el) => !hasInner.has(el));
}

/** O(n * depth) filter keeping only outermost elements when candidates nest inside one another. */
export function outermostElements(root: ElementLike, candidates: readonly ElementLike[]): ElementLike[] {
	if (candidates.length <= 1) return [...candidates];
	const set = new Set(candidates);
	return candidates.filter((el) => {
		for (let p = el.parentElement; p; p = p.parentElement) {
			if (set.has(p)) return false;
			if (p === root) break;
		}
		return true;
	});
}

/** Picks the innermost matched root container, preferring non-BODY/HTML elements when available. */
export function pickInnermostRoot(matched: readonly ElementLike[]): ElementLike | null {
	if (matched.length === 0) return null;
	const set = new Set(matched);
	const hasInner = new Set<ElementLike>();
	for (const el of matched) {
		for (let p = el.parentElement; p; p = p.parentElement) {
			if (set.has(p)) hasInner.add(p);
		}
	}
	const deepest = matched.filter((el) => !hasInner.has(el));
	const nonDocRoot = deepest.find((el) => {
		const tag = el.tagName.toUpperCase();
		return tag !== 'BODY' && tag !== 'HTML';
	});
	return nonDocRoot ?? deepest[0] ?? null;
}

export function insideForm(el: ElementLike): boolean {
	for (let node = el.parentElement; node; node = node.parentElement) if (node.tagName.toUpperCase() === 'FORM') return true;
	return false;
}

export function insideLabel(el: ElementLike): boolean {
	for (let node = el.parentElement; node; node = node.parentElement) if (node.tagName.toUpperCase() === 'LABEL') return true;
	return false;
}

export function hasClass(el: ElementLike, token: string): boolean {
	return (el.getAttribute('class') ?? '').split(/\s+/).includes(token);
}

export function positive(value: number | undefined): number | null {
	return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value < 500_000 ? value : null;
}

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export function dispatchPointerDown(doc: DocumentLike, el: ElementLike): void {
	const view = doc.defaultView;
	const init = { button: 0, buttons: 1, bubbles: true, cancelable: true };
	const event = view?.PointerEvent
		? new view.PointerEvent('pointerdown', init)
		: new (view?.Event ?? Event)('pointerdown', { bubbles: true, cancelable: true });
	el.dispatchEvent(event);
}

export function parseButton(value: unknown): LorebookRowsButton | null {
	if (!isRecord(value)) return null;
	const checkTextField = (raw: unknown): string | null | undefined => {
		if (raw === undefined) return undefined;
		return isText(raw) && !isForbiddenRowText(raw) ? raw : null;
	};
	const text = checkTextField(value.text);
	const textContains = checkTextField(value.textContains);
	const ariaLabel = checkTextField(value.ariaLabel);
	const ariaLabelEndsWith = checkTextField(value.ariaLabelEndsWith);
	if (text === null || textContains === null || ariaLabel === null || ariaLabelEndsWith === null) return null;
	const selector = value.selector !== undefined ? (isText(value.selector) ? value.selector : null) : undefined;
	if (selector === null) return null;
	const nth =
		value.nth !== undefined
			? typeof value.nth === 'number' && Number.isSafeInteger(value.nth) && value.nth >= 0 && value.nth < 20 && selector !== undefined
				? value.nth
				: null
			: undefined;
	if (nth === null) return null;
	if (value.pointerDown !== undefined && typeof value.pointerDown !== 'boolean') return null;
	if (
		text === undefined &&
		textContains === undefined &&
		ariaLabel === undefined &&
		ariaLabelEndsWith === undefined &&
		nth === undefined &&
		selector === undefined
	) {
		return null;
	}
	return {
		...(text !== undefined ? { text } : {}),
		...(textContains !== undefined ? { textContains } : {}),
		...(ariaLabel !== undefined ? { ariaLabel } : {}),
		...(ariaLabelEndsWith !== undefined ? { ariaLabelEndsWith } : {}),
		...(selector !== undefined ? { selector } : {}),
		...(nth !== undefined ? { nth } : {}),
		...(value.pointerDown !== undefined ? { pointerDown: value.pointerDown } : {}),
	};
}

export function matchesButtonDescriptor(el: ElementLike, button: LorebookRowsButton): boolean {
	if (button.text !== undefined && textOf(el) !== button.text) return false;
	if (button.textContains !== undefined && !textOf(el).includes(button.textContains)) return false;
	const aria = el.getAttribute('aria-label') ?? '';
	if (button.ariaLabel !== undefined && aria !== button.ariaLabel) return false;
	if (button.ariaLabelEndsWith !== undefined && !aria.endsWith(button.ariaLabelEndsWith)) return false;
	return true;
}

export function findButton(scope: Scope, button: LorebookRowsButton): ElementLike | null {
	const matched = all(scope, button.selector ?? 'button').filter((el) => matchesButtonDescriptor(el, button));
	return matched[button.nth ?? 0] ?? null;
}

export async function waitFor<T>(timing: RowTiming, probe: () => T | null): Promise<T | null> {
	const tries = Math.max(1, Math.ceil(timing.timeoutMs / timing.pollMs));
	for (let attempt = 0; ; attempt += 1) {
		const value = probe();
		if (value !== null) return value;
		if (attempt >= tries) return null;
		await sleep(timing.pollMs);
	}
}

export function pressRowButton(
	doc: DocumentLike,
	map: PlatformFormMap,
	el: ElementLike | null,
	checkText = true,
	root?: ElementLike | null,
	options?: PressOptions,
): boolean {
	if (!el || typeof el.click !== 'function') return false;
	if (root) {
		const rootTag = root.tagName.toUpperCase();
		if (!checkText && (rootTag === 'BODY' || rootTag === 'HTML')) return false;
		if (!contains(root, el)) return false;
	}
	const tag = el.tagName.toUpperCase();
	if (tag === 'BUTTON') {
		const btnType = (el.getAttribute('type') ?? '').toLowerCase();
		if (btnType !== 'button' && !(btnType === '' && !insideForm(el))) return false;
	} else {
		const role = (el.getAttribute('role') ?? '').toLowerCase();
		if (role !== 'button' && role !== 'switch' && !(options?.allowMenuItem && role === 'menuitem')) return false;
	}
	const never = [...GLOBAL_NEVER_CLICK_SELECTORS, ...map.neverClickSelectors];
	if (never.some((selector) => matches(el, selector))) return false;
	if (isForbiddenRowText(el.getAttribute('aria-label') ?? '')) return false;
	const text = textOf(el);
	if (
		checkText
			? isForbiddenRowText(text)
			: EXACT_FORBIDDEN_OPEN_TEXT_PATTERN.test(text) || DANGEROUS_OPEN_SUBSTRING_PATTERN.test(text)
	) {
		return false;
	}
	if (options?.pointerDown) dispatchPointerDown(doc, el);
	el.click();
	return true;
}

export async function executeRowRemoval(params: {
	doc: DocumentLike;
	map: PlatformFormMap;
	timing: RowTiming;
	beforeCount: number;
	countNow: () => number | null;
	removeBtn: ElementLike | null;
	removeScope?: ElementLike | null;
	removePointerDown?: boolean;
	removeMenu?: LorebookRowsButton;
	dialogSelector?: string;
	dialogConfirm?: LorebookRowsButton;
}): Promise<boolean> {
	const {
		doc,
		map,
		timing,
		beforeCount,
		countNow,
		removeBtn,
		removeScope,
		removePointerDown,
		removeMenu,
		dialogSelector,
		dialogConfirm,
	} = params;
	const existingDialogs = new Set(dialogSelector ? all(doc, dialogSelector) : []);
	const existingMenuItems = new Set(removeMenu?.selector ? all(doc, removeMenu.selector) : []);
	if (!pressRowButton(doc, map, removeBtn, true, removeScope, { pointerDown: removePointerDown })) return false;
	if (removeMenu) {
		const menuBtn = await waitFor(
			timing,
			() =>
				all(doc, removeMenu.selector ?? 'button').find(
					(el) => !existingMenuItems.has(el) && matchesButtonDescriptor(el, removeMenu),
				) ?? null,
		);
		if (!pressRowButton(doc, map, menuBtn, true, undefined, { allowMenuItem: true, pointerDown: removeMenu.pointerDown })) {
			return false;
		}
	}
	if (dialogSelector && dialogConfirm) {
		const confirmOrDeleted = await waitFor<ElementLike | 'deleted'>(timing, () => {
			if (countNow() === beforeCount - 1) return 'deleted';
			for (const dialog of all(doc, dialogSelector)) {
				if (existingDialogs.has(dialog)) continue;
				const button = findButton(dialog, dialogConfirm);
				if (button) return button;
			}
			return null;
		});
		if (confirmOrDeleted === 'deleted') return true;
		if (!pressRowButton(doc, map, confirmOrDeleted)) return false;
	}
	return (await waitFor(timing, () => (countNow() === beforeCount - 1 ? true : null))) !== null;
}
