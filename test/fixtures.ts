/** Fixture pages and an in-memory chrome.storage for the extension tests. */
import type { VaultStorage } from '../src/localVault';
import { createMockDom, type MockDom } from './mockDom';

import splitHtml from './fixtures/split.htm?raw';
import splitStudioDetailHtml from './fixtures/split-studio-detail.htm?raw';
import splitStudioQuickHtml from './fixtures/split-studio-quick.htm?raw';
import syntheticAHtml from './fixtures/synthetic-a.htm?raw';
import syntheticBHtml from './fixtures/synthetic-b.htm?raw';
import syntheticCHtml from './fixtures/synthetic-c.htm?raw';
import syntheticDHtml from './fixtures/synthetic-d.htm?raw';

const FIXTURES = {
	split: splitHtml,
	'synthetic-a': syntheticAHtml,
	'synthetic-b': syntheticBHtml,
	'synthetic-c': syntheticCHtml,
	'synthetic-d': syntheticDHtml,
} as const;

export type SyntheticSiteId = 'a' | 'b' | 'c' | 'd';

function fixture(name: keyof typeof FIXTURES): string {
	const html: unknown = FIXTURES[name];
	if (typeof html !== 'string') throw new Error(`missing fixture ${name}.htm`);
	return html;
}

export const SPLIT_URL = 'https://thesplit.ai/studio/character/create';
export const SPLIT_STUDIO_QUICK_URL = 'https://thesplit.ai/studio?new=1';
export const SPLIT_STUDIO_DETAIL_URL = 'https://thesplit.ai/studio?edit=fixture';

export const syntheticUrl = (id: SyntheticSiteId) => `https://synthetic-${id}.example/create`;

export interface FixturePage extends MockDom {
	url: string;
}

export function openSplit(): FixturePage {
	return { ...createMockDom(fixture('split')), url: SPLIT_URL };
}

/** The 퀵 tab of the Studio new-character form (DOM dump, no user data). */
export function openSplitStudioQuick(html: string = splitStudioQuickHtml): FixturePage {
	return { ...createMockDom(html), url: SPLIT_STUDIO_QUICK_URL };
}

/** The 상세 tab of the Studio form, first step: name, shortDescription and description only. */
export function openSplitStudioDetail(): FixturePage {
	return { ...createMockDom(splitStudioDetailHtml), url: SPLIT_STUDIO_DETAIL_URL };
}

/** The raw 퀵 dump, for tests that derive a variant (e.g. Split's `data-pluto-field` contract). */
export const SPLIT_STUDIO_QUICK_HTML: string = splitStudioQuickHtml;

/** Synthetic Korean character-editor pages (A-D) used to test universal auto-detection. */
export function openSynthetic(id: SyntheticSiteId): FixturePage {
	return { ...createMockDom(fixture(`synthetic-${id}`)), url: syntheticUrl(id) };
}

export interface MemoryStorage extends VaultStorage {
	data: Map<string, unknown>;
}

/** chrome.storage.local stand-in: values go through JSON like the real store, so no reference leaks between reads. */
export function memoryStorage(): MemoryStorage {
	const data = new Map<string, unknown>();
	const clone = <T>(value: T): T => (value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T));
	return {
		data,
		get: async (keys) => {
			const list = Array.isArray(keys) ? keys : [keys];
			return Object.fromEntries(list.filter((k) => data.has(k)).map((k) => [k, clone(data.get(k))]));
		},
		set: async (items) => {
			for (const [k, v] of Object.entries(items)) data.set(k, clone(v));
		},
		remove: async (keys) => {
			for (const k of Array.isArray(keys) ? keys : [keys]) data.delete(k);
		},
	};
}
