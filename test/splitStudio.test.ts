/**
 * The Split Studio map against the two real DOM dumps the head captured on 2026-11-29 (no user data):
 * `split-studio-quick.htm` (퀵 tab: name, shortDescription, characterPrompt, description, firstMessage) and
 * `split-studio-detail.htm` (상세 tab, first step: name, shortDescription, description).
 *
 * The old map was written from guessed `name` attributes and matched exactly one of the five boxes on the real page.
 * These tests pin the per-field order — `data-pluto-field`, then the id, then the Korean placeholder prefix, then the
 * old guesses — and the Studio's own limits (the prompt box is 200,000, not 10,000).
 */
import { describe, expect, it } from 'vitest';
import { inspectPageForm } from '../src/domEngine';
import { runPageCommand, type PageSession } from '../src/pageRunner';
import { createMockDom } from './mockDom';
import { BUILTIN_PLATFORM_MAPS } from '../src/platformMaps';
import type { ExtensionCharacterSpec, InspectedField } from '../src/types';
import type { PageToastSpec, UndoOutcome } from '../src/pageToast';
import {
	SPLIT_STUDIO_QUICK_HTML,
	openSplitStudioDetail,
	openSplitStudioQuick,
	type FixturePage,
} from './fixtures';
import { createHarness, pick, seedMapsCache } from './helpers';

/** The five value boxes of the 퀵 tab in page order, with the placeholder the dump renders (and an English one). */
const QUICK_FIELDS = [
	{
		key: 'name',
		tag: 'INPUT',
		ko: '예: 현명한 엘드릭',
		full: '예: 현명한 엘드릭',
		en: 'e.g. Elira the Wise',
	},
	{
		key: 'shortDescription',
		tag: 'INPUT',
		ko: '목록과 상세 상단에 보일',
		full: '목록과 상세 상단에 보일 100자 이내 소개를 입력하세요.',
		en: 'One line shown on lists and the detail header',
	},
	{
		key: 'characterPrompt',
		tag: 'TEXTAREA',
		ko: '기존 플랫폼의 시스템 프롬프트를',
		full: '기존 플랫폼의 시스템 프롬프트를 그대로 붙여넣으세요. 프롬프트/설정/지시문 등 모든 텍스트를 한 번에 넣어도 됩니다.',
		en: 'Paste the system prompt from the other platform',
	},
	{
		key: 'description',
		tag: 'TEXTAREA',
		ko: '캐릭터의 배경 스토리',
		full: '캐릭터의 배경 스토리, 주요 특징, 알아두면 좋은 점 등을 자유롭게 적어주세요...',
		en: 'The character background story',
	},
	{
		key: 'firstMessage',
		tag: 'TEXTAREA',
		ko: '채팅 시작 시 캐릭터가 건네는',
		full: '채팅 시작 시 캐릭터가 건네는 첫 인사...',
		en: 'The first line the character says',
	},
] as const;

/** The order the Split map visits the boxes (the page's own order): what Inspect/Save/Fill report. */
const QUICK_KEYS = QUICK_FIELDS.map((row) => row.key);

/** The selector the map is expected to land on when no `data-pluto-field` attribute is present (퀵 tab). */
function placeholderSelector(row: (typeof QUICK_FIELDS)[number]): string {
	return `${row.tag.toLowerCase()}[placeholder^="${row.ko}"]`;
}

function fieldOf(fields: readonly InspectedField[], key: string): InspectedField {
	const found = fields.find((field) => field.key === key);
	if (!found) throw new Error(`inspection has no field ${key}`);
	return found;
}

function expectQuickFieldsMapped(page: FixturePage, inspection: { fields: InspectedField[] }): void {
	for (const row of QUICK_FIELDS) {
		const field = fieldOf(inspection.fields, row.key);
		expect({ key: row.key, present: field.presentInDom, selector: field.matchedSelector }).toEqual({
			key: row.key,
			present: true,
			selector: placeholderSelector(row),
		});
		const el = page.get(field.matchedSelector as string);
		expect({ key: row.key, tag: el.tagName, placeholder: el.getAttribute('placeholder') }).toEqual({
			key: row.key,
			tag: row.tag,
			placeholder: row.full,
		});
	}
}

const SPEC_VALUES: Record<(typeof QUICK_FIELDS)[number]['key'], string> = {
	name: '하린',
	shortDescription: '다정한 천문학자',
	description: '별을 세는 밤의 천문대 관리인.\n\n가끔 망원경을 빌려줘요.',
	characterPrompt: '# 하린\n- {{char}}는 밤하늘을 사랑해요.',
	firstMessage: '"오늘은 목성이 잘 보여요."\n*망원경을 돌린다*',
};

const SPEC: ExtensionCharacterSpec = { ...SPEC_VALUES };

const TOAST: PageToastSpec = { title: '5칸을 채웠어요', detail: '하린', art: null, undo: true, footer: '저장 버튼은 직접 눌러 주세요' };

describe('Split Studio 퀵 tab (real dump)', () => {
	it('inspects exactly the five boxes, each mapped to its own element', async () => {
		const h = createHarness();
		await seedMapsCache(h.storage);
		const page = h.open(openSplitStudioQuick());
		const inspection = pick(await h.send({ type: 'INSPECT_ACTIVE_TAB' }), 'inspection');

		expect(inspection).toMatchObject({ supported: true, platformId: 'split', activeTabId: 'character' });
		expectQuickFieldsMapped(page, inspection);
		// The dump also renders an "외부 이미지 사용" checkbox; the NSFW rule must not claim it.
		expect(inspection.fields.filter((field) => field.presentInDom).map((field) => field.key)).toEqual(QUICK_KEYS);
	});

	it('reads each box\'s live maxlength or the counter the page shows', async () => {
		const h = createHarness();
		await seedMapsCache(h.storage);
		h.open(openSplitStudioQuick());
		const inspection = pick(await h.send({ type: 'INSPECT_ACTIVE_TAB' }), 'inspection');
		const limits = Object.fromEntries(
			QUICK_FIELDS.map((row) => {
				const field = fieldOf(inspection.fields, row.key);
				return [row.key, { liveLimit: field.liveLimit, limitSource: field.limitSource }];
			}),
		);
		expect(limits).toEqual({
			name: { liveLimit: 30, limitSource: 'dom_maxlength' },
			shortDescription: { liveLimit: 100, limitSource: 'dom_maxlength' },
			characterPrompt: { liveLimit: 200_000, limitSource: 'dom_counter' },
			description: { liveLimit: 10_000, limitSource: 'dom_counter' },
			firstMessage: { liveLimit: 3_000, limitSource: 'dom_counter' },
		});
	});

	it('extracts the five values into the import fields', async () => {
		const h = createHarness();
		await seedMapsCache(h.storage);
		const page = h.open(openSplitStudioQuick());
		for (const row of QUICK_FIELDS) page.type(page.get(placeholderSelector(row)), SPEC_VALUES[row.key]);

		const extraction = pick(await h.send({ type: 'EXTRACT_ACTIVE_TAB' }), 'extraction');
		expect(extraction.extractedFields.map((field) => field.key)).toEqual(QUICK_KEYS);
		expect(extraction.importPayload.fields).toEqual({
			name: SPEC.name,
			shortDescription: SPEC.shortDescription,
			description: SPEC.description,
			characterPrompt: SPEC.characterPrompt,
			firstMessage: SPEC.firstMessage,
		});
		expect(page.clicks).toEqual([]);
	});

	it('fills all five boxes and puts them back on undo', async () => {
		const page = openSplitStudioQuick();
		const before = {
			name: '지우기 전 이름',
			shortDescription: '지우기 전 소개',
			characterPrompt: '지우기 전 프롬프트',
			description: '지우기 전 설명',
			firstMessage: '지우기 전 첫 메시지',
		};
		for (const row of QUICK_FIELDS) page.type(page.get(placeholderSelector(row)), before[row.key]);

		const session: PageSession = {};
		let undo: (() => UndoOutcome | Promise<UndoOutcome>) | null = null;
		session.showToast = (_toast, restore) => {
			undo = restore;
		};
		const started = () => runPageCommand(page.doc, page.url, { action: 'fill', maps: [...BUILTIN_PLATFORM_MAPS], spec: SPEC }, session);

		const res = await started();
		if (!res.ok || res.action !== 'fill') throw new Error('fill failed');
		expect(res.fillResult.filled.map((field) => field.key)).toEqual(QUICK_KEYS);
		expect(res.fillResult).toMatchObject({ exceeded: [], blocked: [], clickedAnyButton: false });
		for (const row of QUICK_FIELDS) {
			const el = page.get(placeholderSelector(row));
			expect({ key: row.key, committed: page.committed(el) }).toEqual({ key: row.key, committed: SPEC_VALUES[row.key] });
		}
		expect(page.clicks).toEqual([]);

		expect(await runPageCommand(page.doc, page.url, { action: 'toast', toast: TOAST }, session)).toEqual({ ok: true, action: 'toast' });
		expect(undo).not.toBeNull();
		const restore = undo as unknown as () => UndoOutcome;
		expect(restore()).toEqual({ fields: QUICK_FIELDS.length, lorebook: 'none' });
		for (const row of QUICK_FIELDS) {
			const el = page.get(placeholderSelector(row));
			expect({ key: row.key, committed: page.committed(el) }).toEqual({ key: row.key, committed: before[row.key] });
		}
		expect(restore()).toEqual({ fields: 0, lorebook: 'none' });
	});
});

describe('Split Studio 상세 tab (real dump, first step)', () => {
	it('finds name and description through their ids and shortDescription through its placeholder', async () => {
		const h = createHarness();
		await seedMapsCache(h.storage);
		const page = h.open(openSplitStudioDetail());
		const inspection = pick(await h.send({ type: 'INSPECT_ACTIVE_TAB' }), 'inspection');

		expect(inspection.fields.filter((field) => field.presentInDom).map((field) => field.key)).toEqual([
			'name',
			'shortDescription',
			'description',
		]);
		expect(fieldOf(inspection.fields, 'name').matchedSelector).toBe('#char-name');
		expect(fieldOf(inspection.fields, 'description').matchedSelector).toBe('#char-desc');
		expect(fieldOf(inspection.fields, 'shortDescription').matchedSelector).toBe(
			'input[placeholder^="목록과 상세 상단에 보일"]',
		);
		expect(page.get('#char-name').getAttribute('placeholder')).toBe('예: 현명한 엘드릭');
		expect(page.get('#char-desc').getAttribute('placeholder')).toBe('캐릭터의 배경 스토리, 주요 특징, 알아두면 좋은 점 등을 자유롭게 적어주세요...');
	});
});

/** The 퀵 dump with Split's `data-pluto-field` contract added and every placeholder switched to English. */
function withFieldContract(html: string): string {
	let out = html;
	for (const row of QUICK_FIELDS) {
		const quoted = row.full.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
		const pattern = new RegExp(`<(input|textarea)([^>]*?)placeholder="${quoted}"([^>]*)>`);
		let replaced = false;
		out = out.replace(pattern, (_whole, tag: string, before: string, after: string) => {
			replaced = true;
			return `<${tag} data-pluto-field="${row.key}"${before}placeholder="${row.en}"${after}>`;
		});
		if (!replaced) throw new Error(`the dump no longer renders the ${row.key} placeholder`);
	}
	return out;
}

describe('Split data-pluto-field contract', () => {
	it('wins over the ids and placeholders even when the page speaks English', async () => {
		const page = openSplitStudioQuick(withFieldContract(SPLIT_STUDIO_QUICK_HTML));
		const h = createHarness();
		await seedMapsCache(h.storage);
		h.open(page);
		const inspection = pick(await h.send({ type: 'INSPECT_ACTIVE_TAB' }), 'inspection');

		for (const row of QUICK_FIELDS) {
			const field = fieldOf(inspection.fields, row.key);
			expect({ key: row.key, selector: field.matchedSelector }).toEqual({
				key: row.key,
				selector: `[data-pluto-field="${row.key}"]`,
			});
			expect(page.get(`[data-pluto-field="${row.key}"]`).getAttribute('placeholder')).toBe(row.en);
		}

		for (const row of QUICK_FIELDS) page.type(page.get(`[data-pluto-field="${row.key}"]`), SPEC_VALUES[row.key]);
		const extraction = pick(await h.send({ type: 'EXTRACT_ACTIVE_TAB' }), 'extraction');
		expect(extraction.importPayload.fields).toEqual({
			name: SPEC.name,
			shortDescription: SPEC.shortDescription,
			description: SPEC.description,
			characterPrompt: SPEC.characterPrompt,
			firstMessage: SPEC.firstMessage,
		});
	});

	it('marks Split /studio dashboard and /studio?view=* as unsupported while keeping /studio?new=1 supported', () => {
		const emptyDashboard = createMockDom('<!doctype html><html><body><h1>대시보드</h1><button>새 작품</button></body></html>');
		expect(inspectPageForm(emptyDashboard, 'https://thesplit.ai/studio', BUILTIN_PLATFORM_MAPS).supported).toBe(false);
		expect(inspectPageForm(openSplitStudioQuick().doc, 'https://thesplit.ai/studio?view=works', BUILTIN_PLATFORM_MAPS).supported).toBe(false);
		expect(inspectPageForm(openSplitStudioQuick().doc, 'https://thesplit.ai/studio?new=1', BUILTIN_PLATFORM_MAPS).supported).toBe(true);
	});
});
