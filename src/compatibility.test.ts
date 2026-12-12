import { describe, expect, it } from 'vitest';
import { evaluateCompatibility } from './compatibility';
import type { InspectedField } from './types';

function makeField(overrides: Partial<InspectedField> & Pick<InspectedField, 'key' | 'label'>): InspectedField {
	return {
		tabId: 'character',
		tabLabel: '캐릭터',
		kind: 'textarea',
		matchedSelector: `textarea[name="${overrides.key}"]`,
		presentInDom: true,
		currentLength: 0,
		liveLimit: null,
		limitSource: 'dom_maxlength',
		fallbackMaxLength: null,
		...overrides,
	};
}

const FORBIDDEN_BLAME_WORDS = [
	'구리',
	'열등',
	'최악',
	'답답',
	'허접',
	'부족해서',
	'타 플랫폼보다',
	'플루토가 더',
];

describe('compatibility: 4-level evaluation and factual numeric copy', () => {
	it('returns fit (green + check + 들어감) when fields are within live DOM limits', () => {
		const inspected: InspectedField[] = [
			makeField({ key: 'name', label: '이름', kind: 'text', liveLimit: 30 }),
			makeField({ key: 'characterPrompt', label: '캐릭터 프롬프트', liveLimit: 10_000 }),
		];

		const report = evaluateCompatibility(
			{
				fields: {
					name: '하린',
					characterPrompt: '가'.repeat(5_500),
				},
			},
			inspected,
			{ platformId: 'split' },
		);

		expect(report.overallLevel).toBe('fit');
		expect(report.overallIcon).toBe('check');
		expect(report.overallLabel).toBe('들어감');
		expect(report.counts.fit).toBe(2);

		const promptRow = report.fields.find((f) => f.key === 'characterPrompt')!;
		expect(promptRow.level).toBe('fit');
		expect(promptRow.icon).toBe('check');
		expect(promptRow.statusLabel).toBe('들어감');
		expect(promptRow.countText).toBe('5,500 / 10,000자');
		expect(promptRow.overflowChars).toBe(0);
	});

	it('grades an over-limit always-on prompt as must shorten, with the lorebook split only as an alternative', () => {
		const inspected: InspectedField[] = [
			makeField({
				key: 'characterPrompt',
				specKey: 'characterPrompt',
				label: '프롬프트',
				liveLimit: 5_000,
				dynamicHint: '추가 설정 시 최대 7,000자',
			}),
			makeField({ key: 'firstMessage', label: '첫 메시지', liveLimit: 1_000 }),
		];

		const report = evaluateCompatibility(
			{ fields: { characterPrompt: '프'.repeat(7_840), firstMessage: '첫'.repeat(1_300) } },
			inspected,
			{ platformId: 'split' },
		);

		expect(report.overallLevel).toBe('trim_needed');
		const prompt = report.fields.find((f) => f.key === 'characterPrompt')!;
		expect(prompt).toMatchObject({
			level: 'trim_needed',
			icon: 'scissors',
			statusLabel: '줄여야 함',
			countText: '7,840 / 5,000자',
			overflowChars: 2_840,
			alternativeLevel: 'split_lorebook',
			hint: '추가 설정 시 최대 7,000자',
		});
		expect(prompt.message).toContain('이 플랫폼은 프롬프트가 최대 5,000자라 이 카트리지(7,840자)가 다 들어가지 않아요.');
		expect(prompt.message).toContain('2,840자를 줄여야 해요.');
		expect(prompt.message).toContain('로어북은 키워드가 나올 때만 읽혀요');

		const greeting = report.fields.find((f) => f.key === 'firstMessage')!;
		expect(greeting).toMatchObject({ level: 'trim_needed', overflowChars: 300, alternativeLevel: 'split_lorebook' });
	});

	it('keeps fits-if-split-to-lorebook as the primary level for description-like text', () => {
		const inspected: InspectedField[] = [makeField({ key: 'description', label: '캐릭터 소개', liveLimit: 1_000 })];

		const report = evaluateCompatibility({ fields: { description: '설'.repeat(3_500) } }, inspected, { platformId: null });

		expect(report.overallLevel).toBe('split_lorebook');
		expect(report.overallIcon).toBe('layers');
		expect(report.overallLabel).toBe('로어북으로 나누면 들어감');
		const row = report.fields[0];
		expect(row).toMatchObject({ level: 'split_lorebook', icon: 'layers', countText: '3,500 / 1,000자', overflowChars: 2_500 });
		expect(row.alternativeLevel).toBeUndefined();
		expect(row.message).toContain('초과분 2,500자를 로어북으로 나누면 들어갈 수 있어요.');
	});

	it('does not offer a lorebook split past the budget or when lorebooks are unavailable', () => {
		const prompt = makeField({ key: 'characterPrompt', specKey: 'characterPrompt', label: '프롬프트', liveLimit: 5_000 });
		const description = makeField({ key: 'description', label: '캐릭터 소개', liveLimit: 1_000 });
		const huge = evaluateCompatibility(
			{ fields: { characterPrompt: '프'.repeat(25_000), description: '설'.repeat(20_000) } },
			[prompt, description],
			{ platformId: null },
		);
		expect(huge.fields.map((f) => [f.level, f.alternativeLevel])).toEqual([
			['trim_needed', undefined],
			['trim_needed', undefined],
		]);
		const noLorebook = evaluateCompatibility({ fields: { description: '설'.repeat(3_500) } }, [description], {
			platformId: 'split',
			lorebookSplitAvailable: false,
		});
		expect(noLorebook.fields[0]?.level).toBe('trim_needed');
	});

	it('returns unsupported (red + ban + 못 올림) for unsupported capabilities or fields', () => {
		const inspected: InspectedField[] = [
			makeField({
				key: 'characterPrompt',
				label: '프롬프트',
				liveLimit: 5_000,
			}),
			makeField({
				key: 'customScript',
				label: '커스텀 스크립트',
				liveLimit: 0,
				unsupported: true,
			}),
		];

		const report = evaluateCompatibility(
			{
				name: '세라',
				shortDescription: '한 줄 소개',
				description: '소개',
				characterPrompt: '짧은 프롬프트',
				firstMessage: '안녕하세요.',
				jsxComponentCount: 2,
			},
			inspected,
			{ platformId: 'split' },
		);

		expect(report.overallLevel).toBe('unsupported');
		expect(report.overallIcon).toBe('ban');
		expect(report.overallLabel).toBe('못 올림');

		const jsxRow = report.fields.find((f) => f.key === 'jsx_components')!;
		expect(jsxRow).toBeDefined();
		expect(jsxRow.level).toBe('unsupported');
		expect(jsxRow.icon).toBe('ban');
		expect(jsxRow.statusLabel).toBe('못 올림');
		expect(jsxRow.countText).toBe('2 / 0개');
		expect(jsxRow.message).toContain('2개');
	});

	it('always pairs icon + label + numeric count and never uses platform-blaming phrasing', () => {
		const inspected: InspectedField[] = [
			makeField({ key: 'name', label: '이름', kind: 'text', liveLimit: 20 }),
			makeField({ key: 'characterPrompt', label: '프롬프트', liveLimit: 5_000 }),
			makeField({ key: 'playGuide', label: '플레이 가이드', liveLimit: 1_000 }),
		];

		const report = evaluateCompatibility(
			{
				name: '아주긴캐릭터이름입니다스무자가넘어갑니다테스트',
				shortDescription: '소개',
				description: '상세',
				characterPrompt: '가'.repeat(12_400),
				firstMessage: '첫 대사',
				extraFields: {
					playGuide: '나'.repeat(1_500),
				},
				jsxComponentCount: 1,
			},
			inspected,
			{ platformId: 'split' },
		);

		const allTexts = [
			report.summary,
			...report.fields.flatMap((f) => [f.statusLabel, f.countText, f.message, f.hint ?? '']),
		];

		for (const field of report.fields) {
			expect(field.icon.length).toBeGreaterThan(0);
			expect(field.statusLabel.length).toBeGreaterThan(0);
			expect(field.countText).toMatch(/\d/);
		}

		for (const text of allTexts) {
			for (const banned of FORBIDDEN_BLAME_WORDS) {
				expect(text).not.toContain(banned);
			}
		}
	});

	it('handles auto-detected universal forms (`platformId: null`) cleanly without marking JSX unsupported', () => {
		const specWithJsx = {
			name: '상태창 캐릭터',
			shortDescription: '한 줄',
			description: '설'.repeat(2_000),
			characterPrompt: '프'.repeat(3_500),
			firstMessage: '첫 대사',
			collections: {
				jsx_components: [{ code: 'function HUD() { return <div />; }', previewTag: '<HUD />' }],
			},
		};
		const inspected: InspectedField[] = [
			makeField({ key: 'name', label: '이름', kind: 'text', liveLimit: 30 }),
			makeField({ key: 'description', label: '소개', liveLimit: 1_000 }),
			makeField({ key: 'characterPrompt', label: '프롬프트', liveLimit: 2_000 }),
		];

		const autoReport = evaluateCompatibility(specWithJsx, inspected, { platformId: null });
		expect(autoReport.overallLevel).toBe('trim_needed');
		expect(autoReport.fields.find((f) => f.key === 'characterPrompt')).toMatchObject({
			level: 'trim_needed',
			alternativeLevel: 'split_lorebook',
			overflowChars: 1_500,
		});
		expect(autoReport.fields.find((f) => f.key === 'description')).toMatchObject({
			level: 'split_lorebook',
			overflowChars: 1_000,
		});
		expect(autoReport.fields.find((f) => f.key === 'jsx_components')).toBeUndefined();

		const splitReport = evaluateCompatibility(specWithJsx, inspected, { platformId: 'split' });
		expect(splitReport.overallLevel).toBe('unsupported');
		expect(splitReport.fields.find((f) => f.key === 'jsx_components')).toMatchObject({
			level: 'unsupported',
			statusLabel: '못 올림',
			countText: '1 / 0개',
		});
	});
});
