/**
 * Tests for platform-agnostic Universal Lorebook detection:
 * standalone saved-card + draft-form editors, Shadow DOM inline picker mounting,
 * embedded inline editable row lists, mixed character + lorebook pages, and negative-page isolation.
 */
import { describe, expect, it } from 'vitest';
import { runPageCommand } from '../src/pageRunner';
import { PICKER_TAG } from '../src/pageLorebookPicker';
import { detectUniversalLorebook } from '../src/universalLorebook';
import type { ExtensionLorebookEntry } from '../src/types';
import { createMockDom, type MockElement } from './mockDom';

class FakeShadowNode {
	innerHTML = '';
	textContent = '';
	value = '';
	style: Record<string, string> = {};
	dataset: Record<string, string> = {};
	private classes = new Set<string>();
	private attrs = new Map<string, string>();
	private listeners = new Map<string, Array<(ev: unknown) => void>>();

	constructor(
		readonly tagName = 'DIV',
		attrs: Record<string, string> = {},
	) {
		for (const [k, v] of Object.entries(attrs)) {
			this.attrs.set(k, v);
			if (k === 'class') for (const c of v.split(/\s+/).filter(Boolean)) this.classes.add(c);
		}
	}

	classList = {
		add: (...tokens: string[]) => {
			for (const t of tokens) this.classes.add(t);
		},
		remove: (...tokens: string[]) => {
			for (const t of tokens) this.classes.delete(t);
		},
		toggle: (token: string, force?: boolean) => {
			if (force === undefined) {
				if (this.classes.has(token)) this.classes.delete(token);
				else this.classes.add(token);
			} else if (force) this.classes.add(token);
			else this.classes.delete(token);
		},
		contains: (token: string) => this.classes.has(token),
	};

	setAttribute(name: string, val: string): void {
		this.attrs.set(name, val);
	}
	getAttribute(name: string): string | null {
		return this.attrs.get(name) ?? null;
	}
	addEventListener(type: string, fn: (ev: unknown) => void): void {
		this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
	}
	fire(type: string, eventInit: Record<string, unknown> = {}): void {
		const ev = {
			stopPropagation: () => undefined,
			preventDefault: () => undefined,
			...eventInit,
		};
		for (const fn of this.listeners.get(type) ?? []) fn(ev);
	}
	getBoundingClientRect() {
		return { top: 200, left: 40, right: 640, bottom: 238, width: 600, height: 38 };
	}
}

class FakePickerShadowRoot {
	private html = '';
	private nodes = new Map<string, FakeShadowNode>();
	activeElement: unknown = null;

	get innerHTML(): string {
		return this.html;
	}
	set innerHTML(val: string) {
		this.html = val;
		this.nodes = new Map();
		for (const sel of [
			'[data-role="badge"]',
			'[data-role="panel"]',
			'[data-role="more"]',
			'[data-role="more-menu"]',
			'[data-role="next-sub"]',
			'[data-act="next"]',
			'[data-role="search"]',
			'[data-role="list"]',
			'[data-act="off"]',
			'[data-role="picked-chip"]',
		]) {
			const attrMatch = /data-(role|act)="([^"]+)"/.exec(sel);
			if (attrMatch && val.includes(`data-${attrMatch[1]}="${attrMatch[2]}"`)) {
				this.nodes.set(sel, new FakeShadowNode(sel.includes('search') ? 'INPUT' : 'DIV'));
			}
		}
	}
	querySelector(selector: string): FakeShadowNode | null {
		return this.nodes.get(selector) ?? null;
	}
}

function attachFakeShadowEnvironment(html: string) {
	const base = createMockDom(html);
	const hosts: Array<{ tag: string; style: string; mode: string; shadow: FakePickerShadowRoot; remove: () => void }> = [];
	const storageMap = new Map<string, string>();

	const origQs = base.doc.querySelector.bind(base.doc);
	const origQsa = base.doc.querySelectorAll.bind(base.doc);

	const wrapEl = (el: MockElement | null) => {
		if (!el) return null;
		if (!('getBoundingClientRect' in el)) {
			Object.assign(el, {
				getBoundingClientRect: () => ({ top: 200, left: 40, right: 640, bottom: 238, width: 600, height: 38 }),
			});
		}
		return el;
	};

	const fakeWindow = {
		...base.doc.defaultView,
		innerWidth: 1280,
		innerHeight: 800,
		document: {
			body: base.doc.querySelector('body'),
			documentElement: base.doc.querySelector('html'),
			elementFromPoint: () => base.doc.querySelector('body'),
		},
		getComputedStyle: () => ({ backgroundColor: 'rgb(255, 255, 255)' }),
		addEventListener: () => undefined,
		removeEventListener: () => undefined,
		setTimeout: (fn: () => void) => setTimeout(fn, 5_000),
		clearTimeout: (id: unknown) => clearTimeout(id as ReturnType<typeof setTimeout>),
		sessionStorage: {
			getItem: (k: string) => storageMap.get(k) ?? null,
			setItem: (k: string, v: string) => void storageMap.set(k, v),
			removeItem: (k: string) => void storageMap.delete(k),
		},
	};

	const fakeDoc = {
		defaultView: fakeWindow,
		querySelector: (sel: string) => wrapEl(origQs(sel) as MockElement | null),
		querySelectorAll: (sel: string) =>
			sel === PICKER_TAG ? hosts : Array.from(origQsa(sel)).map((item) => wrapEl(item as MockElement)),
		createElement: (tag: string) => {
			const shadow = new FakePickerShadowRoot();
			const host = {
				tag,
				style: '',
				mode: '',
				shadow,
				setAttribute: (name: string, value: string) => {
					if (name === 'style') host.style = value;
				},
				attachShadow: (init: { mode: string }) => {
					host.mode = init.mode;
					return shadow;
				},
				remove: () => {
					const idx = hosts.indexOf(host);
					if (idx >= 0) hosts.splice(idx, 1);
				},
			};
			return host;
		},
		documentElement: {
			appendChild: (node: (typeof hosts)[number]) => {
				hosts.push(node);
			},
		},
		addEventListener: () => undefined,
		removeEventListener: () => undefined,
	};

	return { base, doc: fakeDoc as unknown as typeof base.doc, hosts };
}

const STANDALONE_LOREBOOK_HTML = `
<main>
	<h1>아카데미 로어북 편집</h1>
	<form id="bookForm">
		<div class="meta-row">
			<label for="bookTitle">로어북 이름</label>
			<input id="bookTitle" type="text" value="왕립 아카데미 설정" />
		</div>
		<section class="new-entry">
			<label for="entryTitle">항목 제목</label>
			<input id="entryTitle" type="text" maxlength="40" placeholder="예: 왕립 도서관" />
			<label for="entryBody">항목 내용</label>
			<textarea id="entryBody" maxlength="800" placeholder="설정 내용을 입력하세요"></textarea>
			<span>0 / 800자</span>
			<label for="entryKw">키워드</label>
			<input id="entryKw" type="text" placeholder="쉼표로 구분" />
			<label><input type="checkbox" id="entryAlways" /> 항상 적용</label>
			<button type="button" id="addEntryBtn">엔트리 추가</button>
		</section>
		<div class="saved-entries">
			<article class="entry-card">
				<div class="card-title">학생회 규칙</div>
				<p class="card-body">밤 10시 이후 기숙사 외출 금지</p>
				<div class="card-keywords">키워드: 학생회, 통금</div>
			</article>
			<article class="entry-card">
				<div class="card-title">학교 전경</div>
				<p class="card-body">은빛 첨탑이 솟은 언덕 위의 캠퍼스</p>
				<span class="badge">항상 적용</span>
			</article>
		</div>
	</form>
</main>
`;

describe('Universal platform-agnostic lorebook detection', () => {
	it('inspects, losslessly extracts, and mounts interactive Shadow DOM dropdown picker on unseen standalone lorebook pages', async () => {
		const env = attachFakeShadowEnvironment(STANDALONE_LOREBOOK_HTML);
		const url = 'https://unseen-writer.example.kr/lorebooks/501/edit';

		const inspected = await runPageCommand(env.doc, url, { action: 'inspect', maps: [] });
		expect(inspected.ok && inspected.action === 'inspect').toBe(true);
		if (!inspected.ok || inspected.action !== 'inspect') return;

		expect(inspected.inspection.supported).toBe(true);
		expect(inspected.inspection.autoDetected).toBe(true);
		expect(inspected.inspection.platformId).toBeNull();
		expect(inspected.inspection.lorebook).toEqual({
			supported: true,
			channel: 'rows',
			editor: 'saved',
			hasDraftForm: true,
			bookTitle: '왕립 아카데미 설정',
			count: 2,
			limits: {
				maxEntries: null,
				maxContentChars: 800,
				maxKeywords: null,
				maxKeywordChars: null,
				alwaysOn: true,
			},
		});

		const extracted = await runPageCommand(env.doc, url, { action: 'extract', maps: [] });
		expect(extracted.ok && extracted.action === 'extract').toBe(true);
		if (!extracted.ok || extracted.action !== 'extract') return;

		expect(extracted.extraction.importPayload.sourcePlatform).toBe('unknown');
		expect(extracted.extraction.importPayload.fields.lorebooks).toEqual([
			{
				title: '왕립 아카데미 설정',
				entries: [
					{
						title: '학생회 규칙',
						content: '밤 10시 이후 기숙사 외출 금지',
						keywords: ['학생회', '통금'],
						isAlwaysOn: false,
						isEnabled: true,
					},
					{
						title: '학교 전경',
						content: '은빛 첨탑이 솟은 언덕 위의 캠퍼스',
						keywords: [],
						isAlwaysOn: true,
						isEnabled: true,
					},
				],
			},
		]);

		const entriesToPick: ExtensionLorebookEntry[] = [
			{
				title: '학생회 규칙',
				content: '밤 10시 이후 기숙사 외출 금지',
				keywords: ['학생회', '통금'],
				isAlwaysOn: false,
				isEnabled: true,
			},
			{
				title: '금서고 규정',
				content: '사서 허가증이 있는 학년만 열람할 수 있다.',
				keywords: ['금서고', '도서관'],
				isAlwaysOn: true,
				isEnabled: true,
			},
		];

		const mounted = await runPageCommand(env.doc, url, {
			action: 'mountLorebookPicker',
			maps: [],
			cartridgeName: '아카데미 카트리지',
			entries: entriesToPick,
			autoRemount: false,
		});
		expect(mounted.ok && mounted.action === 'mountLorebookPicker').toBe(true);
		if (!mounted.ok || mounted.action !== 'mountLorebookPicker') return;

		expect(mounted.mounted).toBe(true);
		expect(mounted.remaining).toBe(1);
		expect(mounted.total).toBe(2);
		expect(env.hosts).toHaveLength(1);
		expect(env.hosts[0]!.mode).toBe('closed');

		// Click "다음 항목 채우기" in Shadow DOM -> fills entry #2 without clicking any page button.
		const nextBtn = env.hosts[0]!.shadow.querySelector('[data-act="next"]');
		expect(nextBtn).not.toBeNull();
		nextBtn!.fire('click');

		expect(env.base.committed(env.base.get('#entryTitle'))).toBe('금서고 규정');
		expect(env.base.committed(env.base.get('#entryBody'))).toBe('사서 허가증이 있는 학년만 열람할 수 있다.');
		expect(env.base.committed(env.base.get('#entryKw'))).toBe('금서고, 도서관');
		expect(env.base.committed(env.base.get('#entryAlways'))).toBe(true);
		expect(env.base.clicks).toEqual([]);
	});

	it('extracts embedded inline editable lorebook rows losslessly without a standalone draft box', async () => {
		const inlineHtml = `
			<main>
				<h2>로어북 목록</h2>
				<button type="button">로어북 추가</button>
				<div class="rows">
					<div class="lore-row">
						<input type="text" placeholder="항목 제목" value="금서고" />
						<textarea placeholder="로어북 내용" maxlength="600">사서 허가 없이 출입 불가</textarea>
						<input type="text" placeholder="키워드 입력" value="금서고, 도서관" />
						<label><input type="checkbox" checked /> 항상</label>
					</div>
					<div class="lore-row">
						<input type="text" placeholder="항목 제목" value="기숙사" />
						<textarea placeholder="로어북 내용" maxlength="600">동쪽 탑에 위치한다</textarea>
						<input type="text" placeholder="키워드 입력" value="기숙사" />
					</div>
				</div>
			</main>
		`;
		const dom = createMockDom(inlineHtml);
		const ul = detectUniversalLorebook(dom.doc);
		expect(ul.detected).toBe(true);
		expect(ul.draftControls).toBeNull();
		expect(ul.maxContentChars).toBe(600);
		expect(ul.hasAlwaysOn).toBe(true);
		expect(ul.entries).toEqual([
			{
				title: '금서고',
				content: '사서 허가 없이 출입 불가',
				keywords: ['금서고', '도서관'],
				isAlwaysOn: true,
				isEnabled: true,
			},
			{
				title: '기숙사',
				content: '동쪽 탑에 위치한다',
				keywords: ['기숙사'],
				isAlwaysOn: false,
				isEnabled: true,
			},
		]);

		const extracted = await runPageCommand(dom.doc, 'https://inline-lore.example.kr/edit', {
			action: 'extract',
			maps: [],
		});
		expect(extracted.ok && extracted.action === 'extract').toBe(true);
		if (!extracted.ok || extracted.action !== 'extract') return;
		expect(extracted.extraction.importPayload.fields.lorebooks?.[0]?.entries).toHaveLength(2);
		expect(dom.clicks).toEqual([]);
	});

	it('detects both main character fields and a dedicated lorebook subsection on mixed authoring pages', async () => {
		const mixedHtml = `
			<main>
				<form>
					<div class="row"><label for="m-name">캐릭터 이름</label><input id="m-name" maxlength="30" /></div>
					<div class="row"><label for="m-short">한 줄 소개</label><input id="m-short" maxlength="80" /></div>
					<div class="row"><label for="m-desc">캐릭터 소개</label><textarea id="m-desc" maxlength="2000"></textarea></div>
					<div class="row"><label for="m-prm">시스템 프롬프트</label><textarea id="m-prm" maxlength="8000"></textarea></div>
					<div class="row"><label for="m-first">첫 인사말</label><textarea id="m-first" maxlength="1000"></textarea></div>
				</form>
				<section class="lorebook-section">
					<h3>로어북 설정</h3>
					<div class="draft-box">
						<input id="lb-title" type="text" placeholder="항목 제목" maxlength="40" />
						<textarea id="lb-content" placeholder="항목 내용" maxlength="1000"></textarea>
						<button type="button">항목 추가</button>
					</div>
				</section>
			</main>
		`;
		const dom = createMockDom(mixedHtml);
		const res = await runPageCommand(dom.doc, 'https://mixed.example.kr/create', { action: 'inspect', maps: [] });
		expect(res.ok && res.action === 'inspect').toBe(true);
		if (!res.ok || res.action !== 'inspect') return;

		expect(res.inspection.supported).toBe(true);
		expect(res.inspection.autoDetected).toBe(true);
		const keys = res.inspection.fields.map((f) => f.key);
		expect(keys).toEqual(expect.arrayContaining(['name', 'shortDescription', 'description', 'characterPrompt', 'firstMessage']));
		expect(res.inspection.lorebook).toEqual({
			supported: true,
			channel: 'rows',
			editor: 'saved',
			hasDraftForm: true,
			count: 0,
			limits: {
				maxEntries: null,
				maxContentChars: 1000,
				maxKeywords: null,
				maxKeywordChars: null,
				alwaysOn: false,
			},
		});
	});

	it('does not trigger on regular character sheets without lorebook controls or negative web pages', () => {
		const pages = [
			`<main><form>
				<label for="c-name">캐릭터 이름</label><input id="c-name" />
				<label for="c-prm">시스템 프롬프트</label><textarea id="c-prm"></textarea>
				<select id="charLorebook"><option value="">로어북 선택 안함</option></select>
				<button type="button">로어북 만들기</button>
			</form></main>`,
			`<main><h1>로그인</h1><form>
				<input name="email" placeholder="이메일" />
				<input name="password" type="password" placeholder="비밀번호" />
			</form></main>`,
			`<main><h1>배송지 입력</h1><form>
				<input name="zip" placeholder="우편번호" />
				<input name="address" placeholder="배송지 주소" />
			</form></main>`,
		];

		for (const html of pages) {
			const dom = createMockDom(html);
			expect(detectUniversalLorebook(dom.doc).detected).toBe(false);
		}
	});

	it('does not false-trigger on Tailwind flex items-center rows or inactive lorebook/setting tab buttons', async () => {
		const tailwindBasicForm = `
			<main class="flex flex-col gap-4">
				<div role="tablist" class="flex items-center gap-2">
					<button type="button" role="tab">기본 정보</button>
					<button type="button" role="tab"><span>로어북</span></button>
					<button type="button" role="tab">설정집</button>
				</div>
				<div class="flex flex-col gap-3">
					<div class="flex items-center gap-2"><p class="font-bold">제목</p><span>스튜디오 가이드</span></div>
					<div class="flex items-center justify-between"><span class="text-sm">작성 안내</span><p>자유롭게 작성</p></div>
					<div class="flex items-center gap-2"><span class="badge">유저</span><p>최종 수정일</p></div>
					<div class="flex flex-row items-center gap-2">
						<label for="tw-name">캐릭터 이름</label>
						<input id="tw-name" type="text" maxlength="30" />
					</div>
					<div class="flex flex-row items-center gap-2">
						<label for="tw-intro">작품 한줄 소개</label>
						<textarea id="tw-intro" maxlength="100"></textarea>
					</div>
				</div>
			</main>
		`;
		const dom = createMockDom(tailwindBasicForm);
		expect(detectUniversalLorebook(dom.doc).detected).toBe(false);
		const inspected = await runPageCommand(dom.doc, 'https://tailwind-editor.example.kr/create', {
			action: 'inspect',
			maps: [],
		});
		expect(inspected.ok && inspected.action === 'inspect').toBe(true);
		if (!inspected.ok || inspected.action !== 'inspect') return;
		expect(inspected.inspection.lorebook).toBeUndefined();
	});

	it('reads a selected 키워드북 tab whose add button says only 추가 as a lorebook, never an unselected one', async () => {
		const tabbedHtml = (selected: 'basic' | 'keywords') => `
			<main>
				<div role="tablist">
					<button type="button" role="tab" id="tab-basic" aria-controls="panel-basic" aria-selected="${selected === 'basic'}">기본 정보</button>
					<button type="button" role="tab" id="tab-kw" aria-controls="panel-kw" aria-selected="${selected === 'keywords'}">키워드북</button>
				</div>
				<section role="tabpanel" id="panel-basic" ${selected === 'basic' ? '' : 'hidden'}>
					<div class="example">
						<input type="text" placeholder="질문" />
						<textarea placeholder="답변"></textarea>
						<button type="button">추가</button>
					</div>
				</section>
				<section role="tabpanel" id="panel-kw" ${selected === 'keywords' ? '' : 'hidden'}>
					<div class="kw-editor">
						<label for="kw-name">이름</label><input id="kw-name" type="text" maxlength="30" />
						<label for="kw-keys">키워드</label><input id="kw-keys" type="text" placeholder="쉼표로 구분" />
						<label for="kw-body">내용</label><textarea id="kw-body" maxlength="700"></textarea>
						<button type="button">추가</button>
					</div>
				</section>
			</main>
		`;

		const env = attachFakeShadowEnvironment(tabbedHtml('keywords'));
		const ul = detectUniversalLorebook(env.doc);
		expect(ul.detected).toBe(true);
		expect(ul.addButtonHint).toBe('추가');
		expect(ul.maxContentChars).toBe(700);
		expect(ul.draftControls?.title.getAttribute('id')).toBe('kw-name');
		expect(ul.draftControls?.keywords?.getAttribute('id')).toBe('kw-keys');
		expect(ul.draftControls?.content.getAttribute('id')).toBe('kw-body');

		const mounted = await runPageCommand(env.doc, 'https://example.kr/create/b', {
			action: 'mountLorebookPicker',
			maps: [],
			cartridgeName: '항구 도시',
			entries: [
				{ title: '등대', content: '밤마다 초록 불이 켜진다.', keywords: ['등대', '초록 불'], isAlwaysOn: false, isEnabled: true },
			],
			autoRemount: false,
		});
		expect(mounted).toMatchObject({ ok: true, action: 'mountLorebookPicker', mounted: true, remaining: 1, total: 1 });
		env.hosts[0]!.shadow.querySelector('[data-act="next"]')!.fire('click');
		expect(env.base.committed(env.base.get('#kw-name'))).toBe('등대');
		expect(env.base.committed(env.base.get('#kw-keys'))).toBe('등대, 초록 불');
		expect(env.base.committed(env.base.get('#kw-body'))).toBe('밤마다 초록 불이 켜진다.');
		expect(env.base.clicks).toEqual([]);

		// The same page on its basic tab: the visible 추가 belongs to another editor, so it is not a lorebook.
		expect(detectUniversalLorebook(createMockDom(tabbedHtml('basic')).doc).detected).toBe(false);
	});

	it('groups only repeated name/keyword/content rows, not a sibling card with a lone textarea', async () => {
		const onePageHtml = `
			<main class="sheet">
				<section class="card">
					<h3>기본 정보</h3>
					<label for="c-name">캐릭터 이름</label><input id="c-name" type="text" maxlength="20" />
					<label for="c-intro">캐릭터 소개</label><textarea id="c-intro" maxlength="1000"></textarea>
				</section>
				<section class="card">
					<h3>로어북</h3>
					<div class="entry">
						<label for="lb-name">이름</label><input id="lb-name" type="text" maxlength="40" />
						<label for="lb-keys">키워드</label><input id="lb-keys" type="text" />
						<label for="lb-body">내용</label><textarea id="lb-body" maxlength="900"></textarea>
					</div>
					<button type="button">항목 추가</button>
				</section>
				<section class="card">
					<h3>작가 코멘트</h3>
					<textarea id="author-note" maxlength="300">플레이 전에 읽어 주세요.</textarea>
				</section>
			</main>
		`;
		const env = attachFakeShadowEnvironment(onePageHtml);
		const ul = detectUniversalLorebook(env.doc);
		expect(ul.detected).toBe(true);
		expect(ul.entries).toEqual([]);
		expect(ul.draftControls?.title.getAttribute('id')).toBe('lb-name');
		expect(ul.draftControls?.content.getAttribute('id')).toBe('lb-body');

		const inspected = await runPageCommand(env.base.doc, 'https://example.kr/create/d', { action: 'inspect', maps: [] });
		expect(inspected.ok && inspected.action === 'inspect').toBe(true);
		if (!inspected.ok || inspected.action !== 'inspect') return;
		expect(inspected.inspection.lorebook).toMatchObject({ supported: true, hasDraftForm: true, count: 0 });

		const entries: ExtensionLorebookEntry[] = [
			{ title: '시계탑', content: '정오마다 한 번 거꾸로 돈다.', keywords: ['시계탑'], isAlwaysOn: false, isEnabled: true },
		];
		const mounted = await runPageCommand(env.doc, 'https://example.kr/create/d', {
			action: 'mountLorebookPicker',
			maps: [],
			cartridgeName: '시계 마을',
			entries,
			autoRemount: false,
		});
		expect(mounted).toMatchObject({ ok: true, action: 'mountLorebookPicker', mounted: true, remaining: 1, total: 1 });
		env.hosts[0]!.shadow.querySelector('[data-act="next"]')!.fire('click');
		expect(env.base.committed(env.base.get('#lb-name'))).toBe('시계탑');
		expect(env.base.committed(env.base.get('#lb-body'))).toBe('정오마다 한 번 거꾸로 돈다.');
		expect(env.base.committed(env.base.get('#author-note'))).toBe('플레이 전에 읽어 주세요.');
		expect(env.base.clicks).toEqual([]);
	});

	it('still groups two saved rows that share the name/keyword/content shape next to the author card', () => {
		const dom = createMockDom(`
			<main>
				<section class="card">
					<h3>로어북</h3>
					<div class="rows">
						<div class="row"><input type="text" placeholder="이름" value="광장" /><input type="text" placeholder="키워드" value="광장" /><textarea placeholder="내용">분수대가 있다</textarea></div>
						<div class="row"><input type="text" placeholder="이름" value="시장" /><input type="text" placeholder="키워드" value="시장, 노점" /><textarea placeholder="내용">새벽에 연다</textarea></div>
					</div>
				</section>
				<section class="card"><h3>작가 코멘트</h3><textarea>메모</textarea></section>
			</main>
		`);
		const ul = detectUniversalLorebook(dom.doc);
		expect(ul.entries.map((entry) => [entry.title, entry.content, entry.keywords])).toEqual([
			['광장', '분수대가 있다', ['광장']],
			['시장', '새벽에 연다', ['시장', '노점']],
		]);
	});

	it('detects nested wrapper labels, activation-key phrasing, byte counter limits, and fills all three fields via picker', async () => {
		const nestedHtml = `
			<main>
				<form>
					<div class="lore-panel">
						<div class="lore-row-editor">
							<div class="field-group">
								<div>로어 이름</div>
								<div class="input-wrap">
									<input type="text" name="lore.0.name" placeholder="로어 이름을 작성해 주세요." />
									<div class="counter">0 / 150 자</div>
								</div>
							</div>
							<div class="field-group">
								<div>로어 내용</div>
								<div class="input-wrap">
									<textarea name="lore.0.content" placeholder="로어 내용을 작성해 주세요."></textarea>
									<div class="counter">0 / 4500 B</div>
								</div>
							</div>
							<div class="field-group">
								<div>활성화 키</div>
								<div class="input-wrap">
									<input type="text" placeholder="쉼표로 구분해 여러 키를 한 번에 붙여넣을 수 있어요." />
									<button type="button" aria-label="도움말">?</button>
								</div>
							</div>
						</div>
						<button type="button">로어 추가하기</button>
					</div>
				</form>
			</main>
		`;
		const env = attachFakeShadowEnvironment(nestedHtml);
		const url = 'https://nested-lorebook.example.kr/create';

		const ul = detectUniversalLorebook(env.doc);
		expect(ul.detected).toBe(true);
		expect(ul.maxContentChars).toBe(4500);
		expect(ul.addButtonHint).toBe('로어 추가하기');
		expect(ul.draftControls?.title.getAttribute('name')).toBe('lore.0.name');
		expect(ul.draftControls?.content.getAttribute('name')).toBe('lore.0.content');
		expect(ul.draftControls?.keywords?.getAttribute('placeholder')).toContain('여러 키');

		const mounted = await runPageCommand(env.doc, url, {
			action: 'mountLorebookPicker',
			maps: [],
			cartridgeName: '아카데미 카트리지',
			entries: [
				{
					title: '도서관 규칙',
					content: '밤 10시 이후에는 조용히 해야 합니다.',
					keywords: ['도서관', '야간'],
					isAlwaysOn: false,
					isEnabled: true,
				},
			],
			autoRemount: false,
		});
		expect(mounted).toMatchObject({ ok: true, action: 'mountLorebookPicker', mounted: true, remaining: 1, total: 1 });

		const nextBtn = env.hosts[0]!.shadow.querySelector('[data-act="next"]');
		expect(nextBtn).not.toBeNull();
		nextBtn!.fire('click');

		expect(env.base.committed(env.base.get('input[name="lore.0.name"]'))).toBe('도서관 규칙');
		expect(env.base.committed(env.base.get('textarea[name="lore.0.content"]'))).toBe('밤 10시 이후에는 조용히 해야 합니다.');
		expect(env.base.committed(env.base.get('input[placeholder*="여러 키"]'))).toBe('도서관, 야간');
	});
});
