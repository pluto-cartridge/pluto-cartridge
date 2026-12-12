/**
 * Which of a cartridge's lorebook entries a page's own list editor takes, from the limits the page
 * shows. Pure, so the fill card counts exactly what the row driver will write.
 */
import type { ExtensionLorebookEntry, LorebookOverLimit, RowLorebookLimits } from './types';

/** Counts graphemes uniformly so emoji/combining sequences count as 1. */
export function graphemeLength(text: string): number {
	const SegmenterCtor = (
		Intl as { Segmenter?: new (locale: string, opts: { granularity: 'grapheme' }) => { segment(s: string): Iterable<unknown> } }
	).Segmenter;
	if (typeof SegmenterCtor === 'function') {
		let count = 0;
		for (const _seg of new SegmenterCtor('ko', { granularity: 'grapheme' }).segment(text)) count += 1;
		return count;
	}
	return [...text].length;
}

/** One entry as the row driver writes it. */
export interface RowPlanItem {
	title: string;
	content: string;
	keywords: string[];
	alwaysOn: boolean;
}

export interface RowPlan {
	items: RowPlanItem[];
	/** Entries left out because their content is over the page's box (with `skip`). */
	tooLong: number;
	/** Entries cut to the page's box (with `head`). */
	cut: number;
	/** Entries past the page's capacity. */
	beyond: number;
	/** Always-on entries with no keyword on a page that has no always-on. */
	noTrigger: number;
	/** Entries with no content. */
	empty: number;
	/** Every entry left out. */
	skipped: number;
	/** Keywords of written entries left out: too long for the keyword box, past the per-entry count, or repeated. */
	keywordsDropped: number;
}

function plannedKeywords(raw: readonly string[], limits: RowLorebookLimits): { keywords: string[]; dropped: number } {
	const seen = new Set<string>();
	const keywords: string[] = [];
	let dropped = 0;
	for (const keyword of raw.map((item) => item.trim()).filter(Boolean)) {
		const tooLong = limits.maxKeywordChars !== null && keyword.length > limits.maxKeywordChars;
		const full = limits.maxKeywords !== null && keywords.length >= limits.maxKeywords;
		if (seen.has(keyword) || tooLong || full) {
			dropped += 1;
			continue;
		}
		seen.add(keyword);
		keywords.push(keyword);
	}
	return { keywords, dropped };
}

/**
 * The entries a Fill writes, in order, after `existing` entries the page already holds (blank rows a new work starts
 * with are not counted: the driver reuses them).
 */
export function planRowEntries(
	entries: readonly ExtensionLorebookEntry[],
	limits: RowLorebookLimits,
	existing: number,
	overLimit: LorebookOverLimit,
): RowPlan {
	let tooLong = 0;
	let noTrigger = 0;
	let empty = 0;
	const fitting: Array<{ item: RowPlanItem; dropped: number; cut: boolean }> = [];
	for (const entry of entries) {
		if (!entry.content.trim()) {
			empty += 1;
			continue;
		}
		const { keywords, dropped } = plannedKeywords(entry.keywords, limits);
		const wantsAlways = entry.isAlwaysOn === true;
		if (wantsAlways && !limits.alwaysOn && keywords.length === 0) {
			noTrigger += 1;
			continue;
		}
		const max = limits.maxContentChars;
		const over = max !== null && entry.content.length > max;
		if (over && overLimit === 'skip') {
			tooLong += 1;
			continue;
		}
		const content = over ? entry.content.slice(0, max) : entry.content;
		const item = { title: entry.title.trim(), content, keywords, alwaysOn: wantsAlways && limits.alwaysOn };
		fitting.push({ item, dropped, cut: over });
	}
	const room = limits.maxEntries === null ? fitting.length : Math.max(0, limits.maxEntries - existing);
	const taken = fitting.slice(0, room);
	const beyond = fitting.length - taken.length;
	return {
		items: taken.map((planned) => planned.item),
		tooLong,
		cut: taken.filter((planned) => planned.cut).length,
		beyond,
		noTrigger,
		empty,
		skipped: tooLong + beyond + noTrigger + empty,
		keywordsDropped: taken.reduce((sum, planned) => sum + planned.dropped, 0),
	};
}
