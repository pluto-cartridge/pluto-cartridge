/**
 * Strictly platform-agnostic Korean/English Universal Lorebook DOM detector.
 *
 * Inspects rendered DOM structures with zero hardcoded target hostnames, zero brand names, zero site-specific CSS
 * selectors, and zero button clicks:
 * - Detects inline "new item" draft controls for saved-work lorebook editors (`ResolvedDraftControls`),
 *   reading `bookTitle`, live `maxContentChars`, `addButtonHint`, and always-on checkbox support.
 * - Extracts existing saved lorebook cards (read-only cards) or inline repeatable lorebook rows losslessly.
 * - Rejects non-lorebook pages and avoids misclassifying main character sheet inputs on mixed forms.
 */
import {
	FORBIDDEN_BUTTON_TEXT_PATTERN,
	isForbiddenSubmitElement,
	isReadableFor,
	isWritableFor,
	readContentEditableText,
	readLiveMaxLength,
	UNKNOWN_PLATFORM_EMPTY_MAP,
	type DocumentLike,
	type ElementLike,
} from './domEngine';
import type { ResolvedDraftControls } from './lorebookRows';
import type { ExtensionLorebookEntry } from './types';

export interface UniversalLorebookDetection {
	detected: boolean;
	bookTitle?: string;
	draftControls: ResolvedDraftControls | null;
	addButtonHint?: string;
	maxContentChars: number | null;
	entries: ExtensionLorebookEntry[];
	hasAlwaysOn: boolean;
}

const CHROME_TAGS = new Set(['NAV', 'HEADER', 'FOOTER', 'ASIDE']);
const TEXT_CONTROL_TAGS = new Set(['INPUT', 'TEXTAREA']);
const ALLOWED_TEXT_TYPES = new Set(['', 'text', 'search']);

const PAGE_NEGATIVE_OVERALL_RE = /(?:비밀번호|password|회원가입|배송지|우편번호|결제|주문|검색어|로그인)/i;
const LOREBOOK_DOMAIN_RE = /(?:로어북|설정집|키워드북|lorebook|world\s*info)/i;
const LOREBOOK_ADD_DOMAIN_BUTTON_RE =
	/^(?:\+\s*)?(?:(?:로어북|로어|설정집|키워드북|항목|엔트리)\s*추가(?:하기)?|add\s*(?:entry|lorebook|lore))$/i;
const ADD_ENTRY_BUTTON_RE =
	/^(?:\+\s*)?(?:(?:로어북|로어|설정집|키워드북|항목|엔트리)\s*추가(?:하기)?|추가(?:하기)?|add\s*(?:entry|item|lorebook|lore))$/i;
const MAIN_CHARACTER_FORM_RE =
	/(?:캐릭터\s*이름|캐릭터명|작품\s*제목|한\s*줄\s*소개|한줄\s*소개|첫\s*(?:인사|메시지|대사)|프롤로그|플레이\s*가이드|이용\s*가이드|해시태그)/i;
const EXCLUDE_SEARCH_FILTER_RE = /(?:검색|search|필터|filter|찾기)/i;

const BOOK_TITLE_RE =
	/(?:(?:로어북|설정집|키워드북|도감|lorebook|world\s*info)\s*(?:이름|제목|명칭|title|subject)|lore.?subject|book.?title)/i;
const DRAFT_TITLE_RE =
	/(?:(?:항목|엔트리|키워드|카드|로어)?\s*(?:제목|이름|주제|타이틀)|세계관\s*개요|entry\s*title|subject|title)/i;
const DRAFT_KEYWORD_RE = /(?:키워드|트리거|호출어|활성화\s*키|검색\s*키|여러\s*키|keyword|trigger|activation\s*key)/i;
const DRAFT_CONTENT_STRONG_RE = /(?:내용|본문|프롬프트|세부\s*내용|prompt|content|body)/i;
const DRAFT_CONTENT_FALLBACK_RE = /(?:설명|상세|설정|지침|info|desc)/i;
const ALWAYS_CHECKBOX_RE = /(?:항상|상시|고정|전체\s*적용|always|global)/i;
const KEYWORD_PREFIX_RE = /^(?:키워드|keywords?|트리거|triggers?)\s*[:：]\s*(.+)$/i;

const CARD_CONTAINER_RE =
	/(?:^|\s)(?:[a-z0-9_-]+-)?(?:item-card|lore-card|entry-card|lorebook-card|world-card|lore-entry|lore-row|entry-row|entry-item|lorebook-item)(?=$|\s)/i;
const CARD_LIST_PARENT_RE =
	/(?:^|\s)(?:[a-z0-9_-]+[-_])?(?:item[-_]?list|card[-_]?list|entry[-_]?list|lorebook[-_]?list|lore[-_]?list|saved[-_]?entries|lore[-_]?entries|lore[-_]?items|entry[-_]?cards|lore[-_]?cards|item[-_]?cards|world[-_]?entries)(?=$|\s)/i;
const CARD_TITLE_CLASS_RE = /(?:^|[-_\s])(?:title|subject|name|heading|head)(?:$|[-_\s])/i;
const CARD_CONTENT_CLASS_RE = /(?:^|[-_\s])(?:content|body|desc|description|detail|text|markdown)(?:$|[-_\s])/i;
const CARD_KEYWORD_CLASS_RE = /(?:^|[-_\s])(?:keyword|keywords|tag|tags|chip|chips|trigger)(?:$|[-_\s])/i;
const CARD_IGNORED_STRIP_CLASS_RE = /(?:^|[-_\s])(?:drag-handle|handle|grip|order|actions?|btns?|controls?|tools?)(?:$|[-_\s])/i;
const ACTION_BUTTON_TEXT_RE = /^(?:삭제|수정|편집|복사|추가|저장|닫기|취소|열기|접기|이동|edit|delete|remove|copy)$/i;
const LEADING_GRIP_GLYPHS_RE = /^[⋮☰⣿⠿≡]+\s*/;

function norm(value: string | null | undefined): string {
	return (value ?? '').replace(/\s+/g, ' ').trim();
}

function tokenizeAttr(raw: string | null | undefined): string {
	if (!raw) return '';
	return raw
		.replace(/([a-z])([A-Z])/g, '$1 $2')
		.replace(/[_\-.:/[\]]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
}

function isHiddenInline(el: ElementLike): boolean {
	for (let cur: ElementLike | null = el; cur; cur = cur.parentElement) {
		if (cur.getAttribute('aria-hidden') === 'true') return true;
		if (cur === el && cur.getAttribute('hidden') !== null) return true;
		const style = cur.getAttribute('style');
		if (style && /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:!important)?\s*(?:;|$)/i.test(style)) {
			return true;
		}
	}
	return false;
}

const INTERACTIVE_NAV_ROLES = new Set(['tab', 'tablist', 'menubar', 'navigation']);
const TAB_NAV_ANCESTOR_ROLES = new Set(['tablist', 'navigation']);

function hasChromeAncestor(el: ElementLike): boolean {
	for (let cur = el.parentElement; cur; cur = cur.parentElement) {
		if (CHROME_TAGS.has(cur.tagName.toUpperCase())) return true;
	}
	return false;
}

function isInsideInteractiveNav(el: ElementLike): boolean {
	for (let cur: ElementLike | null = el; cur; cur = cur.parentElement) {
		const tag = cur.tagName.toUpperCase();
		if (tag === 'BODY' || tag === 'HTML') break;
		if (tag === 'BUTTON' || tag === 'A') return true;
		const role = (cur.getAttribute('role') ?? '').toLowerCase();
		if (INTERACTIVE_NAV_ROLES.has(role)) return true;
	}
	return false;
}

function hasTabOrNavigationAncestor(el: ElementLike): boolean {
	for (let cur = el.parentElement; cur; cur = cur.parentElement) {
		const tag = cur.tagName.toUpperCase();
		if (tag === 'BODY' || tag === 'HTML') break;
		const role = (cur.getAttribute('role') ?? '').toLowerCase();
		if (TAB_NAV_ANCESTOR_ROLES.has(role)) return true;
	}
	return false;
}

function isEditableControl(el: ElementLike): boolean {
	const tag = el.tagName.toUpperCase();
	if (TEXT_CONTROL_TAGS.has(tag)) return true;
	const editable = el.getAttribute('contenteditable');
	return editable !== null && editable.toLowerCase() !== 'false';
}

function containsEl(ancestor: ElementLike, target: ElementLike): boolean {
	for (let cur: ElementLike | null = target; cur; cur = cur.parentElement) {
		if (cur === ancestor) return true;
	}
	return false;
}

function findDirectLabelText(doc: DocumentLike, el: ElementLike): string {
	const parts: string[] = [];
	const pushClean = (raw: string | null | undefined) => {
		const txt = norm(raw);
		if (txt && txt.length <= 60) parts.push(txt);
	};

	for (let cur = el.parentElement; cur; cur = cur.parentElement) {
		const tag = cur.tagName.toUpperCase();
		if (tag === 'LABEL') {
			const own = norm(cur.textContent);
			const elTxt = norm(el.textContent);
			pushClean(elTxt ? own.replace(elTxt, ' ') : own);
			break;
		}
		if (tag === 'FORM' || tag === 'SECTION' || tag === 'MAIN' || tag === 'BODY') break;
	}

	const id = el.getAttribute('id');
	if (id) {
		for (const lbl of Array.from(doc.querySelectorAll('label'))) {
			if (lbl.getAttribute('for') === id) pushClean(lbl.textContent);
		}
	}

	const parent = el.parentElement;
	if (parent) {
		const siblings = Array.from(parent.children ?? []);
		const idx = siblings.indexOf(el);
		const editableSiblingCount = siblings.filter((s) => isEditableControl(s)).length;
		if (idx >= 0 && editableSiblingCount > 1) {
			for (let i = idx - 1; i >= 0; i -= 1) {
				const sibling = siblings[i]!;
				if (isEditableControl(sibling)) break;
				const tag = sibling.tagName.toUpperCase();
				if (tag === 'LABEL' || tag === 'P' || tag === 'SPAN' || tag === 'STRONG' || /^H[1-4]$/.test(tag)) {
					pushClean(sibling.textContent);
				}
			}
		} else {
			for (const sibling of siblings) {
				if (sibling === el || isEditableControl(sibling)) continue;
				const tag = sibling.tagName.toUpperCase();
				if (tag === 'LABEL' || tag === 'P' || tag === 'SPAN' || tag === 'STRONG' || /^H[1-4]$/.test(tag)) {
					pushClean(sibling.textContent);
				}
			}
		}

		// Handle modern UI wrappers (e.g. group > label/div + input-wrapper > input + counter) one level up.
		const grandparent = parent.parentElement;
		const gpTag = grandparent?.tagName.toUpperCase() ?? '';
		if (
			parts.length === 0 &&
			grandparent &&
			gpTag !== 'FORM' &&
			gpTag !== 'SECTION' &&
			gpTag !== 'MAIN' &&
			gpTag !== 'BODY'
		) {
			const editableInGp = Array.from(
				grandparent.querySelectorAll?.('input, textarea, [contenteditable="true"]') ?? [],
			).filter((node) => {
				if (isHiddenInline(node)) return false;
				if (node.tagName.toUpperCase() === 'INPUT') {
					const t = (node.getAttribute('type') ?? node.type ?? '').toLowerCase();
					return ALLOWED_TEXT_TYPES.has(t) && t !== 'search';
				}
				return isEditableControl(node);
			});
			if (editableInGp.length === 1) {
				for (const gpChild of Array.from(grandparent.children ?? [])) {
					if (gpChild === parent || isEditableControl(gpChild)) continue;
					const gTag = gpChild.tagName.toUpperCase();
					if (
						gTag === 'LABEL' ||
						gTag === 'P' ||
						gTag === 'SPAN' ||
						gTag === 'STRONG' ||
						/^H[1-4]$/.test(gTag) ||
						(gTag === 'DIV' && (gpChild.children?.length ?? 0) === 0)
					) {
						pushClean(gpChild.textContent);
					}
				}
			}
		}
	}

	return norm(parts.join(' '));
}

function controlSignalText(doc: DocumentLike, el: ElementLike): string {
	return norm(
		[
			findDirectLabelText(doc, el),
			el.getAttribute('placeholder'),
			el.getAttribute('data-placeholder'),
			el.getAttribute('aria-label'),
			tokenizeAttr(el.getAttribute('name')),
			tokenizeAttr(el.getAttribute('id')),
		]
			.filter(Boolean)
			.join(' '),
	);
}

function isUsableTextControl(doc: DocumentLike, el: ElementLike): boolean {
	if (hasChromeAncestor(el) || isHiddenInline(el)) return false;
	if (el.getAttribute('disabled') !== null || el.getAttribute('readonly') !== null) return false;
	if (isForbiddenSubmitElement(el, UNKNOWN_PLATFORM_EMPTY_MAP)) return false;
	const nameAttr = (el.getAttribute('name') ?? '').toLowerCase();
	if (nameAttr === 'hiddentextarea') return false;
	const tag = el.tagName.toUpperCase();
	if (tag === 'INPUT') {
		const type = (el.getAttribute('type') ?? el.type ?? '').toLowerCase();
		if (!ALLOWED_TEXT_TYPES.has(type) || type === 'search') return false;
	}
	if (!isReadableFor(el, 'text') || !isWritableFor(el, 'text')) return false;
	const sig = controlSignalText(doc, el);
	if (EXCLUDE_SEARCH_FILTER_RE.test(sig) && tag === 'INPUT') return false;
	return true;
}

function isUsableCheckbox(el: ElementLike): boolean {
	if (hasChromeAncestor(el) || isHiddenInline(el)) return false;
	if (el.getAttribute('disabled') !== null || el.getAttribute('readonly') !== null) return false;
	if (isForbiddenSubmitElement(el, UNKNOWN_PLATFORM_EMPTY_MAP)) return false;
	return el.tagName.toUpperCase() === 'INPUT' && isWritableFor(el, 'checkbox');
}

function readControlText(el: ElementLike): string {
	const tag = el.tagName.toUpperCase();
	if (tag === 'INPUT' || tag === 'TEXTAREA') {
		return typeof el.value === 'string' ? el.value : '';
	}
	return readContentEditableText(el);
}

function isCheckboxChecked(el: ElementLike): boolean {
	if (el.tagName.toUpperCase() === 'INPUT') return Boolean(el.checked);
	return el.getAttribute('aria-checked') === 'true';
}

function ancestorSignalsText(el: ElementLike): string {
	const parts: string[] = [];
	let cur: ElementLike | null = el;
	for (let depth = 0; cur && depth < 6; depth += 1) {
		const idCls = tokenizeAttr(`${cur.getAttribute('id') ?? ''} ${cur.getAttribute('class') ?? ''}`);
		if (idCls) parts.push(idCls);
		for (const child of Array.from(cur.children ?? [])) {
			const tag = child.tagName.toUpperCase();
			if (/^H[1-4]$/.test(tag) || tag === 'P' || tag === 'LABEL' || tag === 'STRONG') {
				const txt = norm(child.textContent);
				if (txt && txt.length <= 60) parts.push(txt);
			}
		}
		if (cur.tagName.toUpperCase() === 'FORM' || cur.tagName.toUpperCase() === 'MAIN' || cur.tagName.toUpperCase() === 'BODY') {
			break;
		}
		cur = cur.parentElement;
	}
	return norm(parts.join(' '));
}

function findAddEntryButton(container: ElementLike): { el: ElementLike; label: string } | null {
	try {
		const buttons = Array.from(container.querySelectorAll?.('button, [role="button"]') ?? []);
		for (const btn of buttons) {
			if (hasChromeAncestor(btn) || isHiddenInline(btn)) continue;
			const typeAttr = (btn.getAttribute('type') ?? '').toLowerCase();
			if (typeAttr === 'submit') continue;
			const label = norm(btn.textContent) || norm(btn.getAttribute('aria-label'));
			if (!label || label.length > 24) continue;
			if (FORBIDDEN_BUTTON_TEXT_PATTERN.test(label)) continue;
			if (ADD_ENTRY_BUTTON_RE.test(label)) return { el: btn, label };
		}
	} catch {
		// Ignore query errors on partial DOMs.
	}
	return null;
}

const SELECTED_TAB_CLASS_RE = /(?:^|[\s_-])(?:active|selected|current|on)(?:$|[\s_-])/i;

function isInHiddenSubtree(el: ElementLike): boolean {
	for (let cur: ElementLike | null = el; cur; cur = cur.parentElement) {
		if (cur.getAttribute('hidden') !== null) return true;
	}
	return isHiddenInline(el);
}

function isSelectedTab(tab: ElementLike): boolean {
	if (tab.getAttribute('aria-selected') === 'true') return true;
	const current = tab.getAttribute('aria-current');
	if (current !== null && current !== 'false') return true;
	if ((tab.getAttribute('data-state') ?? '').toLowerCase() === 'active') return true;
	return SELECTED_TAB_CLASS_RE.test(tab.getAttribute('class') ?? '');
}

function tabPanelFor(doc: DocumentLike, tab: ElementLike): ElementLike | null {
	const controls = tab.getAttribute('aria-controls');
	const tabId = tab.getAttribute('id');
	if (!controls && !tabId) return null;
	for (const panel of Array.from(doc.querySelectorAll('[role="tabpanel"], [id]'))) {
		if (controls && panel.getAttribute('id') === controls) return panel;
		if (tabId && panel.getAttribute('role') === 'tabpanel' && panel.getAttribute('aria-labelledby') === tabId) return panel;
	}
	return null;
}

/**
 * A tab or navigation item named for a lorebook counts when it is the open one and the open view offers an add button,
 * which may say only 추가. A closed lorebook tab next to another editor's 추가 does not.
 */
function hasOpenLorebookTab(doc: DocumentLike): boolean {
	const addButtons = Array.from(doc.querySelectorAll('button, [role="button"]')).filter((btn) => {
		if (hasChromeAncestor(btn) || isInHiddenSubtree(btn) || hasTabOrNavigationAncestor(btn)) return false;
		if ((btn.getAttribute('role') ?? '').toLowerCase() === 'tab') return false;
		const label = norm(btn.textContent) || norm(btn.getAttribute('aria-label'));
		return label.length <= 24 && !FORBIDDEN_BUTTON_TEXT_PATTERN.test(label) && ADD_ENTRY_BUTTON_RE.test(label);
	});
	if (addButtons.length === 0) return false;

	const tabs = Array.from(doc.querySelectorAll('[role="tab"], button, a')).filter(
		(el) => (el.getAttribute('role') ?? '').toLowerCase() === 'tab' || hasTabOrNavigationAncestor(el),
	);
	for (const tab of tabs) {
		if (isInHiddenSubtree(tab)) continue;
		const label = norm(tab.textContent) || norm(tab.getAttribute('aria-label'));
		if (!label || label.length > 40 || !LOREBOOK_DOMAIN_RE.test(label)) continue;
		if (tab.getAttribute('aria-selected') === 'false') continue;
		const panel = tabPanelFor(doc, tab);
		if (panel ? isInHiddenSubtree(panel) : !isSelectedTab(tab)) continue;
		if (!panel || addButtons.some((btn) => containsEl(panel, btn))) return true;
	}
	return false;
}

function hasLorebookDomainSignal(doc: DocumentLike): boolean {
	const headings = Array.from(doc.querySelectorAll('title, h1, h2, h3, h4, strong, label'));
	for (const node of headings) {
		if (hasChromeAncestor(node) || isHiddenInline(node) || isInsideInteractiveNav(node)) continue;
		const txt = norm(node.textContent);
		const aria = norm(node.getAttribute('aria-label'));
		if (txt.length <= 80 && LOREBOOK_DOMAIN_RE.test(txt)) return true;
		if (aria.length <= 80 && LOREBOOK_DOMAIN_RE.test(aria)) return true;
	}

	const buttons = Array.from(doc.querySelectorAll('button, [role="button"]'));
	for (const btn of buttons) {
		if (hasChromeAncestor(btn) || isHiddenInline(btn) || hasTabOrNavigationAncestor(btn)) continue;
		const txt = norm(btn.textContent) || norm(btn.getAttribute('aria-label'));
		if (txt.length <= 40 && LOREBOOK_ADD_DOMAIN_BUTTON_RE.test(txt)) return true;
	}

	const inputs = Array.from(doc.querySelectorAll('input, textarea, [contenteditable="true"]'));
	for (const el of inputs) {
		if (hasChromeAncestor(el) || isHiddenInline(el)) continue;
		const sig = `${el.getAttribute('placeholder') ?? ''} ${tokenizeAttr(el.getAttribute('name'))} ${tokenizeAttr(el.getAttribute('id'))} ${el.getAttribute('aria-label') ?? ''}`;
		if (LOREBOOK_DOMAIN_RE.test(sig)) return true;
	}
	return hasOpenLorebookTab(doc);
}

/**
 * The shape of a sibling that can be one lorebook row: one content area plus at least one text input (name, keyword),
 * none of them a main character field. A card holding a lone textarea (an author note, a description) is not a row.
 */
function inlineRowShape(doc: DocumentLike, child: ElementLike): string | null {
	if (isHiddenInline(child)) return null;
	const areas = Array.from(child.querySelectorAll?.('textarea, [contenteditable="true"]') ?? []).filter((t) =>
		isUsableTextControl(doc, t),
	);
	if (areas.length !== 1) return null;
	const inputs = Array.from(child.querySelectorAll?.('input') ?? []).filter((el) => isUsableTextControl(doc, el));
	if (inputs.length === 0) return null;
	if ([...areas, ...inputs].some((el) => MAIN_CHARACTER_FORM_RE.test(controlSignalText(doc, el)))) return null;
	return `${child.tagName.toUpperCase()}:${inputs.length}`;
}

/**
 * Sibling rows that repeat one name/keyword/content shape; the largest set of two or more alike wins. Inside `scope`
 * (a section the page itself names as its lorebook) one row is enough.
 */
function findInlineRowGroups(doc: DocumentLike, scope: ElementLike | null = null): ElementLike[][] {
	const groups: ElementLike[][] = [];
	const seenParents = new Set<ElementLike>();
	const minRows = scope ? 1 : 2;
	const textareas = Array.from(doc.querySelectorAll('textarea, [contenteditable="true"]')).filter(
		(el) => isUsableTextControl(doc, el) && (!scope || containsEl(scope, el)),
	);

	for (const area of textareas) {
		for (let cur = area.parentElement, depth = 0; cur && depth < 4; cur = cur.parentElement, depth += 1) {
			const parent = cur.parentElement;
			if (scope && (!parent || !containsEl(scope, parent))) break;
			if (!parent || seenParents.has(parent) || CHROME_TAGS.has(parent.tagName.toUpperCase())) continue;
			const byShape = new Map<string, ElementLike[]>();
			for (const child of Array.from(parent.children ?? [])) {
				const shape = inlineRowShape(doc, child);
				if (shape) byShape.set(shape, [...(byShape.get(shape) ?? []), child]);
			}
			const rows = [...byShape.values()].reduce<ElementLike[]>((best, set) => (set.length > best.length ? set : best), []);
			if (rows.length >= minRows) {
				seenParents.add(parent);
				groups.push(rows);
				break;
			}
		}
	}
	return groups;
}

function detectBookTitle(doc: DocumentLike, scopeEls: readonly ElementLike[]): { input: ElementLike | null; value?: string } {
	for (const el of scopeEls) {
		if (el.tagName.toUpperCase() !== 'INPUT') continue;
		const sig = controlSignalText(doc, el);
		if (BOOK_TITLE_RE.test(sig)) {
			const val = norm(readControlText(el));
			return { input: el, ...(val ? { value: val } : {}) };
		}
	}
	return { input: null };
}

function countControlsInContainer(doc: DocumentLike, container: ElementLike): number {
	const raw = Array.from(container.querySelectorAll?.('input, textarea, [contenteditable="true"]') ?? []);
	return raw.filter((el) => isUsableTextControl(doc, el)).length;
}

function containerHasMainCharacterSignals(doc: DocumentLike, container: ElementLike): boolean {
	const raw = Array.from(container.querySelectorAll?.('input, textarea, [contenteditable="true"]') ?? []);
	let hits = 0;
	for (const el of raw) {
		if (!isUsableTextControl(doc, el)) continue;
		if (MAIN_CHARACTER_FORM_RE.test(controlSignalText(doc, el))) hits += 1;
	}
	return hits >= 2;
}

interface DraftCandidateResult {
	controls: ResolvedDraftControls;
	container: ElementLike;
	bookTitle?: string;
	maxContentChars: number | null;
	addButtonHint?: string;
	hasAlwaysOn: boolean;
}

function pickBestDraftContainer(
	doc: DocumentLike,
	inlineRowElements: ReadonlySet<ElementLike>,
): DraftCandidateResult | null {
	const allTextControls = Array.from(doc.querySelectorAll('input, textarea, [contenteditable="true"]')).filter(
		(el) => isUsableTextControl(doc, el) && !inlineRowElements.has(el),
	);
	if (allTextControls.length === 0) return null;

	const bookTitleProbe = detectBookTitle(doc, allTextControls);
	const candidateAreas = allTextControls.filter((el) => {
		const tag = el.tagName.toUpperCase();
		if (tag !== 'TEXTAREA' && el.getAttribute('contenteditable')?.toLowerCase() !== 'true') return false;
		return !MAIN_CHARACTER_FORM_RE.test(controlSignalText(doc, el));
	});
	if (candidateAreas.length === 0) return null;

	// Rank candidate containers wrapping a prompt/content textarea and a title input.
	interface ScoredDraft {
		score: number;
		result: DraftCandidateResult;
	}
	const scored: ScoredDraft[] = [];
	const seenContainers = new Set<ElementLike>();

	for (const area of candidateAreas) {
		for (let container = area.parentElement, depth = 0; container && depth < 5; container = container.parentElement, depth += 1) {
			const cTag = container.tagName.toUpperCase();
			if (cTag === 'BODY' || cTag === 'HTML') break;
			if (seenContainers.has(container)) continue;
			seenContainers.add(container);

			const totalControls = countControlsInContainer(doc, container);
			if (totalControls < 2 || totalControls > 5) continue;
			if (containerHasMainCharacterSignals(doc, container)) continue;

			const controls = Array.from(container.querySelectorAll?.('input, textarea, [contenteditable="true"]') ?? []).filter(
				(el) => isUsableTextControl(doc, el) && !inlineRowElements.has(el),
			);
			const nonBookInputs = controls.filter((el) => {
				if (el === bookTitleProbe.input) return false;
				return el.tagName.toUpperCase() === 'INPUT';
			});
			const areasInBox = controls.filter(
				(el) => el.tagName.toUpperCase() === 'TEXTAREA' || el.getAttribute('contenteditable')?.toLowerCase() === 'true',
			);
			if (nonBookInputs.length === 0 || areasInBox.length === 0) continue;

			// Reject containers that look like a main character form rather than a lorebook entry box.
			if (nonBookInputs.some((el) => MAIN_CHARACTER_FORM_RE.test(controlSignalText(doc, el)))) continue;
			if (areasInBox.some((el) => MAIN_CHARACTER_FORM_RE.test(controlSignalText(doc, el)))) continue;

			const keywordsInput =
				nonBookInputs.find((el) => DRAFT_KEYWORD_RE.test(controlSignalText(doc, el))) ?? null;
			const titleCandidates = nonBookInputs.filter((el) => el !== keywordsInput && !BOOK_TITLE_RE.test(controlSignalText(doc, el)));
			const titleInput =
				titleCandidates.find((el) => DRAFT_TITLE_RE.test(controlSignalText(doc, el))) ?? titleCandidates[0] ?? null;
			if (!titleInput) continue;

			const contentArea =
				areasInBox.find((el) => DRAFT_CONTENT_STRONG_RE.test(controlSignalText(doc, el))) ??
				areasInBox.find((el) => DRAFT_CONTENT_FALLBACK_RE.test(controlSignalText(doc, el))) ??
				areasInBox[0] ??
				null;
			if (!contentArea) continue;

			// Title must be an input; content can be textarea, input, or contenteditable (already validated by isUsableTextControl).
			if (titleInput.tagName.toUpperCase() !== 'INPUT') continue;

			const checkboxes = Array.from(container.querySelectorAll?.('input') ?? []).filter(isUsableCheckbox);
			const alwaysCheckbox =
				checkboxes.find((el) => ALWAYS_CHECKBOX_RE.test(controlSignalText(doc, el))) ?? checkboxes[0] ?? null;

			const addBtn =
				findAddEntryButton(container) ?? (container.parentElement ? findAddEntryButton(container.parentElement) : null);

			const containerLoreSignal =
				LOREBOOK_DOMAIN_RE.test(ancestorSignalsText(container)) ||
				LOREBOOK_DOMAIN_RE.test(controlSignalText(doc, titleInput)) ||
				LOREBOOK_DOMAIN_RE.test(controlSignalText(doc, contentArea)) ||
				Boolean(keywordsInput) ||
				Boolean(addBtn);
			if (!containerLoreSignal) continue;

			let score = 0;
			if (DRAFT_TITLE_RE.test(controlSignalText(doc, titleInput))) score += 3;
			if (DRAFT_CONTENT_STRONG_RE.test(controlSignalText(doc, contentArea))) score += 4;
			else if (DRAFT_CONTENT_FALLBACK_RE.test(controlSignalText(doc, contentArea))) score += 2;
			if (keywordsInput) score += 2.5;
			if (alwaysCheckbox) score += 1.5;
			if (addBtn) score += 2.5;
			if (bookTitleProbe.input && !containsEl(container, bookTitleProbe.input)) score += 1.5;
			if (controls.length <= 4) score += 1;

			const { liveLimit } = readLiveMaxLength(contentArea, {
				key: 'content',
				label: '내용',
				selectors: [],
				kind: 'textarea',
			});

			scored.push({
				score,
				result: {
					controls: {
						anchor: titleInput,
						title: titleInput,
						content: contentArea,
						keywords: keywordsInput,
						alwaysCheckbox,
					},
					container,
					...(bookTitleProbe.value ? { bookTitle: bookTitleProbe.value } : {}),
					maxContentChars: liveLimit,
					...(addBtn ? { addButtonHint: addBtn.label } : {}),
					hasAlwaysOn: Boolean(alwaysCheckbox),
				},
			});
		}
	}

	scored.sort((a, b) => b.score - a.score);
	return scored[0]?.result ?? null;
}

function stripIgnoredCardText(node: ElementLike): string {
	const cloneIgnore = (el: ElementLike): string => {
		const tag = el.tagName.toUpperCase();
		if (tag === 'BUTTON' || el.getAttribute('role') === 'button') return '';
		const cls = el.getAttribute('class') ?? '';
		if (!CARD_TITLE_CLASS_RE.test(cls) && CARD_IGNORED_STRIP_CLASS_RE.test(cls)) return '';
		const children = Array.from(el.children ?? []);
		if (children.length === 0) return el.textContent ?? '';
		let combined = el.textContent ?? '';
		for (const child of children) {
			const cTag = child.tagName.toUpperCase();
			const cCls = child.getAttribute('class') ?? '';
			if (cTag === 'BUTTON' || child.getAttribute('role') === 'button' || CARD_IGNORED_STRIP_CLASS_RE.test(cCls)) {
				const cText = child.textContent ?? '';
				if (cText) combined = combined.replace(cText, ' ');
			}
		}
		return combined;
	};
	return norm(cloneIgnore(node)).replace(LEADING_GRIP_GLYPHS_RE, '').trim();
}

function parseKeywordsFromNode(node: ElementLike): string[] {
	const chips = Array.from(node.querySelectorAll?.('span, li, div, p') ?? []).filter((child) => {
		const children = Array.from(child.children ?? []);
		if (children.length > 0) return false;
		const cls = child.getAttribute('class') ?? '';
		return CARD_KEYWORD_CLASS_RE.test(cls) || CARD_KEYWORD_CLASS_RE.test(child.parentElement?.getAttribute('class') ?? '');
	});
	const raw = norm(node.textContent);
	const prefixMatch = KEYWORD_PREFIX_RE.exec(raw);
	if (prefixMatch?.[1]) {
		return prefixMatch[1]
			.split(/[,，]/)
			.map((kw) => kw.replace(/^#+/, '').trim())
			.filter(Boolean);
	}
	if (chips.length > 0) {
		const out: string[] = [];
		for (const chip of chips) {
			const txt = norm(chip.textContent).replace(/^#+/, '').trim();
			if (txt && txt.length <= 40 && !KEYWORD_PREFIX_RE.test(txt)) out.push(txt);
		}
		if (out.length > 0) return out;
	}
	return raw
		.replace(/^키워드\s*[:：]?\s*/i, '')
		.split(/[,，]/)
		.map((kw) => kw.replace(/^#+/, '').trim())
		.filter((kw) => kw.length > 0 && kw.length <= 40);
}

function allDescendants(root: ElementLike): ElementLike[] {
	const out: ElementLike[] = [];
	const walk = (node: ElementLike) => {
		for (const child of Array.from(node.children ?? [])) {
			out.push(child);
			walk(child);
		}
	};
	walk(root);
	return out;
}

function readCardDescendantText(
	card: ElementLike,
	classRe: RegExp,
	fallbackTags: readonly string[],
): string {
	const descendants = allDescendants(card);
	for (const node of descendants) {
		if (node.tagName.toUpperCase() === 'BUTTON' || node.getAttribute('role') === 'button') continue;
		const cls = node.getAttribute('class') ?? '';
		if (classRe.test(cls)) {
			const txt = stripIgnoredCardText(node);
			if (txt) return txt;
		}
	}
	for (const tagName of fallbackTags) {
		for (const node of descendants) {
			if (node.tagName.toUpperCase() !== tagName) continue;
			const cls = node.getAttribute('class') ?? '';
			if (CARD_KEYWORD_CLASS_RE.test(cls) || CARD_IGNORED_STRIP_CLASS_RE.test(cls)) continue;
			const txt = stripIgnoredCardText(node);
			if (txt && !ACTION_BUTTON_TEXT_RE.test(txt) && !KEYWORD_PREFIX_RE.test(txt)) return txt;
		}
	}
	return '';
}

function readReadonlyCards(doc: DocumentLike, draftContainer: ElementLike | null): ExtensionLorebookEntry[] {
	const entries: ExtensionLorebookEntry[] = [];
	const seenCards = new Set<ElementLike>();
	const seenSignatures = new Set<string>();

	const candidates = Array.from(doc.querySelectorAll('article, li, div, section')).filter((node) => {
		if (hasChromeAncestor(node) || isHiddenInline(node)) return false;
		if (draftContainer && (containsEl(draftContainer, node) || containsEl(node, draftContainer))) return false;
		const hasFormControls = (node.querySelectorAll?.('input, textarea, [contenteditable="true"]') ?? []).length > 0;
		if (hasFormControls) return false;
		const cls = node.getAttribute('class') ?? '';
		if (CARD_TITLE_CLASS_RE.test(cls) || CARD_CONTENT_CLASS_RE.test(cls) || CARD_KEYWORD_CLASS_RE.test(cls)) {
			return false;
		}
		const parentId = node.parentElement?.getAttribute('id') ?? '';
		const parentCls = node.parentElement?.getAttribute('class') ?? '';
		const parentSig = `${parentId} ${parentCls}`.trim();
		const matchesCardHint = CARD_CONTAINER_RE.test(cls) || CARD_LIST_PARENT_RE.test(parentSig);
		if (!matchesCardHint) return false;
		const children = Array.from(node.children ?? []);
		return children.length >= 2 || Boolean(node.querySelector?.('p, h2, h3, h4, strong, div'));
	});

	for (const card of candidates) {
		// Skip wrapper containers that wrap already-candidate child cards.
		const hasCandidateChild = candidates.some((other) => other !== card && containsEl(card, other));
		if (hasCandidateChild || seenCards.has(card)) continue;

		const title = readCardDescendantText(card, CARD_TITLE_CLASS_RE, ['H3', 'H4', 'H2', 'STRONG', 'HEADER']);
		let content = readCardDescendantText(card, CARD_CONTENT_CLASS_RE, ['P', 'DIV']);
		if (content === title) {
			// Fallback to second meaningful leaf text block if class selectors didn't differentiate title vs body.
			const leafBlocks = Array.from(card.querySelectorAll?.('p, div, span') ?? [])
				.filter((el) => {
					if (el.tagName.toUpperCase() === 'BUTTON' || el.getAttribute('role') === 'button') return false;
					const cls = el.getAttribute('class') ?? '';
					if (CARD_KEYWORD_CLASS_RE.test(cls) || CARD_IGNORED_STRIP_CLASS_RE.test(cls)) return false;
					return (el.children?.length ?? 0) === 0;
				})
				.map((el) => norm(el.textContent))
				.filter((t) => t.length > 0 && t !== title && !ACTION_BUTTON_TEXT_RE.test(t) && !KEYWORD_PREFIX_RE.test(t));
			content = leafBlocks.find((t) => !ALWAYS_CHECKBOX_RE.test(t)) ?? '';
		}
		if (!content && !title) continue;
		if (!content) continue;

		const cardDescendants = allDescendants(card);
		const kwNodes = cardDescendants.filter((el) => {
			const cls = el.getAttribute('class') ?? '';
			if (CARD_KEYWORD_CLASS_RE.test(cls)) return true;
			return KEYWORD_PREFIX_RE.test(norm(el.textContent));
		});
		const keywords = kwNodes.length > 0 ? parseKeywordsFromNode(kwNodes[0]!) : [];
		const hasAlwaysBadge = cardDescendants.some((el) => {
			if ((el.children?.length ?? 0) > 0) return false;
			if (kwNodes.some((kwRoot) => containsEl(kwRoot, el))) return false;
			const txt = norm(el.textContent);
			return txt.length > 0 && txt.length <= 20 && /^(?:항상\s*적용|상시\s*적용|항상|고정|always\s*on|global)$/i.test(txt);
		});
		const cardText = norm(card.textContent);
		const isAlwaysOn =
			keywords.length === 0 &&
			(hasAlwaysBadge || /(?:^|\s)(?:항상\s*적용|상시\s*적용|항상|always\s*on|global)(?:\s|$)/i.test(cardText));

		const sig = `${title}\u0000${content}`;
		if (seenSignatures.has(sig)) continue;
		seenSignatures.add(sig);
		seenCards.add(card);

		entries.push({
			title,
			content,
			keywords,
			isAlwaysOn,
			isEnabled: true,
		});
	}
	return entries;
}

/** One editable lorebook row's own boxes; a blank row has them too. */
export interface UniversalLoreRow {
	row: ElementLike;
	title: ElementLike | null;
	keywords: ElementLike | null;
	content: ElementLike;
	always: ElementLike | null;
}

function inlineRowControls(doc: DocumentLike, row: ElementLike): UniversalLoreRow | null {
	const content = Array.from(row.querySelectorAll?.('textarea, [contenteditable="true"]') ?? []).find((el) =>
		isUsableTextControl(doc, el),
	);
	if (!content) return null;
	const inputs = Array.from(row.querySelectorAll?.('input') ?? []).filter((el) => isUsableTextControl(doc, el));
	const keywords = inputs.find((el) => DRAFT_KEYWORD_RE.test(controlSignalText(doc, el))) ?? null;
	const title = inputs.find((el) => el !== keywords) ?? null;
	const always =
		Array.from(row.querySelectorAll?.('input, [role="switch"]') ?? []).find(
			(el) => isUsableCheckbox(el) || el.getAttribute('role') === 'switch',
		) ?? null;
	return { row, title, keywords, content, always };
}

/**
 * The editable rows of a lorebook edited in place, blank ones included, in page order. With `scope`, the page's own
 * lorebook section, only rows inside it count, and a single row is enough.
 */
export function universalLorebookRows(doc: DocumentLike, scope: ElementLike | null = null): UniversalLoreRow[] {
	if (!scope && !hasLorebookDomainSignal(doc)) return [];
	return findInlineRowGroups(doc, scope).flatMap((group) =>
		group.map((row) => inlineRowControls(doc, row)).filter((row): row is UniversalLoreRow => row !== null),
	);
}

function readInlineEditableRows(
	doc: DocumentLike,
	inlineGroups: readonly ElementLike[][],
): { entries: ExtensionLorebookEntry[]; maxContentChars: number | null; hasAlwaysOn: boolean } {
	const entries: ExtensionLorebookEntry[] = [];
	const seenSig = new Set<string>();
	let maxContentChars: number | null = null;
	let hasAlwaysOn = false;

	for (const group of inlineGroups) {
		for (const row of group) {
			const controls = inlineRowControls(doc, row);
			if (!controls) continue;
			const area = controls.content;
			if (maxContentChars === null) {
				const { liveLimit } = readLiveMaxLength(area, {
					key: 'content',
					label: '내용',
					selectors: [],
					kind: 'textarea',
				});
				if (liveLimit !== null) maxContentChars = liveLimit;
			}
			const content = readControlText(area);
			const title = controls.title ? norm(readControlText(controls.title)) : '';
			const chipEls = Array.from(row.querySelectorAll?.('span, li, button') ?? []).filter((el) =>
				CARD_KEYWORD_CLASS_RE.test(el.getAttribute('class') ?? ''),
			);
			const chipKeywords = chipEls.map((el) => norm(el.textContent).replace(/^#+/, '').trim()).filter(Boolean);
			const rawKwText = controls.keywords ? readControlText(controls.keywords) : '';
			const inputKeywords = rawKwText
				.split(/[,，\n]/)
				.map((kw) => kw.replace(/^#+/, '').trim())
				.filter(Boolean);
			const keywords = chipKeywords.length > 0 ? chipKeywords : inputKeywords;

			if (controls.always) hasAlwaysOn = true;
			const isAlwaysOn = controls.always ? isCheckboxChecked(controls.always) : false;

			if (!content.trim() && !title) continue;
			const sig = `${title}\u0000${content}`;
			if (seenSig.has(sig)) continue;
			seenSig.add(sig);

			entries.push({
				title,
				content,
				keywords,
				isAlwaysOn,
				isEnabled: true,
			});
		}
	}

	return { entries, maxContentChars, hasAlwaysOn };
}

/**
 * Detects generic lorebook draft controls and/or existing lorebook cards/rows without platform maps or selectors.
 */
export function detectUniversalLorebook(doc: DocumentLike): UniversalLorebookDetection {
	const empty: UniversalLorebookDetection = {
		detected: false,
		draftControls: null,
		maxContentChars: null,
		entries: [],
		hasAlwaysOn: false,
	};

	const allInputSignals = Array.from(doc.querySelectorAll('input, textarea'))
		.filter((el) => !hasChromeAncestor(el))
		.map((el) => `${el.getAttribute('placeholder') ?? ''} ${el.getAttribute('name') ?? ''} ${el.getAttribute('id') ?? ''}`)
		.join(' ');
	const negativeHits = (allInputSignals.match(new RegExp(PAGE_NEGATIVE_OVERALL_RE.source, 'gi')) ?? []).length;
	if (negativeHits >= 2) return empty;

	if (!hasLorebookDomainSignal(doc)) return empty;

	const inlineGroups = findInlineRowGroups(doc);
	const inlineElements = new Set<ElementLike>();
	for (const group of inlineGroups) {
		for (const row of group) {
			for (const el of Array.from(row.querySelectorAll?.('input, textarea, [contenteditable="true"]') ?? [])) {
				inlineElements.add(el);
			}
		}
	}

	const draft = pickBestDraftContainer(doc, inlineElements);
	const readonlyEntries = readReadonlyCards(doc, draft?.container ?? null);
	const inlineResult = readInlineEditableRows(doc, inlineGroups);

	const entries = [...readonlyEntries, ...inlineResult.entries];
	const bookTitleProbe = draft?.bookTitle
		? draft.bookTitle
		: detectBookTitle(
				doc,
				Array.from(doc.querySelectorAll('input')).filter((el) => isUsableTextControl(doc, el)),
			).value;

	const maxContentChars = draft?.maxContentChars ?? inlineResult.maxContentChars ?? null;
	const hasAlwaysOn = Boolean(draft?.hasAlwaysOn || inlineResult.hasAlwaysOn || entries.some((e) => e.isAlwaysOn));
	const detected = Boolean(draft?.controls || entries.length > 0);

	if (!detected) return empty;

	return {
		detected: true,
		...(bookTitleProbe ? { bookTitle: bookTitleProbe } : {}),
		draftControls: draft?.controls ?? null,
		...(draft?.addButtonHint ? { addButtonHint: draft.addButtonHint } : {}),
		maxContentChars,
		entries,
		hasAlwaysOn,
	};
}
