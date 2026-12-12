/**
 * Drives structured repeatable collections (`jsx_components`, `skills`, `commands`, `stats`, `endings`, `personas`,
 * `presets`, `cast`, `example_pairs`, `situations`, `suggested_replies`) through each platform's own DOM controls.
 *
 * - Supports four layouts: `'inline'`, `'editor'`, `'accordion'`, and `'modal'`.
 * - Never clicks controls that save, publish, register, advance, or import (`isForbiddenRowText`, `neverClickSelectors`),
 *   and never clicks `tabLandmark` (strictly read-only sub-tab detection).
 * - Undo removes only items added by the latest Fill (checked against a written field fingerprint), except collections
 *   marked `undoManual` (where page delete invokes a blocking native `window.confirm`).
 */
import { globMatches } from '../shared/extension/platformMaps';
import {
	detectActiveTab,
	FORBIDDEN_READ_TAGS,
	isReadableFor,
	readWritableText,
	setElementValueReactSafe,
	tabsForUrl,
	type DocumentLike,
	type ElementLike,
} from './domEngine';
import {
	ROW_TIMING,
	all,
	contains,
	executeRowRemoval,
	findButton,
	findRootFromAddButton,
	first,
	innermostElements,
	isRecord,
	isSafeRegexPattern,
	isText,
	matches,
	matchesButtonDescriptor,
	matchesSafeRegex,
	parseButton,
	pressRowButton,
	sleep,
	textOf,
	waitFor,
	type PressOptions,
	type RowTiming,
} from './rowPrimitives';
import type {
	CollectionFieldSpec,
	CollectionFillResult,
	CollectionRowsMap,
	ExtensionCollectionItem,
	FieldSelectorRule,
	LorebookRowsButton,
	PageCollectionState,
	PlatformFormMap,
} from './types';

export interface AddedCollectionItem {
	index: number;
	fingerprint: string;
}

export interface CollectionWrite {
	result: CollectionFillResult;
	added: AddedCollectionItem[];
}

export interface CollectionUndo {
	key: string;
	removed: number;
	left: number;
	manual?: boolean;
}

export interface ResolvedCollectionRule {
	key: string;
	label: string;
	tabId: string;
	tabLabel: string;
	rule: FieldSelectorRule;
	collection: CollectionRowsMap;
}

const FORBIDDEN_FIELD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const MAX_COLLECTION_FIELDS = 10;

function parseFieldSpec(value: unknown): CollectionFieldSpec | null {
	if (!isRecord(value)) return null;
	if (!isText(value.key) || FORBIDDEN_FIELD_KEYS.has(value.key) || !/^[a-zA-Z0-9_]+$/.test(value.key)) return null;
	if (!isText(value.label) || !isText(value.selector)) return null;
	if (value.fallbackSelector !== undefined && !isText(value.fallbackSelector)) return null;
	if (value.readSelector !== undefined && !isText(value.readSelector)) return null;
	if (value.stripSelector !== undefined && !isText(value.stripSelector)) return null;
	if (value.preserveWhitespace !== undefined && typeof value.preserveWhitespace !== 'boolean') return null;
	if (
		value.nth !== undefined &&
		(typeof value.nth !== 'number' || !Number.isSafeInteger(value.nth) || value.nth < 0 || value.nth >= 10)
	) {
		return null;
	}
	let maxLength: number | null | undefined;
	if (value.maxLength !== undefined) {
		if (value.maxLength === null) maxLength = null;
		else if (typeof value.maxLength === 'number' && Number.isSafeInteger(value.maxLength) && value.maxLength > 0) {
			maxLength = value.maxLength;
		} else {
			return null;
		}
	}
	return {
		key: value.key,
		label: value.label,
		selector: value.selector,
		...(typeof value.fallbackSelector === 'string' ? { fallbackSelector: value.fallbackSelector } : {}),
		...(typeof value.readSelector === 'string' ? { readSelector: value.readSelector } : {}),
		...(typeof value.stripSelector === 'string' ? { stripSelector: value.stripSelector } : {}),
		...(maxLength !== undefined ? { maxLength } : {}),
		...(typeof value.nth === 'number' ? { nth: value.nth } : {}),
		...(typeof value.preserveWhitespace === 'boolean' ? { preserveWhitespace: value.preserveWhitespace } : {}),
	};
}

/** Parses and safety-checks a `FieldSelectorRule.collection` descriptor, or returns `null` if invalid/unsafe. */
export function parseCollectionMap(value: unknown): CollectionRowsMap | null {
	if (
		!isRecord(value) ||
		(value.layout !== 'inline' &&
			value.layout !== 'editor' &&
			value.layout !== 'accordion' &&
			value.layout !== 'modal')
	) {
		return null;
	}
	if (!isText(value.rootSelector) || !isText(value.rowSelector)) return null;

	const add = parseButton(value.add);
	const remove = parseButton(value.remove);
	if (!add || !remove) return null;

	const optional = (key: string): LorebookRowsButton | null | undefined =>
		value[key] === undefined ? undefined : parseButton(value[key]);

	const openMarker = optional('openMarker');
	const expand = optional('expand');
	const collapse = optional('collapse');
	const modalConfirm = optional('modalConfirm');
	const modalCancel = optional('modalCancel');
	const editButton = optional('editButton');
	const tabLandmark = optional('tabLandmark');
	const removeMenu = optional('removeMenu');
	if (
		openMarker === null ||
		expand === null ||
		collapse === null ||
		modalConfirm === null ||
		modalCancel === null ||
		editButton === null ||
		tabLandmark === null ||
		removeMenu === null
	) {
		return null;
	}

	const hasDialogSelector = value.dialogSelector !== undefined;
	const hasDialogConfirm = value.dialogConfirm !== undefined;
	if (hasDialogSelector !== hasDialogConfirm) return null;
	const dialogSelector = hasDialogSelector ? (isText(value.dialogSelector) ? value.dialogSelector : null) : undefined;
	const dialogConfirm = hasDialogConfirm ? parseButton(value.dialogConfirm) : undefined;
	if (dialogSelector === null || dialogConfirm === null) return null;

	if (value.readOnlyUrlPattern !== undefined && !isText(value.readOnlyUrlPattern)) return null;
	if (value.rowMarkerSelector !== undefined && !isText(value.rowMarkerSelector)) return null;
	if (value.insertPosition !== undefined && value.insertPosition !== 'append' && value.insertPosition !== 'prepend') return null;
	if (value.openSelector !== undefined && !isText(value.openSelector)) return null;
	if (
		value.openNth !== undefined &&
		(typeof value.openNth !== 'number' || !Number.isSafeInteger(value.openNth) || value.openNth < 0 || value.openNth >= 20)
	) {
		return null;
	}
	if (value.itemNameSelector !== undefined && !isText(value.itemNameSelector)) return null;
	if (
		value.headerChildIndex !== undefined &&
		(typeof value.headerChildIndex !== 'number' ||
			!Number.isSafeInteger(value.headerChildIndex) ||
			value.headerChildIndex < 0 ||
			value.headerChildIndex >= 10)
	) {
		return null;
	}
	if (value.modalSelector !== undefined && !isText(value.modalSelector)) return null;
	if (value.defaultValuePattern !== undefined) {
		if (typeof value.defaultValuePattern !== 'string' || !isSafeRegexPattern(value.defaultValuePattern)) return null;
	}
	if (value.removeInRow !== undefined && typeof value.removeInRow !== 'boolean') return null;
	if (value.undoManual !== undefined && typeof value.undoManual !== 'boolean') return null;

	if (value.layout === 'accordion' && (!expand || !collapse)) return null;
	if (value.layout === 'modal' && (!isText(value.modalSelector) || !modalConfirm || !modalCancel)) return null;

	if (!Array.isArray(value.fields) || value.fields.length === 0 || value.fields.length > MAX_COLLECTION_FIELDS) {
		return null;
	}
	const fields: CollectionFieldSpec[] = [];
	for (const rawField of value.fields) {
		const parsed = parseFieldSpec(rawField);
		if (!parsed) return null;
		fields.push(parsed);
	}

	if (!isRecord(value.limits)) return null;
	const rawMax = value.limits.maxItems;
	let maxItems: number | null;
	if (rawMax === null) maxItems = null;
	else if (typeof rawMax === 'number' && Number.isSafeInteger(rawMax) && rawMax > 0) maxItems = rawMax;
	else return null;

	return {
		layout: value.layout,
		...(typeof value.readOnlyUrlPattern === 'string' ? { readOnlyUrlPattern: value.readOnlyUrlPattern } : {}),
		rootSelector: value.rootSelector,
		add,
		rowSelector: value.rowSelector,
		...(typeof value.rowMarkerSelector === 'string' ? { rowMarkerSelector: value.rowMarkerSelector } : {}),
		...(value.insertPosition ? { insertPosition: value.insertPosition } : {}),
		...(typeof value.openSelector === 'string' ? { openSelector: value.openSelector } : {}),
		...(typeof value.openNth === 'number' ? { openNth: value.openNth } : {}),
		...(openMarker ? { openMarker } : {}),
		...(typeof value.itemNameSelector === 'string' ? { itemNameSelector: value.itemNameSelector } : {}),
		...(typeof value.headerChildIndex === 'number' ? { headerChildIndex: value.headerChildIndex } : {}),
		...(expand ? { expand } : {}),
		...(collapse ? { collapse } : {}),
		...(typeof value.modalSelector === 'string' ? { modalSelector: value.modalSelector } : {}),
		...(modalConfirm ? { modalConfirm } : {}),
		...(modalCancel ? { modalCancel } : {}),
		...(editButton ? { editButton } : {}),
		...(tabLandmark ? { tabLandmark } : {}),
		fields,
		...(typeof value.defaultValuePattern === 'string' ? { defaultValuePattern: value.defaultValuePattern } : {}),
		remove,
		...(typeof value.removeInRow === 'boolean' ? { removeInRow: value.removeInRow } : {}),
		...(removeMenu ? { removeMenu } : {}),
		...(typeof dialogSelector === 'string' && dialogConfirm ? { dialogSelector, dialogConfirm } : {}),
		...(typeof value.undoManual === 'boolean' ? { undoManual: value.undoManual } : {}),
		limits: { maxItems },
	};
}

export function allCollectionRules(map: PlatformFormMap): ResolvedCollectionRule[] {
	const out: ResolvedCollectionRule[] = [];
	for (const tab of map.tabs) {
		for (const rule of tab.fields) {
			if (rule.kind !== 'collection') continue;
			const collection = parseCollectionMap(rule.collection);
			if (!collection) continue;
			out.push({ key: rule.key, label: rule.label, tabId: tab.id, tabLabel: tab.label, rule, collection });
		}
	}
	return out;
}

export function collectionRulesForTab(map: PlatformFormMap, tabId: string | null): ResolvedCollectionRule[] {
	return allCollectionRules(map).filter((item) => tabId === null || item.tabId === tabId);
}

function isElementVisible(doc: DocumentLike, el: ElementLike): boolean {
	const inlineStyle = el.getAttribute('style') ?? '';
	if (/display\s*:\s*none|visibility\s*:\s*hidden/i.test(inlineStyle)) return false;
	const computed = doc.defaultView?.getComputedStyle?.(el);
	if (computed && (computed.display === 'none' || computed.visibility === 'hidden')) return false;
	return true;
}

function nthMatch(scope: ElementLike, selector: string, nth: number): ElementLike | null {
	return all(scope, selector)[nth] ?? null;
}

function findReadableFieldElement(scope: ElementLike, spec: CollectionFieldSpec): ElementLike | null {
	const idx = spec.nth ?? 0;
	if (spec.readSelector) {
		const el = nthMatch(scope, spec.readSelector, idx);
		if (el) return el;
	}
	return nthMatch(scope, spec.selector, idx) ?? (spec.fallbackSelector ? nthMatch(scope, spec.fallbackSelector, idx) : null);
}

function findWritableFieldElement(scope: ElementLike, spec: CollectionFieldSpec): ElementLike | null {
	const idx = spec.nth ?? 0;
	return nthMatch(scope, spec.selector, idx) ?? (spec.fallbackSelector ? nthMatch(scope, spec.fallbackSelector, idx) : null);
}

function normalizeNewlines(value: string): string {
	return value.replace(/\r\n/g, '\n');
}

function readFieldValue(scope: ElementLike, spec: CollectionFieldSpec): string | undefined {
	const el = findReadableFieldElement(scope, spec);
	if (!el) return undefined;
	const tag = el.tagName.toUpperCase();
	if (FORBIDDEN_READ_TAGS.has(tag)) return undefined;
	if (tag === 'INPUT' && !isReadableFor(el, 'text')) return undefined;
	let raw = normalizeNewlines(readWritableText(el));
	if (spec.stripSelector && tag !== 'INPUT' && tag !== 'TEXTAREA') {
		for (const stripped of all(el, spec.stripSelector)) {
			const stripTxt = stripped.textContent ?? '';
			if (stripTxt && raw.includes(stripTxt)) raw = raw.replace(stripTxt, '');
		}
	}
	return spec.preserveWhitespace ? raw : raw.trim();
}

function clampByCodePoints(value: string, maxLength: number): { text: string; truncated: boolean } {
	const chars = Array.from(value);
	if (chars.length <= maxLength) return { text: value, truncated: false };
	return { text: chars.slice(0, maxLength).join(''), truncated: true };
}

function isAcceptedSanitization(beforeNorm: string, expected: string, curNorm: string): boolean {
	if (!expected || !curNorm || curNorm === beforeNorm) return false;
	if (curNorm === expected.replace(/^\/+/, '')) return true;
	if (curNorm.replace(/\s+/g, '') === expected.replace(/\s+/g, '')) return true;
	const expectedChars = Array.from(expected).length;
	const curChars = Array.from(curNorm).length;
	return curChars >= Math.ceil(expectedChars * 0.5) && expected.startsWith(curNorm);
}

function itemFingerprint(item: ExtensionCollectionItem, fields: readonly CollectionFieldSpec[]): string {
	const parts = fields.map((field) => {
		const val = item[field.key];
		return typeof val === 'string' ? normalizeNewlines(val).trim() : '';
	});
	return parts.some((part) => part.length > 0) ? parts.join('\x1f') : '';
}

class CollectionRowsDriver {
	private readonly defaultPattern: RegExp | null;
	private assumedOpenIndex: number | null = null;

	constructor(
		private readonly doc: DocumentLike,
		private readonly map: PlatformFormMap,
		private readonly key: string,
		private readonly label: string,
		private readonly col: CollectionRowsMap,
		private readonly timing: RowTiming,
	) {
		this.defaultPattern = col.defaultValuePattern ? new RegExp(col.defaultValuePattern) : null;
	}

	private waitFor<T>(probe: () => T | null): Promise<T | null> {
		return waitFor(this.timing, probe);
	}

	private press(el: ElementLike | null, checkText = true, root?: ElementLike | null, options?: PressOptions): boolean {
		return pressRowButton(this.doc, this.map, el, checkText, root, options);
	}

	private hasAnyItemMarker(el: ElementLike): boolean {
		return first(el, this.col.rowMarkerSelector ?? this.col.rowSelector) !== null;
	}

	root(): ElementLike | null {
		if (this.col.layout === 'editor') {
			return findRootFromAddButton(
				this.doc,
				this.col.rootSelector,
				this.col.add,
				(el) => {
					if (!this.hasAnyItemMarker(el)) return 0;
					return this.col.fields.some((f) => findWritableFieldElement(el, f) !== null) ? 2 : 1;
				},
				this.col.tabLandmark,
				2,
			);
		}
		return findRootFromAddButton(
			this.doc,
			this.col.rootSelector,
			this.col.add,
			(el) => this.hasAnyItemMarker(el),
			this.col.tabLandmark,
		);
	}

	private isMarkerAt(index: number): boolean {
		const marker = this.col.openMarker;
		if (!marker) return true;
		const root = this.root();
		if (!root) return false;
		const items = this.items(root);
		const idx = items.findIndex((item) => findButton(item, marker) !== null);
		return idx === index;
	}

	private headerScope(card: ElementLike): ElementLike {
		const idx = this.col.headerChildIndex;
		return idx !== undefined ? (card.children?.[idx] ?? card) : card;
	}

	private resolveOpenTarget(item: ElementLike): ElementLike | null {
		const { openSelector, openNth } = this.col;
		if (openSelector === 'self') return item;
		if (openSelector) return all(item, openSelector)[openNth ?? 0] ?? null;
		return findButton(item, { selector: 'button', nth: openNth ?? 0 });
	}

	private isExpanded(card: ElementLike): boolean {
		return this.col.fields.some((f) => findWritableFieldElement(card, f) !== null);
	}

	private findMarkerRow(root: ElementLike, marker: ElementLike): ElementLike | null {
		const { col } = this;
		const needDivRemove = col.rowSelector === 'div' && col.removeInRow !== false;
		let fallback: ElementLike | null = null;
		for (let node: ElementLike | null = marker; node && node !== root; node = node.parentElement) {
			if (!matches(node, col.rowSelector)) continue;
			if (
				col.layout === 'modal' &&
				!(
					(col.editButton && findButton(node, col.editButton) !== null) ||
					col.fields.some((f) => findReadableFieldElement(node, f) !== null)
				)
			) {
				continue;
			}
			if (needDivRemove) {
				if (fallback && col.rowMarkerSelector && all(node, col.rowMarkerSelector).length > 1) break;
				if (!fallback) fallback = node;
				if (findButton(node, col.remove) !== null) return node;
				continue;
			}
			return node;
		}
		return fallback;
	}

	private items(root: ElementLike): ElementLike[] {
		const { col } = this;
		if (col.rowMarkerSelector) {
			const seen = new Set<ElementLike>();
			const out: ElementLike[] = [];
			for (const marker of all(root, col.rowMarkerSelector)) {
				const row = this.findMarkerRow(root, marker);
				if (row && !seen.has(row)) {
					seen.add(row);
					out.push(row);
				}
			}
			return out;
		}
		if (col.layout === 'editor') {
			return all(root, col.rowSelector).filter((el) => this.resolveOpenTarget(el) !== null);
		}
		if (col.layout === 'accordion') {
			const candidates = all(root, col.rowSelector).filter((el) => {
				const header = this.headerScope(el);
				return (
					(col.expand ? findButton(header, col.expand) !== null : false) ||
					(col.collapse ? findButton(header, col.collapse) !== null : false)
				);
			});
			return innermostElements(root, candidates);
		}
		if (col.layout === 'modal') {
			const candidates = all(root, col.rowSelector).filter(
				(el) =>
					Boolean(col.editButton && findButton(el, col.editButton) !== null) ||
					col.fields.some((f) => findReadableFieldElement(el, f) !== null),
			);
			return innermostElements(root, candidates);
		}
		const candidates = all(root, col.rowSelector).filter((el) =>
			col.fields.every((f) => findWritableFieldElement(el, f) !== null),
		);
		return innermostElements(root, candidates);
	}

	private count(): number | null {
		const root = this.root();
		return root ? this.items(root).length : null;
	}

	private itemName(item: ElementLike): string {
		const target = this.resolveOpenTarget(item) ?? item;
		if (this.col.itemNameSelector) {
			const nameEl = first(target, this.col.itemNameSelector);
			if (nameEl) return textOf(nameEl);
		}
		return textOf(target);
	}

	private openIndex(): number | null {
		const root = this.root();
		if (!root) return null;
		const items = this.items(root);
		if (this.col.openMarker) {
			const marker = this.col.openMarker;
			const idx = items.findIndex((item) => findButton(item, marker) !== null);
			if (idx < 0) return null;
			const firstField = this.col.fields[0];
			if (firstField && this.col.itemNameSelector) {
				const box = findWritableFieldElement(root, firstField);
				const name = this.itemName(items[idx]);
				if (box && name) {
					const boxVal = readWritableText(box).trim();
					const matchesName =
						boxVal === name ||
						(boxVal !== '' && name === `/${boxVal}`) ||
						(boxVal === '' && matchesSafeRegex(this.defaultPattern, name));
					if (!matchesName) return null;
				}
			}
			return idx;
		}
		if (this.assumedOpenIndex !== null && this.assumedOpenIndex >= 0 && this.assumedOpenIndex < items.length) {
			if (this.col.fields.some((f) => findWritableFieldElement(root, f) !== null)) return this.assumedOpenIndex;
		}
		return null;
	}

	private scope(index: number): ElementLike | null {
		const root = this.root();
		if (!root) return null;
		return this.col.layout === 'editor' ? root : (this.items(root)[index] ?? null);
	}

	private async open(index: number): Promise<boolean> {
		if (this.col.layout === 'inline' || this.col.layout === 'modal') return this.scope(index) !== null;
		if (this.col.layout === 'accordion') {
			const initRoot = this.root();
			const beforeCount = initRoot ? this.items(initRoot).length : null;
			const card = initRoot ? (this.items(initRoot)[index] ?? null) : null;
			if (!card || beforeCount === null) return false;
			if (this.isExpanded(card)) return true;
			const expand = this.col.expand ? findButton(this.headerScope(card), this.col.expand) : null;
			if (!this.press(expand)) return false;
			return (
				(await this.waitFor(() => {
					const currentCount = this.count();
					if (currentCount === null || currentCount < beforeCount) return null;
					const now = this.scope(index);
					return now && this.isExpanded(now) ? true : null;
				})) !== null
			);
		}
		if (this.openIndex() === index) return true;
		const root = this.root();
		const item = root ? this.items(root)[index] : undefined;
		const openTarget = item ? this.resolveOpenTarget(item) : null;
		if (!item || !openTarget || !this.press(openTarget, false, root)) return false;
		if (this.col.openMarker) {
			return (await this.waitFor(() => (this.openIndex() === index ? true : null))) !== null;
		}
		const panelReady = await this.waitFor(() => {
			const now = this.root();
			return now && this.col.fields.some((f) => findWritableFieldElement(now, f) !== null) ? true : null;
		});
		if (panelReady === null) return false;
		await sleep(this.timing.pollMs);
		this.assumedOpenIndex = index;
		return true;
	}

	private async close(index: number): Promise<boolean> {
		if (this.col.layout !== 'accordion') return true;
		const card = this.scope(index);
		if (!card || !this.isExpanded(card)) return true;
		const collapse = this.col.collapse ? findButton(this.headerScope(card), this.col.collapse) : null;
		if (!this.press(collapse)) return false;
		return (
			(await this.waitFor(() => {
				const now = this.scope(index);
				return now && !this.isExpanded(now) ? true : null;
			})) !== null
		);
	}

	private readScopeItem(scope: ElementLike): ExtensionCollectionItem {
		const out: ExtensionCollectionItem = {};
		for (const field of this.col.fields) {
			const val = readFieldValue(scope, field);
			if (val === undefined) continue;
			if (matchesSafeRegex(this.defaultPattern, val)) {
				out[field.key] = '';
			} else {
				out[field.key] = val;
			}
		}
		return out;
	}

	private isItemBlank(item: ExtensionCollectionItem): boolean {
		return this.col.fields.every((f) => {
			const v = item[f.key];
			return typeof v !== 'string' || v.trim() === '' || matchesSafeRegex(this.defaultPattern, v.trim());
		});
	}

	/** Never falls back to `tabLandmark`: only clicks `col.add`. */
	private findAddControl(root: ElementLike): ElementLike | null {
		return findButton(root, this.col.add);
	}

	private activeModal(existing?: Set<ElementLike>): ElementLike | null {
		if (!this.col.modalSelector) return null;
		for (const modal of all(this.doc, this.col.modalSelector)) {
			if (existing && existing.has(modal)) continue;
			if (!isElementVisible(this.doc, modal)) continue;
			if (this.col.fields.some((f) => findWritableFieldElement(modal, f) !== null)) return modal;
		}
		return null;
	}

	private async closeModal(modal: ElementLike): Promise<void> {
		if (!this.col.modalCancel) return;
		const btn = findButton(modal, this.col.modalCancel);
		if (!this.press(btn)) return;
		await this.waitFor(() => {
			const stillOpen = all(this.doc, this.col.modalSelector!).some(
				(el) => el === modal && isElementVisible(this.doc, el),
			);
			return stillOpen ? null : true;
		});
	}

	private hasUnmatchedRowEvidence(root: ElementLike): boolean {
		const { col } = this;
		const hasNamedButton = (btn?: LorebookRowsButton): btn is LorebookRowsButton =>
			Boolean(btn && (btn.text || btn.textContains || btn.ariaLabel || btn.ariaLabelEndsWith));
		const isSpecificSelector = (sel: string) => {
			const trimmed = sel.trim().toLowerCase();
			return trimmed !== 'div' && trimmed !== 'input' && trimmed !== 'textarea';
		};
		const isSpecificRowSelector =
			col.rowSelector !== 'div' && col.rowSelector !== 'li' && !col.rowSelector.includes('[class');
		if (col.rowMarkerSelector && first(root, col.rowMarkerSelector) !== null) return true;
		if (isSpecificRowSelector && first(root, col.rowSelector) !== null) return true;
		if (
			(col.layout === 'inline' || col.layout === 'accordion') &&
			col.fields.some((f) => findReadableFieldElement(root, f) !== null)
		) {
			return true;
		}
		if (col.removeInRow !== false && hasNamedButton(col.remove) && findButton(root, col.remove) !== null) {
			return true;
		}
		if (
			(hasNamedButton(col.removeMenu) && findButton(root, col.removeMenu) !== null) ||
			(hasNamedButton(col.editButton) && findButton(root, col.editButton) !== null)
		) {
			return true;
		}
		if (root.tagName.toUpperCase() === 'DIV') {
			let container: ElementLike | null = null;
			for (let node = root.parentElement; node; node = node.parentElement) {
				const tag = node.tagName.toUpperCase();
				if (tag === 'SECTION' || tag === 'FORM' || tag === 'MAIN') {
					container = node;
					break;
				}
			}
			if (container) {
				if (col.rowMarkerSelector && first(container, col.rowMarkerSelector) !== null) return true;
				if (
					(col.layout === 'inline' || col.layout === 'accordion') &&
					col.fields.some((f) => isSpecificSelector(f.selector) && first(container!, f.selector) !== null)
				) {
					return true;
				}
				if (col.removeMenu?.ariaLabel && findButton(container, col.removeMenu) !== null) return true;
				if (col.editButton?.ariaLabel && findButton(container, col.editButton) !== null) return true;
			}
		}
		return false;
	}

	async read(
		full: boolean,
	): Promise<{ items: ExtensionCollectionItem[]; count: number; blanks: number[]; confirmedEmpty: boolean } | null> {
		const root = this.root();
		if (!root) return null;
		const rows = this.items(root);
		const confirmedEmpty = rows.length === 0 && !this.hasUnmatchedRowEvidence(root);
		if (this.col.layout === 'inline') {
			const blanks: number[] = [];
			const items: ExtensionCollectionItem[] = [];
			for (const [index, row] of rows.entries()) {
				const parsed = this.readScopeItem(row);
				if (this.isItemBlank(parsed)) blanks.push(index);
				else items.push(parsed);
			}
			return { items, count: items.length, blanks, confirmedEmpty };
		}
		if (this.col.layout === 'accordion') {
			const expandedBlanks: number[] = [];
			for (const [index, card] of rows.entries()) {
				if (this.isExpanded(card) && this.isItemBlank(this.readScopeItem(card))) expandedBlanks.push(index);
			}
			if (!full) return { items: [], count: rows.length - expandedBlanks.length, blanks: expandedBlanks, confirmedEmpty };
			const items: ExtensionCollectionItem[] = [];
			const blanks: number[] = [];
			for (let index = 0; index < rows.length; index += 1) {
				const card = this.scope(index);
				if (!card) return null;
				const wasExpanded = this.isExpanded(card);
				if (!(await this.open(index))) return null;
				const current = this.scope(index);
				if (!current) return null;
				const parsed = this.readScopeItem(current);
				if (this.isItemBlank(parsed)) blanks.push(index);
				else items.push(parsed);
				if (!wasExpanded) await this.close(index);
			}
			return { items, count: items.length, blanks, confirmedEmpty };
		}
		if (this.col.layout === 'modal') {
			if (!full) return { items: [], count: rows.length, blanks: [], confirmedEmpty };
			if (this.activeModal()) return null;
			const items: ExtensionCollectionItem[] = [];
			for (let index = 0; index < rows.length; index += 1) {
				const row = this.scope(index);
				if (!row) return null;
				if (!this.col.editButton) {
					const parsed = this.readScopeItem(row);
					if (!this.isItemBlank(parsed)) items.push(parsed);
					continue;
				}
				const editBtn = findButton(row, this.col.editButton);
				if (!editBtn) {
					const parsed = this.readScopeItem(row);
					if (!this.isItemBlank(parsed)) items.push(parsed);
					continue;
				}
				const beforeModals = new Set(
					this.col.modalSelector
						? all(this.doc, this.col.modalSelector).filter((m) => isElementVisible(this.doc, m))
						: [],
				);
				if (!this.press(editBtn, true, row)) return null;
				const modal = await this.waitFor(() => this.activeModal(beforeModals));
				if (!modal) return null;
				const parsed = this.readScopeItem(modal);
				await this.closeModal(modal);
				if (!this.isItemBlank(parsed)) items.push(parsed);
			}
			return { items, count: items.length, blanks: [], confirmedEmpty };
		}
		// 'editor'
		if (!full) {
			const blanks: number[] = [];
			for (const [index, row] of rows.entries()) {
				const name = this.itemName(row);
				if (matchesSafeRegex(this.defaultPattern, name)) blanks.push(index);
			}
			return { items: [], count: rows.length - blanks.length, blanks, confirmedEmpty };
		}
		const was = this.openIndex();
		const items: ExtensionCollectionItem[] = [];
		const blanks: number[] = [];
		for (let index = 0; index < rows.length; index += 1) {
			if (!(await this.open(index))) return null;
			const panel = this.root();
			if (!panel) return null;
			const parsed = this.readScopeItem(panel);
			if (this.isItemBlank(parsed)) blanks.push(index);
			else items.push(parsed);
		}
		if (was !== null) await this.open(was);
		return { items, count: items.length, blanks, confirmedEmpty };
	}

	private async addRow(): Promise<number | null> {
		const root = this.root();
		const before = root ? this.items(root).length : null;
		if (before === null || !root) return null;
		const addBtn = this.findAddControl(root);
		if (!this.press(addBtn, true, root, { pointerDown: this.col.add.pointerDown })) return null;
		const newIndex = await this.waitFor(() => {
			if (this.count() !== before + 1) return null;
			if (this.col.layout === 'editor') {
				const detected = this.col.openMarker ? this.openIndex() : null;
				if (detected !== null) return detected;
				return this.col.insertPosition === 'prepend' ? 0 : before;
			}
			return this.col.insertPosition === 'prepend' ? 0 : before;
		});
		if (newIndex !== null && this.col.layout === 'editor') {
			this.assumedOpenIndex = this.col.openMarker ? newIndex : null;
		}
		return newIndex;
	}

	private async writeScope(
		scopeRef: () => ElementLike | null,
		item: ExtensionCollectionItem,
		verifyStillOpen?: () => boolean,
	): Promise<{ ok: boolean; writtenCount: number; truncatedFields: number }> {
		let writtenCount = 0;
		let truncatedFields = 0;
		for (const field of this.col.fields) {
			if (verifyStillOpen && !verifyStillOpen()) return { ok: false, writtenCount, truncatedFields };
			const raw = item[field.key];
			if (raw === undefined) continue;
			const normalized = normalizeNewlines(raw);
			const el = () => {
				const s = scopeRef();
				return s ? findWritableFieldElement(s, field) : null;
			};
			const target = await this.waitFor(el);
			if (!target) continue;
			if (matchesSafeRegex(this.defaultPattern, normalized)) continue;
			const clampedResult = field.maxLength ? clampByCodePoints(normalized, field.maxLength) : { text: normalized, truncated: false };
			const clamped = clampedResult.text;
			if (clampedResult.truncated) truncatedFields += 1;
			const isEditable = target.getAttribute('contenteditable') === 'true';
			const expected = field.preserveWhitespace ? clamped : clamped.trim();
			if (isEditable) await sleep(this.timing.pollMs);
			if (verifyStillOpen && !verifyStillOpen()) return { ok: false, writtenCount, truncatedFields };
			const freshTarget = el() ?? target;
			const before = normalizeNewlines(readWritableText(freshTarget));
			const beforeNorm = field.preserveWhitespace ? before : before.trim();
			if (before !== clamped) {
				setElementValueReactSafe(this.doc, freshTarget, clamped);
			}
			const exactProbe = (): true | null => {
				if (verifyStillOpen && !verifyStillOpen()) return null;
				const now = el();
				if (!now) return null;
				const current = normalizeNewlines(readWritableText(now));
				return (field.preserveWhitespace ? current : current.trim()) === expected ? true : null;
			};
			let ok: true | null = null;
			if (isEditable) {
				const settleMs = this.timing.pollMs >= 20 ? 80 : this.timing.pollMs * 2;
				await sleep(settleMs);
				const settled = el();
				if (settled && (!verifyStillOpen || verifyStillOpen())) {
					const cur = normalizeNewlines(readWritableText(settled));
					if ((field.preserveWhitespace ? cur : cur.trim()) !== expected) {
						setElementValueReactSafe(this.doc, settled, clamped);
						await sleep(settleMs);
					}
				}
				ok = await this.waitFor(exactProbe);
			} else {
				const sanitizeSettleMs = Math.min(this.timing.timeoutMs, Math.max(150, this.timing.pollMs * 3));
				ok = await waitFor({ timeoutMs: sanitizeSettleMs, pollMs: this.timing.pollMs }, exactProbe);
				if (ok === null && (!verifyStillOpen || verifyStillOpen())) {
					const now = el();
					if (now) {
						const cur = normalizeNewlines(readWritableText(now));
						const curNorm = field.preserveWhitespace ? cur : cur.trim();
						if (isAcceptedSanitization(beforeNorm, expected, curNorm)) {
							ok = true;
						}
					}
					if (ok === null) {
						const remainingMs = Math.max(0, this.timing.timeoutMs - sanitizeSettleMs);
						if (remainingMs > 0) {
							ok = await waitFor({ timeoutMs: remainingMs, pollMs: this.timing.pollMs }, exactProbe);
						}
					}
				}
			}
			if (ok === null) return { ok: false, writtenCount, truncatedFields };
			writtenCount += 1;
		}
		if (writtenCount === 0) return { ok: false, writtenCount: 0, truncatedFields };
		return { ok: true, writtenCount, truncatedFields };
	}

	private async writeModalItem(
		item: ExtensionCollectionItem,
	): Promise<{ outcome: 'written' | 'manual_saved_work' | 'stopped'; truncatedFields: number }> {
		const root = this.root();
		if (!root) return { outcome: 'stopped', truncatedFields: 0 };
		const addBtn = this.findAddControl(root);
		const beforeModals = new Set(
			this.col.modalSelector
				? all(this.doc, this.col.modalSelector).filter((m) => isElementVisible(this.doc, m))
				: [],
		);
		const beforeCount = this.count();
		if (beforeCount === null || !this.press(addBtn, true, root, { pointerDown: this.col.add.pointerDown })) {
			return { outcome: 'stopped', truncatedFields: 0 };
		}
		const modal = await this.waitFor(() => this.activeModal(beforeModals));
		if (!modal) return { outcome: 'stopped', truncatedFields: 0 };
		const confirmBtn = findButton(modal, this.col.modalConfirm!);
		if (!confirmBtn) {
			await this.closeModal(modal);
			return { outcome: 'manual_saved_work', truncatedFields: 0 };
		}
		const writeRes = await this.writeScope(() => modal, item, () => isElementVisible(this.doc, modal));
		if (!writeRes.ok) {
			await this.closeModal(modal);
			return { outcome: 'stopped', truncatedFields: writeRes.truncatedFields };
		}
		await sleep(0);
		if (!this.press(confirmBtn)) {
			await this.closeModal(modal);
			return { outcome: 'stopped', truncatedFields: writeRes.truncatedFields };
		}
		const grown = await this.waitFor(() => (this.count() === beforeCount + 1 ? true : null));
		if (grown === null) {
			await this.closeModal(modal);
			return { outcome: 'stopped', truncatedFields: writeRes.truncatedFields };
		}
		await sleep(this.timing.pollMs);
		return { outcome: 'written', truncatedFields: writeRes.truncatedFields };
	}

	private fillResult(
		status: CollectionFillResult['status'],
		applied: number,
		skipped: number,
		left: number,
		reason?: CollectionFillResult['reason'],
		truncated = 0,
	): CollectionFillResult {
		return {
			key: this.key,
			label: this.label,
			status,
			...(reason ? { reason } : {}),
			applied,
			skipped,
			left,
			...(truncated > 0 ? { truncated } : {}),
		};
	}

	async write(items: readonly ExtensionCollectionItem[]): Promise<CollectionWrite> {
		const incoming = items.filter((item) => !this.isItemBlank(item));
		if (incoming.length === 0) {
			return { result: this.fillResult('skipped', 0, 0, 0), added: [] };
		}
		const snapshot = await this.read(false);
		if (!snapshot) {
			return { result: this.fillResult('manual', 0, 0, incoming.length, 'no_bridge'), added: [] };
		}
		const room =
			this.col.limits.maxItems !== null
				? Math.max(0, this.col.limits.maxItems - snapshot.count)
				: incoming.length;
		const toWrite = incoming.slice(0, room);
		const skipped = incoming.length - toWrite.length;
		if (toWrite.length === 0) {
			return { result: this.fillResult('written', 0, skipped, 0), added: [] };
		}

		const added: AddedCollectionItem[] = [];
		let applied = 0;
		let truncated = 0;

		if (this.col.layout === 'modal') {
			for (const item of toWrite) {
				const { outcome, truncatedFields } = await this.writeModalItem(item);
				truncated += truncatedFields;
				if (outcome === 'manual_saved_work') {
					return { result: this.fillResult('manual', 0, 0, incoming.length, 'saved_work', truncated), added };
				}
				if (outcome !== 'written') break;
				const idx = this.col.insertPosition === 'prepend' ? 0 : (this.count() ?? 1) - 1;
				if (this.col.insertPosition === 'prepend') {
					for (const prev of added) prev.index += 1;
				}
				added.push({ index: Math.max(0, idx), fingerprint: itemFingerprint(item, this.col.fields) });
				applied += 1;
			}
			const left = toWrite.length - applied;
			return {
				result: this.fillResult(left > 0 ? 'stopped' : 'written', applied, skipped, left, undefined, truncated),
				added,
			};
		}

		const blanks: number[] = [];
		if (this.col.layout === 'inline') {
			blanks.push(...snapshot.blanks);
		} else if (this.col.layout === 'accordion' || this.col.layout === 'editor') {
			for (const candidate of snapshot.blanks) {
				if (await this.open(candidate)) {
					const s = this.scope(candidate);
					if (s && this.isItemBlank(this.readScopeItem(s))) blanks.push(candidate);
				}
			}
		}

		for (const item of toWrite) {
			const reused = blanks.shift();
			let index: number | null;
			if (reused !== undefined) {
				index = reused;
			} else {
				index = await this.addRow();
				if (index !== null && this.col.insertPosition === 'prepend') {
					for (const prev of added) prev.index += 1;
					for (let i = 0; i < blanks.length; i += 1) blanks[i] += 1;
				}
			}
			if (index === null) break;
			if (!(await this.open(index))) break;
			if (this.col.layout === 'editor' && !this.col.openMarker) {
				const openedScope = this.scope(index);
				if (!openedScope || !this.isItemBlank(this.readScopeItem(openedScope))) break;
			}
			const verifyStillOpen =
				this.col.layout === 'editor' && this.col.openMarker ? () => this.isMarkerAt(index!) : undefined;
			const writeRes = await this.writeScope(() => this.scope(index!), item, verifyStillOpen);
			truncated += writeRes.truncatedFields;
			if (!writeRes.ok) break;
			const committedScope = this.scope(index);
			const committed = committedScope ? this.readScopeItem(committedScope) : item;
			added.push({ index, fingerprint: itemFingerprint(committed, this.col.fields) });
			applied += 1;
		}
		const left = toWrite.length - applied;
		return {
			result: this.fillResult(left > 0 ? 'stopped' : 'written', applied, skipped, left, undefined, truncated),
			added,
		};
	}

	private findRemoveTarget(rowIndex: number, root: ElementLike): { btn: ElementLike | null; removeScope: ElementLike } | null {
		const rowEl = this.items(root)[rowIndex];
		if (this.col.removeInRow !== false) {
			if (!rowEl) return null;
			const btn = findButton(this.headerScope(rowEl), this.col.remove) ?? findButton(rowEl, this.col.remove);
			return { btn, removeScope: rowEl };
		}
		const rows = this.items(root);
		const candidates = all(root, this.col.remove.selector ?? 'button').filter(
			(el) => matchesButtonDescriptor(el, this.col.remove) && !rows.some((r) => contains(r, el)),
		);
		return { btn: candidates[this.col.remove.nth ?? 0] ?? null, removeScope: root };
	}

	private async remove(row: AddedCollectionItem): Promise<boolean> {
		if (this.col.layout === 'editor') this.assumedOpenIndex = -1;
		if (!(await this.open(row.index))) return false;
		const root = this.root();
		if (!root) return false;
		const items = this.items(root);
		const scope = this.col.layout === 'editor' ? root : (items[row.index] ?? null);
		const before = items.length;
		if (!scope) return false;
		if (!this.col.editButton) {
			if (!row.fingerprint) return false;
			const current = this.readScopeItem(scope);
			if (itemFingerprint(current, this.col.fields) !== row.fingerprint) return false;
		}
		const target = this.findRemoveTarget(row.index, root);
		if (!target) return false;
		return executeRowRemoval({
			doc: this.doc,
			map: this.map,
			timing: this.timing,
			beforeCount: before,
			countNow: () => this.count(),
			removeBtn: target.btn,
			removeScope: target.removeScope,
			removePointerDown: this.col.remove.pointerDown,
			removeMenu: this.col.removeMenu,
			dialogSelector: this.col.dialogSelector,
			dialogConfirm: this.col.dialogConfirm,
		});
	}

	async undo(added: readonly AddedCollectionItem[]): Promise<CollectionUndo> {
		if (this.col.undoManual) {
			return { key: this.key, removed: 0, left: added.length, manual: true };
		}
		const ordered = [...added].sort((a, b) => b.index - a.index);
		let removed = 0;
		for (const row of ordered) {
			if (!(await this.remove(row))) break;
			removed += 1;
		}
		return { key: this.key, removed, left: ordered.length - removed };
	}
}

export interface CollectionRows {
	inspect(): Promise<PageCollectionState>;
	read(full: boolean): Promise<{ state: PageCollectionState; items: ExtensionCollectionItem[] }>;
	write(items: readonly ExtensionCollectionItem[]): Promise<CollectionWrite>;
	undo(added: readonly AddedCollectionItem[]): Promise<CollectionUndo>;
}

/**
 * Drives one structured collection rule on the page, checking whether its tab is active so multi-tab pages never
 * read or click controls outside the open tab.
 */
export function collectionRows(
	doc: DocumentLike,
	url: string,
	map: PlatformFormMap,
	resolved: ResolvedCollectionRule,
	timing: RowTiming = ROW_TIMING,
): CollectionRows {
	const { key, label, tabId, tabLabel, collection } = resolved;
	const driver = new CollectionRowsDriver(doc, map, key, label, collection, timing);
	let readOnly = false;
	if (collection.readOnlyUrlPattern) {
		try {
			readOnly = globMatches(collection.readOnlyUrlPattern, new URL(url).pathname);
		} catch {
			readOnly = false;
		}
	}
	const where = (): 'tab' | 'other' | 'unknown' => {
		const active = detectActiveTab(doc, url, map);
		if (active?.id === tabId) return 'tab';
		return active ? 'other' : 'unknown';
	};
	const multiTab = tabsForUrl(url, map).length > 1;
	const baseState = (
		count: number,
		supported: boolean,
		closedTab?: boolean,
		confirmedEmpty?: boolean,
	): PageCollectionState => ({
		key,
		label,
		tabId,
		tabLabel,
		supported,
		...(closedTab ? { closedTab: true } : {}),
		...(readOnly ? { readOnly: true } : {}),
		...(confirmedEmpty ? { confirmedEmpty: true } : {}),
		count,
		maxItems: collection.limits.maxItems,
	});
	return {
		async inspect() {
			const at = where();
			if (at === 'other' || (at === 'unknown' && multiTab)) return baseState(0, false, true);
			const read = await driver.read(false);
			if (read) return baseState(read.count, true);
			return baseState(0, false, at !== 'tab');
		},
		async read(full) {
			const at = where();
			if (at === 'other' || (at === 'unknown' && multiTab)) {
				return { state: baseState(0, false, true), items: [] };
			}
			const read = await driver.read(full);
			if (read) {
				const confirmedEmpty = at === 'tab' && !readOnly && read.confirmedEmpty;
				return { state: baseState(read.count, true, undefined, confirmedEmpty), items: read.items };
			}
			return { state: baseState(0, false, at !== 'tab'), items: [] };
		},
		async write(items) {
			if (items.length === 0) return { result: { key, label, status: 'skipped', applied: 0, skipped: 0, left: 0 }, added: [] };
			if (readOnly) {
				return {
					result: { key, label, status: 'manual', reason: 'saved_work', applied: 0, skipped: 0, left: items.length },
					added: [],
				};
			}
			const at = where();
			if (at === 'other') {
				return {
					result: { key, label, status: 'manual', reason: 'closed_tab', applied: 0, skipped: 0, left: items.length },
					added: [],
				};
			}
			if (at === 'unknown' && tabsForUrl(url, map).length > 1) {
				return {
					result: { key, label, status: 'manual', reason: 'no_bridge', applied: 0, skipped: 0, left: items.length },
					added: [],
				};
			}
			return driver.write(items);
		},
		async undo(added) {
			if (added.length === 0) return { key, removed: 0, left: 0 };
			if (where() === 'other') return { key, removed: 0, left: added.length };
			return driver.undo(added);
		},
	};
}
