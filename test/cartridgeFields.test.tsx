/** The cartridge detail rows: character fields, extra greetings, example chats and the creator's own fields. */
import { describe, expect, it } from 'vitest';
import { draftFromCartridge, type CartridgeDraft } from '../src/cartridgeEdit';
import { ScreenView } from '../src/ui/App';
import type { UiController } from '../src/ui/controller';
import { FIRST_USE_ACK_VERSION, PREF_FIRST_USE_ACK, PREF_ONBOARDED } from '../src/ui/state';
import { buildCopyAllText } from '../src/ui/vaultActions';
import { createMockDom } from './mockDom';
import { createHarness, pick, seedMapsCache } from './helpers';
import { PLATFORM_FORM_MAPS as TEST_PLATFORM_MAPS } from '../shared/extension/platformMaps';
import { textOf, uiController } from './uiHarness';

const text = (ctl: UiController) => textOf(<ScreenView state={ctl.getState()} ctl={ctl} />);

describe('cartridge detail fields', () => {
	it('shows the new rows, marks memos 나만 보기, and 전체 복사 leaves memos out', async () => {
		const h = createHarness({ maps: TEST_PLATFORM_MAPS });
		await seedMapsCache(h.storage);
		await h.storage.set({
			[PREF_ONBOARDED]: true,
			[PREF_FIRST_USE_ACK]: { version: FIRST_USE_ACK_VERSION, at: '2026-11-29T00:00:00.000Z' },
		});
		const id = pick(
			await h.send({
				type: 'SAVE_LOCAL_CARTRIDGE',
				payload: {
					sourcePlatform: 'split',
					fields: {
						name: '한서윤',
						description: '검은 단발에 둥근 안경',
						characterPrompt: '조용하고 다정한 말투',
						firstMessage: '오늘도 그 자리네요.',
						alternativeGreetings: [{ title: '비 오는 날', content: '우산 없으시죠?' }],
						exampleChats: '{{user}}: 추천할 책 있어?\n{{char}}: 한 권만요.',
					},
				},
			}),
			'localSaved',
		).cartridge.id;
		const stored = pick(await h.send({ type: 'GET_LOCAL_CARTRIDGE', id }), 'localItem');
		const draft: CartridgeDraft = {
			...draftFromCartridge(stored),
			customFields: [
				{ id: 'cf1', type: 'text', label: '작가 코멘트', value: '천천히 다가오는 캐릭터' },
				{ id: 'cf2', type: 'list', label: '좋아하는 것', value: ['홍차', '비 오는 날'] },
				{ id: 'cf3', type: 'memo', label: '수정 계획', value: '다음 주에 말투 손보기' },
			],
		};
		const saved = pick(await h.send({ type: 'UPDATE_LOCAL_CARTRIDGE', id, draft }), 'localItem');
		expect(saved.customFields).toEqual(draft.customFields);

		h.open({ ...createMockDom('<main><h1>블로그</h1></main>'), url: 'https://example.com/blog' });
		const { ctl } = uiController(h, { layout: 'popup' });
		await ctl.init();
		await ctl.vault.select(id);
		const markup = text(ctl);
		for (const label of ['캐릭터 이름', '캐릭터 설명', '추가 인사말 1 · 비 오는 날', '예시 대화', '내 필드', '3개 · 나만 보는 메모 1개']) {
			expect(markup).toContain(label);
		}
		expect(markup).toContain('나만 보기');
		expect(markup).toContain('홍차');

		const copied = buildCopyAllText(saved.name, ctl.getState().vaultUi.selectedSpec, saved);
		expect(copied).toContain('[작가 코멘트]\n천천히 다가오는 캐릭터');
		expect(copied).toContain('[좋아하는 것]\n홍차, 비 오는 날');
		expect(copied).not.toContain('다음 주에 말투 손보기');
	});
});
