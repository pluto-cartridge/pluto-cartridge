/** The cartridge content editor through the real background handler: save gate, keys, chips, rows, drafts, failure. */
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ScreenView } from '../src/ui/App';
import { PREF_CART_DRAFT_PREFIX } from '../src/ui/cartEditActions';
import type { UiController } from '../src/ui/controller';
import { FIRST_USE_ACK_VERSION, PREF_FIRST_USE_ACK, PREF_ONBOARDED } from '../src/ui/state';
import editorCssRaw from '../src/ui/styles/editor.css?raw';
import { buildCopyAllText } from '../src/ui/vaultActions';
import { createMockDom } from './mockDom';
import type { FixturePage } from './fixtures';
import { createHarness, pick, seedMapsCache, type Harness } from './helpers';
import { PLATFORM_FORM_MAPS as TEST_PLATFORM_MAPS } from '../shared/extension/platformMaps';
import { button, click, hosts, textOf, uiController, type Replies } from './uiHarness';

const render = (ctl: UiController) => <ScreenView state={ctl.getState()} ctl={ctl} />;
const text = (ctl: UiController) => textOf(render(ctl));

type Host = ReturnType<typeof hosts>[number];
type Handler = (event: unknown) => void;

const blogPage = (): FixturePage => ({
	...createMockDom('<main><h1>블로그</h1><p>일반 글</p></main>'),
	url: 'https://example.com/blog',
});

async function harness(): Promise<Harness> {
	const h = createHarness({ maps: TEST_PLATFORM_MAPS });
	await seedMapsCache(h.storage);
	await h.storage.set({
		[PREF_ONBOARDED]: true,
		[PREF_FIRST_USE_ACK]: {
			version: FIRST_USE_ACK_VERSION,
			at: '2026-11-29T00:00:00.000Z',
		},
	});
	return h;
}

async function seed(h: Harness): Promise<string> {
	return pick(
		await h.send({
			type: 'SAVE_LOCAL_CARTRIDGE',
			payload: {
				sourcePlatform: 'split',
				fields: {
					name: '한서윤',
					shortDescription: '겨울 도서관의 사서 지망생',
					characterPrompt: '조용하고 다정한 말투',
					firstMessage: '오늘도 그 자리네요.',
					tags: ['도서관'],
					lorebooks: [
						{
							title: '도서관',
							entries: [
								{
									title: '2층 열람실',
									content: '늘 같은 자리',
									keywords: ['열람실', '자리'],
								},
							],
						},
					],
				},
			},
		}),
		'localSaved',
	).cartridge.id;
}

async function openEditor(h: Harness, replies: Replies = {}, pickId?: string) {
	h.open(blogPage());
	const ui = uiController(h, { layout: 'popup', replies });
	await ui.ctl.init();
	const id = pickId ?? ui.ctl.getState().vault[0].id;
	await ui.ctl.vault.select(id);
	click(button(render(ui.ctl), '편집'));
	await vi.waitFor(() => expect(ui.ctl.getState().vaultUi.cartEditor?.id).toBe(id));
	return { ...ui, id };
}

function field(ctl: UiController, name: string): Host {
	const found = hosts(render(ctl)).find((el) => el.props['data-ce-focus'] === name);
	if (!found) throw new Error(`no editor field "${name}"`);
	return found;
}

function type(ctl: UiController, name: string, value: string): void {
	(field(ctl, name).props.onChange as Handler)({ currentTarget: { value } });
}

function key(k: string, extra: Record<string, unknown> = {}) {
	return { key: k, preventDefault: vi.fn(), ...extra };
}

function press(ctl: UiController, name: string, event: ReturnType<typeof key>): void {
	(field(ctl, name).props.onKeyDown as Handler)(event);
}

function saveButton(ctl: UiController): Host {
	const found = hosts(render(ctl)).find((el) => el.type === 'button' && textOf(el) === '저장');
	if (!found) throw new Error('no 저장 button');
	return found;
}

const editor = (ctl: UiController) => ctl.getState().vaultUi.cartEditor;

describe('cartridge editor', () => {
	it('opens from the 편집 pill and the ⋮ menu, with every section the brief lists', async () => {
		const h = await harness();
		await seed(h);
		const { ctl } = await openEditor(h);
		const markup = text(ctl);
		for (const label of [
			'카트리지 편집',
			'캐릭터 이름',
			'한 줄 소개',
			'태그',
			'프롬프트',
			'글자 수 제한 없이 그대로 담아요',
			'시스템 프롬프트',
			'캐릭터 설명',
			'인사말',
			'1개',
			'첫 인사말',
			'인사말 추가',
			'예시 대화',
			'로어북',
			'1개 항목',
			'항상 적용',
			'로어북 항목 추가',
			'내 필드',
			'0개 · 직접 만든 칸',
			'필드 추가',
			'보관함',
		]) {
			expect(markup, label).toContain(label);
		}
		expect(field(ctl, 'name').props.maxLength).toBe(80);
		expect(field(ctl, 'name').props.placeholder).toBe('이름 없는 카트리지');
		expect(field(ctl, 'characterPrompt').props['data-rows']).toBe(16);
		const cancel = button(render(ctl), '취소');
		expect(cancel.props.title).toBe('취소 (Esc)');

		ctl.cartEdit.handleKey(key('Escape'));
		expect(editor(ctl)).toBeNull();
		click(button(render(ctl), '추가 작업'));
		const menu = hosts(render(ctl)).filter((el) => el.type === 'button' && String(el.props.className).includes('pop-item'));
		expect(textOf(menu[0])).toBe('편집');
		click(menu[0]);
		await vi.waitFor(() => expect(editor(ctl)).not.toBeNull());
	});

	it('keeps 저장 off while pristine and turns it on after a change', async () => {
		const h = await harness();
		await seed(h);
		const { ctl } = await openEditor(h);
		expect(saveButton(ctl).props.disabled).toBe(true);
		expect(text(ctl)).not.toContain('저장하지 않은 변경 있음');
		type(ctl, 'characterName', '서윤');
		expect(saveButton(ctl).props.disabled).toBe(false);
		expect(text(ctl)).toContain('저장하지 않은 변경 있음');
		type(ctl, 'characterName', '한서윤');
		expect(saveButton(ctl).props.disabled).toBe(true);
	});

	it('an empty title turns 저장 off and shows the error once the title loses focus', async () => {
		const h = await harness();
		await seed(h);
		const { ctl } = await openEditor(h);
		type(ctl, 'name', '   ');
		expect(saveButton(ctl).props.disabled).toBe(true);
		expect(text(ctl)).not.toContain('이름을 입력해 주세요');
		(field(ctl, 'name').props.onBlur as Handler)({});
		expect(text(ctl)).toContain('이름을 입력해 주세요');
		expect(field(ctl, 'name').props['aria-invalid']).toBe(true);
		type(ctl, 'name', '새 이름');
		expect(text(ctl)).not.toContain('이름을 입력해 주세요');
		expect(saveButton(ctl).props.disabled).toBe(false);
	});

	it('Esc closes a pristine editor, asks first when dirty, and 버리기 closes it', async () => {
		const h = await harness();
		await seed(h);
		const { ctl } = await openEditor(h);
		ctl.cartEdit.handleKey(key('Escape'));
		expect(editor(ctl)).toBeNull();

		click(button(render(ctl), '편집'));
		await vi.waitFor(() => expect(editor(ctl)).not.toBeNull());
		type(ctl, 'description', '외모와 배경');
		ctl.cartEdit.handleKey(key('Escape'));
		expect(editor(ctl)?.confirmDiscard).toBe(true);
		const markup = text(ctl);
		expect(markup).toContain('변경 사항을 버릴까요?');
		expect(markup).toContain('저장하지 않은 변경 사항이 있어요. 버리면 되돌릴 수 없어요.');
		const keep = button(render(ctl), '계속 편집');
		expect(keep.props['data-ce-focus']).toBe('dialog-keep');

		ctl.cartEdit.handleKey(key('Escape'));
		expect(editor(ctl)?.confirmDiscard).toBe(false);
		expect(editor(ctl)?.draft.description).toBe('외모와 배경');

		ctl.cartEdit.requestCancel();
		ctl.cartEdit.backdropPointer('down', false);
		ctl.cartEdit.backdropPointer('up', true);
		expect(editor(ctl)?.confirmDiscard).toBe(true);
		ctl.cartEdit.backdropPointer('down', true);
		ctl.cartEdit.backdropPointer('up', true);
		expect(editor(ctl)?.confirmDiscard).toBe(false);

		ctl.cartEdit.requestCancel();
		click(button(render(ctl), '버리기'));
		await vi.waitFor(() => expect(editor(ctl)).toBeNull());
		expect(ctl.getState().vaultUi.selectedItem?.fields.description).toBeUndefined();
	});

	it('⌘S and Ctrl+Enter save, writing the "카트리지 수정" revision', async () => {
		const h = await harness();
		await seed(h);
		const { ctl, id } = await openEditor(h);
		type(ctl, 'characterPrompt', '새 프롬프트');
		const s = key('s', { metaKey: true });
		ctl.cartEdit.handleKey(s);
		expect(s.preventDefault).toHaveBeenCalled();
		await vi.waitFor(() => expect(editor(ctl)).toBeNull());
		expect(ctl.getState().vaultUi.toast).toBe('저장했어요');
		expect(text(ctl)).toContain('저장했어요');
		const first = pick(await h.send({ type: 'GET_LOCAL_CARTRIDGE', id }), 'localItem');
		expect(first.fields.characterPrompt).toBe('새 프롬프트');
		expect(first.revisions?.[0]?.summary).toBe('카트리지 수정');
		expect(ctl.getState().vaultUi.selectedSpec?.characterPrompt).toBe('새 프롬프트');

		click(button(render(ctl), '편집'));
		await vi.waitFor(() => expect(editor(ctl)).not.toBeNull());
		type(ctl, 'exampleChats', '{{user}}: 안녕\n{{char}}: 반가워');
		ctl.cartEdit.handleKey(key('Enter', { ctrlKey: true }));
		await vi.waitFor(() => expect(editor(ctl)).toBeNull());
		const second = pick(await h.send({ type: 'GET_LOCAL_CARTRIDGE', id }), 'localItem');
		expect(second.fields.exampleChats).toBe('{{user}}: 안녕\n{{char}}: 반가워');
		expect(second.revisions?.filter((rev) => rev.summary === '카트리지 수정')).toHaveLength(2);
		expect(text(ctl)).toContain('예시 대화');
	});

	it('Enter in 캐릭터 이름 moves to 한 줄 소개, but not while an IME is composing', async () => {
		const h = await harness();
		await seed(h);
		const { ctl } = await openEditor(h);
		press(ctl, 'characterName', key('Enter', { isComposing: true }));
		expect(editor(ctl)?.focus?.target).not.toBe('shortDescription');
		const enter = key('Enter');
		press(ctl, 'characterName', enter);
		expect(enter.preventDefault).toHaveBeenCalled();
		expect(editor(ctl)?.focus?.target).toBe('shortDescription');
	});

	it('chips: IME Enter adds nothing, Enter and commas split, # is stripped, duplicates skipped, blur commits', async () => {
		const h = await harness();
		await seed(h);
		const { ctl } = await openEditor(h);
		type(ctl, 'tags', '겨울');
		press(ctl, 'tags', key('Enter', { isComposing: true }));
		press(ctl, 'tags', key('Enter', { keyCode: 229 }));
		expect(editor(ctl)?.draft.tags).toEqual(['도서관']);
		press(ctl, 'tags', key('Enter'));
		expect(editor(ctl)?.draft.tags).toEqual(['도서관', '겨울']);

		type(ctl, 'tags', '#사서, 도서관，밤');
		expect(editor(ctl)?.draft.tags).toEqual(['도서관', '겨울', '사서']);
		expect(field(ctl, 'tags').props.value).toBe('밤');
		(field(ctl, 'tags').props.onBlur as Handler)({});
		expect(editor(ctl)?.draft.tags).toEqual(['도서관', '겨울', '사서', '밤']);
		expect(field(ctl, 'tags').props.value).toBe('');

		const back = key('Backspace');
		press(ctl, 'tags', back);
		expect(back.preventDefault).toHaveBeenCalled();
		expect(editor(ctl)?.draft.tags).toEqual(['도서관', '겨울', '사서']);
		click(button(render(ctl), '겨울 지우기'));
		expect(editor(ctl)?.draft.tags).toEqual(['도서관', '사서']);
	});

	it('a lorebook row tabs name → keywords → content → 항상 적용 → ✕, and new rows take focus', async () => {
		const h = await harness();
		await seed(h);
		const { ctl } = await openEditor(h);
		const row = hosts(render(ctl)).find((el) => String(el.props.className).startsWith('ce-rep') && textOf(el).includes('항상 적용'));
		expect(row).toBeDefined();
		const focusable = hosts(row!.props.children).filter((el) => ['input', 'textarea', 'button', 'select'].includes(el.type));
		expect(focusable.every((el) => el.props.tabIndex === undefined)).toBe(true);
		const groups = focusable.map((el) => {
			const name = String(el.props['data-ce-focus'] ?? '');
			if (name.startsWith('e:') && name.endsWith(':title')) return 'name';
			if (name.startsWith('kw:') || String(el.props.className) === 'ce-chip-x') return 'keywords';
			if (name.endsWith(':content')) return 'content';
			if (el.props.role === 'switch') return 'always';
			if (String(el.props.className) === 'ce-x') return 'remove';
			return `other:${String(el.props.className)}`;
		});
		expect(groups.filter((g, i) => g !== groups[i - 1])).toEqual(['name', 'keywords', 'content', 'always', 'remove']);

		const sw = hosts(render(ctl)).find((el) => el.props.role === 'switch')!;
		expect(sw.props['aria-checked']).toBe(false);
		click(sw);
		expect(editor(ctl)?.draft.lorebooks[0].entries[0].alwaysOn).toBe(true);
		const entryKey = editor(ctl)!.draft.lorebooks[0].entries[0].key;
		expect(field(ctl, `kw:${entryKey}`).props.placeholder).toBe('항상 적용 중이라 키워드가 없어도 돼요');

		click(button(render(ctl), '로어북 항목 추가'));
		const added = editor(ctl)!.draft.lorebooks[0].entries[1];
		expect(editor(ctl)?.focus?.target).toBe(`e:${added.key}:title`);
		expect(editor(ctl)?.addedKey).toBe(added.key);
		click(button(render(ctl), '인사말 추가'));
		const greeting = editor(ctl)!.draft.alternativeGreetings[0];
		expect(editor(ctl)?.focus?.target).toBe(`g:${greeting.key}:content`);
		click(button(render(ctl), '추가 인사말 1 삭제'));
		expect(editor(ctl)?.draft.alternativeGreetings).toEqual([]);

		click(button(render(ctl), '필드 추가'));
		const menuText = text(ctl);
		for (const label of ['텍스트', '한 줄부터 긴 글까지', '목록', '여러 개를 칩으로', '나만 보는 메모', '채우기·전체 복사에서 빠져요'])
			expect(menuText).toContain(label);
		ctl.cartEdit.handleKey(key('Escape'));
		expect(editor(ctl)?.addMenuOpen).toBe(false);
		expect(editor(ctl)?.confirmDiscard).toBe(false);
		click(button(render(ctl), '필드 추가'));
		click(button(render(ctl), '나만 보는 메모'));
		const memo = editor(ctl)!.draft.customFields[0];
		expect(memo.type).toBe('memo');
		expect(editor(ctl)?.focus?.target).toBe(`cf:${memo.id}:label`);
	});

	it('custom fields save on the cartridge; the detail shows them with a 나만 보기 badge and 전체 복사 leaves memos out', async () => {
		const h = await harness();
		await seed(h);
		const { ctl, id } = await openEditor(h);
		click(button(render(ctl), '필드 추가'));
		click(button(render(ctl), '텍스트'));
		const textField = editor(ctl)!.draft.customFields[0];
		type(ctl, `cf:${textField.id}:label`, '작가 코멘트');
		type(ctl, `cf:${textField.id}`, '천천히 다가오는 캐릭터');
		click(button(render(ctl), '필드 추가'));
		click(button(render(ctl), '목록'));
		const listField = editor(ctl)!.draft.customFields[1];
		type(ctl, `cf:${listField.id}:label`, '좋아하는 것');
		type(ctl, `cf:${listField.id}`, '홍차, 비 오는 날,');
		click(button(render(ctl), '필드 추가'));
		click(button(render(ctl), '나만 보는 메모'));
		const memo = editor(ctl)!.draft.customFields[2];
		type(ctl, `cf:${memo.id}:label`, '수정 계획');
		type(ctl, `cf:${memo.id}`, '다음 주에 말투 손보기');
		expect(text(ctl)).toContain('3개 · 직접 만든 칸');
		await ctl.cartEdit.save();
		expect(editor(ctl)).toBeNull();

		const saved = pick(await h.send({ type: 'GET_LOCAL_CARTRIDGE', id }), 'localItem');
		expect(saved.customFields).toEqual([
			{
				id: textField.id,
				type: 'text',
				label: '작가 코멘트',
				value: '천천히 다가오는 캐릭터',
			},
			{
				id: listField.id,
				type: 'list',
				label: '좋아하는 것',
				value: ['홍차', '비 오는 날'],
			},
			{
				id: memo.id,
				type: 'memo',
				label: '수정 계획',
				value: '다음 주에 말투 손보기',
			},
		]);
		expect(saved.fields).not.toHaveProperty('extraFields');
		const markup = text(ctl);
		expect(markup).toContain('내 필드');
		expect(markup).toContain('작가 코멘트');
		expect(markup).toContain('나만 보기');
		expect(markup).toContain('다음 주에 말투 손보기');
		const copied = buildCopyAllText(saved.name, ctl.getState().vaultUi.selectedSpec, saved);
		expect(copied).toContain('[작가 코멘트]\n천천히 다가오는 캐릭터');
		expect(copied).toContain('[좋아하는 것]\n홍차, 비 오는 날');
		expect(copied).not.toContain('다음 주에 말투 손보기');
	});

	it('restores an unsaved draft after a remount, and 처음 상태로 drops it', async () => {
		const h = await harness();
		const id = await seed(h);
		const first = await openEditor(h);
		type(first.ctl, 'characterPrompt', '고치던 프롬프트');
		const draftKey = `${PREF_CART_DRAFT_PREFIX}${id}`;
		await vi.waitFor(() => expect(h.storage.data.has(draftKey)).toBe(true), { timeout: 3_000 });

		const second = uiController(h, { layout: 'popup' });
		await second.ctl.init();
		expect(editor(second.ctl)?.id).toBe(id);
		expect(editor(second.ctl)?.draft.characterPrompt).toBe('고치던 프롬프트');
		expect(text(second.ctl)).toContain('창이 닫히기 전에 고치던 내용을 이어서 열었어요.');
		click(button(render(second.ctl), '처음 상태로'));
		await vi.waitFor(() => expect(editor(second.ctl)?.restored).toBe(false));
		expect(editor(second.ctl)?.draft.characterPrompt).toBe('조용하고 다정한 말투');
		expect(h.storage.data.has(draftKey)).toBe(false);
		expect(saveButton(second.ctl).props.disabled).toBe(true);
	});

	it('drops a stored draft whose cartridge changed since the draft was taken', async () => {
		const h = await harness();
		const id = await seed(h);
		const first = await openEditor(h);
		type(first.ctl, 'firstMessage', '바뀐 인사');
		const draftKey = `${PREF_CART_DRAFT_PREFIX}${id}`;
		await vi.waitFor(() => expect(h.storage.data.has(draftKey)).toBe(true), { timeout: 3_000 });
		await h.send({
			type: 'RENAME_LOCAL_CARTRIDGE',
			id,
			name: '다른 곳에서 바꾼 이름',
		});

		const second = uiController(h, { layout: 'popup' });
		await second.ctl.init();
		expect(editor(second.ctl)).toBeNull();
		expect(h.storage.data.has(draftKey)).toBe(false);
	});

	it('a failed save keeps the panel open with the error strip and keeps the draft', async () => {
		const h = await harness();
		const id = await seed(h);
		const { ctl } = await openEditor(h, {
			UPDATE_LOCAL_CARTRIDGE: () => ({ ok: false, error: '저장소 오류' }),
		});
		type(ctl, 'shortDescription', '바뀐 소개');
		await ctl.cartEdit.save();
		expect(editor(ctl)).not.toBeNull();
		expect(editor(ctl)?.failed).toBe(true);
		expect(text(ctl)).toContain('저장하지 못했어요. 다시 시도해 주세요.');
		const stored = h.storage.data.get(`${PREF_CART_DRAFT_PREFIX}${id}`) as { draft: { shortDescription: string } } | undefined;
		expect(stored?.draft.shortDescription).toBe('바뀐 소개');
		expect(saveButton(ctl).props.disabled).toBe(false);
	});

	it('a dirty editor asks before another list item is selected', async () => {
		const h = await harness();
		const mine = await seed(h);
		const other = pick(
			await h.send({
				type: 'SAVE_LOCAL_CARTRIDGE',
				payload: {
					sourcePlatform: 'split',
					fields: { name: '아델', characterPrompt: '대장장이' },
				},
			}),
			'localSaved',
		).cartridge.id;
		const { ctl, id } = await openEditor(h, {}, mine);
		type(ctl, 'characterName', '서윤');
		await ctl.vault.select(other);
		expect(ctl.getState().vaultUi.selectedId).toBe(id);
		expect(editor(ctl)?.confirmDiscard).toBe(true);
		click(button(render(ctl), '버리기'));
		await vi.waitFor(() => expect(ctl.getState().vaultUi.selectedId).toBe(other));
		expect(editor(ctl)).toBeNull();
	});

	it('renders statically, and its inputs use the soft ring instead of the global brand outline', async () => {
		const h = await harness();
		await seed(h);
		const { ctl } = await openEditor(h);
		const markup = renderToStaticMarkup(render(ctl));
		expect(markup).toContain('class="ce-panel"');
		expect(markup).toMatch(/data-tip="(?:⌘|Ctrl) S 또는 (?:⌘|Ctrl) Enter"/);
		const css = editorCssRaw.replace(/\s+/g, ' ');
		expect(css).toContain('.ce-input:focus-visible { outline: none; }');
		expect(css).toContain('--ce-ring: color-mix(in oklab, #fda94e 55%, transparent);');
		expect(css).toMatch(
			/\.ce-row::before, \.ce-rep::before \{ content: ''; position: absolute; inset: -1px;[^}]*border: 1px solid var\(--ce-ring\)/,
		);
		expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
	});
});
