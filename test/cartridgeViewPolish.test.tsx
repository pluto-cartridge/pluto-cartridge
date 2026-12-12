/** Detail view polish: click-to-copy rows, the hover-only 복사 badge, and 복제 / 맨 위에 고정 in the ⋮ menu. */
import { describe, expect, it, vi } from 'vitest';
import { draftFromCartridge } from '../src/cartridgeEdit';
import { LocalVault, type LocalCartridgeSummary } from '../src/localVault';
import { ScreenView } from '../src/ui/App';
import type { UiController } from '../src/ui/controller';
import { rowClickCopies, rowKeyCopies } from '../src/ui/rowCopy';
import { EMPTY_VAULT_UI, FIRST_USE_ACK_VERSION, PREF_FIRST_USE_ACK, PREF_ONBOARDED, visibleCartridges, type Layout } from '../src/ui/state';
import screensCssRaw from '../src/ui/styles/screens.css?raw';
import { memoryStorage } from './fixtures';
import { createMockDom } from './mockDom';
import { createHarness, pick, seedMapsCache, type Harness } from './helpers';
import { PLATFORM_FORM_MAPS as TEST_PLATFORM_MAPS } from '../shared/extension/platformMaps';
import { button, click, hosts, textOf, uiController } from './uiHarness';

type Host = ReturnType<typeof hosts>[number];

const render = (ctl: UiController) => <ScreenView state={ctl.getState()} ctl={ctl} />;

const PROMPT = '너는 한서윤이다. 조용하고 다정한 말투로 짧게 말한다.';

async function harness(): Promise<Harness> {
	const h = createHarness({ maps: TEST_PLATFORM_MAPS });
	await seedMapsCache(h.storage);
	await h.storage.set({
		[PREF_ONBOARDED]: true,
		[PREF_FIRST_USE_ACK]: { version: FIRST_USE_ACK_VERSION, at: '2026-11-29T00:00:00.000Z' },
	});
	return h;
}

let clock = Date.UTC(2026, 10, 1);

/** Saves a cartridge a second after the previous one, so list orders by time are deterministic. */
async function seed(h: Harness, name = '한서윤'): Promise<string> {
	const vault = new LocalVault(h.storage, { now: () => new Date((clock += 1_000)) });
	const saved = await vault.saveCapture({
		sourcePlatform: 'split',
		fields: {
			name,
			characterPrompt: PROMPT,
			firstMessage: '오늘도 그 자리네요.',
			tags: ['도서관'],
			lorebooks: [{ title: '도서관', entries: [{ title: '2층 열람실', content: '창가 세 번째 자리', keywords: ['열람실'] }] }],
		},
	});
	await vault.updateCartridge(saved.cartridge.id, {
		...draftFromCartridge(saved.cartridge),
		customFields: [
			{ id: 'cf1', type: 'list', label: '좋아하는 것', value: ['홍차', '비 오는 날'] },
			{ id: 'cf2', type: 'memo', label: '수정 계획', value: '말투 예시 더 넣기' },
		],
	});
	return saved.cartridge.id;
}

async function openDetail(h: Harness, id: string, layout: Layout = 'popup') {
	h.open({ ...createMockDom('<main><h1>블로그</h1></main>'), url: 'https://example.com/blog' });
	const ui = uiController(h, { layout });
	await ui.ctl.init();
	await ui.ctl.vault.select(id);
	return ui;
}

function copyRows(ctl: UiController): Host[] {
	return hosts(render(ctl)).filter((el) => el.props['data-copy-row'] !== undefined);
}

function row(ctl: UiController, label: string): Host {
	const found = copyRows(ctl).find((el) => el.props['aria-label'] === `${label} 복사`);
	if (!found) throw new Error(`no copy row "${label}"`);
	return found;
}

/** A stand-in DOM node: `closest` answers with the nearest matching owner the test names. */
interface FakeNode {
	closest(selector: string): FakeNode | null;
}

function fakeRow(selection: { text: string; inside: boolean } | null = null) {
	const children = new Set<unknown>();
	const anchor = {};
	if (selection?.inside) children.add(anchor);
	const node = {
		closest: (): FakeNode | null => node,
		contains: (other: unknown) => other === node || children.has(other),
		ownerDocument: {
			getSelection: () =>
				selection
					? { isCollapsed: selection.text.length === 0, anchorNode: anchor, focusNode: anchor, toString: () => selection.text }
					: null,
		},
		adopt(child: unknown) {
			children.add(child);
		},
	};
	return node;
}

/** A node inside `rowNode`; `owner` is what `closest()` finds for it (a button, a chip, or the row itself). */
function childOf(rowNode: ReturnType<typeof fakeRow>, owner: 'self' | 'row' = 'row'): FakeNode {
	const child: FakeNode = { closest: () => (owner === 'self' ? child : rowNode) };
	rowNode.adopt(child);
	return child;
}

function clickRow(el: Host, event: { target: unknown; currentTarget: ReturnType<typeof fakeRow> }) {
	(el.props.onClick as (e: typeof event) => void)(event);
}

describe('click-to-copy detail rows', () => {
	it('a click anywhere on a text row copies that row through copyField', async () => {
		const h = await harness();
		const id = await seed(h);
		const { ctl } = await openDetail(h, id);
		const spy = vi.spyOn(ctl.vault, 'copyField');
		const prompt = row(ctl, '시스템 프롬프트');
		expect(prompt.props.role).toBe('button');
		expect(prompt.props.tabIndex).toBe(0);
		expect(String(prompt.props.className)).toContain('copy-row');

		const node = fakeRow();
		clickRow(prompt, { target: childOf(node), currentTarget: node });
		expect(spy).toHaveBeenCalledTimes(1);
		expect(spy).toHaveBeenCalledWith('prompt', PROMPT);
		await vi.waitFor(() => expect(ctl.getState().vaultUi.copiedKey).toBe('prompt'));
		expect(textOf(render(ctl))).toContain('복사됨');
	});

	it('every field row copies: greetings, custom list fields joined, memos; empty rows are not buttons', async () => {
		const h = await harness();
		const id = await seed(h);
		const { ctl } = await openDetail(h, id);
		const labels = copyRows(ctl).map((el) => el.props['aria-label']);
		expect(labels).toEqual(
			expect.arrayContaining(['캐릭터 이름 복사', '시스템 프롬프트 복사', '첫 인사말 복사', '좋아하는 것 복사', '수정 계획 복사']),
		);
		// The tags-only row has no text to copy, so it stays a plain row.
		expect(labels).not.toContain('태그 복사');
		const spy = vi.spyOn(ctl.vault, 'copyField');
		const node = fakeRow();
		clickRow(row(ctl, '좋아하는 것'), { target: childOf(node), currentTarget: node });
		expect(spy).toHaveBeenLastCalledWith('cf-cf1', '홍차, 비 오는 날');
	});

	it('does not copy when the click ends a text selection inside the row', async () => {
		const h = await harness();
		const id = await seed(h);
		const { ctl } = await openDetail(h, id);
		const spy = vi.spyOn(ctl.vault, 'copyField');
		const prompt = row(ctl, '시스템 프롬프트');

		const selecting = fakeRow({ text: '다정한', inside: true });
		clickRow(prompt, { target: childOf(selecting), currentTarget: selecting });
		expect(spy).not.toHaveBeenCalled();

		const elsewhere = fakeRow({ text: '다른 곳', inside: false });
		clickRow(prompt, { target: childOf(elsewhere), currentTarget: elsewhere });
		expect(spy).toHaveBeenCalledTimes(1);

		const collapsed = fakeRow({ text: '', inside: true });
		clickRow(prompt, { target: childOf(collapsed), currentTarget: collapsed });
		expect(spy).toHaveBeenCalledTimes(2);
	});

	it('Enter (and Space) on the focused row copies; keys on a control inside it do not', async () => {
		const h = await harness();
		const id = await seed(h);
		const { ctl } = await openDetail(h, id);
		const spy = vi.spyOn(ctl.vault, 'copyField');
		const keyDown = row(ctl, '첫 인사말').props.onKeyDown as (e: unknown) => void;
		const node = fakeRow();
		const preventDefault = vi.fn();

		keyDown({ key: 'Enter', target: node, currentTarget: node, preventDefault });
		expect(spy).toHaveBeenCalledWith('first', '오늘도 그 자리네요.');
		expect(preventDefault).toHaveBeenCalledTimes(1);

		keyDown({ key: ' ', target: node, currentTarget: node, preventDefault });
		expect(spy).toHaveBeenCalledTimes(2);

		keyDown({ key: 'Enter', target: childOf(node, 'self'), currentTarget: node, preventDefault });
		keyDown({ key: 'Enter', repeat: true, target: node, currentTarget: node, preventDefault });
		keyDown({ key: 'a', target: node, currentTarget: node, preventDefault });
		expect(spy).toHaveBeenCalledTimes(2);
		expect(preventDefault).toHaveBeenCalledTimes(2);
	});

	it('the badge copies once: its click bubbling to the row does not copy again', async () => {
		const h = await harness();
		const id = await seed(h);
		const { ctl } = await openDetail(h, id);
		const spy = vi.spyOn(ctl.vault, 'copyField');
		const prompt = row(ctl, '시스템 프롬프트');
		const badge = hosts(prompt).find((el) => el.type === 'button' && String(el.props.className).includes('copy-badge'));
		expect(badge).toBeDefined();
		click(badge as Host);
		const node = fakeRow();
		clickRow(prompt, { target: childOf(node, 'self'), currentTarget: node });
		expect(spy).toHaveBeenCalledTimes(1);
		expect(spy).toHaveBeenCalledWith('prompt', PROMPT);
	});

	it('clicks on links, buttons and chips inside a row belong to them', () => {
		const node = fakeRow();
		for (const owner of ['self', 'row'] as const) {
			const target = childOf(node, owner);
			expect(rowClickCopies({ target, currentTarget: node })).toBe(owner === 'row');
		}
		const outside = {};
		expect(rowClickCopies({ target: { closest: () => outside }, currentTarget: node })).toBe(true);
		expect(rowClickCopies({ target: null, currentTarget: node })).toBe(true);
		expect(rowKeyCopies({ key: 'Enter', target: node, currentTarget: node, preventDefault: () => undefined })).toBe(true);
	});

	it('window layout: lorebook entry cards copy their content', async () => {
		const h = await harness();
		const id = await seed(h);
		const { ctl } = await openDetail(h, id, 'window');
		const spy = vi.spyOn(ctl.vault, 'copyField');
		const entry = row(ctl, '2층 열람실');
		expect(String(entry.props.className)).toBe('lb-entry copy-row');
		const node = fakeRow();
		clickRow(entry, { target: childOf(node), currentTarget: node });
		expect(spy).toHaveBeenCalledWith('lb-0', '창가 세 번째 자리');
	});

	it('persona and note rows use the same copy rows', async () => {
		const h = await harness();
		const id = pick(
			await h.send({ type: 'SAVE_MANUAL_ITEM', input: { kind: 'usernote', usernote: { title: '세계관', content: '겨울 도서관' } } }),
			'localSaved',
		).cartridge.id;
		const { ctl } = await openDetail(h, id);
		const spy = vi.spyOn(ctl.vault, 'copyField');
		const node = fakeRow();
		clickRow(row(ctl, '노트 본문'), { target: childOf(node), currentTarget: node });
		expect(spy).toHaveBeenCalledWith('note-body', '겨울 도서관');
	});
});

describe('copy row styles', () => {
	const css = screensCssRaw.replace(/\s+/g, ' ');

	it('hides the badge until hover or focus, keeps it while 복사됨, and always shows it without hover', () => {
		expect(css).toMatch(/\.copy-row \.copy-badge \{ opacity: 0; transition: opacity 160ms/);
		expect(css).toContain('.copy-row:hover .copy-badge, .copy-row:focus-within .copy-badge, .copy-row .copy-badge.ok { opacity: 1; }');
		expect(css).toMatch(/@media \(hover: none\) \{ \.copy-row \.copy-badge \{ opacity: 1; \} \}/);
	});

	it('fades the row background in 250ms and rings focus in the editor amber, never brand', () => {
		expect(css).toMatch(/\.copy-row \{[^}]*transition: background-color 250ms/);
		expect(css).toContain('.copy-row:hover { background: var(--surface-2); }');
		expect(css).toContain('--copy-ring: color-mix(in oklab, #fda94e 55%, transparent);');
		expect(css).toContain('.copy-row:focus-visible { outline: 1px solid var(--copy-ring); outline-offset: -1px; }');
		const rules = css.match(/[^}]*\.copy-row[^{]*\{[^}]*\}/g) ?? [];
		expect(rules.length).toBeGreaterThan(5);
		expect(rules.join(' ')).not.toContain('--brand');
	});
});

describe('복제 and 맨 위에 고정', () => {
	it('DUPLICATE_LOCAL_CARTRIDGE: new id, same fields, custom fields and vault, one 복제 revision, original untouched', async () => {
		const h = await harness();
		const folder = pick(await h.send({ type: 'CREATE_VAULT_FOLDER', name: '작업 중' }), 'vaultFolders').at(-1);
		const id = await seed(h);
		await h.send({ type: 'MOVE_ITEM_TO_VAULT', id, vaultId: folder?.id ?? '' });
		await h.send({ type: 'SET_LOCAL_CARTRIDGE_PINNED', id, pinned: true });
		const original = pick(await h.send({ type: 'GET_LOCAL_CARTRIDGE', id }), 'localItem');

		const res = await h.send({ type: 'DUPLICATE_LOCAL_CARTRIDGE', id });
		const copy = pick(res, 'localItem');
		expect(copy.id).not.toBe(id);
		expect(copy.name).toBe('한서윤 사본');
		expect(copy.fields).toEqual(original.fields);
		expect(copy.customFields).toEqual(original.customFields);
		expect(copy.vaultId).toBe(folder?.id);
		expect(copy.pinned).toBeUndefined();
		expect(copy.revisions).toHaveLength(1);
		expect(copy.revisions?.[0].summary).toBe('복제');
		expect(copy.revisions?.[0].snapshot.name).toBe('한서윤 사본');
		expect(copy.revisions?.[0].id).not.toBe(original.revisions?.[0].id);
		expect(pick(res, 'localCartridges').map((item) => item.id)).toEqual(expect.arrayContaining([id, copy.id]));
		expect(pick(await h.send({ type: 'GET_LOCAL_CARTRIDGE', id }), 'localItem')).toEqual(original);

		expect(await h.send({ type: 'DUPLICATE_LOCAL_CARTRIDGE', id: 'missing' })).toMatchObject({ ok: false });
	});

	it('a duplicate never carries the Pluto link or activity of the original', async () => {
		let n = 0;
		const vault = new LocalVault(memoryStorage(), { newId: () => `id${++n}` });
		const saved = await vault.saveCapture({ sourcePlatform: 'split', sourceUrl: 'https://thesplit.ai/a', fields: { name: '아델' } });
		await vault.linkToPluto(saved.cartridge.id, 'app1', 'a'.repeat(64));
		await vault.recordActivity(saved.cartridge.id, { website: 'https://example.com/x', autofill: true });
		const { cartridge } = await vault.duplicate(saved.cartridge.id);
		expect(cartridge).not.toHaveProperty('plutoAppId');
		expect(cartridge).not.toHaveProperty('syncedHash');
		expect(cartridge).not.toHaveProperty('websites');
		expect(cartridge).not.toHaveProperty('lastAutofillAt');
		expect(cartridge.sourceUrl).toBe('https://thesplit.ai/a');
		await vault.trash(saved.cartridge.id);
		await expect(vault.duplicate(saved.cartridge.id)).rejects.toThrow('복제할 항목을 찾지 못했어요.');
	});

	it('pinned items list first in every sort order, persist, and pinning is not an edit', async () => {
		const h = await harness();
		const first = await seed(h, '가');
		const second = await seed(h, '나');
		const third = await seed(h, '다');
		const before = pick(await h.send({ type: 'GET_LOCAL_CARTRIDGE', id: first }), 'localItem');
		const res = await h.send({ type: 'SET_LOCAL_CARTRIDGE_PINNED', id: first, pinned: true });
		const pinned = pick(res, 'localItem');
		expect(pinned.pinned).toBe(true);
		expect(pinned.updatedAt).toBe(before.updatedAt);
		expect(pinned.revisions).toEqual(before.revisions);
		expect(pick(res, 'localCartridges')[0]).toMatchObject({ id: first, pinned: true });

		const reopened = await new LocalVault(h.storage).list();
		expect(reopened.map((item) => item.id)).toEqual([first, third, second]);

		const ui = { ...EMPTY_VAULT_UI };
		const order = (sort: typeof ui.sort, items: LocalCartridgeSummary[]) =>
			visibleCartridges(items, { ...ui, sort }).map((item) => item.name);
		expect(order('recent', reopened)).toEqual(['가', '다', '나']);
		expect(order('oldest', reopened)).toEqual(['가', '나', '다']);
		await h.send({ type: 'SET_LOCAL_CARTRIDGE_PINNED', id: third, pinned: true });
		const both = await new LocalVault(h.storage).list();
		expect(order('name', both)).toEqual(['가', '다', '나']);
		expect(order('oldest', both)).toEqual(['가', '다', '나']);

		const unpinned = pick(await h.send({ type: 'SET_LOCAL_CARTRIDGE_PINNED', id: first, pinned: false }), 'localItem');
		expect(unpinned).not.toHaveProperty('pinned');
		expect((await new LocalVault(h.storage).list()).map((item) => item.id)).toEqual([third, second, first]);
	});

	it('the ⋮ menu offers 복제 and 맨 위에 고정 after 편집 and keeps the existing items', async () => {
		const h = await harness();
		const id = await seed(h);
		const { ctl } = await openDetail(h, id);
		ctl.vault.toggleHeaderMenu('detailMore');
		const menu = hosts(render(ctl)).find((el) => el.props.role === 'menu');
		expect(menu).toBeDefined();
		const items = hosts(menu as Host)
			.filter((el) => el.type === 'button')
			.map((el) => textOf(el));
		expect(items.slice(0, 3)).toEqual(['편집', '복제', '맨 위에 고정']);
		for (const kept of ['항목 기록 보기', '이름 바꾸기', '휴지통으로 옮기기']) expect(items).toContain(kept);
		expect(textOf(menu as Host)).toContain('보관함 이동');
	});

	it('복제 from the menu selects the copy and says so', async () => {
		const h = await harness();
		const id = await seed(h);
		const { ctl } = await openDetail(h, id);
		ctl.vault.toggleHeaderMenu('detailMore');
		click(button(render(ctl), '복제'));
		await vi.waitFor(() => expect(ctl.getState().vaultUi.toast).toBe('「한서윤 사본」을 만들었어요'));
		const state = ctl.getState();
		expect(state.vault).toHaveLength(2);
		expect(state.vaultUi.selectedId).not.toBe(id);
		expect(state.vaultUi.selectedItem?.name).toBe('한서윤 사본');
		expect(state.vaultUi.openMenu).toBeNull();
		expect(textOf(render(ctl))).toContain('한서윤 사본');
	});

	it('맨 위에 고정 from the menu moves the item up, marks the row, and the menu then offers 고정 해제', async () => {
		const h = await harness();
		const id = await seed(h, '가');
		await seed(h, '나');
		const { ctl } = await openDetail(h, id);
		expect(ctl.getState().vault[0].id).not.toBe(id);
		ctl.vault.toggleHeaderMenu('detailMore');
		click(button(render(ctl), '맨 위에 고정'));
		await vi.waitFor(() => expect(ctl.getState().vault[0]).toMatchObject({ id, pinned: true }));
		expect(ctl.getState().vaultUi.toast).toBe('맨 위에 고정했어요');
		expect(hosts(render(ctl)).some((el) => el.props.className === 'pin-mark')).toBe(true);
		ctl.vault.toggleHeaderMenu('detailMore');
		click(button(render(ctl), '고정 해제'));
		await vi.waitFor(() => expect(ctl.getState().vault.find((item) => item.id === id)?.pinned).toBeUndefined());
		expect(ctl.getState().vaultUi.toast).toBe('고정을 해제했어요');
	});
});
