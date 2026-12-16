/**
 * The in-page icon on a lorebook editor: which boxes belong to it, what the page already holds, and the Fill a choice
 * in the list sends. It never clicks the page: a 새 항목 form is filled and the creator presses the site's own add
 * button; rows are written where they stand (모두 넣기 uses blank rows only and says how many more it needs); a page
 * with a bridge (Split Studio) takes the entries through it. Every write keeps what it replaced for 되돌리기, and
 * 모두 넣기 writes only entries the page does not hold yet, matched as the list marks 추가됨 (title and text, then
 * title, then text), so running it again adds nothing and an entry the creator edited on the page is not doubled.
 */
import {
	readLiveMaxLength,
	setCheckboxReactSafe,
	setElementValueReactSafe,
	type DocumentLike,
	type ElementLike,
} from './domEngine';
import { lorebookRule, restorePageLorebook, writePageLorebook, type LorebookBridge } from './lorebookBridge';
import { findPlatformMapByUrl } from './platformMaps';
import { planRowEntries } from './lorebookRowPlan';
import type { ResolvedDraftControls } from './lorebookRows';
import type { InlineLoreLayout, InlineLoreSignature, InlineLoreTarget } from './inlineProtocol';
import { LORE_SIGNATURE_MAX } from './inlineLoreList';
import { matchExistingEntries } from './pageLorebookPickerLogic';
import type { ExtensionLorebookEntry, PlatformFormMap } from './types';
import { detectUniversalLorebook, universalLorebookRows, type UniversalLoreRow } from './universalLorebook';

export type LoreRole = 'title' | 'keywords' | 'content';

export interface LoreBox {
	el: ElementLike;
	role: LoreRole;
}

export interface LoreEditor {
	layout: InlineLoreLayout;
	boxes: LoreBox[];
	draft: ResolvedDraftControls | null;
	rows: UniversalLoreRow[];
	/** The entries the page shows (cards and written rows); a bridge page is read when the list opens. */
	onPage: InlineLoreSignature[];
	/** The platform map whose lorebook bridge the page announced. */
	map: PlatformFormMap | null;
}

const BRIDGE_ATTRIBUTE = 'data-pluto-bridge';

function rowBoxes(rows: readonly UniversalLoreRow[], titles: boolean): LoreBox[] {
	return rows.flatMap((row) => [
		...(row.title ? [{ el: row.title, role: titles ? ('title' as const) : ('keywords' as const) }] : []),
		...(row.keywords ? [{ el: row.keywords, role: 'keywords' as const }] : []),
		{ el: row.content, role: 'content' as const },
	]);
}

function bridgeMap(doc: DocumentLike, url: string, maps: readonly PlatformFormMap[]): PlatformFormMap | null {
	const map = findPlatformMapByUrl(url, [...maps]);
	const rule = map ? lorebookRule(map, url) : null;
	if (!map || !rule?.bridge) return null;
	return doc.querySelector('html')?.getAttribute(BRIDGE_ATTRIBUTE) === rule.bridge ? map : null;
}

function bridgeScope(doc: DocumentLike, map: PlatformFormMap, url: string): ElementLike | null {
	for (const selector of lorebookRule(map, url)?.selectors ?? []) {
		try {
			const found = doc.querySelector(selector);
			if (found) return found;
		} catch {
			// A selector this browser does not take.
		}
	}
	return null;
}

/**
 * The lorebook editor on the page, or null. A page that announces its lorebook bridge uses it, with the rows inside
 * the map's lorebook section as the boxes; otherwise the editor is detected from the page alone: a 새 항목 form, or
 * rows edited in place.
 */
export function locateLoreEditor(doc: DocumentLike, url: string, maps: readonly PlatformFormMap[]): LoreEditor | null {
	const map = bridgeMap(doc, url, maps);
	if (map) {
		const scope = bridgeScope(doc, map, url);
		const rows = scope ? universalLorebookRows(doc, scope) : [];
		// Without a title box in its rows, a bridge page's boxes never filter the list as one types.
		return rows.length > 0 ? { layout: 'bridge', boxes: rowBoxes(rows, false), draft: null, rows, onPage: [], map } : null;
	}
	const detected = detectUniversalLorebook(doc);
	if (!detected.detected) return null;
	const onPage = detected.entries.slice(0, LORE_SIGNATURE_MAX).map((entry) => ({ title: entry.title, content: entry.content }));
	const draft = detected.draftControls;
	if (draft) {
		const boxes: LoreBox[] = [
			{ el: draft.title, role: 'title' },
			...(draft.keywords ? [{ el: draft.keywords, role: 'keywords' as const }] : []),
			{ el: draft.content, role: 'content' },
		];
		return { layout: 'draft', boxes, draft, rows: [], onPage, map: null };
	}
	const rows = universalLorebookRows(doc);
	if (rows.length === 0) return null;
	return { layout: 'rows', boxes: rowBoxes(rows, true), draft: null, rows, onPage, map: null };
}

/** The page's entries through its bridge, for 추가됨; empty when it does not answer. */
export async function readBridgeSignatures(bridge: LorebookBridge): Promise<InlineLoreSignature[]> {
	const response = await bridge.send({ op: 'lorebook.read' });
	if (!response?.ok) return [];
	return response.entries.slice(0, LORE_SIGNATURE_MAX).map((entry) => ({ title: entry.title, content: entry.content }));
}

function textOf(el: ElementLike): string {
	return typeof el.value === 'string' ? el.value : (el.textContent ?? '');
}

function limitOf(el: ElementLike): number | null {
	const kind = el.tagName.toUpperCase() === 'INPUT' ? 'text' : 'textarea';
	return readLiveMaxLength(el, { key: 'lorebook', label: '', selectors: [], kind }).liveLimit;
}

/** `text` cut to `limit` UTF-16 units (what maxlength counts), never through a surrogate pair. */
export function fitText(text: string, limit: number | null): string {
	if (limit === null || text.length <= limit) return text;
	const end = /[\uD800-\uDBFF]/.test(text.charAt(limit - 1)) ? limit - 1 : limit;
	return text.slice(0, end);
}

export interface LoreFilledBox {
	el: ElementLike;
	/** The box's limit when the text was cut to it. */
	cutAt: number | null;
}

type Snapshot = Array<{ el: ElementLike; value: string } | { el: ElementLike; checked: boolean }>;

class Writer {
	readonly snapshot: Snapshot = [];
	readonly filled: LoreFilledBox[] = [];

	constructor(private readonly doc: DocumentLike) {}

	text(el: ElementLike, value: string): void {
		const limit = limitOf(el);
		const fitted = fitText(value, limit);
		this.snapshot.push({ el, value: textOf(el) });
		setElementValueReactSafe(this.doc, el, fitted);
		this.filled.push({ el, cutAt: fitted.length < value.length ? limit : null });
	}

	check(el: ElementLike, checked: boolean): void {
		if (Boolean(el.checked) === checked) return;
		this.snapshot.push({ el, checked: Boolean(el.checked) });
		setCheckboxReactSafe(this.doc, el, checked);
	}

	entry(
		boxes: { title: ElementLike | null; keywords: ElementLike | null; content: ElementLike; always: ElementLike | null },
		entry: Pick<ExtensionLorebookEntry, 'title' | 'content' | 'keywords' | 'isAlwaysOn'>,
	): void {
		if (boxes.title) this.text(boxes.title, entry.title);
		if (boxes.keywords) this.text(boxes.keywords, keywordText(entry.keywords));
		this.text(boxes.content, entry.content);
		if (boxes.always) this.check(boxes.always, Boolean(entry.isAlwaysOn));
	}
}

function keywordText(keywords: readonly string[]): string {
	return keywords.map((keyword) => keyword.trim()).filter(Boolean).join(', ');
}

/** Puts back what a lorebook Fill replaced, last write first. */
function restore(doc: DocumentLike, snapshot: Snapshot): number {
	let restored = 0;
	for (const item of [...snapshot].reverse()) {
		if ('value' in item) {
			if (textOf(item.el) === item.value) continue;
			setElementValueReactSafe(doc, item.el, item.value);
		} else {
			setCheckboxReactSafe(doc, item.el, item.checked);
		}
		restored += 1;
	}
	return restored;
}

export interface LoreFillDone {
	ok: true;
	/** Entries written. */
	written: number;
	/** Entries 모두 넣기 found already on the page. */
	present: number;
	/** Entries 모두 넣기 had no blank row for. */
	shortfall: number;
	/** Entries the page's bridge left out for its limits. */
	refused: number;
	boxes: LoreFilledBox[];
	/** Puts the page back; null when nothing was written. */
	undo: (() => Promise<boolean>) | null;
}

export type LoreFillOutcome = LoreFillDone | { ok: false; error: string };

export interface LoreFillCommand {
	entries: readonly ExtensionLorebookEntry[];
	target: InlineLoreTarget;
}

function isBlankRow(row: UniversalLoreRow): boolean {
	return [row.title, row.keywords, row.content].every((el) => !el || textOf(el).trim() === '');
}

/** The entries the page does not hold yet, matched one to one as the list marks 추가됨. */
function missingFrom<T extends ExtensionLorebookEntry>(entries: readonly T[], onPage: readonly InlineLoreSignature[]): { missing: T[]; present: number } {
	const matched = matchExistingEntries(entries, onPage);
	const missing = matched.filter((item) => !item.added).map((item) => entries[item.index]!);
	return { missing, present: entries.length - missing.length };
}

function rowSignatures(rows: readonly UniversalLoreRow[]): InlineLoreSignature[] {
	return rows
		.filter((row) => !isBlankRow(row))
		.map((row) => ({ title: row.title ? textOf(row.title).trim() : '', content: textOf(row.content) }));
}

function done(doc: DocumentLike, writer: Writer, written: number, extra: Partial<LoreFillDone> = {}): LoreFillDone {
	const snapshot = writer.snapshot;
	return {
		ok: true,
		written,
		present: 0,
		shortfall: 0,
		refused: 0,
		boxes: writer.filled,
		undo: snapshot.length > 0 ? async () => restore(doc, snapshot) > 0 : null,
		...extra,
	};
}

function fillRows(doc: DocumentLike, rows: readonly UniversalLoreRow[], entries: readonly ExtensionLorebookEntry[]): LoreFillDone {
	const blanks = rows.filter(isBlankRow);
	const sample = blanks[0] ?? rows[0];
	const titleLimit = sample?.title ? limitOf(sample.title) : null;
	const contentLimit = sample ? limitOf(sample.content) : null;
	// Compared as they would be written, so an entry cut to the page's box still counts as there the next time.
	const fitted = entries.map((entry) => ({
		...entry,
		title: fitText(entry.title.trim(), titleLimit),
		content: fitText(entry.content, contentLimit),
		entry,
	}));
	const { missing, present } = missingFrom(fitted, rowSignatures(rows));
	const plan = planRowEntries(
		missing.map((item) => item.entry),
		{ maxEntries: null, maxContentChars: null, maxKeywords: null, maxKeywordChars: null, alwaysOn: rows.some((row) => row.always) },
		0,
		'head',
	);
	const writer = new Writer(doc);
	const take = plan.items.slice(0, blanks.length);
	take.forEach((item, index) => {
		const row = blanks[index];
		if (row) writer.entry(row, { title: item.title, content: item.content, keywords: item.keywords, isAlwaysOn: item.alwaysOn });
	});
	return done(doc, writer, take.length, { present, shortfall: plan.items.length - take.length });
}

/**
 * Writes a choice from the list into the page: one entry into the 새 항목 form or the focused box's row, or every entry
 * the page does not hold yet (into blank rows, or through the bridge).
 */
export async function runLoreFill(
	doc: DocumentLike,
	url: string,
	editor: LoreEditor,
	command: LoreFillCommand,
	focused: ElementLike | null,
	bridge: LorebookBridge | undefined,
): Promise<LoreFillOutcome> {
	const first = command.entries[0];
	if (!first) return { ok: false, error: '넣을 로어북 항목이 없어요.' };
	if (editor.layout === 'bridge') {
		if (!editor.map || !bridge) return { ok: false, error: '이 화면의 로어북에 넣지 못했어요.' };
		const { missing, present } =
			command.target === 'all' ? missingFrom(command.entries, await readBridgeSignatures(bridge)) : { missing: [first], present: 0 };
		if (missing.length === 0) return { ok: true, written: 0, present, shortfall: 0, refused: 0, boxes: [], undo: null };
		const write = await writePageLorebook(editor.map, bridge, missing, 'append', url);
		const result = write.result;
		if (result.status !== 'written') {
			return { ok: false, error: result.status === 'manual' && result.reason === 'saved_work' ? '저장된 작품의 로어북에는 넣지 않아요.' : '이 화면의 로어북에 넣지 못했어요.' };
		}
		const previous = write.previous;
		return {
			ok: true,
			written: result.applied,
			present: present + (result.present ?? 0),
			shortfall: 0,
			refused: result.skipped,
			boxes: [],
			undo: previous ? () => restorePageLorebook(bridge, previous) : null,
		};
	}
	if (editor.layout === 'draft') {
		const draft = editor.draft;
		if (!draft) return { ok: false, error: '새 항목 칸을 찾지 못했어요.' };
		const writer = new Writer(doc);
		writer.entry({ title: draft.title, keywords: draft.keywords, content: draft.content, always: draft.alwaysCheckbox }, first);
		return done(doc, writer, 1);
	}
	if (command.target === 'all') return fillRows(doc, editor.rows, command.entries);
	const row = focused ? editor.rows.find((item) => item.title === focused || item.keywords === focused || item.content === focused) : undefined;
	if (!row) return { ok: false, error: '채울 줄을 찾지 못했어요.' };
	const writer = new Writer(doc);
	writer.entry(row, first);
	return done(doc, writer, 1);
}

export interface LoreToastText {
	lead: string;
	text: string;
	warn: string | null;
}

/**
 * What the toast says after a lorebook Fill: the entry by title after a pick (on a 새 항목 form, that the add button is
 * the creator's), or the cartridge and the count after 모두 넣기, with what did not fit.
 */
export function loreToastText(
	layout: InlineLoreLayout,
	target: InlineLoreTarget,
	name: string,
	title: string,
	outcome: LoreFillDone,
	cut: number,
): LoreToastText {
	const cutWarn = cut > 0 ? `${cut}칸은 글자 수 제한에서 잘렸어요` : null;
	const refusedWarn = outcome.refused > 0 ? `${outcome.refused}개는 이 화면의 로어북 제한을 넘어 못 넣었어요` : null;
	if (target === 'focused') {
		const lead = `‘${title.trim() || '제목 없음'}’`;
		if (outcome.written === 0) return { lead, text: outcome.present > 0 ? ' 항목은 이미 로어북에 있어요' : ' 항목을 넣지 못했어요', warn: refusedWarn };
		const text = layout === 'draft' ? ' 넣었어요 — 추가 버튼은 직접 눌러 주세요' : ' 넣었어요';
		return { lead, text, warn: cutWarn };
	}
	const shortWarn =
		outcome.shortfall > 0 ? `${outcome.shortfall}개는 빈 줄이 없어 못 넣었어요 — 항목 추가로 줄을 늘린 뒤 다시 모두 넣기` : null;
	if (outcome.written === 0) {
		const text = outcome.shortfall > 0 ? ' 로어북을 넣을 빈 줄이 없어요' : outcome.refused > 0 ? ' 로어북을 넣지 못했어요' : ' 로어북은 이미 다 있어요';
		return { lead: name, text, warn: shortWarn ?? refusedWarn };
	}
	return { lead: name, text: ` 로어북 ${outcome.written}개 넣었어요`, warn: shortWarn ?? refusedWarn ?? cutWarn };
}

/** The box the panel's hand-off focuses: the 새 항목 title, else the first blank row's first box, else the first box. */
export function loreFocusBox(editor: LoreEditor): ElementLike | null {
	if (editor.draft) return editor.draft.title;
	const blank = editor.rows.find(isBlankRow);
	return blank ? (blank.title ?? blank.keywords ?? blank.content) : (editor.boxes[0]?.el ?? null);
}
