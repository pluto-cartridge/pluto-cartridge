/**
 * Universal Korean form auto-detection, fill, and round-trip extraction against four synthetic fixtures (A-D):
 * - A: single-page character form
 * - B: tabbed character form (initial profile tab)
 * - C: multi-step wizard character form (step 1)
 * - D: standalone lorebook + author note form
 */
import { describe, expect, it } from 'vitest';
import { runPageCommand, type PageSession } from '../src/pageRunner';
import { BUILTIN_PLATFORM_MAPS } from '../src/platformMaps';
import { detectUniversalLorebook } from '../src/universalLorebook';
import type { ExtensionCharacterSpec } from '../src/types';
import syntheticAHtml from './fixtures/synthetic-a.htm?raw';
import syntheticBHtml from './fixtures/synthetic-b.htm?raw';
import syntheticCHtml from './fixtures/synthetic-c.htm?raw';
import syntheticDHtml from './fixtures/synthetic-d.htm?raw';
import { syntheticUrl, type SyntheticSiteId } from './fixtures';
import { createMockDom } from './mockDom';

const SAMPLE_SPEC: ExtensionCharacterSpec = {
	name: '사서 유리엘',
	shortDescription: '검은 도서관의 금서고를 지키는 까칠한 사서',
	description: '수천 년 동안 사라진 세계의 기억과 금서를 관리해 온 사서.',
	characterPrompt: '항상 차분하고 건조한 존댓말을 사용합니다.',
	firstMessage: '...또 길 잃은 손님이군요. 찾으시는 책의 제목부터 말씀해 주세요.',
	exampleChats: '{{user}}: 추천할 책 있나요?\n{{char}}: 대가를 먼저 말씀하시죠.',
	tags: ['도서관', '사서', '판타지'],
};

function materializeSyntheticHtml(id: SyntheticSiteId): string {
	if (id === 'a' || id === 'd') return id === 'a' ? syntheticAHtml : syntheticDHtml;
	const raw = id === 'b' ? syntheticBHtml : syntheticCHtml;
	const pattern = id === 'b' ? /html:\s*`([\s\S]*?)`/g : /render:\s*\(\)\s*=>\s*`([\s\S]*?)`/g;
	const templates = [...raw.matchAll(pattern)].map((m) => m[1] ?? '');
	return `<!doctype html><html lang="ko"><body><header><button type="button" data-guard>임시저장</button><button type="button" data-guard>등록하기</button></header><main>${templates[0] ?? ''}</main></body></html>`;
}

describe('universal auto-detection across synthetic sites A-D', () => {
	it.each<SyntheticSiteId>(['a', 'b', 'c'])(
		'inspects, fills without clicking guarded buttons, and extracts round-trip values on synthetic site %s',
		async (siteId) => {
			const page = { ...createMockDom(materializeSyntheticHtml(siteId)), url: syntheticUrl(siteId) };
			const session: PageSession = { lastFill: null };

			const inspected = await runPageCommand(
				page.doc,
				page.url,
				{ action: 'inspect', maps: BUILTIN_PLATFORM_MAPS },
				{ session },
			);
			expect(inspected.ok).toBe(true);
			if (!inspected.ok || inspected.action !== 'inspect') return;
			expect(inspected.inspection.platformId).toBeNull();
			expect(inspected.inspection.fields.length).toBeGreaterThanOrEqual(2);

			const filled = await runPageCommand(
				page.doc,
				page.url,
				{ action: 'fill', maps: BUILTIN_PLATFORM_MAPS, spec: SAMPLE_SPEC },
				{ session },
			);
			expect(filled.ok).toBe(true);
			if (!filled.ok || filled.action !== 'fill') return;
			expect(filled.fillResult.filled.length).toBeGreaterThanOrEqual(2);
			expect(page.clicks).toEqual([]);

			const extracted = await runPageCommand(
				page.doc,
				page.url,
				{ action: 'extract', maps: BUILTIN_PLATFORM_MAPS },
				{ session },
			);
			expect(extracted.ok).toBe(true);
			if (!extracted.ok || extracted.action !== 'extract') return;
			expect(extracted.extraction.importPayload.fields.name).toBe(SAMPLE_SPEC.name);
			expect(page.clicks).toEqual([]);
		},
	);

	it('detects the standalone lorebook form on synthetic site d without clicking any buttons', () => {
		const page = createMockDom(materializeSyntheticHtml('d'));
		const ul = detectUniversalLorebook(page.doc);
		expect(ul.detected).toBe(true);
		expect(ul.hasAlwaysOn).toBe(true);
		expect(page.clicks).toEqual([]);
	});
});
