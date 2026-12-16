/**
 * 「카트리지로 저장할까요?」: when the creator presses the site's own register/save/publish/next control on a recognised
 * creator form, the page's values are staged; once the form goes away, the tab navigates, or a moment passes, the
 * extension offers to keep them as a cartridge. Never by itself on focus or while typing: only after that press.
 *
 * This module holds the parts that need no browser: which control counts as a save, reading the form into a Save
 * payload (the panel's Save reads it the same way), and whether and how to ask.
 */
import {
	extractAutoDetectedFields,
	extractFields,
	isForbiddenSubmitElement,
	pageFillPath,
	UNKNOWN_PLATFORM_EMPTY_MAP,
	type DocumentLike,
	type ElementLike,
} from './domEngine';
import type { InlineConfig } from './inlineProtocol';
import type { InlineSettings } from './inlineSites';
import { autoDetectScopeKey } from './koreanAutoDetectStore';
import type { ExtensionCartridgeImportFields, ExtensionCartridgeImportPayload } from './types';
import { detectUniversalLorebook } from './universalLorebook';

/** After the press, the prompt waits this long for the form to go away before asking anyway. */
export const COMMIT_DELAY_MS = 1200;
/** How often the page checks whether the form went away after the press. */
export const COMMIT_POLL_MS = 150;
/** A staged form older than this is dropped (the creator moved on). */
export const STAGE_TTL_MS = 30_000;
/** A long field (description, prompt or first message) needs this many characters for the prompt to show. */
export const LONG_FIELD_CHARS = 20;
/** The prompt goes by itself after this long unless the pointer or focus is on it. */
export const PROMPT_DISMISS_MS = 12_000;
/** 「저장했어요 · 열기」 stays this long. */
export const SAVED_HOLD_MS = 5_000;

/** A control that registers, saves, publishes or moves to the next step (not 생성/완료: 「이미지 생성」, a modal's 완료). */
const SAVE_LABEL = /(등록|저장|게시|발행|출시|다음|publish|submit|save|next)/i;
/** Never a save, whatever else the label says. */
const NOT_SAVE_LABEL = /(삭제|초기화|취소|닫기|탈퇴|로그아웃|결제|구매|불러오기|미리\s*보기|추가|delete|remove|reset|cancel|close|preview)/i;
/** How far up from the pressed node (an icon inside the button) the control is looked for. */
const CONTROL_DEPTH = 4;
const LABEL_MAX = 40;

function controlLabel(el: ElementLike): string {
	const aria = el.getAttribute('aria-label') ?? '';
	const text = aria.trim() || (el.textContent ?? '').trim() || (el.getAttribute('value') ?? '').trim();
	return text.replace(/\s+/g, ' ');
}

/**
 * The site's own register/save/publish/next control the press landed on, or null. The engine's never-click check
 * (`isForbiddenSubmitElement`) recognises buttons; the label then has to say save and must not say delete, cancel and
 * the like. A submit button with no label of its own counts too.
 */
export function saveControlFor(target: ElementLike | null): ElementLike | null {
	let el: ElementLike | null = target;
	for (let depth = 0; el && depth <= CONTROL_DEPTH; depth += 1, el = el.parentElement) {
		const tag = el.tagName.toUpperCase();
		if (tag === 'INPUT' && !['submit', 'button'].includes((el.getAttribute('type') ?? '').toLowerCase())) return null;
		if (tag === 'TEXTAREA' || tag === 'FORM' || tag === 'BODY') return null;
		if (!isForbiddenSubmitElement(el, UNKNOWN_PLATFORM_EMPTY_MAP)) continue;
		const label = controlLabel(el);
		if (label.length > LABEL_MAX || NOT_SAVE_LABEL.test(label)) return null;
		if (SAVE_LABEL.test(label)) return el;
		const type = (el.getAttribute('type') ?? '').toLowerCase();
		return type === 'submit' && label === '' ? el : null;
	}
	return null;
}

/** Enter in a one-line box inside a form submits it (as the browser does); not while composing Korean. */
export function isSubmitEnter(event: { key: string; isComposing?: boolean; keyCode?: number; shiftKey?: boolean }, target: ElementLike | null): boolean {
	if (event.key !== 'Enter' || event.isComposing || event.keyCode === 229 || event.shiftKey) return false;
	if (!target || target.tagName.toUpperCase() !== 'INPUT') return false;
	if (!['', 'text', 'search', 'url', 'email', 'tel'].includes((target.getAttribute('type') ?? '').toLowerCase())) return false;
	let el: ElementLike | null = target.parentElement;
	while (el) {
		if (el.tagName.toUpperCase() === 'FORM') return true;
		el = el.parentElement;
	}
	return false;
}

/** The press, as the content script's capture listener sees it. */
export interface StageEvent {
	isTrusted: boolean;
	type: string;
	key?: string;
	isComposing?: boolean;
	keyCode?: number;
	shiftKey?: boolean;
	composedPath(): unknown[];
	preventDefault(): void;
}

export interface StageContext {
	/** Whether the page holds a recognised creator form now. */
	recognised(): boolean;
	/** Single-line boxes whose Enter adds a tag chip, not a submit. */
	isChipBox(el: ElementLike): boolean;
	/** Reads the form; null when there is nothing to keep. */
	snapshot(): ExtensionCartridgeImportPayload | null;
	stage(payload: ExtensionCartridgeImportPayload): void;
}

/**
 * The capture-phase click/keydown handler's decision: stages a snapshot when the press is the site's save. It only
 * reads: it never prevents, stops or replays the site's own handling.
 */
export function stageFromEvent(event: StageEvent, ctx: StageContext): boolean {
	if (!event.isTrusted) return false;
	const target = event.composedPath()[0] as ElementLike | undefined;
	if (!target || typeof target.tagName !== 'string') return false;
	const pressed =
		event.type === 'click'
			? saveControlFor(target) !== null
			: event.type === 'keydown' && isSubmitEnter({ ...event, key: event.key ?? '' }, target) && !ctx.isChipBox(target);
	if (!pressed || !ctx.recognised()) return false;
	const payload = ctx.snapshot();
	if (!payload) return false;
	ctx.stage(payload);
	return true;
}

/** Reads the form the way the panel's Save does (fields plus the lorebook entries on the page), without waiting. */
export function snapshotPage(doc: DocumentLike, url: string, config: InlineConfig): ExtensionCartridgeImportPayload | null {
	const scope = autoDetectScopeKey(url);
	const slots = scope ? config.savedAutoMappingsByScope?.[scope] : undefined;
	const path = pageFillPath(doc, url, config.maps, slots);
	if (!path) return null;
	const extraction = path.auto ? extractAutoDetectedFields(doc, url, slots) : extractFields(doc, path.map, url);
	if (!extraction) return null;
	const payload = extraction.importPayload;
	const lore = detectUniversalLorebook(doc);
	const fields: ExtensionCartridgeImportFields =
		lore.detected && lore.entries.length > 0 && !payload.fields.lorebooks?.length
			? { ...payload.fields, lorebooks: [{ title: lore.bookTitle || '로어북', entries: lore.entries }] }
			: payload.fields;
	return { ...payload, ...(payload.sourceUrl ? {} : { sourceUrl: url }), fields };
}

/** A form read, comparable with a later read of the same form (the Fill's own result against a press-time read). */
export function snapshotKey(payload: ExtensionCartridgeImportPayload | null): string | null {
	return payload ? JSON.stringify(payload.fields) : null;
}

const LONG_KEYS = ['description', 'characterPrompt', 'firstMessage'] as const;

function text(value: unknown): string {
	return typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim() : '';
}

/** A name and at least one long field: enough of a character to be worth keeping. */
export function worthSaving(fields: ExtensionCartridgeImportFields): boolean {
	if (!text(fields.name)) return false;
	return LONG_KEYS.some((key) => [...text(fields[key])].length >= LONG_FIELD_CHARS);
}

function lorebookEntryCount(fields: ExtensionCartridgeImportFields): number {
	return (fields.lorebooks ?? []).reduce((total, book) => total + book.entries.length, 0);
}

/** 「이름·소개·프롬프트·첫 대사 · 로어북 3개」: what the page holds. */
export function saveSummary(fields: ExtensionCartridgeImportFields): string {
	const parts: string[] = [];
	if (text(fields.name)) parts.push('이름');
	if (text(fields.description) || text(fields.shortDescription)) parts.push('소개');
	if (text(fields.characterPrompt)) parts.push('프롬프트');
	if (text(fields.firstMessage)) parts.push('첫 대사');
	const lore = lorebookEntryCount(fields);
	const head = parts.join('·');
	return lore > 0 ? `${head}${head ? ' · ' : ''}로어북 ${lore}개` : head;
}

const TEXT_KEYS = ['name', 'shortDescription', 'description', 'characterPrompt', 'firstMessage', 'userAlias', 'exampleChats'] as const;

/** The page's text equals the stored text, or is the stored text cut at the page's limit by a Fill. */
function sameText(stored: unknown, page: string): boolean {
	const kept = text(stored);
	return kept === page || (page.length > 0 && kept.startsWith(page));
}

function listKey(value: unknown): string {
	if (!Array.isArray(value)) return text(value);
	return value.map((item) => text(item)).filter(Boolean).join('\n');
}

/**
 * How many of the page's fields differ from a cartridge's: 「N칸 바뀜」. Only what the page holds is compared (a page
 * shows fewer fields than a cartridge keeps); a box a Fill cut to its limit counts as unchanged.
 */
export function changedFieldCount(stored: ExtensionCartridgeImportFields, page: ExtensionCartridgeImportFields): number {
	let changed = 0;
	for (const key of TEXT_KEYS) {
		const value = text(page[key]);
		if (value && !sameText(stored[key], value)) changed += 1;
	}
	if (page.tags?.length && listKey(page.tags) !== listKey(stored.tags)) changed += 1;
	for (const [key, value] of Object.entries(page.extraFields ?? {})) {
		const pageValue = listKey(value);
		if (pageValue && !sameText(listKey(stored.extraFields?.[key]), pageValue)) changed += 1;
	}
	const pageEntries = (page.lorebooks ?? []).flatMap((book) => book.entries);
	if (pageEntries.length > 0) {
		const storedEntries = new Set((stored.lorebooks ?? []).flatMap((book) => book.entries).map((entry) => `${text(entry.title)}\n${text(entry.content)}`));
		if (pageEntries.some((entry) => !storedEntries.has(`${text(entry.title)}\n${text(entry.content)}`))) changed += 1;
	}
	return changed;
}

/** A vault cartridge as the prompt compares it. */
export interface SaveCandidate {
	id: string;
	name: string;
	websites?: string[];
	sourceUrl?: string;
	fields: ExtensionCartridgeImportFields;
}

export type SaveSkip = 'off' | 'paused' | 'no-ask' | 'thin' | 'unchanged';

export type SaveDecision =
	| { kind: 'skip'; reason: SaveSkip }
	| { kind: 'new' }
	| { kind: 'update'; id: string; name: string; changed: number };

function originOf(url: string | undefined): string | null {
	if (!url) return null;
	try {
		return new URL(url).origin;
	} catch {
		return null;
	}
}

function sameName(a: string, b: string): boolean {
	return a.trim().normalize('NFC').toLowerCase() === b.trim().normalize('NFC').toLowerCase();
}

/** Whether a cartridge was saved from or filled on this site. */
function onSite(candidate: SaveCandidate, origin: string): boolean {
	return [...(candidate.websites ?? []), candidate.sourceUrl].some((url) => originOf(url) === origin);
}

/**
 * Whether to ask after a save on the site, and how: nothing when the icon is off there, the creator said 묻지 않기,
 * the form is thin, or the page holds exactly a cartridge already kept (say, one just filled from, even where a box cut
 * it to its limit); an update when a cartridge of the same name was kept from this site, or has no site recorded
 * (imported); else a new cartridge.
 */
export function decideSavePrompt(input: {
	payload: ExtensionCartridgeImportPayload;
	origin: string;
	settings: InlineSettings;
	candidates: readonly SaveCandidate[];
}): SaveDecision {
	const { payload, origin, settings, candidates } = input;
	if (!settings.enabled) return { kind: 'skip', reason: 'off' };
	if (settings.paused.includes(origin)) return { kind: 'skip', reason: 'paused' };
	if (settings.noAsk.includes(origin)) return { kind: 'skip', reason: 'no-ask' };
	const fields = payload.fields;
	if (!worthSaving(fields)) return { kind: 'skip', reason: 'thin' };
	// A Fill writes the cartridge's own name (renamed or not), so that is the name compared.
	const changed = (candidate: SaveCandidate) => changedFieldCount({ ...candidate.fields, name: candidate.name }, fields);
	if (candidates.some((candidate) => changed(candidate) === 0)) return { kind: 'skip', reason: 'unchanged' };
	const name = text(fields.name);
	// Same name kept from this site, else same name with no site recorded (imported, never filled anywhere).
	const named = candidates.filter((candidate) => sameName(candidate.name, name));
	const same = named.find((candidate) => onSite(candidate, origin)) ?? named.find((candidate) => !candidate.websites?.length);
	if (same) return { kind: 'update', id: same.id, name: same.name, changed: changed(same) };
	return { kind: 'new' };
}

/** The payload with the name the creator typed into the prompt. */
export function withName(payload: ExtensionCartridgeImportPayload, name: string): ExtensionCartridgeImportPayload {
	const trimmed = name.trim();
	if (!trimmed) return payload;
	return { ...payload, fields: { ...payload.fields, name: trimmed } };
}

export const PROMPT_TITLE = '카트리지로 저장할까요?';
export const SAVE_LABEL_TEXT = '저장';
export const LATER_LABEL = '나중에';
export const UPDATE_LABEL = '업데이트';
export const SAVE_NEW_LABEL = '새로 저장';
export const NO_ASK_LABEL = '이 사이트에서 묻지 않기';
export const SAVED_TEXT = '저장했어요';
export const OPEN_LABEL = '열기';

export function updateTitle(name: string): string {
	return `‘${name}’ 카트리지를 이번 내용으로 업데이트할까요?`;
}

export function changedText(count: number): string {
	return `${count}칸 바뀜`;
}

/**
 * The prompt's auto-dismiss: runs `fire` after `ms`, paused while the pointer or focus is on the prompt, resuming
 * with the time that was left.
 */
export class PausableTimer {
	private timer: ReturnType<typeof setTimeout> | null = null;
	private left: number;
	private startedAt = 0;
	private holds = new Set<string>();
	private finished = false;

	constructor(
		ms: number,
		private readonly fire: () => void,
		private readonly now: () => number = () => Date.now(),
	) {
		this.left = ms;
		this.run();
	}

	/** `reason` (hover, focus) holds the timer until released. */
	hold(reason: string): void {
		if (this.finished) return;
		this.holds.add(reason);
		if (!this.timer) return;
		clearTimeout(this.timer);
		this.timer = null;
		this.left -= this.now() - this.startedAt;
	}

	release(reason: string): void {
		if (this.finished || !this.holds.delete(reason) || this.holds.size > 0) return;
		this.run();
	}

	cancel(): void {
		this.finished = true;
		if (this.timer) clearTimeout(this.timer);
		this.timer = null;
	}

	private run(): void {
		if (this.finished || this.timer || this.holds.size > 0) return;
		this.startedAt = this.now();
		this.timer = setTimeout(
			() => {
				this.timer = null;
				this.finished = true;
				this.fire();
			},
			Math.max(0, this.left),
		);
	}
}
