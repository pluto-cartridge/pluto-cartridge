import { describe, expect, it } from 'vitest';
import {
	PLATFORM_FORM_MAPS,
	PLATFORM_MAPS_VERSION,
	findPlatformMapById,
	findPlatformMapByUrl,
} from './platformMaps';
import type { ExtensionPlatformId, FieldSelectorRule, PlatformFormMap } from './types';

function allFields(map: PlatformFormMap): FieldSelectorRule[] {
	return map.tabs.flatMap((tab) => tab.fields);
}

describe('remote platform form maps', () => {
	it('ships only first-party Split map under the current version', () => {
		expect(PLATFORM_FORM_MAPS.map((map) => map.id)).toEqual(['split']);
		expect(PLATFORM_FORM_MAPS.every((map) => map.version === PLATFORM_MAPS_VERSION)).toBe(true);
		expect(PLATFORM_MAPS_VERSION).toBe('2026-12-11.1');
	});

	it('declares the split-studio/1 lorebook bridge on Split', () => {
		const lorebookBridges = PLATFORM_FORM_MAPS.map((map) => [
			map.id,
			allFields(map).find((field) => field.kind === 'lorebook')?.bridge ?? null,
		]);
		expect(lorebookBridges).toEqual([['split', 'split-studio/1']]);
	});

	it('matches first-party Split create/edit URLs only', () => {
		expect(findPlatformMapByUrl('https://thesplit.ai/studio/characters/new')?.id).toBe('split');
		expect(findPlatformMapByUrl('https://www.thesplit.ai/characters/42/edit')?.id).toBe('split');
		expect(findPlatformMapByUrl('https://staging.thesplit.ai/studio')?.id).toBe('split');
	});

	it('returns null for third-party and unrelated URLs so they resolve via universal auto-detection', () => {
		expect(findPlatformMapByUrl('https://example.com/studio/characters/new')).toBeNull();
		expect(findPlatformMapByUrl('https://thesplit.ai/chat/42')).toBeNull();
		expect(findPlatformMapByUrl('https://thesplit.ai.evil.example/studio')).toBeNull();
		expect(findPlatformMapByUrl('https://site-a.example/create-work/123?tab=intro')).toBeNull();
		expect(findPlatformMapByUrl('https://site-b.example/character/create?tab=details')).toBeNull();
		expect(findPlatformMapByUrl('https://site-c.example/character/workspace')).toBeNull();
		expect(findPlatformMapByUrl('https://site-d.example/create/editor?workId=abc-123')).toBeNull();
		expect(findPlatformMapByUrl('not a url')).toBeNull();
	});

	it('matches Split by id and returns null for unknown ids', () => {
		expect(findPlatformMapById('split')?.displayName).toBe('스플릿');
		expect(findPlatformMapById('split')?.tabs[0]?.fields.some((field) => field.key === 'characterPrompt')).toBe(true);
		for (const unknownId of ['other', 'external', 'legacy']) {
			expect(findPlatformMapById(unknownId as ExtensionPlatformId)).toBeNull();
		}
	});

	it('gives every mapped platform at least one button the extension must never click', () => {
		for (const map of PLATFORM_FORM_MAPS) {
			expect(map.neverClickSelectors.length, map.id).toBeGreaterThan(0);
			expect(map.neverClickSelectors.every((selector) => selector.trim().length > 0), map.id).toBe(true);
		}
	});

	it('keeps every field key unique within a tab and every tab populated', () => {
		for (const map of PLATFORM_FORM_MAPS) {
			for (const tab of map.tabs) {
				const keys = tab.fields.map((field) => field.key);
				expect(new Set(keys).size, `${map.id}/${tab.id}`).toBe(keys.length);
				expect(tab.fields.every((field) => field.selectors.length > 0), `${map.id}/${tab.id}`).toBe(true);
			}
			expect(allFields(map).length, map.id).toBeGreaterThan(0);
		}
	});
});
