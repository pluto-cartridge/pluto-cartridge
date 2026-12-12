/**
 * Autofill and snapshot-restore helpers for saved Profile Personas and User Notes.
 * Reuses domEngine's React-safe setters and koreanAutoDetect's visible-control heuristics
 * so edits apply cleanly in React/Vue forms and support 1-click Undo.
 */

import {
	readWritableText,
	setElementValueReactSafe,
	type DocumentLike,
	type ElementLike,
	type FillSnapshotEntry,
} from './domEngine';
import {
	collectVisibleTextControls,
	extractCandidateFeatures,
	type CandidateFeatures,
} from './koreanAutoDetect';
import type { PersonaData, UserNoteData } from './localVault';
import { GLOBAL_NEVER_CLICK_SELECTORS } from './platformMaps';

export interface FillItemFieldResult {
	slot: string;
	label: string;
	writtenLength: number;
}

export interface FillItemPageResult {
	kind: 'persona' | 'usernote';
	filled: FillItemFieldResult[];
	fallbackCombined: boolean;
	clickedAnyButton: false;
}

const EXCLUDED_SEARCH_OR_AUTH_RE = /(?:검색|찾기|search|filter|필터|비밀번호|password|passcode|email|이메일|전화|phone|otp|인증코드)/i;

function isForbiddenTarget(el: ElementLike): boolean {
	for (const selector of GLOBAL_NEVER_CLICK_SELECTORS) {
		try {
			if (el.matches?.(selector)) return true;
		} catch {
			// Skip unsupported selectors in mock DOMs.
		}
	}
	return false;
}

function isUsableEditableControl(el: ElementLike, feat: CandidateFeatures): boolean {
	if (isForbiddenTarget(el)) return false;
	const inputType = (el.getAttribute('type') ?? el.type ?? '').toLowerCase();
	if (inputType === 'search' || el.getAttribute('role') === 'searchbox') return false;
	const metaText = `${feat.labelText} ${feat.placeholder} ${feat.attrText}`.trim();
	if (feat.kind === 'text' && EXCLUDED_SEARCH_OR_AUTH_RE.test(metaText)) return false;
	return true;
}

interface UsableCandidate {
	el: ElementLike;
	feat: CandidateFeatures;
}

function discoverUsableControls(doc: DocumentLike): UsableCandidate[] {
	const controls = collectVisibleTextControls(doc);
	if (controls.length === 0) return [];
	const features = extractCandidateFeatures(doc, controls);
	const out: UsableCandidate[] = [];
	for (let i = 0; i < controls.length; i += 1) {
		const el = controls[i];
		const feat = features[i];
		if (!el || !feat) continue;
		if (isUsableEditableControl(el, feat)) {
			out.push({ el, feat });
		}
	}
	return out;
}

function writeControl(
	doc: DocumentLike,
	target: UsableCandidate,
	slot: string,
	value: string,
	snapshot?: FillSnapshotEntry[],
): FillItemFieldResult | null {
	if (!value) return null;
	if (snapshot) {
		snapshot.push({ el: target.el, previous: readWritableText(target.el) });
	}
	setElementValueReactSafe(doc, target.el, value);
	return {
		slot,
		label: target.feat.rawLabel || slot,
		writtenLength: value.length,
	};
}

interface SlotRule<T extends string> {
	slot: T;
	preferKind?: 'text' | 'textarea';
	strongRe: RegExp;
	weakRe?: RegExp;
}

function matchBestSlots<T extends string>(
	candidates: readonly UsableCandidate[],
	rules: readonly SlotRule<T>[],
): Map<T, UsableCandidate> {
	const scores: Array<{ slot: T; index: number; score: number }> = [];
	for (let i = 0; i < candidates.length; i += 1) {
		const feat = candidates[i]!.feat;
		const text = `${feat.labelText} ${feat.placeholder} ${feat.attrText}`.trim();
		if (!text) continue;
		for (const rule of rules) {
			let score = 0;
			if (rule.strongRe.test(text)) score += 100;
			else if (rule.weakRe && rule.weakRe.test(text)) score += 50;
			if (score === 0) continue;
			if (rule.preferKind && feat.kind === rule.preferKind) score += 20;
			if (feat.isContentEditable) score += 5;
			scores.push({ slot: rule.slot, index: i, score });
		}
	}
	scores.sort((a, b) => b.score - a.score || a.index - b.index);
	const matched = new Map<T, UsableCandidate>();
	const usedIndices = new Set<number>();
	for (const entry of scores) {
		if (matched.has(entry.slot) || usedIndices.has(entry.index)) continue;
		matched.set(entry.slot, candidates[entry.index]!);
		usedIndices.add(entry.index);
	}
	return matched;
}

type PersonaSlot = 'personaName' | 'appearance' | 'personality' | 'background' | 'extra';

const PERSONA_RULES: ReadonlyArray<SlotRule<PersonaSlot>> = [
	{
		slot: 'personaName',
		preferKind: 'text',
		strongRe: /(?:페르소나\s*이름|페르소나\s*명|캐릭터\s*이름|닉네임|호칭|persona\s*name|nickname|display\s*name)/i,
		weakRe: /(?:^|\s)(?:이름|name|alias)(?:\s|$)/i,
	},
	{
		slot: 'appearance',
		preferKind: 'textarea',
		strongRe: /(?:외형|외모|생김새|체형|복장|옷차림|appearance|looks)/i,
	},
	{
		slot: 'personality',
		preferKind: 'textarea',
		strongRe: /(?:성격|성향|말투|어조|성품|personality|traits)/i,
	},
	{
		slot: 'background',
		preferKind: 'textarea',
		strongRe: /(?:배경|설정|이야기|자기소개|소개|서사|페르소나\s*내용|페르소나\s*설명|프로필|background|backstory|bio|profile|about\s*me)/i,
		weakRe: /(?:페르소나|persona|description|detail|소개)/i,
	},
	{
		slot: 'extra',
		preferKind: 'textarea',
		strongRe: /(?:기타|추가\s*정보|참고|특이사항|extra|misc|additional)/i,
	},
];

export function composeCombinedPersonaBody(persona: PersonaData, includeName: boolean): string {
	const sections: string[] = [];
	const pushSection = (label: string, value: string | undefined) => {
		const trimmed = value?.trim();
		if (trimmed) sections.push(`${label}: ${trimmed}`);
	};
	if (includeName) pushSection('이름', persona.personaName);
	pushSection('외형', persona.appearance);
	pushSection('성격', persona.personality);
	pushSection('배경', persona.background);
	pushSection('기타', persona.extra);
	if (persona.tags?.length) {
		sections.push(`태그: ${persona.tags.join(', ')}`);
	}
	return sections.join('\n\n');
}

export function fillPersonaOnPage(
	doc: DocumentLike,
	persona: PersonaData,
	snapshot?: FillSnapshotEntry[],
): FillItemPageResult {
	const candidates = discoverUsableControls(doc);
	const matched = matchBestSlots(candidates, PERSONA_RULES);
	const filled: FillItemFieldResult[] = [];
	const populatedDetails = [persona.appearance, persona.personality, persona.background, persona.extra].filter(
		(v) => typeof v === 'string' && v.trim().length > 0,
	).length;

	const detailSlotsMatched = (['appearance', 'personality', 'background', 'extra'] as const).filter((slot) =>
		matched.has(slot),
	).length;

	if (detailSlotsMatched >= 2) {
		const ordered: Array<[PersonaSlot, string | undefined]> = [
			['personaName', persona.personaName],
			['appearance', persona.appearance],
			['personality', persona.personality],
			['background', persona.background],
			['extra', persona.extra],
		];
		for (const [slot, val] of ordered) {
			const target = matched.get(slot);
			if (!target || !val?.trim()) continue;
			const wrote = writeControl(doc, target, slot, val, snapshot);
			if (wrote) filled.push(wrote);
		}
		return { kind: 'persona', filled, fallbackCombined: false, clickedAnyButton: false };
	}

	const nameTarget = matched.get('personaName') ?? null;
	if (nameTarget && persona.personaName.trim()) {
		const wrote = writeControl(doc, nameTarget, 'personaName', persona.personaName, snapshot);
		if (wrote) filled.push(wrote);
	}

	const remainingCandidates = candidates.filter((item) => item.el !== nameTarget?.el);
	const bodyTarget =
		matched.get('background') ??
		matched.get('personality') ??
		matched.get('appearance') ??
		matched.get('extra') ??
		remainingCandidates.find((c) => c.feat.kind === 'textarea') ??
		remainingCandidates[0] ??
		null;

	if (bodyTarget && bodyTarget.el !== nameTarget?.el) {
		const bodyText =
			populatedDetails === 1 && detailSlotsMatched === 1
				? persona.background || persona.personality || persona.appearance || persona.extra || ''
				: composeCombinedPersonaBody(persona, !nameTarget);
		if (bodyText.trim()) {
			const wrote = writeControl(doc, bodyTarget, 'combined', bodyText, snapshot);
			if (wrote) filled.push(wrote);
		}
		return {
			kind: 'persona',
			filled,
			fallbackCombined: populatedDetails > 1 || (!nameTarget && Boolean(persona.personaName.trim())),
			clickedAnyButton: false,
		};
	}

	if (!nameTarget && candidates.length === 1) {
		const combined = composeCombinedPersonaBody(persona, true);
		const wrote = writeControl(doc, candidates[0]!, 'combined', combined, snapshot);
		if (wrote) filled.push(wrote);
		return { kind: 'persona', filled, fallbackCombined: true, clickedAnyButton: false };
	}

	return { kind: 'persona', filled, fallbackCombined: false, clickedAnyButton: false };
}

type NoteSlot = 'title' | 'keywords' | 'content';

const NOTE_RULES: ReadonlyArray<SlotRule<NoteSlot>> = [
	{
		slot: 'title',
		preferKind: 'text',
		strongRe: /(?:노트\s*제목|제목|타이틀|note\s*title|\btitle\b|heading)/i,
	},
	{
		slot: 'keywords',
		preferKind: 'text',
		strongRe: /(?:키워드|트리거|호출어|keywords?|triggers?)/i,
	},
	{
		slot: 'content',
		preferKind: 'textarea',
		strongRe: /(?:노트\s*내용|노트\s*본문|유저\s*노트|지침|본문|내용|메모|프롬프트|세계관|notes?|content|prompt|instruction|memory|context|system)/i,
	},
];

export function fillUserNoteOnPage(
	doc: DocumentLike,
	note: UserNoteData,
	snapshot?: FillSnapshotEntry[],
): FillItemPageResult {
	const candidates = discoverUsableControls(doc);
	const matched = matchBestSlots(candidates, NOTE_RULES);
	const filled: FillItemFieldResult[] = [];

	const titleTarget = matched.get('title');
	if (titleTarget && note.title.trim()) {
		const wrote = writeControl(doc, titleTarget, 'title', note.title, snapshot);
		if (wrote) filled.push(wrote);
	}

	const keywordsTarget = matched.get('keywords');
	if (keywordsTarget && note.keywords?.length) {
		const wrote = writeControl(doc, keywordsTarget, 'keywords', note.keywords.join(', '), snapshot);
		if (wrote) filled.push(wrote);
	}

	const used = new Set<ElementLike>([titleTarget?.el, keywordsTarget?.el].filter((el): el is ElementLike => Boolean(el)));
	const contentTarget =
		matched.get('content') ??
		candidates.find((c) => !used.has(c.el) && c.feat.kind === 'textarea') ??
		candidates.find((c) => !used.has(c.el)) ??
		null;

	let fallbackCombined = false;
	if (contentTarget && !used.has(contentTarget.el)) {
		const text = note.content.trim() ? note.content : note.title;
		if (text.trim()) {
			const wrote = writeControl(doc, contentTarget, 'content', text, snapshot);
			if (wrote) filled.push(wrote);
			fallbackCombined = !matched.has('content');
		}
	}

	return {
		kind: 'usernote',
		filled,
		fallbackCombined,
		clickedAnyButton: false,
	};
}
