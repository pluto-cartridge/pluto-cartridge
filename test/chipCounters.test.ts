/**
 * Counters vs limits: "0/5" by a tag box (or any "0/5개") counts entries, not characters, and an auto-detected chip
 * box is filled the way a person adds chips: one entry, Enter, next entry.
 */
import { describe, expect, it } from 'vitest';
import { fillAutoDetectedPageForm, readLiveMaxLength } from '../src/domEngine';
import { parseCounterText } from '../src/fieldCounter';
import { detectKoreanAuthoringForm } from '../src/koreanAutoDetect';
import type { ExtensionCharacterSpec, FieldSelectorRule } from '../src/types';
import { createMockDom, MockElement, type MockDom } from './mockDom';

const CHIP_PAGE = `<!DOCTYPE html><html><body><main>
	<form id="create">
		<div class="field"><label for="nm">캐릭터 이름</label><input id="nm" type="text" /><span class="count">0/20</span></div>
		<div class="field"><label for="one">한 줄 소개</label><input id="one" type="text" /><span class="count">0/60</span></div>
		<div class="field"><label for="desc">캐릭터 설명</label><textarea id="desc"></textarea><span class="count">0/500</span></div>
		<div class="field"><label for="prompt">캐릭터 프롬프트</label><textarea id="prompt"></textarea><span class="count">0/5,000자</span></div>
		<div class="field"><label for="greet">첫 메시지</label><textarea id="greet"></textarea><span class="count">0/1,000</span></div>
		<div class="field">
			<label for="tag">태그</label>
			<div class="chip-box"><div id="chips"></div><input id="tag" type="text" placeholder="태그 입력 후 Enter" /></div>
			<span class="count" id="tagCount">0/5</span>
		</div>
		<button type="submit">등록하기</button>
	</form>
</main></body></html>`;

/** The page's own chip behaviour: Enter turns the typed text into a chip and clears the box, up to five. */
function withChipBehaviour(dom: MockDom): { chips: () => string[]; enters: () => number } {
	const input = dom.get('#tag');
	const list = dom.get('#chips');
	const counter = dom.get('#tagCount');
	let enters = 0;
	input.addEventListener('keydown', (event) => {
		if ((event as KeyboardEvent).key !== 'Enter') return;
		enters += 1;
		const text = input.value.trim();
		if (!text || list.children.length >= 5) return;
		const chip = new MockElement('span', { class: 'chip' });
		chip.appendText(`#${text}`);
		list.appendChild(chip);
		input.value = '';
		counter.textContent = `${list.children.length}/5`;
	});
	return { chips: () => list.children.map((chip) => chip.textContent.replace(/^#/, '')), enters: () => enters };
}

const SPEC: ExtensionCharacterSpec = {
	name: '하루',
	shortDescription: '비 오는 날의 서점 주인',
	description: '조용한 골목 서점을 지키는 주인.',
	characterPrompt: '너는 하루다. 손님에게 책을 권한다.',
	firstMessage: '어서 오세요. 오늘은 어떤 책을 찾으세요?',
	tags: ['#서점', '일상', '힐링', '일상', '비', '골목', '책', '잔잔함'],
};

describe('field counters', () => {
	it('reads the unit: characters, entries, or none', () => {
		expect(parseCounterText('0 / 5,000자')).toEqual({ used: 0, limit: 5000, unit: 'chars' });
		expect(parseCounterText('120/6,000 글자')).toEqual({ used: 120, limit: 6000, unit: 'chars' });
		expect(parseCounterText('2/5개')).toEqual({ used: 2, limit: 5, unit: 'items' });
		expect(parseCounterText('3 / 10 tags')).toEqual({ used: 3, limit: 10, unit: 'items' });
		expect(parseCounterText('0/5')).toEqual({ used: 0, limit: 5, unit: null });
		expect(parseCounterText('0/0')).toBeNull();
		expect(parseCounterText('키워드')).toBeNull();
	});

	it('does not take a tag box item counter for a character limit (map rules)', () => {
		const dom = createMockDom(CHIP_PAGE);
		const tagsRule: FieldSelectorRule = { key: 'tags', label: '태그', selectors: ['#tag'], kind: 'tags' };
		expect(readLiveMaxLength(dom.get('#tag'), tagsRule)).toEqual({ liveLimit: null, limitSource: 'none' });
		const nameRule: FieldSelectorRule = { key: 'name', label: '이름', selectors: ['#nm'], kind: 'text' };
		expect(readLiveMaxLength(dom.get('#nm'), nameRule)).toEqual({ liveLimit: 20, limitSource: 'dom_counter' });

		const itemsDom = createMockDom(
			'<div><label for="k">키워드</label><textarea id="k"></textarea><span>0/8개</span></div>',
		);
		const keywordsRule: FieldSelectorRule = { key: 'k', label: '키워드', selectors: ['#k'], kind: 'textarea' };
		expect(readLiveMaxLength(itemsDom.get('#k'), keywordsRule)).toEqual({ liveLimit: null, limitSource: 'none' });
	});
});

describe('auto-detected chip box', () => {
	it('detects the tag box with an item counter, not a 5-character limit', () => {
		const dom = createMockDom(CHIP_PAGE);
		const tags = detectKoreanAuthoringForm(dom.doc).matches.find((match) => match.slot === 'tags');
		expect(tags?.element).toBe(dom.get('#tag'));
		expect(tags).toMatchObject({ liveLimit: null, itemLimit: 5, itemCount: 0, chipInput: true, defaultChecked: true });
	});

	it('fills all six fields, tags as chips (one Enter each, capped at the counter), never clicking', () => {
		const dom = createMockDom(CHIP_PAGE);
		const page = withChipBehaviour(dom);
		const result = fillAutoDetectedPageForm(dom.doc, SPEC, undefined, 'https://example.kr/create/a');

		expect(result.filled.map((field) => field.key).sort()).toEqual(
			['characterPrompt', 'description', 'firstMessage', 'name', 'shortDescription', 'tags'].sort(),
		);
		expect(page.chips()).toEqual(['서점', '일상', '힐링', '비', '골목']);
		expect(page.enters()).toBe(5);
		expect(dom.get('#tag').value).toBe('');
		const tagRecord = result.filled.find((field) => field.key === 'tags');
		expect(tagRecord).toMatchObject({ liveLimit: null, exceeded: false, writtenLength: '서점, 일상, 힐링, 비, 골목'.length });
		expect(result.exceeded).toEqual([]);
		expect(dom.committed(dom.get('#nm'))).toBe('하루');
		expect(dom.clicks).toEqual([]);
	});

	it('takes the room the counter leaves when chips are already there', () => {
		const dom = createMockDom(CHIP_PAGE.replace('<span class="count" id="tagCount">0/5</span>', '<span class="count" id="tagCount">3/5</span>'));
		const page = withChipBehaviour(dom);
		fillAutoDetectedPageForm(dom.doc, SPEC, undefined, 'https://example.kr/create/a');
		expect(page.chips()).toEqual(['서점', '일상']);
	});

	it('writes the list as text when the box does not turn Enter into chips', () => {
		const dom = createMockDom(CHIP_PAGE);
		const result = fillAutoDetectedPageForm(dom.doc, SPEC, undefined, 'https://example.kr/create/a');
		expect(dom.committed(dom.get('#tag'))).toBe(SPEC.tags!.join(', '));
		expect(result.filled.find((field) => field.key === 'tags')?.liveLimit).toBeNull();
		expect(dom.clicks).toEqual([]);
	});
});
