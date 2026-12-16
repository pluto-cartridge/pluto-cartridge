/**
 * DOM inspection, lossless Save extraction, and safe React/Vue-compatible Autofill engine.
 *
 * Safety invariants:
 * - Never clicks submit / publish / complete / register buttons (or any button at all).
 * - Never truncates text during Save extraction.
 * - Never reads or sends page content unless explicitly invoked by user action.
 */

import { exampleChatsText } from './specFields';
import { normalizeCharacterUserMacrosToPluto, normalizeImageCallTokensToPluto } from './tokenNormalize';
import { globMatches } from '../shared/extension/platformMaps';
import { isExtensionCanonicalFieldKey, type ExtensionCanonicalFieldKey } from '../shared/extension/types';
import {
	BUILTIN_PLATFORM_MAPS,
	findPlatformMapByUrl,
	getBuiltinPlatformMap,
	GLOBAL_NEVER_CLICK_SELECTORS,
} from './platformMaps';
import {
	AUTO_DETECT_SLOT_LABELS,
	detectKoreanAuthoringForm,
	type AutoDetectSlotChoice,
	type DetectedSlotMatch,
} from './koreanAutoDetect';
import { parseCounterText, type CounterReading } from './fieldCounter';
import { autoDetectDisplayName, autoDetectScopeKey } from './koreanAutoDetectStore';
import type {
	AutoDetectCandidateSummary,
	ChipFieldMap,
	ExtensionCartridgeImportFields,
	ExtensionCartridgeImportPayload,
	ExtensionCharacterSpec,
	ExtensionCollectionItem,
	ExtensionCollections,
	ExtensionPlatformId,
	ExtractedFieldPreview,
	FieldSelectorRule,
	FillFieldResult,
	FillPageResult,
	InspectedField,
	LimitSource,
	LorebookRowsButton,
	PageExtractionResult,
	PageFormInspection,
	PlatformFormMap,
	PlatformTabMap,
} from './types';

/**
 * Minimal structural DOM interfaces compatible with both browser Document/Element
 * and lightweight test DOM implementations (e.g. inside workerd Vitest).
 */
export interface ElementLike {
	tagName: string;
	value?: string;
	checked?: boolean;
	type?: string;
	maxLength?: number;
	textContent: string | null;
	innerText?: string;
	parentElement: ElementLike | null;
	children?: ArrayLike<ElementLike>;
	getAttribute(name: string): string | null;
	matches?(selector: string): boolean;
	querySelector?(selector: string): ElementLike | null;
	querySelectorAll?(selector: string): ArrayLike<ElementLike>;
	dispatchEvent(event: Event): boolean;
	focus?(): void;
	blur?(): void;
	/** Only the lorebook row driver clicks, and only the buttons its map names. */
	click?(): void;
}

export interface WindowLike {
	HTMLInputElement?: { prototype: object };
	HTMLTextAreaElement?: { prototype: object };
	Event?: typeof Event;
	KeyboardEvent?: new (type: string, init?: KeyboardEventInit) => Event;
	PointerEvent?: new (type: string, init?: PointerEventInit) => Event;
	getSelection?(): { removeAllRanges(): void; addRange(range: unknown): void } | null;
	getComputedStyle?(el: ElementLike): { display?: string; visibility?: string };
}

export interface DocumentLike {
	defaultView?: WindowLike | null;
	querySelector(selector: string): ElementLike | null;
	querySelectorAll(selector: string): ArrayLike<ElementLike>;
	createRange?(): { selectNodeContents(node: unknown): void };
	execCommand?(commandId: string, showUI?: boolean, value?: string): boolean;
}

const MAX_REASONABLE_MAXLENGTH = 500_000;

export const FORBIDDEN_BUTTON_TEXT_PATTERN =
	/(작품\s*게시|게시하기|게시|등록하기|등록|임시\s*저장|완료하기|완료|발행|출시|결제|구매|전체\s*삭제|초기화|탈퇴|로그아웃|publish|submit)/i;

function parsePositiveInt(raw: string | null | undefined): number | null {
	if (!raw) return null;
	const cleaned = raw.replace(/,/g, '').trim();
	if (!/^\d+$/.test(cleaned)) return null;
	const parsed = Number(cleaned);
	if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed >= MAX_REASONABLE_MAXLENGTH) return null;
	return parsed;
}


const INLINE_DISPLAY_NONE = /(?:^|;)\s*display\s*:\s*none\s*(?:!important)?\s*(?:;|$)/i;

/**
 * Checks whether an element or any ancestor is hidden via an inline `display: none` style
 * (used by dynamic prompt-type switches), without excluding HTML `hidden` attributes
 * used on inactive workspace panels.
 */
function hasInlineDisplayNone(el: ElementLike): boolean {
	let cur: ElementLike | null = el;
	while (cur) {
		const style = cur.getAttribute('style');
		if (style && INLINE_DISPLAY_NONE.test(style)) return true;
		cur = cur.parentElement;
	}
	return false;
}

/**
 * The first element any selector matches, in selector order. An element already bound to another field is skipped, so
 * a loose fallback selector can never point two fields at the same input.
 */
function queryFirstElement(
	doc: DocumentLike,
	selectors: readonly string[],
	claimed?: ReadonlySet<ElementLike>,
	accept?: (el: ElementLike) => boolean,
): { el: ElementLike; selector: string; index: number } | null {
	for (const [index, selector] of selectors.entries()) {
		try {
			if (!claimed) {
				const found = doc.querySelector(selector);
				if (found && (!accept || accept(found))) return { el: found, selector, index };
				continue;
			}
			for (const candidate of Array.from(doc.querySelectorAll(selector))) {
				if (!claimed.has(candidate) && (!accept || accept(candidate))) return { el: candidate, selector, index };
			}
		} catch {
			// Skip unsupported CSS selector syntax gracefully.
		}
	}
	return null;
}

function isFormControlElement(el: ElementLike): boolean {
	const tag = el.tagName.toUpperCase();
	if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
	const editable = el.getAttribute('contenteditable');
	return editable !== null && editable.toLowerCase() !== 'false';
}

function hasCssClass(el: ElementLike, className: string): boolean {
	const cls = el.getAttribute('class');
	return Boolean(cls && cls.split(/\s+/).includes(className));
}

export function readContentEditableText(el: ElementLike): string {
	const lines = Array.from(el.children ?? []).filter((child) => hasCssClass(child, 'cm-line'));
	if (lines.length > 0) {
		return lines.map((line) => line.textContent ?? '').join('\n');
	}
	return el.innerText ?? el.textContent ?? '';
}

function containsEl(ancestor: ElementLike, el: ElementLike): boolean {
	for (let node: ElementLike | null = el; node; node = node.parentElement) if (node === ancestor) return true;
	return false;
}

function insideForm(el: ElementLike): boolean {
	for (let node = el.parentElement; node; node = node.parentElement) {
		if (node.tagName.toUpperCase() === 'FORM') return true;
	}
	return false;
}

function resolveChipContainer(inputEl: ElementLike, chips: ChipFieldMap): ElementLike | null {
	let section: ElementLike | null = inputEl;
	const depth = Math.max(1, Math.min(8, chips.containerDepth));
	for (let i = 0; i < depth && section; i += 1) {
		section = section.parentElement;
	}
	if (!section) return null;
	if (!chips.containerSelector) return section;
	try {
		return section.querySelector?.(chips.containerSelector) ?? null;
	} catch {
		return null;
	}
}

function readChipEntryText(chip: ElementLike, chips: ChipFieldMap): string {
	let raw = '';
	if (chips.chipTextSelector) {
		try {
			raw = chip.querySelector?.(chips.chipTextSelector)?.textContent ?? '';
		} catch {
			raw = '';
		}
	} else {
		raw = chip.textContent ?? '';
	}
	const trimmed = raw.trim();
	if (!trimmed) return '';
	return chips.chipPrefix && trimmed.startsWith(chips.chipPrefix) ? trimmed.slice(chips.chipPrefix.length).trim() : trimmed;
}

function readChipElements(inputEl: ElementLike, chips: ChipFieldMap): Array<{ el: ElementLike; text: string }> {
	const container = resolveChipContainer(inputEl, chips);
	if (!container || typeof container.querySelectorAll !== 'function') return [];
	let rawEls: ElementLike[] = [];
	try {
		rawEls = Array.from(container.querySelectorAll(chips.chipSelector));
	} catch {
		return [];
	}
	const out: Array<{ el: ElementLike; text: string }> = [];
	for (const el of rawEls) {
		if (containsEl(el, inputEl)) continue;
		const text = readChipEntryText(el, chips);
		if (text) out.push({ el, text });
	}
	return out;
}

function readChipValues(inputEl: ElementLike, chips: ChipFieldMap): string[] {
	return readChipElements(inputEl, chips).map((item) => item.text);
}

export function dispatchEnterKey(doc: DocumentLike, el: ElementLike): void {
	const view = doc.defaultView;
	const init: KeyboardEventInit = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true };
	for (const type of ['keydown', 'keypress', 'keyup']) {
		const event = view?.KeyboardEvent
			? new view.KeyboardEvent(type, init)
			: (() => {
					const EventCtor = view?.Event ?? Event;
					const fallback = new EventCtor(type, { bubbles: true, cancelable: true });
					for (const [key, value] of Object.entries({ key: 'Enter', code: 'Enter', keyCode: 13, which: 13 })) {
						Object.defineProperty(fallback, key, { value });
					}
					return fallback;
				})();
		el.dispatchEvent(event);
	}
}

/** A subtree that holds another control belongs to a different field; its counter must not be read for this one. */
function containsFormControl(el: ElementLike): boolean {
	if (isFormControlElement(el)) return true;
	for (const child of Array.from(el.children ?? [])) {
		if (containsFormControl(child)) return true;
	}
	return false;
}

function isIgnoredCounterElement(el: ElementLike): boolean {
	const tag = el.tagName.toUpperCase();
	return isFormControlElement(el) || tag === 'BUTTON' || tag === 'SCRIPT' || tag === 'STYLE';
}

function containsIgnoredCounterNode(el: ElementLike, skip?: ElementLike): boolean {
	if (el === skip || isIgnoredCounterElement(el)) return true;
	for (const child of Array.from(el.children ?? [])) {
		if (containsIgnoredCounterNode(child, skip)) return true;
	}
	return false;
}

function readCounterText(el: ElementLike, skip?: ElementLike): string {
	if (el === skip || isIgnoredCounterElement(el)) return '';
	const children = Array.from(el.children ?? []);
	if (!children.some((child) => containsIgnoredCounterNode(child, skip))) {
		return el.textContent ?? '';
	}
	let remaining = el.textContent ?? '';
	for (const child of children) {
		const cText = child.textContent ?? '';
		if (!cText) continue;
		if (child === skip || isIgnoredCounterElement(child)) {
			remaining = remaining.replace(cText, ' ');
		} else if (containsIgnoredCounterNode(child, skip)) {
			remaining = remaining.replace(cText, readCounterText(child, skip));
		}
	}
	return remaining;
}

/**
 * The counter inside one element: its own short text first ("0 / 200,000자"), then each leaf below it. Leaves are read
 * one by one because a header's combined text can glue icon ligature text to the number ("open_in_full0 / 10,000"),
 * which hides the counter from the pattern and lets the scan wander up to a sibling field's limit.
 */
function counterInElement(el: ElementLike): CounterReading | null {
	if (isIgnoredCounterElement(el)) return null;
	const text = readCounterText(el).trim();
	if (text.length > 0 && text.length <= 64) {
		const reading = parseCounterText(text);
		if (reading) return reading;
	}
	for (const child of Array.from(el.children ?? [])) {
		const found = counterInElement(child);
		if (found !== null) return found;
	}
	return null;
}

function scanCounterInSubtree(container: ElementLike, targetEl: ElementLike): CounterReading | null {
	for (const child of Array.from(container.children ?? [])) {
		if (child === targetEl) continue;
		if (containsFormControl(child)) continue;
		const found = counterInElement(child);
		if (found !== null) return found;
	}
	// Fallback: inspect allowed text on the container if short and contains a counter pattern.
	const fullText = readCounterText(container, targetEl).trim();
	if (fullText.length > 0 && fullText.length <= 160) return parseCounterText(fullText);
	return null;
}

/**
 * Reads the live max character limit for a form element:
 * 1. Explicit HTML maxlength attribute / element.maxLength
 * 2. Nearby counter text such as "0/5,000" or "120 / 6,000자"
 * 3. Rule's fallbackMaxLength
 */
export function readLiveMaxLength(
	el: ElementLike | null,
	rule: FieldSelectorRule,
): { liveLimit: number | null; limitSource: LimitSource } {
	if (el && !(rule.kind === 'tags' && rule.chips)) {
		const attrMax = parsePositiveInt(el.getAttribute('maxlength'));
		if (attrMax !== null) {
			return { liveLimit: attrMax, limitSource: 'dom_maxlength' };
		}
		if (
			typeof el.maxLength === 'number' &&
			Number.isSafeInteger(el.maxLength) &&
			el.maxLength > 0 &&
			el.maxLength < MAX_REASONABLE_MAXLENGTH
		) {
			return { liveLimit: el.maxLength, limitSource: 'dom_maxlength' };
		}

		let parent = el.parentElement;
		for (let depth = 0; depth < 4 && parent; depth += 1) {
			const counter = scanCounterInSubtree(parent, el);
			if (counter !== null) {
				// A tag box's "0/5" counts tags, not characters: it is no limit on what one Fill may write.
				if (counter.unit === 'items' || (rule.kind === 'tags' && counter.unit === null)) break;
				return { liveLimit: counter.limit, limitSource: 'dom_counter' };
			}
			parent = parent.parentElement;
		}
	}

	if (typeof rule.fallbackMaxLength === 'number' && rule.fallbackMaxLength > 0) {
		return { liveLimit: rule.fallbackMaxLength, limitSource: 'fallback' };
	}

	return { liveLimit: null, limitSource: 'none' };
}

function readElementRawValue(
	el: ElementLike,
	kind: FieldSelectorRule['kind'],
	rule?: FieldSelectorRule,
): string | boolean | string[] {
	const tag = el.tagName.toUpperCase();
	if (kind === 'checkbox') {
		return Boolean(el.checked);
	}
	if (kind === 'tags' && rule?.chips) {
		return readChipValues(el, rule.chips);
	}
	if (tag === 'INPUT' || tag === 'TEXTAREA') {
		const raw = typeof el.value === 'string' ? el.value : '';
		if (kind === 'tags') {
			return raw
				.split(/[,#\n]/)
				.map((item) => item.trim())
				.filter(Boolean);
		}
		return raw;
	}
	const text = readContentEditableText(el);
	if (kind === 'tags') {
		return text
			.split(/[,#\n]/)
			.map((item) => item.trim())
			.filter(Boolean);
	}
	return text;
}

function valueCharLength(value: string | boolean | string[]): number {
	if (typeof value === 'string') return value.length;
	if (Array.isArray(value)) return value.join(', ').length;
	return 0;
}

/** Kinds the engine never reads or writes as a single value (lorebooks are lists of entries). */
function isValueKind(kind: FieldSelectorRule['kind']): boolean {
	return kind !== 'lorebook' && kind !== 'collection';
}

function matchesCollectionButton(doc: DocumentLike, button: LorebookRowsButton): boolean {
	try {
		const nodes = Array.from(doc.querySelectorAll(button.selector ?? 'button'));
		return nodes.some((el) => {
			if (hasInlineDisplayNone(el)) return false;
			const txt = (el.textContent ?? '').trim();
			if (button.text !== undefined && txt !== button.text) return false;
			if (button.textContains !== undefined && !txt.includes(button.textContains)) return false;
			const aria = el.getAttribute('aria-label') ?? '';
			if (button.ariaLabel !== undefined && aria !== button.ariaLabel) return false;
			if (button.ariaLabelEndsWith !== undefined && !aria.endsWith(button.ariaLabelEndsWith)) return false;
			return true;
		});
	} catch {
		return false;
	}
}

function hasAnyVisibleMatch(doc: DocumentLike, selector: string): boolean {
	try {
		return Array.from(doc.querySelectorAll(selector)).some((el) => !hasInlineDisplayNone(el));
	} catch {
		return false;
	}
}

/**
 * How strongly the mounted DOM says this tab is open: a match on a field's first (most specific) selector counts
 * double, so a tab found by name attributes beats one found only through a loose placeholder fallback.
 */
function tabMatchScore(doc: DocumentLike, tab: PlatformTabMap): number {
	let score = 0;
	const claimed = new Set<ElementLike>();
	for (const field of tab.fields) {
		if (field.kind === 'collection') {
			const col = field.collection;
			if (!col) continue;
			if (col.tabLandmark && matchesCollectionButton(doc, col.tabLandmark)) {
				score += 3;
			} else if (matchesCollectionButton(doc, col.add)) {
				const isGenericAdd = (col.add.text === '추가' || col.add.text === '신규 추가') && !col.add.ariaLabel;
				const primaryField = col.fields[0]?.selector;
				const hasPrimaryMarker =
					(col.rowMarkerSelector ? hasAnyVisibleMatch(doc, col.rowMarkerSelector) : false) ||
					(primaryField ? hasAnyVisibleMatch(doc, primaryField) : false);
				if (hasPrimaryMarker || (!col.tabLandmark && !isGenericAdd)) {
					score += 3;
				}
			}
			continue;
		}
		const matched = queryFirstElement(doc, field.selectors, claimed, (el) => isReadableFor(el, field.kind) && !hasInlineDisplayNone(el));
		if (!matched) continue;
		claimed.add(matched.el);
		score += matched.index === 0 ? (field.kind === 'lorebook' ? 3 : 2) : 1;
	}
	return score;
}

export function tabsForUrl(url: string | undefined, map: PlatformFormMap): readonly PlatformTabMap[] {
	if (!url) return map.tabs;
	try {
		const pathname = new URL(url).pathname;
		const matching = map.tabs.filter((tab) => !tab.urlPattern || globMatches(tab.urlPattern, pathname));
		return matching.length > 0 ? matching : map.tabs;
	} catch {
		return map.tabs;
	}
}

export function detectActiveTab(doc: DocumentLike, url: string, map: PlatformFormMap): PlatformTabMap | null {
	const candidates = tabsForUrl(url, map);
	if (map.tabParam) {
		try {
			const paramValue = new URL(url).searchParams.get(map.tabParam);
			if (paramValue) {
				const byParam = candidates.find((tab) => (tab.tabParamValue ?? tab.id) === paramValue);
				if (byParam) return byParam;
			}
		} catch {
			// Ignore malformed URL and fall back to DOM detection.
		}
	}
	if (candidates.length === 1) return candidates[0] ?? null;

	// Single-page forms mounting only the open tab without ?tab=: pick the tab whose fields match the DOM best.
	let bestTab: PlatformTabMap | null = null;
	let bestScore = 0;
	let tied = false;
	for (const tab of candidates) {
		const score = tabMatchScore(doc, tab);
		if (score > bestScore) {
			bestScore = score;
			bestTab = tab;
			tied = false;
		} else if (score > 0 && score === bestScore) {
			tied = true;
		}
	}
	return tied ? null : bestTab;
}

/**
 * The tabs whose fields Save, Fill and Inspect touch: the open tab when one is known (a closed tab's fields are not in
 * the DOM, and its loose fallback selectors would otherwise land on the open tab's inputs), else every tab scoped to
 * the current URL path.
 */
function tabsInScope(doc: DocumentLike, url: string | undefined, map: PlatformFormMap): {
	activeTab: PlatformTabMap | null;
	tabs: readonly PlatformTabMap[];
} {
	const scopedTabs = tabsForUrl(url, map);
	const activeTab = url ? detectActiveTab(doc, url, map) : scopedTabs.length === 1 ? (scopedTabs[0] ?? null) : null;
	return { activeTab, tabs: activeTab ? [activeTab] : scopedTabs };
}

/**
 * Inspects the currently open authoring page: detects platform, active tab,
 * mounted inputs, and live DOM maxLength / counter limits.
 */
export function inspectPageForm(
	doc: DocumentLike,
	url: string,
	maps: readonly PlatformFormMap[] = BUILTIN_PLATFORM_MAPS,
	savedAutoSlots?: Readonly<Record<string, AutoDetectSlotChoice>>,
	allowAutoFallback: boolean = true,
): PageFormInspection {
	const map = findPlatformMapByUrl(url, maps);
	if (!map) {
		return inspectAutoDetectedForm(doc, url, savedAutoSlots);
	}
	if (allowAutoFallback && map.id !== 'split' && savedAutoSlots && Object.keys(savedAutoSlots).length > 0) {
		const userAuto = inspectAutoDetectedForm(doc, url, savedAutoSlots, map.displayName);
		if (userAuto.supported) return userAuto;
	}

	const { activeTab, tabs } = tabsInScope(doc, url, map);
	const fields: InspectedField[] = [];
	const seenKeys = new Set<string>();
	const claimed = new Set<ElementLike>();

	for (const tab of tabs) {
		for (const rule of tab.fields) {
			if (rule.kind === 'collection' || seenKeys.has(rule.key)) continue;
			seenKeys.add(rule.key);
			const matched = queryFirstElement(doc, rule.selectors, claimed, (el) => isReadableFor(el, rule.kind) && !hasInlineDisplayNone(el));
			if (matched) claimed.add(matched.el);
			const { liveLimit, limitSource } = readLiveMaxLength(matched?.el ?? null, rule);
			const currentLength =
				matched && isValueKind(rule.kind) ? valueCharLength(readElementRawValue(matched.el, rule.kind, rule)) : 0;

			fields.push({
				key: rule.key,
				...(rule.specKey ? { specKey: rule.specKey } : {}),
				label: rule.label,
				tabId: tab.id,
				tabLabel: tab.label,
				kind: rule.kind,
				matchedSelector: matched?.selector ?? null,
				presentInDom: Boolean(matched),
				currentLength,
				liveLimit,
				limitSource,
				fallbackMaxLength: rule.fallbackMaxLength ?? null,
				...(rule.dynamicHint ? { dynamicHint: rule.dynamicHint } : {}),
			});
		}
	}

	if (map.id === 'split') {
		try {
			const parsed = new URL(url);
			if (
				parsed.pathname === '/studio' &&
				(parsed.searchParams.has('view') ||
					(!parsed.searchParams.has('new') && !parsed.searchParams.has('edit') && fields.every((f) => !f.presentInDom)))
			) {
				return {
					supported: false,
					url,
					platformId: null,
					platformDisplayName: null,
					activeTabId: null,
					activeTabLabel: null,
					fields: [],
				};
			}
		} catch {
			// Keep map inspection if URL parsing fails.
		}
	}

	// Safety net: if all preset selectors broke on an official platform, fall back cleanly to Korean auto-detect.
	if (allowAutoFallback && fields.every((f) => !f.presentInDom)) {
		const fallback = inspectAutoDetectedForm(doc, url, savedAutoSlots, map.displayName);
		if (fallback.supported) return fallback;
	}

	return {
		supported: true,
		url,
		platformId: map.id,
		platformDisplayName: map.displayName,
		activeTabId: activeTab?.id ?? null,
		activeTabLabel: activeTab?.label ?? null,
		fields,
	};
}

function makePreviewSnippet(value: string | boolean | string[]): string {
	if (typeof value === 'boolean') return value ? '켜짐' : '꺼짐';
	const text = Array.isArray(value) ? value.join(', ') : value;
	const singleLine = text.replace(/\s+/g, ' ').trim();
	if (singleLine.length <= 72) return singleLine;
	return `${singleLine.slice(0, 72)}…`;
}

/** The spec field a rule's value belongs to, or null for a platform-only key kept in extraFields. */
/** One value field of the open form with the element a Fill writes to (the in-page icon sits on it). */
export interface LocatedFillField {
	key: string;
	label: string;
	kind: FieldSelectorRule['kind'];
	el: ElementLike;
	liveLimit: number | null;
}

export type PageFillPath =
	| { auto: true; matches: DetectedSlotMatch[] }
	| { auto: false; map: PlatformFormMap };

/** How a Fill on this page writes: through the matched map, or through the auto-detector's confirmed slots. */
export function pageFillPath(
	doc: DocumentLike,
	url: string,
	maps: readonly PlatformFormMap[],
	savedAutoSlots?: Readonly<Record<string, AutoDetectSlotChoice>>,
): PageFillPath | null {
	const inspection = inspectPageForm(doc, url, maps, savedAutoSlots);
	if (!inspection.supported) return null;
	if (inspection.autoDetected) {
		return { auto: true, matches: detectKoreanAuthoringForm(doc, savedAutoSlots).matches.filter((match) => match.defaultChecked) };
	}
	const map = findPlatformMapByUrl(url, maps);
	return map ? { auto: false, map } : null;
}

/**
 * The value fields of the open form and their elements, resolved as inspectPageForm and the Fill resolve them: the
 * matched map's fields in scope (each element claimed once), or the Korean auto-detector's confirmed slots.
 */
export function locateFillFields(
	doc: DocumentLike,
	url: string,
	maps: readonly PlatformFormMap[] = BUILTIN_PLATFORM_MAPS,
	savedAutoSlots?: Readonly<Record<string, AutoDetectSlotChoice>>,
): LocatedFillField[] {
	const path = pageFillPath(doc, url, maps, savedAutoSlots);
	if (!path) return [];
	if (path.auto) {
		return path.matches.map((match) => ({
			key: match.slot,
			label: AUTO_DETECT_SLOT_LABELS[match.slot],
			kind: autoDetectFieldKind(match),
			el: match.element,
			liveLimit: match.liveLimit,
		}));
	}
	const fields: LocatedFillField[] = [];
	const seenKeys = new Set<string>();
	const claimed = new Set<ElementLike>();
	for (const tab of tabsInScope(doc, url, path.map).tabs) {
		for (const rule of tab.fields) {
			if (rule.kind === 'collection' || seenKeys.has(rule.key)) continue;
			seenKeys.add(rule.key);
			const matched = queryFirstElement(doc, rule.selectors, claimed, (el) => isReadableFor(el, rule.kind) && !hasInlineDisplayNone(el));
			if (!matched) continue;
			claimed.add(matched.el);
			if (!isValueKind(rule.kind)) continue;
			fields.push({ key: rule.key, label: rule.label, kind: rule.kind, el: matched.el, liveLimit: readLiveMaxLength(matched.el, rule).liveLimit });
		}
	}
	return fields;
}

/** The values a Fill of `spec` would write on this page, per field key, before any override. */
export function fillValuesForPage(
	doc: DocumentLike,
	url: string,
	spec: ExtensionCharacterSpec,
	maps: readonly PlatformFormMap[] = BUILTIN_PLATFORM_MAPS,
	savedAutoSlots?: Readonly<Record<string, AutoDetectSlotChoice>>,
): FillValuesMap {
	const path = pageFillPath(doc, url, maps, savedAutoSlots);
	if (!path) return {};
	if (!path.auto) return mapCartridgeToFillValues(spec, path.map.id, path.map);
	return resolveAutoDetectedFillValues(
		spec,
		new Set(path.matches.map((match) => match.slot)),
		new Map(path.matches.map((match) => [match.slot, match.liveLimit])),
	);
}

export function specKeyForRule(rule: FieldSelectorRule): ExtensionCanonicalFieldKey | null {
	if (isExtensionCanonicalFieldKey(rule.key)) return rule.key;
	return rule.specKey ?? null;
}

type CanonicalTextKey = 'name' | 'shortDescription' | 'description' | 'characterPrompt' | 'firstMessage' | 'userAlias' | 'exampleChats';

const CANONICAL_TEXT_KEYS: ReadonlySet<ExtensionCanonicalFieldKey> = new Set<CanonicalTextKey>([
	'name',
	'shortDescription',
	'description',
	'characterPrompt',
	'firstMessage',
	'userAlias',
	'exampleChats',
]);

function isCanonicalTextKey(key: ExtensionCanonicalFieldKey): key is CanonicalTextKey {
	return CANONICAL_TEXT_KEYS.has(key);
}

/**
 * The greeting a form keeps outside a dedicated first-message box (`start_detail`). Kept in extraFields, and reported
 * as the cartridge's first message when the form has no dedicated greeting field.
 */
function composedFirstMessage(extraFields: Record<string, string | string[]>): string {
	const startDetail = extraFields.start_detail;
	return typeof startDetail === 'string' ? startDetail : '';
}

/**
 * Builds the import payload fields from what Save read. Canonical keys (and rules with a `specKey`) fill spec fields;
 * every other key is kept verbatim in extraFields. A fallback `start_detail` becomes `firstMessage` when no dedicated
 * greeting field is present.
 */
const FORBIDDEN_RULE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function buildImportFields(
	rules: ReadonlyArray<{ rule: FieldSelectorRule; value: string | boolean | string[] }>,
): ExtensionCartridgeImportFields {
	const fields: ExtensionCartridgeImportFields = {};
	const extraFields: Record<string, string | string[]> = {};

	for (const { rule, value } of rules) {
		if (FORBIDDEN_RULE_KEYS.has(rule.key)) continue;
		const specKey = specKeyForRule(rule);
		if (specKey === null) {
			if (typeof value === 'string' && value.length > 0) extraFields[rule.key] = value;
			else if (Array.isArray(value) && value.length > 0) extraFields[rule.key] = value;
			continue;
		}
		if (isCanonicalTextKey(specKey)) {
			if (typeof value === 'string' && value.length > 0) fields[specKey] = value;
		} else if (specKey === 'tags' || specKey === 'alternativeGreetings') {
			if (Array.isArray(value) && value.length > 0) fields[specKey] = value;
		} else if (specKey === 'isNsfw') {
			if (typeof value === 'boolean') fields.isNsfw = value;
		}
	}

	if (fields.firstMessage === undefined) {
		const greeting = composedFirstMessage(extraFields);
		if (greeting) fields.firstMessage = greeting;
	}
	if (Object.keys(extraFields).length > 0) fields.extraFields = extraFields;
	return fields;
}

/** A user line and a character line read from an example-chat pair also become the cartridge's example chats. */
function withMergedExamplePair(fields: ExtensionCartridgeImportFields): ExtensionCartridgeImportFields {
	const extra = fields.extraFields;
	if (fields.exampleChats || !extra) return fields;
	const user = typeof extra.example_input === 'string' ? extra.example_input : '';
	const char = typeof extra.example_output === 'string' ? extra.example_output : '';
	if (!user && !char) return fields;
	return { ...fields, exampleChats: exampleChatsText([{ user, char }]) };
}

const strField = (item: ExtensionCollectionItem, key: string): string => {
	const val = item[key];
	return typeof val === 'string' ? val.trim() : '';
};

const collectionText = (item: ExtensionCollectionItem, key: string): string => {
	const val = item[key];
	return typeof val === 'string' ? val : '';
};

/**
 * Attaches structured collections read asynchronously from page controls into an extracted import payload and maps
 * cross-platform canonical fields (`situations` -> `alternativeGreetings`, `example_pairs` -> `exampleChats`,
 * `suggested_replies` -> reply suggestions) without overwriting directly extracted scalar fields.
 */
export function applyCollectionsToImportPayload(
	payload: ExtensionCartridgeImportPayload,
	collections: ExtensionCollections,
): ExtensionCartridgeImportPayload {
	const clean: ExtensionCollections = {};
	for (const [key, list] of Object.entries(collections)) {
		if (Array.isArray(list)) clean[key] = list;
	}
	if (Object.keys(clean).length === 0) return payload;

	const nextFields: ExtensionCartridgeImportFields = {
		...payload.fields,
		collections: { ...(payload.fields.collections ?? {}), ...clean },
	};
	const extraFields: Record<string, string | string[]> = { ...(nextFields.extraFields ?? {}) };

	if (clean.situations?.length && !nextFields.alternativeGreetings?.length) {
		const mapped = clean.situations
			.map((item) => [strField(item, 'description'), strField(item, 'first_message')].filter(Boolean).join('\n\n') || strField(item, 'title'))
			.filter(Boolean);
		if (mapped.length > 0) nextFields.alternativeGreetings = mapped;
	}

	if (clean.example_pairs?.length) {
		const pairs = clean.example_pairs
			.map((item) => ({ user: strField(item, 'user'), char: strField(item, 'char') }))
			.filter((pair) => pair.user.length > 0 || pair.char.length > 0);
		if (pairs.length > 0) {
			if (!nextFields.exampleChats) nextFields.exampleChats = exampleChatsText(pairs);
			if (!extraFields.example_input && pairs[0].user) extraFields.example_input = pairs[0].user;
			if (!extraFields.example_output && pairs[0].char) extraFields.example_output = pairs[0].char;
		}
	}

	if (clean.suggested_replies?.length) {
		const replies = clean.suggested_replies.map((item) => strField(item, 'text')).filter(Boolean);
		replies.slice(0, 3).forEach((reply, idx) => {
			const extraKey = `replySuggestions.${idx}`;
			if (!extraFields[extraKey]) extraFields[extraKey] = reply;
		});
	}

	if (Object.keys(extraFields).length > 0) nextFields.extraFields = extraFields;
	return { ...payload, fields: nextFields };
}

/**
 * Extracts raw field values from the current page WITHOUT any character truncation.
 * Must only be called after explicit user Save action.
 */
export function extractFields(doc: DocumentLike, map: PlatformFormMap, url?: string): PageExtractionResult {
	const { activeTab, tabs } = tabsInScope(doc, url, map);
	const extractedFields: ExtractedFieldPreview[] = [];
	const read: Array<{ rule: FieldSelectorRule; value: string | boolean | string[] }> = [];
	const seen = new Set<string>();
	const claimed = new Set<ElementLike>();

	for (const tab of tabs) {
		for (const rule of tab.fields) {
			if (seen.has(rule.key) || !isValueKind(rule.kind)) continue;
			const matched = queryFirstElement(doc, rule.selectors, claimed, (el) => isReadableFor(el, rule.kind) && !hasInlineDisplayNone(el));
			if (!matched) continue;

			seen.add(rule.key);
			claimed.add(matched.el);
			const rawValue = readElementRawValue(matched.el, rule.kind, rule);
			read.push({ rule, value: rawValue });

			const isNonEmpty =
				typeof rawValue === 'string'
					? rawValue.length > 0
					: Array.isArray(rawValue)
						? rawValue.length > 0
						: rawValue === true;

			if (!isNonEmpty) continue;

			extractedFields.push({
				key: rule.key,
				label: rule.label,
				tabId: tab.id,
				kind: rule.kind,
				value: rawValue,
				length: valueCharLength(rawValue),
				preview: makePreviewSnippet(rawValue),
			});
		}
	}

	const importPayload: ExtensionCartridgeImportPayload = {
		sourcePlatform: map.id,
		...(url ? { sourceUrl: url } : {}),
		fields: buildImportFields(read),
	};

	return {
		platformId: map.id,
		platformDisplayName: map.displayName,
		activeTabId: activeTab?.id ?? null,
		activeTabLabel: activeTab?.label ?? null,
		extractedFields,
		importPayload,
	};
}

/**
 * Checks whether a DOM element is a forbidden submit/publish/button control
 * that the extension must never click or trigger.
 */
export function isForbiddenSubmitElement(el: ElementLike, map: PlatformFormMap): boolean {
	const tag = el.tagName.toUpperCase();
	const typeAttr = (el.getAttribute('type') ?? el.type ?? '').toLowerCase();
	if (tag === 'BUTTON' || (tag === 'INPUT' && (typeAttr === 'submit' || typeAttr === 'button'))) {
		return true;
	}
	if ((el.getAttribute('role') ?? '').toLowerCase() === 'button') {
		return true;
	}

	const neverSelectors = [...GLOBAL_NEVER_CLICK_SELECTORS, ...map.neverClickSelectors];
	if (typeof el.matches === 'function') {
		for (const selector of neverSelectors) {
			try {
				if (el.matches(selector)) return true;
			} catch {
				// Ignore invalid selector in matches().
			}
		}
	}

	// Extra guard: never touch elements whose aria-label signals publishing/submission.
	const ariaLabel = el.getAttribute('aria-label') ?? '';
	if (tag !== 'INPUT' && tag !== 'TEXTAREA' && FORBIDDEN_BUTTON_TEXT_PATTERN.test(ariaLabel)) {
		return true;
	}

	return false;
}

const TEXT_INPUT_TYPES = new Set(['', 'text', 'search', 'url', 'email', 'tel', 'number']);
export const FORBIDDEN_READ_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD', 'BODY', 'HTML', 'META', 'LINK']);

function isSafeChipEnterTarget(
	el: ElementLike,
	chips: ChipFieldMap,
	neverClickSelectors: readonly string[],
): boolean {
	const tag = el.tagName.toUpperCase();
	if (tag !== 'INPUT') return false;
	const type = (el.getAttribute('type') ?? '').toLowerCase();
	if (!TEXT_INPUT_TYPES.has(type)) return false;
	const ariaLabel = el.getAttribute('aria-label') ?? '';
	if (FORBIDDEN_BUTTON_TEXT_PATTERN.test(ariaLabel)) return false;
	if (typeof el.matches === 'function') {
		for (const selector of neverClickSelectors) {
			try {
				if (el.matches(selector)) return false;
			} catch {
				// Ignore invalid selector.
			}
		}
	}
	return resolveChipContainer(el, chips) !== null;
}

/**
 * Whether Save/Inspect may read an element for a rule of this kind: blocks non-form DOM nodes (scripts, style, document
 * roots) plus password, hidden, file, and button inputs so sensitive or arbitrary DOM nodes cannot be extracted.
 */
export function isReadableFor(el: ElementLike, kind: FieldSelectorRule['kind']): boolean {
	const tag = el.tagName.toUpperCase();
	if (FORBIDDEN_READ_TAGS.has(tag)) return false;
	if (tag === 'INPUT') {
		const type = (el.getAttribute('type') ?? '').toLowerCase();
		return kind === 'checkbox' ? type === 'checkbox' : TEXT_INPUT_TYPES.has(type);
	}
	if (isValueKind(kind)) return isFormControlElement(el);
	return true;
}

/**
 * Whether Fill may write into an element for a rule of this kind: text-like inputs, textareas and contenteditable
 * editors for text, a checkbox for a checkbox rule. Anything else (links, forms, file inputs, containers) is refused,
 * so a broken or hostile remote selector cannot overwrite page structure.
 */
export function isWritableFor(el: ElementLike, kind: FieldSelectorRule['kind']): boolean {
	const tag = el.tagName.toUpperCase();
	const type = (el.getAttribute('type') ?? '').toLowerCase();
	if (kind === 'checkbox') return tag === 'INPUT' && type === 'checkbox';
	if (tag === 'TEXTAREA') return true;
	if (tag === 'INPUT') return TEXT_INPUT_TYPES.has(type);
	const editable = el.getAttribute('contenteditable');
	return editable !== null && editable.toLowerCase() !== 'false';
}

function setContentEditableSafe(
	doc: DocumentLike,
	view: WindowLike | undefined,
	el: ElementLike,
	nextValue: string,
): void {
	const EventCtor = view?.Event ?? Event;
	// Chromium's insertText creates a block plus a BR for blank lines. For a
	// plain textbox use the native line-break setter, leaving managed editors alone.
	if (nextValue.includes('\n') && typeof el.innerText === 'string' &&
		!el.getAttribute('data-language') && !el.getAttribute('class') &&
		Array.from(el.children ?? []).every(child => child.tagName.toUpperCase() === 'BR')) {
		el.innerText = nextValue;
		el.dispatchEvent(new EventCtor('input', { bubbles: true, composed: true }));
		el.dispatchEvent(new EventCtor('change', { bubbles: true }));
		return;
	}
	if (typeof el.focus === 'function' && typeof doc.createRange === 'function' && typeof doc.execCommand === 'function') {
		el.focus();
		const selection = view?.getSelection?.();
		if (selection) {
			const range = doc.createRange();
			range.selectNodeContents(el);
			selection.removeAllRanges();
			selection.addRange(range);
			const ok = nextValue.length === 0 ? doc.execCommand('delete', false) : doc.execCommand('insertText', false, nextValue);
			if (ok || (nextValue.length === 0 && readContentEditableText(el).length === 0)) {
				// Blur before dispatching change so CodeMirror 6 flushes its DOMObserver transaction before a sibling input re-renders React state.
				el.blur?.();
				el.dispatchEvent(new EventCtor('change', { bubbles: true }));
				return;
			}
		}
	}
	el.textContent = nextValue;
	el.dispatchEvent(new EventCtor('input', { bubbles: true, composed: true }));
	el.dispatchEvent(new EventCtor('change', { bubbles: true }));
}

export function setElementValueReactSafe(doc: DocumentLike, el: ElementLike, nextValue: string): void {
	const tag = el.tagName.toUpperCase();
	const view = doc.defaultView ?? (typeof globalThis !== 'undefined' ? (globalThis as unknown as WindowLike) : undefined);

	if (tag === 'TEXTAREA') {
		const proto = view?.HTMLTextAreaElement?.prototype;
		const setter = proto ? Object.getOwnPropertyDescriptor(proto, 'value')?.set : undefined;
		if (setter) setter.call(el, nextValue);
		else el.value = nextValue;
	} else if (tag === 'INPUT') {
		const proto = view?.HTMLInputElement?.prototype;
		const setter = proto ? Object.getOwnPropertyDescriptor(proto, 'value')?.set : undefined;
		if (setter) setter.call(el, nextValue);
		else el.value = nextValue;
	} else {
		setContentEditableSafe(doc, view, el, nextValue);
		return;
	}

	const EventCtor = view?.Event ?? Event;
	el.dispatchEvent(new EventCtor('input', { bubbles: true, composed: true }));
	el.dispatchEvent(new EventCtor('change', { bubbles: true }));
}

export function setCheckboxReactSafe(doc: DocumentLike, el: ElementLike, nextChecked: boolean): void {
	const view = doc.defaultView ?? (typeof globalThis !== 'undefined' ? (globalThis as unknown as WindowLike) : undefined);
	const proto = view?.HTMLInputElement?.prototype;
	const setter = proto ? Object.getOwnPropertyDescriptor(proto, 'checked')?.set : undefined;
	if (setter) setter.call(el, nextChecked);
	else el.checked = nextChecked;

	const EventCtor = view?.Event ?? Event;
	el.dispatchEvent(new EventCtor('input', { bubbles: true, composed: true }));
	el.dispatchEvent(new EventCtor('change', { bubbles: true }));
}

export type FillValuesMap = Record<string, string | boolean | string[] | undefined>;

/** What one Fill overwrote, in write order, so the in-page toast can put the form back exactly as it was. */
const CHIP_FORBIDDEN_TEXT_RE = /(저장|다음|불러오기|폴더\s*추가)/;

export interface ChipTiming {
	timeoutMs: number;
	pollMs: number;
}

export interface FillChipSnapshot {
	key: string;
	chips: ChipFieldMap;
	tags: string[];
	candidates: string[];
	neverClickSelectors: readonly string[];
}

export interface FillSnapshotEntry {
	el: ElementLike;
	previous: string | boolean;
	addedChips?: FillChipSnapshot;
}

/** The rendered chips one Fill added to a tag field, in the order it added them. */
export function addedChipElements(entry: FillSnapshotEntry): ElementLike[] {
	const added = entry.addedChips;
	if (!added || added.tags.length === 0) return [];
	const byText = new Map(readChipElements(entry.el, added.chips).map((chip) => [chip.text, chip.el]));
	return added.tags.flatMap((tag) => {
		const el = byText.get(tag);
		return el ? [el] : [];
	});
}

export function readWritableText(el: ElementLike): string {
	const tag = el.tagName.toUpperCase();
	if (tag === 'INPUT' || tag === 'TEXTAREA') return typeof el.value === 'string' ? el.value : '';
	return readContentEditableText(el);
}

function normalizeChipCandidates(incoming: readonly string[], existing: readonly string[], chips: ChipFieldMap): string[] {
	const existingSet = new Set(existing);
	const seen = new Set<string>();
	const maxTagChars =
		typeof chips.maxTagChars === 'number' && Number.isSafeInteger(chips.maxTagChars) && chips.maxTagChars > 0
			? chips.maxTagChars
			: null;
	const out: string[] = [];
	for (const raw of incoming) {
		const cleaned = raw.trim().replace(/^#+/, '').trim();
		if (!cleaned) continue;
		const normalized = maxTagChars !== null ? cleaned.slice(0, maxTagChars).trim() : cleaned;
		if (!normalized || existingSet.has(normalized) || seen.has(normalized)) continue;
		seen.add(normalized);
		out.push(normalized);
	}
	if (typeof chips.maxChips === 'number' && Number.isSafeInteger(chips.maxChips) && chips.maxChips > 0) {
		const room = Math.max(0, chips.maxChips - existing.length);
		return out.slice(0, room);
	}
	return out;
}

function isSafeChipRemoveTarget(
	target: ElementLike | null,
	chip: ElementLike,
	neverClickSelectors: readonly string[],
): target is ElementLike {
	if (!target || typeof target.click !== 'function' || !containsEl(chip, target)) return false;
	const tag = target.tagName.toUpperCase();
	const typeAttr = (target.getAttribute('type') ?? target.type ?? '').toLowerCase();
	if (tag === 'INPUT') return false;
	if (tag === 'BUTTON' && typeAttr !== 'button' && !(typeAttr === '' && !insideForm(target))) return false;
	for (const selector of neverClickSelectors) {
		try {
			if (target.matches?.(selector) || chip.matches?.(selector)) return false;
		} catch {
			// Skip invalid selector in matches().
		}
	}
	const label = target.getAttribute('aria-label') ?? '';
	const text = (target.textContent ?? '').trim();
	if (FORBIDDEN_BUTTON_TEXT_PATTERN.test(label) || CHIP_FORBIDDEN_TEXT_RE.test(label)) return false;
	if (FORBIDDEN_BUTTON_TEXT_PATTERN.test(text) || CHIP_FORBIDDEN_TEXT_RE.test(text)) return false;
	return true;
}

function removeOneChipByTag(inputEl: ElementLike, added: FillChipSnapshot, tag: string): boolean {
	const rendered = readChipElements(inputEl, added.chips);
	let match: ElementLike | null = null;
	for (let i = rendered.length - 1; i >= 0; i -= 1) {
		if (rendered[i]?.text === tag) {
			match = rendered[i]!.el;
			break;
		}
	}
	if (!match) return false;
	let target: ElementLike | null = match;
	if (added.chips.removeSelector) {
		try {
			target = match.querySelector?.(added.chips.removeSelector) ?? null;
		} catch {
			return false;
		}
	}
	if (!isSafeChipRemoveTarget(target, match, added.neverClickSelectors)) return false;
	target.click!();
	return true;
}

/** Writes every snapshotted value back, newest first, through the same React-safe setters Fill uses. */
export function restoreFillSnapshot(doc: DocumentLike, snapshot: readonly FillSnapshotEntry[]): number {
	for (const entry of [...snapshot].reverse()) {
		if (entry.addedChips) {
			for (const tag of [...entry.addedChips.tags].reverse()) {
				removeOneChipByTag(entry.el, entry.addedChips, tag);
			}
		}
		if (typeof entry.previous === 'boolean') setCheckboxReactSafe(doc, entry.el, entry.previous);
		else setElementValueReactSafe(doc, entry.el, entry.previous);
	}
	return snapshot.length;
}

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Finishes any chip tags that React controlled inputs did not commit synchronously during `fillPageForm`. */
export async function completePendingChipFills(
	doc: DocumentLike,
	snapshot: readonly FillSnapshotEntry[],
	fillResult: FillPageResult,
	timing: ChipTiming,
): Promise<void> {
	const chipEntries = snapshot.filter(
		(entry): entry is FillSnapshotEntry & { addedChips: FillChipSnapshot } =>
			Boolean(entry.addedChips && entry.addedChips.tags.length < entry.addedChips.candidates.length),
	);
	if (chipEntries.length === 0) return;

	const settleMs = Math.min(20, Math.max(1, timing.pollMs));
	const chipTimeoutMs = Math.min(timing.timeoutMs, 350);
	await delay(settleMs);

	for (const entry of chipEntries) {
		const added = entry.addedChips;
		const nowPresent = readChipValues(entry.el, added.chips);
		for (const tag of added.candidates) {
			if (nowPresent.includes(tag) && !added.tags.includes(tag)) added.tags.push(tag);
		}
		for (const tag of added.candidates) {
			if (added.tags.includes(tag)) continue;
			if (!isSafeChipEnterTarget(entry.el, added.chips, added.neverClickSelectors)) break;
			const beforeCount = readChipElements(entry.el, added.chips).length;
			setElementValueReactSafe(doc, entry.el, tag);
			await delay(settleMs);
			dispatchEnterKey(doc, entry.el);
			const tries = Math.max(1, Math.ceil(chipTimeoutMs / Math.max(1, timing.pollMs)));
			let confirmed = false;
			for (let attempt = 0; attempt <= tries; attempt += 1) {
				if (readChipElements(entry.el, added.chips).length > beforeCount) {
					added.tags.push(tag);
					confirmed = true;
					break;
				}
				if (attempt < tries) await delay(timing.pollMs);
			}
			if (readWritableText(entry.el) !== '') {
				setElementValueReactSafe(doc, entry.el, '');
				await delay(settleMs);
			}
			if (!confirmed) break;
		}
		const record = fillResult.filled.find((item) => item.key === added.key);
		if (record) record.writtenLength = added.tags.join(', ').length;
	}
}

/** Handles React components whose tag state updates across render ticks so Undo removes every added chip. */
export async function restoreRemainingChips(
	doc: DocumentLike,
	snapshot: readonly FillSnapshotEntry[],
	timing: ChipTiming,
): Promise<void> {
	const chipEntries = snapshot.filter(
		(entry): entry is FillSnapshotEntry & { addedChips: FillChipSnapshot } =>
			Boolean(entry.addedChips && entry.addedChips.tags.length > 0),
	);
	if (chipEntries.length === 0) return;

	const settleMs = Math.min(20, Math.max(1, timing.pollMs));
	await delay(settleMs);

	for (const entry of chipEntries) {
		const added = entry.addedChips;
		for (const tag of [...added.tags].reverse()) {
			const beforeCount = readChipElements(entry.el, added.chips).length;
			if (!readChipValues(entry.el, added.chips).includes(tag)) continue;
			if (!removeOneChipByTag(entry.el, added, tag)) continue;
			const tries = Math.max(1, Math.ceil(timing.timeoutMs / timing.pollMs));
			for (let attempt = 0; attempt <= tries; attempt += 1) {
				if (readChipElements(entry.el, added.chips).length < beforeCount) break;
				if (attempt < tries) await delay(timing.pollMs);
			}
		}
		if (typeof entry.previous === 'string') {
			setElementValueReactSafe(doc, entry.el, entry.previous);
		}
	}
}

/**
 * Values for platform-only keys when the cartridge has no stored platform value: a Pluto character (or one saved from
 * another platform) still fills the matching box.
 */
function resolveSuggestedReplies(spec: ExtensionCharacterSpec): string[] {
	const collections = spec.collections ?? spec.extensionCollections;
	if (collections && Object.hasOwn(collections, 'suggested_replies') && Array.isArray(collections.suggested_replies)) {
		return collections.suggested_replies.map((item) => strField(item, 'text')).filter(Boolean);
	}
	const fromGreeting = (spec.alternativeGreetings?.[0]?.suggestedReplies ?? []).map((r) => r.trim()).filter(Boolean);
	if (fromGreeting.length > 0) return fromGreeting;
	const extra = spec.extraFields ?? spec.extensionFields ?? {};
	return ['replySuggestions.0', 'replySuggestions.1', 'replySuggestions.2']
		.map((k) => (typeof extra[k] === 'string' ? extra[k].trim() : ''))
		.filter(Boolean);
}

const hasExplicitSuggestedReplies = (spec: ExtensionCharacterSpec): boolean => {
	const collections = spec.collections ?? spec.extensionCollections;
	if (collections && Object.hasOwn(collections, 'suggested_replies') && Array.isArray(collections.suggested_replies)) {
		return true;
	}
	return (spec.alternativeGreetings?.[0]?.suggestedReplies?.some((r) => r.trim().length > 0)) ?? false;
};

const replyFallback = (spec: ExtensionCharacterSpec, index: number): string => resolveSuggestedReplies(spec)[index] ?? '';

const PLATFORM_KEY_FALLBACKS: Record<string, (spec: ExtensionCharacterSpec) => string> = {
	character_name: (spec) => spec.name,
	initialTitle: (spec) => spec.alternativeGreetings?.[0]?.title ?? '',
	start_title: (spec) => spec.alternativeGreetings?.[0]?.title ?? '',
	start_detail: (spec) => spec.firstMessage ?? '',
	'replySuggestions.0': (spec) => replyFallback(spec, 0),
	'replySuggestions.1': (spec) => replyFallback(spec, 1),
	'replySuggestions.2': (spec) => replyFallback(spec, 2),
};

function parseLegacyExamplePairs(raw: string): ExtensionCollectionItem[] {
	const pairs: ExtensionCollectionItem[] = [];
	const blocks = raw.split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
	for (const block of blocks) {
		const uMatch = block.match(/(?:^|\n)\{\{user\}\}:\s*([\s\S]*?)(?=\n\{\{char\}\}:|$)/i);
		const cMatch = block.match(/(?:^|\n)\{\{char\}\}:\s*([\s\S]*)$/);
		if (uMatch || cMatch) {
			const user = (uMatch?.[1] ?? '').trim();
			const char = (cMatch?.[1] ?? '').trim();
			if (user || char) pairs.push({ user, char });
		}
	}
	return pairs.length > 0 ? pairs : raw.trim() ? [{ user: '', char: raw.trim() }] : [];
}

/** Resolves the collection items to fill for `key`, preferring same-key stored collections then canonical fallbacks. */
export function mapCollectionItemsForFill(
	spec: ExtensionCharacterSpec,
	key: string,
): ExtensionCollectionItem[] {
	const collections = spec.collections ?? spec.extensionCollections;
	const direct = collections?.[key];
	if (Array.isArray(direct) && direct.length > 0) return direct;

	if (key === 'situations' && spec.alternativeGreetings?.length) {
		return spec.alternativeGreetings
			.map((g) => ({
				...(g.title ? { title: g.title } : {}),
				first_message: g.content ?? '',
			}))
			.filter((item) => Boolean(item.title || item.first_message));
	}

	if (key === 'example_pairs') {
		if (Array.isArray(spec.exampleChats) && spec.exampleChats.length > 0) {
			return spec.exampleChats
				.filter((pair) => Boolean(pair.user || pair.char))
				.map((pair) => ({ user: pair.user, char: pair.char }));
		}
		if (typeof spec.exampleChats === 'string' && spec.exampleChats.trim()) {
			const parsedPairs = parseLegacyExamplePairs(spec.exampleChats);
			if (parsedPairs.length > 0) return parsedPairs;
		}
		const extra = spec.extraFields ?? spec.extensionFields ?? {};
		const u = typeof extra.example_input === 'string' ? extra.example_input : '';
		const c = typeof extra.example_output === 'string' ? extra.example_output : '';
		if (u || c) return [{ user: u, char: c }];
	}

	if (key === 'suggested_replies') {
		return resolveSuggestedReplies(spec).map((text) => ({ text }));
	}

	return [];
}

function canonicalFillValue(spec: ExtensionCharacterSpec, key: ExtensionCanonicalFieldKey): string | boolean | string[] | undefined {
	switch (key) {
		case 'tags':
			return spec.tags ?? [];
		case 'isNsfw':
			return typeof spec.isNsfw === 'boolean' ? spec.isNsfw : undefined;
		case 'exampleChats':
			return exampleChatsText(spec.exampleChats);
		case 'alternativeGreetings':
		case 'lorebooks':
			return undefined;
		default:
			return spec[key] ?? '';
	}
}

const MACRO_ADAPT_KEYS: ReadonlySet<string> = new Set([
	'shortDescription',
	'description',
	'characterPrompt',
	'firstMessage',
	'exampleChats',
	'playGuide',
	'start_detail',
	'start_situation',
	'start_description',
	'intro_prompt',
	'hidden_prompt',
	'extra_prompt',
	'replySuggestions.0',
	'replySuggestions.1',
	'replySuggestions.2',
]);

/**
 * Maps a cartridge to the form keys of one platform's map. Canonical keys (and rules with a `specKey`) read the spec
 * field; platform-only keys read the value stored when the same platform was saved, then a spec fallback.
 */
export function mapCartridgeToFillValues(
	spec: ExtensionCharacterSpec,
	platformId: ExtensionPlatformId,
	map: PlatformFormMap = getBuiltinPlatformMap(platformId),
): FillValuesMap {
	const extra = spec.extraFields ?? {};
	const allRules = map.tabs.flatMap((tab) => tab.fields);
	const values: FillValuesMap = {};
	for (const rule of allRules) {
		if (!isValueKind(rule.kind) || FORBIDDEN_RULE_KEYS.has(rule.key) || Object.hasOwn(values, rule.key)) continue;
		const specKey = specKeyForRule(rule);
		if (specKey !== null) {
			values[rule.key] = canonicalFillValue(spec, specKey);
			continue;
		}
		if (rule.key.startsWith('replySuggestions.') && hasExplicitSuggestedReplies(spec)) {
			const fallbackFn = Object.hasOwn(PLATFORM_KEY_FALLBACKS, rule.key) ? PLATFORM_KEY_FALLBACKS[rule.key] : undefined;
			values[rule.key] = fallbackFn ? fallbackFn(spec) : '';
			continue;
		}
		const stored = Object.hasOwn(extra, rule.key) ? extra[rule.key] : undefined;
		if (typeof stored === 'string' || Array.isArray(stored)) {
			values[rule.key] = stored;
			continue;
		}
		const fallbackFn = Object.hasOwn(PLATFORM_KEY_FALLBACKS, rule.key) ? PLATFORM_KEY_FALLBACKS[rule.key] : undefined;
		values[rule.key] = fallbackFn ? fallbackFn(spec) : '';
	}
	if (spec.sourcePlatform !== platformId) {
		const shortDescRule = allRules.find((f) => f.key === 'shortDescription');
		if ('description' in values && !shortDescRule && !values.description && spec.shortDescription) {
			values.description = spec.shortDescription;
		}
		if ('shortDescription' in values && !values.shortDescription && spec.description) {
			const maxLen = shortDescRule?.fallbackMaxLength ?? 200;
			if (spec.description.trim().length <= maxLen) {
				values.shortDescription = spec.description;
			}
		}
		for (const [key, val] of Object.entries(values)) {
			if (MACRO_ADAPT_KEYS.has(key) && typeof val === 'string' && val.length > 0) {
				const withMacros = normalizeCharacterUserMacrosToPluto(val).text;
				values[key] = normalizeImageCallTokensToPluto(withMacros).text;
			}
		}
	}
	return values;
}

/**
 * Safely fills mounted form fields using React/Vue controlled-input value setters
 * and input/change events. Never clicks any button or touches neverClickSelectors.
 * With `snapshot`, each element's value is recorded just before it is overwritten (restoreFillSnapshot undoes it).
 */
export function fillPageForm(
	doc: DocumentLike,
	map: PlatformFormMap,
	values: FillValuesMap,
	url?: string,
	snapshot?: FillSnapshotEntry[],
): FillPageResult {
	const filled: FillFieldResult[] = [];
	const skipped: FillFieldResult[] = [];
	const exceeded: FillFieldResult[] = [];
	const blocked: FillFieldResult[] = [];
	const seen = new Set<string>();
	const claimed = new Set<ElementLike>();
	const { tabs } = tabsInScope(doc, url, map);

	for (const tab of tabs) {
		for (const rule of tab.fields) {
			if (seen.has(rule.key) || !isValueKind(rule.kind)) continue;
			seen.add(rule.key);

			// Claim the field's DOM element before checking whether its incoming value is empty/skipped so a
			// skipped earlier rule's control cannot be claimed by a later rule's fallback selector.
			const matched = queryFirstElement(doc, rule.selectors, claimed, (el) => !hasInlineDisplayNone(el));
			if (matched) claimed.add(matched.el);

			const incoming = values[rule.key];
			if (incoming === undefined || incoming === null) continue;
			if (typeof incoming === 'string' && incoming.length === 0) {
				skipped.push({
					key: rule.key,
					label: rule.label,
					status: 'skipped_empty',
					writtenLength: 0,
					liveLimit: rule.fallbackMaxLength ?? null,
					exceeded: false,
					overflowChars: 0,
				});
				continue;
			}
			if (Array.isArray(incoming) && incoming.length === 0) {
				skipped.push({
					key: rule.key,
					label: rule.label,
					status: 'skipped_empty',
					writtenLength: 0,
					liveLimit: rule.fallbackMaxLength ?? null,
					exceeded: false,
					overflowChars: 0,
				});
				continue;
			}

			if (!matched) {
				skipped.push({
					key: rule.key,
					label: rule.label,
					status: 'skipped_missing',
					writtenLength: 0,
					liveLimit: rule.fallbackMaxLength ?? null,
					exceeded: false,
					overflowChars: 0,
				});
				continue;
			}

			if (isForbiddenSubmitElement(matched.el, map) || !isWritableFor(matched.el, rule.kind)) {
				blocked.push({
					key: rule.key,
					label: rule.label,
					status: 'blocked_forbidden',
					writtenLength: 0,
					liveLimit: null,
					exceeded: false,
					overflowChars: 0,
				});
				continue;
			}

			const { liveLimit } = readLiveMaxLength(matched.el, rule);

			if (rule.kind === 'checkbox') {
				if (typeof incoming !== 'boolean') continue;
				snapshot?.push({ el: matched.el, previous: Boolean(matched.el.checked) });
				setCheckboxReactSafe(doc, matched.el, incoming);
				filled.push({
					key: rule.key,
					label: rule.label,
					status: 'filled',
					writtenLength: 0,
					liveLimit: null,
					exceeded: false,
					overflowChars: 0,
				});
				continue;
			}

			if (rule.kind === 'tags' && rule.chips) {
				const incomingList = Array.isArray(incoming)
					? incoming.map((item) => String(item))
					: String(incoming)
							.split(/[,#\n]/)
							.map((item) => item.trim())
							.filter(Boolean);
				const candidates = normalizeChipCandidates(incomingList, readChipValues(matched.el, rule.chips), rule.chips);
				const chipSnap: FillChipSnapshot = {
					key: rule.key,
					chips: rule.chips,
					tags: [],
					candidates,
					neverClickSelectors: [...GLOBAL_NEVER_CLICK_SELECTORS, ...map.neverClickSelectors],
				};
				snapshot?.push({ el: matched.el, previous: readWritableText(matched.el), addedChips: chipSnap });

				for (const tag of candidates) {
					if (!isSafeChipEnterTarget(matched.el, rule.chips, chipSnap.neverClickSelectors)) break;
					const beforeCount = readChipElements(matched.el, rule.chips).length;
					setElementValueReactSafe(doc, matched.el, tag);
					dispatchEnterKey(doc, matched.el);
					const afterCount = readChipElements(matched.el, rule.chips).length;
					if (afterCount > beforeCount) {
						chipSnap.tags.push(tag);
						if (readWritableText(matched.el) !== '') {
							setElementValueReactSafe(doc, matched.el, '');
						}
					} else {
						break;
					}
				}

				filled.push({
					key: rule.key,
					label: rule.label,
					status: 'filled',
					writtenLength: chipSnap.tags.join(', ').length,
					liveLimit: null,
					exceeded: false,
					overflowChars: 0,
				});
				continue;
			}

			const textValue = Array.isArray(incoming) ? incoming.join(', ') : String(incoming);
			snapshot?.push({ el: matched.el, previous: readWritableText(matched.el) });
			setElementValueReactSafe(doc, matched.el, textValue);

			const isExceeded = liveLimit !== null && liveLimit > 0 && textValue.length > liveLimit;
			const overflowChars = isExceeded && liveLimit !== null ? textValue.length - liveLimit : 0;

			const record: FillFieldResult = {
				key: rule.key,
				label: rule.label,
				status: 'filled',
				writtenLength: textValue.length,
				liveLimit,
				exceeded: isExceeded,
				overflowChars,
			};

			filled.push(record);
			if (isExceeded) {
				exceeded.push(record);
			}
		}
	}

	return {
		platformId: map.id,
		filled,
		skipped,
		exceeded,
		blocked,
		clickedAnyButton: false,
	};
}

function autoDetectFieldKind(match: DetectedSlotMatch): FieldSelectorRule['kind'] {
	return match.slot === 'tags' ? 'tags' : match.kind;
}

function buildAutoFieldRule(match: DetectedSlotMatch): FieldSelectorRule {
	const kind = autoDetectFieldKind(match);
	return {
		key: match.slot,
		...(isExtensionCanonicalFieldKey(match.slot) ? { specKey: match.slot } : {}),
		label: AUTO_DETECT_SLOT_LABELS[match.slot],
		selectors: [],
		kind,
		...(match.liveLimit !== null ? { fallbackMaxLength: match.liveLimit } : {}),
	};
}

function toAutoDetectCandidateSummary(item: ReturnType<typeof detectKoreanAuthoringForm>['allCandidates'][number]): AutoDetectCandidateSummary {
	return {
		fingerprint: item.fingerprint,
		candidateIndex: item.candidateIndex,
		kind: item.kind,
		rawLabel: item.rawLabel,
		placeholder: item.placeholder,
		liveLimit: item.liveLimit,
		currentLength: item.currentLength,
		assignedSlot: item.assignedSlot,
		suggestedSlot: item.suggestedSlot,
		confidence: item.confidence,
		ambiguousPromptDescription: item.ambiguousPromptDescription,
		defaultChecked: item.defaultChecked,
		remembered: item.remembered,
	};
}

export const UNKNOWN_PLATFORM_EMPTY_MAP: PlatformFormMap = {
	id: 'split',
	version: 'auto',
	displayName: '자동 감지',
	hostPatterns: [],
	createUrlPatterns: [],
	tabs: [],
	neverClickSelectors: [],
};

/**
 * Resolves cartridge field values when filling an unsupported page discovered by auto-detection,
 * applying cross-platform intro fallbacks and normalizing variable macros to standard `{{char}}`/`{{user}}`.
 */
export function resolveAutoDetectedFillValues(
	spec: ExtensionCharacterSpec,
	mountedSlots: ReadonlySet<string>,
	limitBySlot?: ReadonlyMap<string, number | null>,
): FillValuesMap {
	const extra = spec.extraFields ?? spec.extensionFields ?? {};
	const storedOr = (key: string, fallback: string): string => {
		const stored = Object.hasOwn(extra, key) ? extra[key] : undefined;
		return typeof stored === 'string' && stored.length > 0 ? stored : fallback;
	};
	const pairs = mapCollectionItemsForFill(spec, 'example_pairs');
	const firstPair = pairs[0];
	const values: FillValuesMap = {
		name: spec.name ?? '',
		shortDescription: spec.shortDescription ?? '',
		description: spec.description ?? '',
		characterPrompt: spec.characterPrompt ?? '',
		firstMessage: spec.firstMessage ?? '',
		playGuide: typeof extra.playGuide === 'string' ? extra.playGuide : '',
		tags: spec.tags ?? [],
		exampleChats:
			exampleChatsText(spec.exampleChats) ||
			exampleChatsText(pairs.map((pair) => ({ user: collectionText(pair, 'user'), char: collectionText(pair, 'char') }))),
		example_input: firstPair ? collectionText(firstPair, 'user') : '',
		example_output: firstPair ? collectionText(firstPair, 'char') : '',
		start_title: storedOr('start_title', PLATFORM_KEY_FALLBACKS.start_title(spec)),
		// A page with its own greeting box takes the first message there; the start situation keeps only its own text.
		start_detail: storedOr('start_detail', mountedSlots.has('firstMessage') || spec.sourcePlatform === 'unknown'
			? '' : PLATFORM_KEY_FALLBACKS.start_detail(spec)),
		creator_comment: storedOr('creator_comment', ''),
		character_profile: storedOr('character_profile', ''),
		response_rules: storedOr('response_rules', ''),
	};

	if (spec.sourcePlatform !== 'unknown') {
		if (mountedSlots.has('description') && !mountedSlots.has('shortDescription') && !values.description && spec.shortDescription) {
			values.description = spec.shortDescription;
		}
		if (mountedSlots.has('shortDescription') && !values.shortDescription && spec.description) {
			const maxLen = limitBySlot?.get('shortDescription') ?? 200;
			if (spec.description.trim().length <= maxLen) {
				values.shortDescription = spec.description;
			}
		}
		for (const key of [
			'shortDescription',
			'description',
			'characterPrompt',
			'firstMessage',
			'playGuide',
			'exampleChats',
			'example_input',
			'example_output',
			'start_detail',
		] as const) {
			const val = values[key];
			if (typeof val === 'string' && val.length > 0) {
				values[key] = normalizeCharacterUserMacrosToPluto(val).text;
			}
		}
	}

	return values;
}

/**
 * Inspects an unsupported page via platform-agnostic Korean auto-detection.
 * Returns `supported: false` immediately when the page is not a likely authoring form.
 */
export function inspectAutoDetectedForm(
	doc: DocumentLike,
	url: string,
	savedSlots?: Readonly<Record<string, AutoDetectSlotChoice>>,
	platformDisplayNameOverride?: string,
): PageFormInspection {
	const detected = detectKoreanAuthoringForm(doc, savedSlots);
	if (!detected.isLikelyAuthoringPage) {
		return {
			supported: false,
			url,
			platformId: null,
			platformDisplayName: null,
			activeTabId: null,
			activeTabLabel: null,
			fields: [],
		};
	}

	const fields: InspectedField[] = detected.matches.map((match) => {
		const kind = autoDetectFieldKind(match);
		return {
			key: match.slot,
			...(isExtensionCanonicalFieldKey(match.slot) ? { specKey: match.slot } : {}),
			label: AUTO_DETECT_SLOT_LABELS[match.slot],
			tabId: 'auto',
			tabLabel: '자동 감지',
			kind,
			matchedSelector: null,
			presentInDom: true,
			currentLength: match.currentLength,
			liveLimit: match.liveLimit,
			limitSource: match.limitSource,
			fallbackMaxLength: match.liveLimit,
			autoDetected: {
				fingerprint: match.fingerprint,
				confidence: match.confidence,
				ambiguousPromptDescription: match.ambiguousPromptDescription,
				defaultChecked: match.defaultChecked,
				remembered: match.remembered,
				rawLabel: match.rawLabel,
				suggestedSlot: match.suggestedSlot,
			},
		};
	});

	const scope = autoDetectScopeKey(url);
	return {
		supported: true,
		url,
		platformId: null,
		platformDisplayName: platformDisplayNameOverride ?? autoDetectDisplayName(url),
		activeTabId: 'auto',
		activeTabLabel: '자동 감지',
		fields,
		autoDetected: true,
		...(scope ? { autoDetectScope: scope } : {}),
		autoDetectCandidates: detected.allCandidates.map(toAutoDetectCandidateSummary),
	};
}

/**
 * Extracts confirmed / reliable fields from an auto-detected Korean page without truncation.
 * Low-confidence or ambiguous prompt/description fields are omitted until user-confirmed.
 */
export function extractAutoDetectedFields(
	doc: DocumentLike,
	url: string,
	savedSlots?: Readonly<Record<string, AutoDetectSlotChoice>>,
	platformDisplayNameOverride?: string,
): PageExtractionResult | null {
	const detected = detectKoreanAuthoringForm(doc, savedSlots);
	if (!detected.isLikelyAuthoringPage) return null;

	const extractedFields: ExtractedFieldPreview[] = [];
	const read: Array<{ rule: FieldSelectorRule; value: string | boolean | string[] }> = [];

	for (const match of detected.matches) {
		if (!match.defaultChecked) continue;
		const rule = buildAutoFieldRule(match);
		if (!isReadableFor(match.element, rule.kind) || hasInlineDisplayNone(match.element)) continue;
		const rawValue = readElementRawValue(match.element, rule.kind, rule);
		read.push({ rule, value: rawValue });

		const isNonEmpty =
			typeof rawValue === 'string'
				? rawValue.length > 0
				: Array.isArray(rawValue)
					? rawValue.length > 0
					: rawValue === true;
		if (!isNonEmpty) continue;

		extractedFields.push({
			key: rule.key,
			label: rule.label,
			tabId: 'auto',
			kind: rule.kind,
			value: rawValue,
			length: valueCharLength(rawValue),
			preview: makePreviewSnippet(rawValue),
		});
	}

	const fields = withMergedExamplePair(buildImportFields(read));
	// Private scene instructions and an empty dedicated greeting must never become public dialogue.
	if (!read.some(({ rule, value }) => rule.key === 'firstMessage' && value) &&
		detected.matches.some(m => m.slot === 'firstMessage' || m.privateScene)) {
		delete fields.firstMessage;
	}
	const importPayload: ExtensionCartridgeImportPayload = {
		sourcePlatform: 'unknown',
		...(url ? { sourceUrl: url } : {}),
		fields,
	};

	return {
		platformId: 'unknown',
		platformDisplayName: platformDisplayNameOverride ?? autoDetectDisplayName(url),
		activeTabId: 'auto',
		activeTabLabel: '자동 감지',
		extractedFields,
		importPayload,
		autoDetected: true,
	};
}

/**
 * Types each tag into an auto-detected chip box and presses Enter, the way a person adds chips (IME-safe: the value is
 * set whole, never composed key by key). Returns the tags the page took, in order, or null when the box is not a safe
 * Enter target or did not take the first tag as a chip (its text stays, so the caller writes the list as text instead).
 * `room` caps the count at what the box's item counter still allows.
 */
function typeAutoChipEntries(
	doc: DocumentLike,
	el: ElementLike,
	incoming: readonly string[],
	room: number | null,
): string[] | null {
	if (el.tagName.toUpperCase() !== 'INPUT') return null;
	if (!TEXT_INPUT_TYPES.has((el.getAttribute('type') ?? '').toLowerCase())) return null;
	if (FORBIDDEN_BUTTON_TEXT_PATTERN.test(el.getAttribute('aria-label') ?? '')) return null;
	const seen = new Set<string>();
	const entries: string[] = [];
	for (const raw of incoming) {
		const cleaned = raw.trim().replace(/^#+/, '').trim();
		if (!cleaned || seen.has(cleaned)) continue;
		seen.add(cleaned);
		entries.push(cleaned);
	}
	const typed: string[] = [];
	for (const entry of room === null ? entries : entries.slice(0, room)) {
		setElementValueReactSafe(doc, el, entry);
		dispatchEnterKey(doc, el);
		if (readWritableText(el) !== '') {
			if (typed.length === 0) return null;
			setElementValueReactSafe(doc, el, '');
			break;
		}
		typed.push(entry);
	}
	return typed;
}

/**
 * Fills confirmed / reliable fields on an auto-detected Korean page safely.
 * Never clicks any button, sends Enter only into a single-line tag box that turns entries into chips, and skips any
 * unconfirmed low-confidence field.
 */
export function fillAutoDetectedPageForm(
	doc: DocumentLike,
	spec: ExtensionCharacterSpec,
	overrides: Record<string, { mode: 'skip' } | { mode: 'head'; maxChars: number }> | undefined,
	_url: string,
	savedSlots?: Readonly<Record<string, AutoDetectSlotChoice>>,
	snapshot?: FillSnapshotEntry[],
): FillPageResult {
	const detected = detectKoreanAuthoringForm(doc, savedSlots);
	const confirmed = detected.matches.filter((m) => m.defaultChecked);
	const mountedSlots = new Set<string>(confirmed.map((m) => m.slot));
	const limitBySlot = new Map<string, number | null>(confirmed.map((m) => [m.slot, m.liveLimit]));
	const baseValues = resolveAutoDetectedFillValues(spec, mountedSlots, limitBySlot);

	const filled: FillFieldResult[] = [];
	const skipped: FillFieldResult[] = [];
	const exceeded: FillFieldResult[] = [];
	const blocked: FillFieldResult[] = [];

	for (const match of detected.matches) {
		const rule = buildAutoFieldRule(match);
		if (!match.defaultChecked) {
			skipped.push({
				key: rule.key,
				label: rule.label,
				status: 'skipped_missing',
				writtenLength: 0,
				liveLimit: match.liveLimit,
				exceeded: false,
				overflowChars: 0,
			});
			continue;
		}

		const override = overrides?.[rule.key];
		if (override?.mode === 'skip') continue;

		let incoming = baseValues[rule.key];
		if (override?.mode === 'head' && typeof incoming === 'string') {
			incoming = incoming.slice(0, Math.max(0, override.maxChars));
		}
		if (incoming === undefined || incoming === null) continue;
		if (typeof incoming === 'string' && incoming.length === 0) {
			skipped.push({
				key: rule.key,
				label: rule.label,
				status: 'skipped_empty',
				writtenLength: 0,
				liveLimit: match.liveLimit,
				exceeded: false,
				overflowChars: 0,
			});
			continue;
		}
		if (Array.isArray(incoming) && incoming.length === 0) {
			skipped.push({
				key: rule.key,
				label: rule.label,
				status: 'skipped_empty',
				writtenLength: 0,
				liveLimit: match.liveLimit,
				exceeded: false,
				overflowChars: 0,
			});
			continue;
		}

		if (isForbiddenSubmitElement(match.element, UNKNOWN_PLATFORM_EMPTY_MAP) || !isWritableFor(match.element, rule.kind)) {
			blocked.push({
				key: rule.key,
				label: rule.label,
				status: 'blocked_forbidden',
				writtenLength: 0,
				liveLimit: null,
				exceeded: false,
				overflowChars: 0,
			});
			continue;
		}

		if (match.slot === 'tags' && match.chipInput && Array.isArray(incoming)) {
			const previous = readWritableText(match.element);
			const room = match.itemLimit !== null ? Math.max(0, match.itemLimit - (match.itemCount ?? 0)) : null;
			const typed = typeAutoChipEntries(doc, match.element, incoming, room);
			if (typed !== null) {
				snapshot?.push({ el: match.element, previous });
				const record: FillFieldResult = {
					key: rule.key,
					label: rule.label,
					status: typed.length > 0 ? 'filled' : 'skipped_empty',
					writtenLength: typed.join(', ').length,
					liveLimit: null,
					exceeded: false,
					overflowChars: 0,
				};
				(typed.length > 0 ? filled : skipped).push(record);
				continue;
			}
		}

		const textValue = Array.isArray(incoming) ? incoming.join(', ') : String(incoming);
		snapshot?.push({ el: match.element, previous: readWritableText(match.element) });
		setElementValueReactSafe(doc, match.element, textValue);

		const isExceeded = match.liveLimit !== null && match.liveLimit > 0 && textValue.length > match.liveLimit;
		const overflowChars = isExceeded && match.liveLimit !== null ? textValue.length - match.liveLimit : 0;
		const record: FillFieldResult = {
			key: rule.key,
			label: rule.label,
			status: 'filled',
			writtenLength: textValue.length,
			liveLimit: match.liveLimit,
			exceeded: isExceeded,
			overflowChars,
		};
		filled.push(record);
		if (isExceeded) exceeded.push(record);
	}

	return {
		platformId: 'unknown',
		filled,
		skipped,
		exceeded,
		blocked,
		clickedAnyButton: false,
	};
}
