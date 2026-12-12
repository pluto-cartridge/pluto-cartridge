/**
 * Drives a lorebook list editor that has no page bridge through the page's own controls, from the
 * map's `rows` descriptor. One driver serves both layouts: `inline` rows (every entry editable in place) and `editor`
 * (a list plus one panel showing the open entry).
 *
 * - Rows are reached only while the lorebook's own tab is open.
 * - Reading opens entries only where the page shows one at a time, then reopens the entry that was open.
 * - Writing goes entry by entry: add (or reuse a blank row), content, keywords, title, trigger. Each step waits at
 *   most `timeoutMs` for the page to show its result; the first step that does not stops the Fill, which keeps what it
 *   wrote and reports the rest.
 * - Undo deletes only the rows this Fill added, last first, through the page's own delete dialog, and only after
 *   checking each still holds what the Fill wrote. Existing entries are never deleted.
 * - Only the descriptor's buttons are clicked, each a `type="button"` or `role="button"` element, and never one whose
 *   text, label or selector marks it as saving, publishing, moving on or importing, whatever a remote map says.
 */
import {
	detectActiveTab,
	dispatchEnterKey,
	FORBIDDEN_READ_TAGS,
	isForbiddenSubmitElement,
	isReadableFor,
	isWritableFor,
	readWritableText,
	setElementValueReactSafe,
	type DocumentLike,
	type ElementLike,
} from './domEngine';
import type { BridgeEntry, PageLorebookRead } from './lorebookBridge';
import { planRowEntries, type RowPlanItem } from './lorebookRowPlan';
import { entriesMissingFromPage } from './lorebookIdentity';
import {
	ROW_TIMING,
	all,
	contains,
	executeRowRemoval,
	findButton,
	findReadonlyRoot,
	findRootFromAddButton,
	first,
	hasClass,
	innermostElements,
	insideLabel,
	isForbiddenRowText,
	isRecord,
	isSafeRegexPattern,
	isText,
	matches,
	matchesSafeRegex,
	outermostElements,
	parseButton,
	positive,
	pressRowButton,
	sleep,
	textOf,
	waitFor,
	type PressOptions,
	type RowTiming,
} from './rowPrimitives';
import type {
	ExtensionLorebookEntry,
	FieldSelectorRule,
	LorebookDraftFormMap,
	LorebookFillMode,
	LorebookFillResult,
	LorebookOverLimit,
	LorebookRowsButton,
	LorebookRowsMap,
	PageLorebook,
	PlatformFormMap,
	RowLorebookLimits,
} from './types';

export { ROW_TIMING, isForbiddenRowText, type RowTiming };

export interface ResolvedDraftControls {
	anchor: ElementLike;
	title: ElementLike;
	content: ElementLike;
	keywords: ElementLike | null;
	alwaysCheckbox: ElementLike | null;
}

function isSafeDraftControl(el: ElementLike | null, kind: 'text' | 'checkbox', map: PlatformFormMap): el is ElementLike {
	if (!el || isForbiddenSubmitElement(el, map) || !isWritableFor(el, kind)) return false;
	const tag = el.tagName.toUpperCase();
	if (kind === 'checkbox') return tag === 'INPUT';
	return tag === 'INPUT' || tag === 'TEXTAREA';
}

/** Resolves and validates inline draft-entry controls on a readonly lorebook page, or null when missing/unsafe. */
export function resolveDraftControls(
	doc: DocumentLike,
	map: PlatformFormMap,
	draftForm: LorebookDraftFormMap | undefined,
): ResolvedDraftControls | null {
	if (!draftForm) return null;
	const anchor = first(doc, draftForm.anchorSelector);
	const title = first(doc, draftForm.titleSelector);
	const content = first(doc, draftForm.contentSelector);
	if (
		!isSafeDraftControl(anchor, 'text', map) ||
		!isSafeDraftControl(title, 'text', map) ||
		!isSafeDraftControl(content, 'text', map)
	) {
		return null;
	}
	const rawKeywords = draftForm.keywordSelector ? first(doc, draftForm.keywordSelector) : null;
	const rawAlways = draftForm.alwaysCheckboxSelector ? first(doc, draftForm.alwaysCheckboxSelector) : null;
	return {
		anchor,
		title,
		content,
		keywords: isSafeDraftControl(rawKeywords, 'text', map) ? rawKeywords : null,
		alwaysCheckbox: isSafeDraftControl(rawAlways, 'checkbox', map) ? rawAlways : null,
	};
}

/** Validates an inline draft-entry descriptor for readonly lorebook editors, or null. */
export function parseDraftFormMap(value: unknown): LorebookDraftFormMap | null {
	if (!isRecord(value)) return null;
	const { anchorSelector, titleSelector, contentSelector, keywordSelector, alwaysCheckboxSelector, addButtonHint } = value;
	if (!isText(anchorSelector) || !isText(titleSelector) || !isText(contentSelector)) return null;
	if (keywordSelector !== undefined && !isText(keywordSelector)) return null;
	if (alwaysCheckboxSelector !== undefined && !isText(alwaysCheckboxSelector)) return null;
	if (addButtonHint !== undefined && !isText(addButtonHint)) return null;
	return {
		anchorSelector,
		titleSelector,
		contentSelector,
		...(typeof keywordSelector === 'string' ? { keywordSelector } : {}),
		...(typeof alwaysCheckboxSelector === 'string' ? { alwaysCheckboxSelector } : {}),
		...(typeof addButtonHint === 'string' ? { addButtonHint } : {}),
	};
}

/** A row this Fill added (or a blank one it reused): where it is and what it wrote, so undo deletes only it. */
export interface AddedRow {
	index: number;
	content: string;
}

export interface RowsWrite {
	result: LorebookFillResult;
	added: AddedRow[];
}

export interface RowsUndo {
	removed: number;
	left: number;
}

function parseLimit(value: unknown): number | null | undefined {
	if (value === null) return null;
	return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/**
 * The descriptor in the exact shape the driver needs, or null. Remote maps are only shape-checked as a whole, so the
 * driver checks its own part, and refuses any button whose text names a forbidden control.
 */
export function parseRowsMap(value: unknown): LorebookRowsMap | null {
	if (
		!isRecord(value) ||
		(value.layout !== 'inline' &&
			value.layout !== 'editor' &&
			value.layout !== 'accordion' &&
			value.layout !== 'readonly')
	) {
		return null;
	}
	const isReadOnly = value.layout === 'readonly';
	const { rootSelector, rowSelector, contentSelector, titleSelector } = value;
	if (!isText(rootSelector) || !isText(rowSelector) || !isText(contentSelector) || !isText(titleSelector)) return null;

	const keywordSelector = isText(value.keywordSelector) ? value.keywordSelector : undefined;
	const chipSelector = isText(value.chipSelector) ? value.chipSelector : undefined;
	if (!isReadOnly && (!keywordSelector || !chipSelector)) return null;
	if (value.keywordSelector !== undefined && !isText(value.keywordSelector)) return null;
	if (value.chipSelector !== undefined && !isText(value.chipSelector)) return null;

	let defaultTitlePattern: string | undefined;
	if (value.defaultTitlePattern !== undefined) {
		if (typeof value.defaultTitlePattern !== 'string' || !isSafeRegexPattern(value.defaultTitlePattern)) return null;
		defaultTitlePattern = value.defaultTitlePattern;
	} else if (!isReadOnly) {
		return null;
	}

	if (isReadOnly) {
		if (
			value.add !== undefined ||
			value.remove !== undefined ||
			value.removeMenu !== undefined ||
			value.expand !== undefined ||
			value.collapse !== undefined ||
			value.titleEdit !== undefined ||
			value.titleConfirm !== undefined ||
			value.keywordAdd !== undefined ||
			value.trigger !== undefined ||
			value.alwaysSwitch !== undefined
		) {
			return null;
		}
	}

	const add = value.add === undefined ? undefined : parseButton(value.add);
	const remove = value.remove === undefined ? undefined : parseButton(value.remove);
	if (add === null || remove === null) return null;
	if (!isReadOnly && (!add || !remove)) return null;

	const hasDialogSelector = value.dialogSelector !== undefined;
	const hasDialogConfirm = value.dialogConfirm !== undefined;
	if (hasDialogSelector !== hasDialogConfirm) return null;
	const dialogSelector = hasDialogSelector ? (isText(value.dialogSelector) ? value.dialogSelector : null) : undefined;
	const dialogConfirm = hasDialogConfirm ? parseButton(value.dialogConfirm) : undefined;
	if (dialogSelector === null || dialogConfirm === null) return null;

	const optional = (key: string): LorebookRowsButton | null | undefined =>
		value[key] === undefined ? undefined : parseButton(value[key]);
	const titleEdit = optional('titleEdit');
	const titleConfirm = optional('titleConfirm');
	const keywordAdd = optional('keywordAdd');
	const openMarker = optional('openMarker');
	const expand = optional('expand');
	const collapse = optional('collapse');
	const removeMenu = optional('removeMenu');
	if (
		titleEdit === null ||
		titleConfirm === null ||
		keywordAdd === null ||
		openMarker === null ||
		expand === null ||
		collapse === null ||
		removeMenu === null
	) {
		return null;
	}
	if ((titleEdit === undefined) !== (titleConfirm === undefined)) return null;
	if (value.layout === 'accordion' && (!expand || !collapse)) return null;

	if (value.rowMarkerSelector !== undefined && !isText(value.rowMarkerSelector)) return null;
	if (value.titleStripSelector !== undefined && !isText(value.titleStripSelector)) return null;
	if (value.chipTextSelector !== undefined && !isText(value.chipTextSelector)) return null;
	if (value.chipPrefix !== undefined && typeof value.chipPrefix !== 'string') return null;
	if (value.keywordPrefix !== undefined && typeof value.keywordPrefix !== 'string') return null;
	if (value.bookTitleSelector !== undefined && !isText(value.bookTitleSelector)) return null;
	if (
		value.headerChildIndex !== undefined &&
		(typeof value.headerChildIndex !== 'number' || !Number.isSafeInteger(value.headerChildIndex) || value.headerChildIndex < 0 || value.headerChildIndex >= 10)
	) {
		return null;
	}
	if (
		value.chipContainerDepth !== undefined &&
		(typeof value.chipContainerDepth !== 'number' || !Number.isSafeInteger(value.chipContainerDepth) || value.chipContainerDepth < 1 || value.chipContainerDepth > 6)
	) {
		return null;
	}

	if (!isReadOnly && value.draftForm !== undefined) return null;
	const draftForm = value.draftForm === undefined ? undefined : parseDraftFormMap(value.draftForm);
	if (draftForm === null) return null;

	const limits = value.limits;
	if (!isRecord(limits)) return null;
	const maxEntries = parseLimit(limits.maxEntries);
	const maxContentChars = parseLimit(limits.maxContentChars);
	const maxKeywords = parseLimit(limits.maxKeywords);
	const maxKeywordChars = parseLimit(limits.maxKeywordChars);
	if (maxEntries === undefined || maxContentChars === undefined || maxKeywords === undefined || maxKeywordChars === undefined) {
		return null;
	}
	if (limits.capacitySelector !== undefined && !isText(limits.capacitySelector)) return null;

	const rows: LorebookRowsMap = {
		layout: value.layout,
		rootSelector,
		...(add ? { add } : {}),
		rowSelector,
		...(typeof value.rowMarkerSelector === 'string' ? { rowMarkerSelector: value.rowMarkerSelector } : {}),
		...(typeof value.headerChildIndex === 'number' ? { headerChildIndex: value.headerChildIndex } : {}),
		...(expand ? { expand } : {}),
		...(collapse ? { collapse } : {}),
		contentSelector,
		titleSelector,
		...(typeof value.titleStripSelector === 'string' ? { titleStripSelector: value.titleStripSelector } : {}),
		...(typeof value.bookTitleSelector === 'string' ? { bookTitleSelector: value.bookTitleSelector } : {}),
		...(defaultTitlePattern !== undefined ? { defaultTitlePattern } : {}),
		...(keywordSelector !== undefined ? { keywordSelector } : {}),
		...(typeof value.keywordPrefix === 'string' ? { keywordPrefix: value.keywordPrefix } : {}),
		...(chipSelector !== undefined ? { chipSelector } : {}),
		...(typeof value.chipContainerDepth === 'number' ? { chipContainerDepth: value.chipContainerDepth } : {}),
		...(typeof value.chipTextSelector === 'string' ? { chipTextSelector: value.chipTextSelector } : {}),
		...(remove ? { remove } : {}),
		...(removeMenu ? { removeMenu } : {}),
		...(typeof dialogSelector === 'string' && dialogConfirm ? { dialogSelector, dialogConfirm } : {}),
		limits: {
			maxEntries,
			maxContentChars,
			maxKeywords,
			maxKeywordChars,
			...(typeof limits.capacitySelector === 'string' ? { capacitySelector: limits.capacitySelector } : {}),
		},
		...(titleEdit && titleConfirm ? { titleEdit, titleConfirm } : {}),
		...(keywordAdd ? { keywordAdd } : {}),
		...(typeof value.chipPrefix === 'string' ? { chipPrefix: value.chipPrefix } : {}),
		...(draftForm ? { draftForm } : {}),
	};
	if (rows.layout === 'editor') {
		if (!isText(value.openSelector) || !isText(value.itemNameSelector) || !openMarker) return null;
		rows.openSelector = value.openSelector;
		rows.itemNameSelector = value.itemNameSelector;
		rows.openMarker = openMarker;
	}
	if (value.trigger !== undefined) {
		const trigger = value.trigger;
		if (!isRecord(trigger) || !isText(trigger.selectedClass)) return null;
		const basicTab = parseButton(trigger.basicTab);
		const advancedTab = parseButton(trigger.advancedTab);
		const always = parseButton(trigger.always);
		if (!basicTab || !advancedTab || !always) return null;
		rows.trigger = { basicTab, advancedTab, always, selectedClass: trigger.selectedClass };
	}
	if (value.alwaysSwitch !== undefined) {
		const sw = value.alwaysSwitch;
		if (!isRecord(sw) || !isText(sw.switchSelector)) return null;
		const toggle = sw.toggle === undefined ? undefined : parseButton(sw.toggle);
		if (toggle === null) return null;
		rows.alwaysSwitch = {
			...(toggle ? { toggle } : {}),
			switchSelector: sw.switchSelector,
		};
	}
	return rows;
}

class RowsDriver {
	private readonly defaultTitle: RegExp | null;

	constructor(
		private readonly doc: DocumentLike,
		private readonly map: PlatformFormMap,
		private readonly rows: LorebookRowsMap,
		private readonly timing: RowTiming,
	) {
		this.defaultTitle = rows.defaultTitlePattern ? new RegExp(rows.defaultTitlePattern) : null;
	}

	/** Polls until `probe` answers, at most `timeoutMs`. */
	private waitFor<T>(probe: () => T | null): Promise<T | null> {
		return waitFor(this.timing, probe);
	}

	/** Presses a button the descriptor names; `checkText` is off only for list items inside `root`, whose text is the creator's. */
	private press(el: ElementLike | null, checkText = true, root?: ElementLike | null, options?: PressOptions): boolean {
		if (this.rows.layout === 'readonly') return false;
		return pressRowButton(this.doc, this.map, el, checkText, root, options);
	}

	root(): ElementLike | null {
		const markerSelector = this.rows.rowMarkerSelector ?? this.rows.rowSelector;
		if (this.rows.layout === 'readonly' || !this.rows.add) {
			return findReadonlyRoot(this.doc, this.rows.rootSelector, markerSelector, this.rows.bookTitleSelector);
		}
		return findRootFromAddButton(
			this.doc,
			this.rows.rootSelector,
			this.rows.add,
			(el) => first(el, markerSelector) !== null,
		);
	}

	private headerScope(card: ElementLike): ElementLike {
		const idx = this.rows.headerChildIndex;
		return idx !== undefined ? (card.children?.[idx] ?? card) : card;
	}

	private isExpanded(card: ElementLike): boolean {
		return first(card, this.rows.contentSelector) !== null;
	}

	private markerRows(root: ElementLike, markerSelector: string): ElementLike[] {
		const seen = new Set<ElementLike>();
		const out: ElementLike[] = [];
		for (const marker of all(root, markerSelector)) {
			for (let node: ElementLike | null = marker; node && node !== root; node = node.parentElement) {
				if (!matches(node, this.rows.rowSelector)) continue;
				if (!seen.has(node)) {
					seen.add(node);
					out.push(node);
				}
				break;
			}
		}
		return out;
	}

	/** Inline/Readonly: outermost row holders. Editor: list items. Accordion: innermost card matching marker (or expand/collapse). */
	private items(root: ElementLike): ElementLike[] {
		const { rows } = this;
		if (rows.layout === 'editor') return all(root, rows.rowSelector).filter((el) => first(el, rows.openSelector ?? '') !== null);
		if (rows.layout === 'accordion') {
			if (rows.rowMarkerSelector) return this.markerRows(root, rows.rowMarkerSelector);
			const candidates = all(root, rows.rowSelector).filter((el) => {
				const header = this.headerScope(el);
				return (
					(rows.expand ? findButton(header, rows.expand) !== null : false) ||
					(rows.collapse ? findButton(header, rows.collapse) !== null : false)
				);
			});
			return innermostElements(root, candidates);
		}
		if (rows.layout === 'readonly') {
			if (rows.rowMarkerSelector) return this.markerRows(root, rows.rowMarkerSelector);
			const cards = all(root, rows.rowSelector).filter(
				(el) => first(el, rows.contentSelector) !== null || first(el, rows.titleSelector) !== null,
			);
			return outermostElements(root, cards);
		}
		const holders = all(root, rows.rowSelector).filter(
			(el) => first(el, rows.contentSelector) !== null || first(el, rows.titleSelector) !== null,
		);
		return outermostElements(root, holders);
	}

	private count(): number | null {
		const root = this.root();
		return root ? this.items(root).length : null;
	}

	/** Where an entry's boxes live: its row/card (`inline`/`accordion`) or the panel (`editor`). */
	private scope(index: number): ElementLike | null {
		const root = this.root();
		if (!root) return null;
		return this.rows.layout === 'editor' ? root : (this.items(root)[index] ?? null);
	}

	private itemName(item: ElementLike): string {
		const target = first(item, this.rows.openSelector ?? '') ?? item;
		const name = first(target, this.rows.itemNameSelector ?? '');
		return name ? textOf(name) : '';
	}

	/** Editor: the index of the list item the page marks open, when the panel shows that entry. */
	private openIndex(): number | null {
		const root = this.root();
		const marker = this.rows.openMarker;
		if (!root || !marker) return null;
		const items = this.items(root);
		const index = items.findIndex((item) => findButton(item, marker) !== null);
		const item = items[index];
		if (!item) return null;
		const title = first(root, this.rows.titleSelector);
		return title && (title.value ?? '') === this.itemName(item) ? index : null;
	}

	private async open(index: number): Promise<boolean> {
		if (this.rows.layout === 'inline' || this.rows.layout === 'readonly') return this.scope(index) !== null;
		if (this.rows.layout === 'accordion') {
			const card = this.scope(index);
			if (!card) return false;
			if (this.isExpanded(card)) return true;
			const expand = this.rows.expand ? findButton(this.headerScope(card), this.rows.expand) : null;
			if (!this.press(expand)) return false;
			return (
				(await this.waitFor(() => {
					const current = this.scope(index);
					return current && this.isExpanded(current) ? true : null;
				})) !== null
			);
		}
		if (this.openIndex() === index) return true;
		const root = this.root();
		const item = root ? this.items(root)[index] : undefined;
		if (!item || !this.press(first(item, this.rows.openSelector ?? ''), false, root)) return false;
		return (await this.waitFor(() => (this.openIndex() === index ? true : null))) !== null;
	}

	private async close(index: number): Promise<boolean> {
		if (this.rows.layout !== 'accordion') return true;
		const card = this.scope(index);
		if (!card || !this.isExpanded(card)) return true;
		const collapse = this.rows.collapse ? findButton(this.headerScope(card), this.rows.collapse) : null;
		if (!this.press(collapse)) return false;
		return (
			(await this.waitFor(() => {
				const current = this.scope(index);
				return current && !this.isExpanded(current) ? true : null;
			})) !== null
		);
	}

	private rawTitle(scope: ElementLike): string {
		const box = first(scope, this.rows.titleSelector);
		if (box) {
			const tag = box.tagName.toUpperCase();
			if (FORBIDDEN_READ_TAGS.has(tag) || (tag === 'INPUT' && !isReadableFor(box, 'text'))) return '';
			let raw = readWritableText(box);
			if (this.rows.titleStripSelector && tag !== 'INPUT' && tag !== 'TEXTAREA') {
				for (const stripped of all(box, this.rows.titleStripSelector)) {
					const st = stripped.textContent ?? '';
					if (st && raw.includes(st)) raw = raw.replace(st, '');
				}
				raw = raw.replace(/^\s*[\u2630\u22EE\u2261]+\s+/, '');
			}
			return raw.trim();
		}
		const editRoot = this.headerScope(scope);
		const edit = this.rows.titleEdit ? findButton(editRoot, this.rows.titleEdit) : null;
		if (!edit) return '';
		const group = edit.parentElement;
		if (group === editRoot) {
			return Array.from(editRoot.children ?? [])
				.filter((child) => {
					const tag = child.tagName.toUpperCase();
					const role = (child.getAttribute('role') ?? '').toLowerCase();
					return tag !== 'BUTTON' && role !== 'button' && first(child, 'button') === null;
				})
				.map(textOf)
				.join(' ')
				.trim();
		}
		const header = group?.parentElement ?? null;
		if (!group || !header) return '';
		return Array.from(header.children ?? [])
			.filter((child) => child !== group)
			.map(textOf)
			.join(' ')
			.trim();
	}

	private title(scope: ElementLike): string {
		const title = this.rawTitle(scope);
		return matchesSafeRegex(this.defaultTitle, title) ? '' : title;
	}

	private keywordBox(scope: ElementLike): ElementLike | null {
		return this.rows.keywordSelector ? first(scope, this.rows.keywordSelector) : null;
	}

	/** The chips in the keyword box's section, outside the box's own wrapper and the section's label. */
	private chips(scope: ElementLike): string[] {
		if (this.rows.layout === 'readonly') {
			if (!this.rows.chipSelector) return [];
			const kwPrefix = this.rows.keywordPrefix ?? '';
			const raw = all(scope, this.rows.chipSelector).flatMap((el) => {
				let text = textOf(el);
				if (kwPrefix && text.startsWith(kwPrefix)) text = text.slice(kwPrefix.length).trim();
				return text
					.split(',')
					.map((item) => item.trim())
					.filter(Boolean);
			});
			return Array.from(new Set(raw));
		}
		if (!this.rows.chipSelector) return [];
		const box = this.keywordBox(scope);
		if (!box) return [];
		const depth = this.rows.chipContainerDepth ?? 2;
		let holder: ElementLike | null = box.parentElement;
		for (let i = 1; i < depth - 1 && holder; i += 1) holder = holder.parentElement;
		const section = holder?.parentElement ?? null;
		if (!holder || !section) return [];
		const prefix = this.rows.chipPrefix ?? '';
		const textSel = this.rows.chipTextSelector;
		return all(section, this.rows.chipSelector)
			.filter((el) => !contains(holder, el) && !insideLabel(el))
			.map((el) => {
				const text = textSel ? textOf(first(el, textSel) ?? ({ textContent: '' } as ElementLike)) : textOf(el);
				if (!text) return '';
				return prefix && text.startsWith(prefix) ? text.slice(prefix.length).trim() : text;
			})
			.filter(Boolean);
	}

	private content(scope: ElementLike): string {
		const el = first(scope, this.rows.contentSelector);
		if (!el) return '';
		const tag = el.tagName.toUpperCase();
		if (FORBIDDEN_READ_TAGS.has(tag) || (tag === 'INPUT' && !isReadableFor(el, 'text'))) return '';
		const raw = readWritableText(el);
		return this.rows.layout === 'readonly' ? raw.trim() : raw;
	}

	private isBlank(scope: ElementLike): boolean {
		if (!first(scope, this.rows.contentSelector)) return false;
		return this.content(scope) === '' && this.title(scope) === '' && this.chips(scope).length === 0;
	}

	/** Editor list item that looks like a new blank entry: a default name and nothing else shown but the open mark. */
	private looksBlank(item: ElementLike): boolean {
		const name = this.itemName(item);
		const target = first(item, this.rows.openSelector ?? '') ?? item;
		const rest = textOf(target).replace(name, '').replace(this.rows.openMarker?.text ?? '', '').trim();
		return matchesSafeRegex(this.defaultTitle, name) && rest === '';
	}

	private selected(button: LorebookRowsButton): boolean | null {
		const root = this.root();
		const el = root ? findButton(root, button) : null;
		return el && this.rows.trigger ? hasClass(el, this.rows.trigger.selectedClass) : null;
	}

	/** Editor: shows the panel tab holding the trigger choice (or the basic one); true once the page shows it. */
	private async showTriggerTab(advanced: boolean): Promise<boolean> {
		const trigger = this.rows.trigger;
		if (!trigger) return false;
		const shown = () => (this.selected(trigger.always) !== null) === advanced;
		if (shown()) return true;
		const root = this.root();
		if (!root || !this.press(findButton(root, advanced ? trigger.advancedTab : trigger.basicTab))) return false;
		return (await this.waitFor(() => (shown() ? true : null))) !== null;
	}

	private async ensureSwitchVisible(scopeRef: () => ElementLike | null): Promise<boolean> {
		const swCfg = this.rows.alwaysSwitch;
		if (!swCfg) return false;
		const scope = scopeRef();
		if (!scope) return false;
		const toggle = swCfg.toggle ? findButton(scope, swCfg.toggle) : null;
		const visible = () => {
			const now = scopeRef();
			if (!now || !first(now, swCfg.switchSelector)) return false;
			if (!swCfg.toggle) return true;
			return findButton(now, swCfg.toggle)?.getAttribute('aria-expanded') !== 'false';
		};
		if (visible()) return true;
		if (!toggle || !this.press(toggle)) return false;
		return (await this.waitFor(() => (visible() ? true : null))) !== null;
	}

	private async readAlwaysOn(index: number): Promise<boolean> {
		if (this.rows.alwaysSwitch) {
			const swCfg = this.rows.alwaysSwitch;
			const scopeRef = () => this.scope(index);
			const initScope = scopeRef();
			if (!initScope) return false;
			const toggle = swCfg.toggle ? findButton(initScope, swCfg.toggle) : null;
			const wasVisible =
				Boolean(first(initScope, swCfg.switchSelector)) &&
				(!toggle || toggle.getAttribute('aria-expanded') !== 'false');
			if (!(await this.ensureSwitchVisible(scopeRef))) return false;
			const current = scopeRef();
			const checked = current ? first(current, swCfg.switchSelector)?.getAttribute('aria-checked') === 'true' : false;
			if (!wasVisible && swCfg.toggle && current) {
				this.press(findButton(current, swCfg.toggle));
				await this.waitFor(() => {
					const now = scopeRef();
					if (!now) return true;
					const btn = findButton(now, swCfg.toggle!);
					return !first(now, swCfg.switchSelector) || btn?.getAttribute('aria-expanded') === 'false' ? true : null;
				});
			}
			return checked;
		}
		const trigger = this.rows.trigger;
		if (!trigger) return false;
		const already = this.selected(trigger.always);
		if (already !== null) return already;
		if (!(await this.showTriggerTab(true))) return false;
		const always = this.selected(trigger.always) === true;
		await this.showTriggerTab(false);
		return always;
	}

	private async readEntry(scope: ElementLike, index: number): Promise<BridgeEntry> {
		return {
			title: this.title(scope),
			content: this.content(scope),
			keywords: this.chips(scope),
			enabled: true,
			alwaysOn: await this.readAlwaysOn(index),
		};
	}

	limits(root: ElementLike): RowLorebookLimits {
		const fallback = this.rows.limits;
		const capacity = fallback.capacitySelector ? first(root, fallback.capacitySelector) : null;
		const capacityValue = capacity ? Number(capacity.value ?? capacity.getAttribute('value')) : Number.NaN;
		return {
			maxEntries: positive(capacityValue) ?? fallback.maxEntries,
			maxContentChars: positive(first(root, this.rows.contentSelector)?.maxLength) ?? fallback.maxContentChars,
			maxKeywords: fallback.maxKeywords,
			maxKeywordChars:
				positive(this.rows.keywordSelector ? first(root, this.rows.keywordSelector)?.maxLength : undefined) ??
				fallback.maxKeywordChars,
			alwaysOn: this.rows.trigger !== undefined || this.rows.alwaysSwitch !== undefined,
		};
	}

	/**
	 * The page's entries. `full` reads every entry (Save); otherwise editor/accordion lists inspect without clicking
	 * closed items, so opening the popup never alters card expansion state. Null when the page does not match.
	 */
	async read(
		full: boolean,
	): Promise<{
		entries: BridgeEntry[];
		count: number;
		blanks: number[];
		limits: RowLorebookLimits;
		bookTitle?: string;
		hasDraftForm?: true;
	} | null> {
		const root = this.root();
		if (!root) return null;
		const items = this.items(root);
		const limits = this.limits(root);
		if (this.rows.layout === 'readonly') {
			const entries: BridgeEntry[] = [];
			for (const [index, card] of items.entries()) entries.push(await this.readEntry(card, index));
			const bookTitleEl = this.rows.bookTitleSelector ? first(root, this.rows.bookTitleSelector) : null;
			const bookTitle = bookTitleEl && isReadableFor(bookTitleEl, 'text') ? readWritableText(bookTitleEl).trim() : '';
			const hasDraftForm = resolveDraftControls(this.doc, this.map, this.rows.draftForm) !== null;
			return {
				entries,
				count: entries.length,
				blanks: [],
				limits,
				...(bookTitle ? { bookTitle } : {}),
				...(hasDraftForm ? { hasDraftForm: true as const } : {}),
			};
		}
		if (this.rows.layout === 'inline') {
			const blanks = items.flatMap((row, index) => (this.isBlank(row) ? [index] : []));
			const entries: BridgeEntry[] = [];
			for (const [index, row] of items.entries()) if (!blanks.includes(index)) entries.push(await this.readEntry(row, index));
			return { entries, count: entries.length, blanks, limits };
		}
		if (this.rows.layout === 'accordion') {
			const expandedBlanks = items.flatMap((card, index) => (this.isExpanded(card) && this.isBlank(card) ? [index] : []));
			if (!full) return { entries: [], count: items.length - expandedBlanks.length, blanks: expandedBlanks, limits };
			const entries: BridgeEntry[] = [];
			const found: number[] = [];
			for (let index = 0; index < items.length; index += 1) {
				const card = this.scope(index);
				if (!card) return null;
				const wasExpanded = this.isExpanded(card);
				if (!(await this.open(index))) return null;
				const current = this.scope(index);
				if (!current) return null;
				if (this.isBlank(current)) found.push(index);
				else entries.push(await this.readEntry(current, index));
				if (!wasExpanded) await this.close(index);
			}
			return { entries, count: entries.length, blanks: found, limits };
		}
		const blanks = items.flatMap((item, index) => (this.looksBlank(item) ? [index] : []));
		if (!full) return { entries: [], count: items.length - blanks.length, blanks, limits };
		const was = this.openIndex();
		const entries: BridgeEntry[] = [];
		const found: number[] = [];
		for (let index = 0; index < items.length; index += 1) {
			if (!(await this.open(index))) return null;
			const panel = this.root();
			if (!panel) return null;
			if (this.isBlank(panel)) found.push(index);
			else entries.push(await this.readEntry(panel, index));
		}
		if (was !== null) await this.open(was);
		return { entries, count: entries.length, blanks: found, limits };
	}

	/** Editor / Accordion: candidate blank items that really are blank once opened. */
	private async confirmBlanks(candidates: readonly number[]): Promise<number[]> {
		if (this.rows.layout === 'inline') return [...candidates];
		const blanks: number[] = [];
		if (this.rows.layout === 'accordion') {
			for (const index of candidates) {
				const card = this.scope(index);
				if (!card) break;
				const wasExpanded = this.isExpanded(card);
				if (!(await this.open(index))) break;
				const current = this.scope(index);
				if (current && this.isBlank(current)) blanks.push(index);
				else if (!wasExpanded) await this.close(index);
			}
			return blanks;
		}
		for (const index of candidates) {
			if (!(await this.open(index))) break;
			const panel = this.root();
			if (panel && this.isBlank(panel)) blanks.push(index);
		}
		return blanks;
	}

	private async setBox(find: () => ElementLike | null, value: string): Promise<boolean> {
		const box = find();
		if (!box) return false;
		if (readWritableText(box) !== value) setElementValueReactSafe(this.doc, box, value);
		return (
			(await this.waitFor(() => {
				const current = find();
				return current && readWritableText(current) === value ? true : null;
			})) !== null
		);
	}

	private async addRow(): Promise<number | null> {
		if (!this.rows.add) return null;
		const before = this.count();
		const root = this.root();
		if (before === null || !root || !this.press(findButton(root, this.rows.add))) return null;
		return this.waitFor(() => {
			if (this.count() !== before + 1) return null;
			return this.rows.layout === 'editor' ? this.openIndex() : before;
		});
	}

	private async addKeyword(index: number, keyword: string): Promise<boolean> {
		const scope = () => this.scope(index);
		const has = () => {
			const current = scope();
			return current && this.chips(current).includes(keyword) ? true : null;
		};
		if (has()) return true;
		const box = () => {
			const current = scope();
			return current ? this.keywordBox(current) : null;
		};
		if (!(await this.setBox(box, keyword))) return false;
		// Yield macrotask turn so React 18/19 controlled inputs commit onChange state before Enter fires.
		await sleep(0);
		const target = box();
		if (!target || target.tagName.toUpperCase() !== 'INPUT' || isForbiddenSubmitElement(target, this.map)) return false;
		dispatchEnterKey(this.doc, target);
		if (await this.waitFor(has)) return true;
		const holder = box()?.parentElement ?? null;
		if (!this.rows.keywordAdd || !holder || !this.press(findButton(holder, this.rows.keywordAdd))) return false;
		return (await this.waitFor(has)) !== null;
	}

	private async setTitle(index: number, title: string): Promise<boolean> {
		if (!title) return true;
		const scope = () => this.scope(index);
		const current = scope();
		if (!current) return false;
		if (this.rawTitle(current) === title) return true;
		const box = () => {
			const now = scope();
			return now ? first(now, this.rows.titleSelector) : null;
		};
		const { titleEdit, titleConfirm } = this.rows;
		if (!titleEdit || !titleConfirm) return this.setBox(box, title);
		if (!box() && (!this.press(findButton(this.headerScope(current), titleEdit)) || (await this.waitFor(box)) === null)) {
			return false;
		}
		if (!(await this.setBox(box, title))) return false;
		// Yield macrotask turn so React 18/19 controlled inputs commit onChange state before confirm clicks.
		await sleep(0);
		const editing = scope();
		if (!editing || !this.press(findButton(this.headerScope(editing), titleConfirm))) return false;
		const done = () => {
			const now = scope();
			return now && first(now, this.rows.titleSelector) === null && this.rawTitle(now) === title ? true : null;
		};
		return (await this.waitFor(done)) !== null;
	}

	private async setAlwaysOn(index: number): Promise<boolean> {
		if (this.rows.alwaysSwitch) {
			const swCfg = this.rows.alwaysSwitch;
			const scopeRef = () => this.scope(index);
			if (!(await this.ensureSwitchVisible(scopeRef))) return false;
			const scope = scopeRef();
			const sw = scope ? first(scope, swCfg.switchSelector) : null;
			if (!sw) return false;
			if (sw.getAttribute('aria-checked') === 'true') return true;
			if (!this.press(sw)) return false;
			return (
				(await this.waitFor(() => {
					const now = scopeRef();
					return now && first(now, swCfg.switchSelector)?.getAttribute('aria-checked') === 'true' ? true : null;
				})) !== null
			);
		}
		const trigger = this.rows.trigger;
		if (!trigger || !(await this.showTriggerTab(true))) return false;
		if (this.selected(trigger.always) !== true) {
			const root = this.root();
			if (!root || !this.press(findButton(root, trigger.always))) return false;
			if ((await this.waitFor(() => (this.selected(trigger.always) === true ? true : null))) === null) return false;
		}
		return this.showTriggerTab(false);
	}

	private async writeEntry(index: number, item: RowPlanItem, row: AddedRow): Promise<boolean> {
		if (!(await this.open(index))) return false;
		const box = () => {
			const scope = this.scope(index);
			return scope ? first(scope, this.rows.contentSelector) : null;
		};
		if (!(await this.setBox(box, item.content))) return false;
		row.content = item.content;
		for (const keyword of item.keywords) if (!(await this.addKeyword(index, keyword))) return false;
		if (!(await this.setTitle(index, item.title))) return false;
		return !item.alwaysOn || this.setAlwaysOn(index);
	}

	async write(entries: readonly ExtensionLorebookEntry[], overLimit: LorebookOverLimit): Promise<RowsWrite> {
		if (this.rows.layout === 'readonly') {
			return { result: { status: 'manual', reason: 'saved_work', count: entries.length }, added: [] };
		}
		const snapshot = await this.read(false);
		if (!snapshot) return { result: { status: 'manual', reason: 'no_bridge', count: entries.length }, added: [] };
		// Inline rows are read in full here; entries already on the page are not added twice.
		const { missing, present } = entriesMissingFromPage(entries, snapshot.entries);
		const plan = planRowEntries(missing, snapshot.limits, snapshot.count, overLimit);
		const blanks = plan.items.length > 0 ? await this.confirmBlanks(snapshot.blanks) : [];
		const added: AddedRow[] = [];
		let applied = 0;
		for (const item of plan.items) {
			const index = blanks.shift() ?? (await this.addRow());
			if (index === null) break;
			const row: AddedRow = { index, content: '' };
			added.push(row);
			if (!(await this.writeEntry(index, item, row))) break;
			applied += 1;
		}
		const left = plan.items.length - applied;
		const result: LorebookFillResult =
			left > 0
				? { status: 'stopped', applied, skipped: plan.skipped, left }
				: { status: 'written', mode: 'append', applied, skipped: plan.skipped, ...(present > 0 ? { present } : {}) };
		return { result, added };
	}

	private async remove(row: AddedRow): Promise<boolean> {
		if (!this.rows.remove || this.rows.layout === 'readonly') return false;
		if (!(await this.open(row.index))) return false;
		const scope = this.scope(row.index);
		const before = this.count();
		if (!scope || before === null || this.content(scope) !== row.content) return false;
		const removeBtn = findButton(this.headerScope(scope), this.rows.remove) ?? findButton(scope, this.rows.remove);
		return executeRowRemoval({
			doc: this.doc,
			map: this.map,
			timing: this.timing,
			beforeCount: before,
			countNow: () => this.count(),
			removeBtn,
			removeScope: scope,
			removePointerDown: this.rows.remove.pointerDown,
			removeMenu: this.rows.removeMenu,
			dialogSelector: this.rows.dialogSelector,
			dialogConfirm: this.rows.dialogConfirm,
		});
	}

	/** Deletes the rows a Fill added, highest index first, stopping at the first that does not go. */
	async undo(added: readonly AddedRow[]): Promise<RowsUndo> {
		const ordered = [...added].sort((a, b) => b.index - a.index);
		let removed = 0;
		for (const row of ordered) {
			if (!(await this.remove(row))) break;
			removed += 1;
		}
		return { removed, left: ordered.length - removed };
	}
}

export interface LorebookRows {
	read(full: boolean): Promise<PageLorebookRead>;
	write(entries: readonly ExtensionLorebookEntry[], mode: LorebookFillMode, overLimit: LorebookOverLimit): Promise<RowsWrite>;
	undo(added: readonly AddedRow[]): Promise<RowsUndo>;
}

/** A lorebook field whose descriptor does not hold: its entries stay with the creator. */
const MANUAL_ROWS: LorebookRows = {
	read: async () => ({ state: { supported: false }, entries: [] }),
	write: async (entries, mode) => {
		const count = entries.length;
		return { result: mode === 'skip' ? { status: 'skipped', count } : { status: 'manual', reason: 'no_bridge', count }, added: [] };
	},
	undo: async (added) => ({ removed: 0, left: added.length }),
};

/**
 * The row driver for a lorebook field with a `rows` descriptor (one that fails its check leaves the entries manual).
 * Every operation first checks that the lorebook's tab is the open one; elsewhere it reads nothing and writes nothing.
 */
export function lorebookRows(
	doc: DocumentLike,
	url: string,
	map: PlatformFormMap,
	rule: FieldSelectorRule,
	timing: RowTiming = ROW_TIMING,
): LorebookRows {
	const rows = parseRowsMap(rule.rows);
	if (!rows) return MANUAL_ROWS;
	const driver = new RowsDriver(doc, map, rows, timing);
	const tab = map.tabs.find((item) => item.fields.includes(rule)) ?? null;
	/** Where the page is: on the lorebook's tab, on another one, or on a tab the map does not recognise. */
	const where = (): 'lorebook' | 'other' | 'unknown' => {
		const active = detectActiveTab(doc, url, map);
		if (!tab || active?.id === tab.id) return 'lorebook';
		return active ? 'other' : 'unknown';
	};
	return {
		async read(full) {
			const at = where();
			const read = at === 'other' ? null : await driver.read(full);
			if (read) {
				const state: PageLorebook = {
					supported: true,
					channel: 'rows',
					...(rows.layout === 'readonly' ? { editor: 'saved' as const } : {}),
					...(read.hasDraftForm ? { hasDraftForm: true as const } : {}),
					...(read.bookTitle ? { bookTitle: read.bookTitle } : {}),
					count: read.count,
					limits: read.limits,
				};
				return { state, entries: read.entries };
			}
			const state: PageLorebook =
				at !== 'lorebook' && tab ? { supported: false, tab: { id: tab.id, label: tab.label } } : { supported: false };
			return { state, entries: [] };
		},
		async write(entries, mode, overLimit) {
			const count = entries.length;
			if (mode === 'skip') return { result: { status: 'skipped', count }, added: [] };
			if (rows.layout === 'readonly') return { result: { status: 'manual', reason: 'saved_work', count }, added: [] };
			if (where() === 'other') return { result: { status: 'manual', reason: 'no_bridge', count }, added: [] };
			return driver.write(entries, overLimit);
		},
		async undo(added) {
			if (rows.layout === 'readonly' || where() === 'other') return { removed: 0, left: added.length };
			return driver.undo(added);
		},
	};
}
