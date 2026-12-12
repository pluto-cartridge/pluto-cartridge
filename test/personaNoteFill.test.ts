/**
 * Verifies active-tab autofill + 1-click Undo for Profile Personas and User Notes across dedicated multi-field forms,
 * single-box combined fallbacks, and generic chat textareas while ensuring search/auth/submit elements are untouched.
 */
import { describe, expect, it } from 'vitest';
import { readWritableText } from '../src/domEngine';
import { createMessageHandler } from '../src/background';
import { pickResponse } from '../src/ui/bridge';
import { runPageCommand, type PageSession } from '../src/pageRunner';
import { memoryStorage } from './fixtures';
import { createMockDom } from './mockDom';
import { createHarness, pick, seedMapsCache } from './helpers';

describe('persona & usernote active-tab fill and undo', () => {
	it('fills a dedicated multi-field persona form cleanly and restores previous values on Undo', async () => {
		const page = createMockDom(`
			<div>
				<input type="search" placeholder="캐릭터 검색" value="keep-search" />
				<label>페르소나 이름<input type="text" name="persona_name" value="기존 이름" /></label>
				<label>외형<textarea name="appearance">기존 외형</textarea></label>
				<label>성격<textarea name="personality">기존 성격</textarea></label>
				<label>배경<textarea name="background">기존 배경</textarea></label>
				<button type="submit">저장</button>
			</div>
		`);
		let undoFn: (() => unknown) | null = null;
		const session: PageSession = {
			showToast: (_spec, undo) => {
				undoFn = undo;
			},
		};

		const res = await runPageCommand(
			page.doc,
			'https://thesplit.ai/personas/new',
			{
				action: 'fill_item',
				kind: 'persona',
				title: '강태훈',
				persona: {
					personaName: '강태훈',
					appearance: '186cm 검은 코트',
					personality: '과묵하고 예의 바름',
					background: '왕립 기사단 출신',
				},
				toast: { title: '채웠어요', detail: '강태훈', art: null, undo: true, footer: '직접 저장해 주세요' },
			},
			session,
		);

		expect(res.ok && res.action === 'fill_item' ? res.fillItemResult.filled : []).toHaveLength(4);
		expect(res.ok && res.action === 'fill_item' ? res.fillItemResult.fallbackCombined : true).toBe(false);
		expect(res.ok && res.action === 'fill_item' ? res.fillItemResult.clickedAnyButton : true).toBe(false);
		expect(readWritableText(page.get('input[name="persona_name"]'))).toBe('강태훈');
		expect(readWritableText(page.get('textarea[name="appearance"]'))).toBe('186cm 검은 코트');
		expect(readWritableText(page.get('textarea[name="personality"]'))).toBe('과묵하고 예의 바름');
		expect(readWritableText(page.get('textarea[name="background"]'))).toBe('왕립 기사단 출신');
		expect(readWritableText(page.get('input[type="search"]'))).toBe('keep-search');

		expect(undoFn).toBeTypeOf('function');
		await undoFn!();
		expect(readWritableText(page.get('input[name="persona_name"]'))).toBe('기존 이름');
		expect(readWritableText(page.get('textarea[name="appearance"]'))).toBe('기존 외형');
		expect(readWritableText(page.get('textarea[name="personality"]'))).toBe('기존 성격');
		expect(readWritableText(page.get('textarea[name="background"]'))).toBe('기존 배경');
	});

	it('combines multi-part persona into a single generic textarea while keeping search inputs untouched', async () => {
		const page = createMockDom(`
			<div>
				<input type="search" placeholder="Search conversations" value="search-term" />
				<label>내 페르소나<textarea id="bio">원래 소개</textarea></label>
			</div>
		`);
		const session: PageSession = {};
		const res = await runPageCommand(
			page.doc,
			'https://external-rp.example.com/profile',
			{
				action: 'fill_item',
				kind: 'persona',
				title: '에단 콜',
				persona: {
					personaName: '에단 콜',
					appearance: '회색 트렌치 코트',
					personality: '냉철함',
					background: '1940년대 탐정',
				},
			},
			session,
		);

		expect(res.ok && res.action === 'fill_item' ? res.fillItemResult.fallbackCombined : false).toBe(true);
		const combined = readWritableText(page.get('#bio'));
		expect(combined).toContain('이름: 에단 콜');
		expect(combined).toContain('외형: 회색 트렌치 코트');
		expect(combined).toContain('성격: 냉철함');
		expect(combined).toContain('배경: 1940년대 탐정');
		expect(readWritableText(page.get('input[type="search"]'))).toBe('search-term');

		await runPageCommand(
			page.doc,
			'https://external-rp.example.com/profile',
			{ action: 'toast', toast: { title: 't', detail: 'd', art: null, undo: true, footer: 'f' } },
			{
				...session,
				showToast: (_spec, undo) => {
					void undo();
				},
			},
		);
		expect(readWritableText(page.get('#bio'))).toBe('원래 소개');
	});

	it('fills user notes (title, keywords, content), records activity & website provenance in background, and never leaks query params', async () => {
		const h = createHarness();
		await seedMapsCache(h.storage);
		const noteDom = createMockDom(`
			<div>
				<label>노트 제목<input type="text" name="title" /></label>
				<label>키워드<input type="text" name="keywords" /></label>
				<label>유저 노트<textarea name="note_content"></textarea></label>
			</div>
		`);
		h.open({ doc: noteDom.doc, url: 'https://thesplit.ai/notes/editor?token=supersecret#hash' });

		const saved = pick(
			await h.send({
				type: 'SAVE_MANUAL_ITEM',
				input: {
					kind: 'usernote',
					usernote: {
						title: '길드 의뢰 규칙',
						content: '의뢰 보수는 은화로 정산한다.',
						applyScope: 'keyword',
						keywords: ['길드', '의뢰'],
					},
				},
			}),
			'localSaved',
		);

		const fillRes = await h.send({ type: 'FILL_ITEM_ACTIVE_TAB', id: saved.cartridge.id });
		const filled = pickResponse(fillRes, 'fillItemResult', '');
		expect(filled.ok).toBe(true);
		expect(readWritableText(noteDom.get('input[name="title"]'))).toBe('길드 의뢰 규칙');
		expect(readWritableText(noteDom.get('input[name="keywords"]'))).toBe('길드, 의뢰');
		expect(readWritableText(noteDom.get('textarea[name="note_content"]'))).toBe('의뢰 보수는 은화로 정산한다.');

		const refreshed = await h.send({ type: 'GET_LOCAL_CARTRIDGE', id: saved.cartridge.id });
		const item = refreshed.ok && 'localItem' in refreshed ? refreshed.localItem : null;
		expect(item?.websites).toEqual(['https://thesplit.ai/notes/editor']);
		expect(item?.lastAutofillAt).toBeTruthy();

		// Ensure standalone createMessageHandler rejects uneditable non-HTTP pages safely
		const handler = createMessageHandler({
			storage: memoryStorage(),
			syncStorage: memoryStorage(),
			fetchImpl: (async () => new Response()) as typeof fetch,
			runInActiveTab: async () => ({ ok: false, error: '웹 페이지 탭에서만 사용할 수 있어요.' }),
		});
		const blocked = await handler({ type: 'FILL_ITEM_ACTIVE_TAB', id: 'missing' });
		expect(blocked.ok).toBe(false);
	});
});
