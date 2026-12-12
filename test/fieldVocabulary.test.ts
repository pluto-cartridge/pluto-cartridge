/**
 * Field vocabulary on pages without a map: 예시 대화 (one box, or a user line and a character line), 첫 상황 / 시작
 * 상황 and their name, 인사말 and 한 줄 설명 land in the cartridge's own fields, and Save reads them back the same way.
 */
import { describe, expect, it } from 'vitest';
import { extractAutoDetectedFields, fillAutoDetectedPageForm } from '../src/domEngine';
import { detectKoreanAuthoringForm } from '../src/koreanAutoDetect';
import type { ExtensionCharacterSpec } from '../src/types';
import { createMockDom } from './mockDom';

const PAIR_PAGE = `<!DOCTYPE html><html><body><main>
	<form id="create">
		<div class="field"><label for="nm">캐릭터 이름</label><input id="nm" type="text" maxlength="20" /></div>
		<div class="field"><label for="line">한 줄 설명</label><input id="line" type="text" maxlength="60" /></div>
		<div class="field"><label for="prompt">캐릭터 프롬프트</label><textarea id="prompt" maxlength="5000"></textarea></div>
		<div class="field"><label for="hello">인사말</label><textarea id="hello" maxlength="1000"></textarea></div>
		<fieldset class="example">
			<legend>예시 대화</legend>
			<div class="turn"><label for="ex-user">유저</label><input id="ex-user" type="text" maxlength="300" /></div>
			<div class="turn"><label for="ex-char">캐릭터</label><textarea id="ex-char" maxlength="800"></textarea></div>
		</fieldset>
		<button type="submit">등록</button>
	</form>
</main></body></html>`;

const ONE_BOX_PAGE = `<!DOCTYPE html><html><body><main>
	<div class="field"><label for="nm">캐릭터 이름</label><input id="nm" type="text" maxlength="20" /></div>
	<div class="field"><label for="prompt">캐릭터 프롬프트</label><textarea id="prompt" maxlength="5000"></textarea></div>
	<div class="field">
		<label for="ex">예시 대화</label>
		<textarea id="ex" maxlength="3000" placeholder="{{user}}: 안녕&#10;{{char}}: 반가워"></textarea>
	</div>
</main></body></html>`;

function startPage(withGreeting: boolean): string {
	return `<!DOCTYPE html><html><body><main>
		<section>
			<h2>3단계 · 시작 상황</h2>
			<div class="field"><label for="st-name">시작 상황 이름</label><input id="st-name" type="text" maxlength="30" /></div>
			<div class="field"><label for="st-body">첫 상황</label><textarea id="st-body" maxlength="2000"></textarea></div>
			${withGreeting ? '<div class="field"><label for="hello">인사말</label><textarea id="hello" maxlength="1000"></textarea></div>' : ''}
		</section>
	</main></body></html>`;
}

const SPEC: ExtensionCharacterSpec = {
	name: '하루',
	shortDescription: '비 오는 날의 서점 주인',
	characterPrompt: '너는 하루다. 손님에게 책을 권한다.',
	firstMessage: '어서 오세요. 오늘은 어떤 책을 찾으세요?',
	alternativeGreetings: [{ title: '비 오는 오후', content: '문 위의 종이 울린다.' }],
	exampleChats: [
		{ user: '추천해 줄 책 있어요?', char: '오늘 같은 날엔 시집이 좋아요.' },
		{ user: '고마워요', char: '천천히 둘러보세요.' },
	],
};

function slotsOf(html: string): Map<string, string | null> {
	const dom = createMockDom(html);
	return new Map(detectKoreanAuthoringForm(dom.doc).matches.map((m) => [m.slot, m.element.getAttribute('id')]));
}

describe('field vocabulary', () => {
	it('reads 한 줄 설명, 인사말 and a 예시 대화 user/character pair as their own fields', () => {
		const dom = createMockDom(PAIR_PAGE);
		const detected = detectKoreanAuthoringForm(dom.doc);
		const byId = new Map(detected.matches.map((m) => [m.element.getAttribute('id'), m]));
		expect(byId.get('nm')?.slot).toBe('name');
		expect(byId.get('line')?.slot).toBe('shortDescription');
		expect(byId.get('prompt')?.slot).toBe('characterPrompt');
		expect(byId.get('hello')?.slot).toBe('firstMessage');
		expect(byId.get('ex-user')?.slot).toBe('example_input');
		expect(byId.get('ex-char')?.slot).toBe('example_output');
		for (const match of detected.matches) expect(match.defaultChecked).toBe(true);
	});

	it('fills every field, the first example pair split into its two boxes, never clicking', () => {
		const dom = createMockDom(PAIR_PAGE);
		const result = fillAutoDetectedPageForm(dom.doc, SPEC, undefined, 'https://example.kr/create/b');
		expect(result.filled.map((field) => field.key).sort()).toEqual(
			['characterPrompt', 'example_input', 'example_output', 'firstMessage', 'name', 'shortDescription'].sort(),
		);
		expect(dom.committed(dom.get('#line'))).toBe(SPEC.shortDescription);
		expect(dom.committed(dom.get('#hello'))).toBe(SPEC.firstMessage);
		expect(dom.committed(dom.get('#ex-user'))).toBe('추천해 줄 책 있어요?');
		expect(dom.committed(dom.get('#ex-char'))).toBe('오늘 같은 날엔 시집이 좋아요.');
		expect(dom.clicks).toEqual([]);
	});

	it('splits a text-block cartridge the same way and merges the pair back into example chats on Save', () => {
		const dom = createMockDom(PAIR_PAGE);
		fillAutoDetectedPageForm(
			dom.doc,
			{ ...SPEC, exampleChats: '{{user}}: 몇 시에 닫아요?\n{{char}}: 비가 그치면요.' },
			undefined,
			'https://example.kr/create/b',
		);
		expect(dom.committed(dom.get('#ex-user'))).toBe('몇 시에 닫아요?');
		expect(dom.committed(dom.get('#ex-char'))).toBe('비가 그치면요.');

		const saved = extractAutoDetectedFields(dom.doc, 'https://example.kr/create/b');
		expect(saved?.importPayload.fields).toMatchObject({
			shortDescription: SPEC.shortDescription,
			firstMessage: SPEC.firstMessage,
			exampleChats: '{{user}}: 몇 시에 닫아요?\n{{char}}: 비가 그치면요.',
			extraFields: { example_input: '몇 시에 닫아요?', example_output: '비가 그치면요.' },
		});
	});

	it('fills a single 예시 대화 box with every pair as one text block', () => {
		expect(slotsOf(ONE_BOX_PAGE).get('exampleChats')).toBe('ex');
		const dom = createMockDom(ONE_BOX_PAGE);
		fillAutoDetectedPageForm(dom.doc, SPEC, undefined, 'https://example.kr/create/b');
		expect(dom.committed(dom.get('#ex'))).toBe(
			'{{user}}: 추천해 줄 책 있어요?\n{{char}}: 오늘 같은 날엔 시집이 좋아요.\n\n{{user}}: 고마워요\n{{char}}: 천천히 둘러보세요.',
		);
		expect(extractAutoDetectedFields(dom.doc, 'https://example.kr/create/b')?.importPayload.fields.exampleChats).toBe(
			dom.committed(dom.get('#ex')),
		);
	});

	it('maps 시작 상황 이름 and 첫 상황 to the start-situation keys', () => {
		const slots = slotsOf(startPage(false));
		expect(slots.get('start_title')).toBe('st-name');
		expect(slots.get('start_detail')).toBe('st-body');

		const dom = createMockDom(startPage(false));
		const result = fillAutoDetectedPageForm(dom.doc, SPEC, undefined, 'https://example.kr/create/c');
		expect(result.filled.map((field) => field.key).sort()).toEqual(['start_detail', 'start_title']);
		expect(dom.committed(dom.get('#st-name'))).toBe('비 오는 오후');
		expect(dom.committed(dom.get('#st-body'))).toBe(SPEC.firstMessage);

		const saved = extractAutoDetectedFields(dom.doc, 'https://example.kr/create/c');
		expect(saved?.importPayload.fields).toMatchObject({
			firstMessage: SPEC.firstMessage,
			extraFields: { start_title: '비 오는 오후', start_detail: SPEC.firstMessage },
		});
	});

	it('keeps the first message in 인사말 when the step has one, and the start situation for its own text', () => {
		const dom = createMockDom(startPage(true));
		const result = fillAutoDetectedPageForm(dom.doc, SPEC, undefined, 'https://example.kr/create/c');
		expect(dom.committed(dom.get('#hello'))).toBe(SPEC.firstMessage);
		expect(dom.committed(dom.get('#st-body'))).toBe('');
		expect(result.skipped.map((field) => field.key)).toContain('start_detail');

		const own = createMockDom(startPage(true));
		fillAutoDetectedPageForm(
			own.doc,
			{ ...SPEC, extraFields: { start_detail: '셔터가 반쯤 내려간 서점 앞.' } },
			undefined,
			'https://example.kr/create/c',
		);
		expect(own.committed(own.get('#st-body'))).toBe('셔터가 반쯤 내려간 서점 앞.');
		expect(own.committed(own.get('#hello'))).toBe(SPEC.firstMessage);
	});

	it('does not read a character name or a lone 캐릭터 box outside 예시 대화 as an example pair', () => {
		const slots = slotsOf(`<main>
			<div><label for="who">캐릭터</label><input id="who" type="text" maxlength="20" /></div>
			<div><label for="intro">캐릭터 소개</label><textarea id="intro" maxlength="1000"></textarea></div>
			<h3>예시 대화</h3>
			<div><label for="u">유저</label><input id="u" type="text" /><label for="c">캐릭터</label><textarea id="c"></textarea></div>
		</main>`);
		expect(slots.get('example_input')).toBe('u');
		expect(slots.get('example_output')).toBe('c');
		expect([...slots.entries()].filter(([, id]) => id === 'who').map(([slot]) => slot)).not.toContain('example_output');
	});
});
