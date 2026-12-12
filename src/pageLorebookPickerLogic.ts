/**
 * Pure entry-matching and safe React/DOM draft-input filling helpers for `pageLorebookPicker.ts`.
 * Writes only local draft fields and never clicks any page button.
 */
import { setCheckboxReactSafe, setElementValueReactSafe, type DocumentLike } from './domEngine';
import { graphemeLength } from './lorebookRowPlan';
import { resolveDraftControls, type ResolvedDraftControls } from './lorebookRows';
import type { ExtensionLorebookEntry, LorebookDraftFormMap, PlatformFormMap } from './types';

export interface SavedCardSignature {
	title: string;
	content: string;
}

export interface MatchedEntryState {
	entry: ExtensionLorebookEntry;
	index: number;
	added: boolean;
	chars: number;
	overLimit: boolean;
}

export interface DraftFillOutcome {
	ok: boolean;
	chars: number;
	overLimit: boolean;
	wroteKeywords: boolean;
	wroteAlways: boolean;
}

export { graphemeLength };

export function normalizePickerText(text: string): string {
	return text.trim().replace(/\s+/g, ' ');
}

/**
 * Matches cartridge entries 1-to-1 against saved `.item-card` summaries on the page so already-added rows sink to the
 * bottom and the next unadded entry stays queued at the top.
 */
export function matchExistingEntries(
	entries: readonly ExtensionLorebookEntry[],
	savedCards: readonly SavedCardSignature[],
	maxContentChars: number | null = null,
): MatchedEntryState[] {
	const remainingCards = savedCards.map((card, cardIdx) => ({
		cardIdx,
		title: normalizePickerText(card.title),
		content: normalizePickerText(card.content),
		used: false,
	}));
	const matchedIndices = new Set<number>();
	const normalizedEntries = entries.map((entry) => ({
		title: normalizePickerText(entry.title ?? ''),
		content: normalizePickerText(entry.content ?? ''),
	}));

	// Pass 1: exact (title, content) match.
	for (let i = 0; i < entries.length; i += 1) {
		const item = normalizedEntries[i]!;
		if (!item.title && !item.content) continue;
		const hit = remainingCards.find((card) => !card.used && card.title === item.title && card.content === item.content);
		if (hit) {
			hit.used = true;
			matchedIndices.add(i);
		}
	}

	// Pass 2: non-empty title match among entries not yet matched.
	for (let i = 0; i < entries.length; i += 1) {
		if (matchedIndices.has(i)) continue;
		const item = normalizedEntries[i]!;
		if (!item.title) continue;
		const hit = remainingCards.find((card) => !card.used && card.title === item.title);
		if (hit) {
			hit.used = true;
			matchedIndices.add(i);
		}
	}

	// Pass 3: untitled entry matched by exact non-empty content.
	for (let i = 0; i < entries.length; i += 1) {
		if (matchedIndices.has(i)) continue;
		const item = normalizedEntries[i]!;
		if (item.title || !item.content) continue;
		const hit = remainingCards.find((card) => !card.used && card.content === item.content);
		if (hit) {
			hit.used = true;
			matchedIndices.add(i);
		}
	}

	return entries.map((entry, index) => {
		const chars = graphemeLength(entry.content ?? '');
		const overLimit = maxContentChars !== null && maxContentChars > 0 && chars > maxContentChars;
		return {
			entry,
			index,
			added: matchedIndices.has(index),
			chars,
			overLimit,
		};
	});
}

/**
 * Writes one cartridge entry into already-resolved draft controls using React/DOM-safe setters and input/change events.
 * Never truncates over-limit content and never clicks any page button.
 */
export function fillDraftControls(
	doc: DocumentLike,
	controls: ResolvedDraftControls,
	entry: ExtensionLorebookEntry,
	maxContentChars: number | null = null,
): DraftFillOutcome {
	const content = entry.content ?? '';
	const chars = graphemeLength(content);
	const overLimit = maxContentChars !== null && maxContentChars > 0 && chars > maxContentChars;

	setElementValueReactSafe(doc, controls.title, entry.title ?? '');
	setElementValueReactSafe(doc, controls.content, content);

	let wroteKeywords = false;
	if (controls.keywords) {
		const keywordsText = (entry.keywords ?? [])
			.map((kw) => kw.trim())
			.filter(Boolean)
			.join(', ');
		setElementValueReactSafe(doc, controls.keywords, keywordsText);
		wroteKeywords = true;
	}

	let wroteAlways = false;
	if (controls.alwaysCheckbox) {
		setCheckboxReactSafe(doc, controls.alwaysCheckbox, Boolean(entry.isAlwaysOn));
		wroteAlways = true;
	}

	return { ok: true, chars, overLimit, wroteKeywords, wroteAlways };
}

/**
 * Resolves map-declared draft inputs and delegates writing to `fillDraftControls`.
 * Never truncates over-limit content and never clicks any page button.
 */
export function fillDraftEntry(
	doc: DocumentLike,
	map: PlatformFormMap,
	draftForm: LorebookDraftFormMap,
	entry: ExtensionLorebookEntry,
	maxContentChars: number | null = null,
): DraftFillOutcome {
	const content = entry.content ?? '';
	const chars = graphemeLength(content);
	const overLimit = maxContentChars !== null && maxContentChars > 0 && chars > maxContentChars;
	const controls = resolveDraftControls(doc, map, draftForm);
	if (!controls) {
		return { ok: false, chars, overLimit, wroteKeywords: false, wroteAlways: false };
	}
	return fillDraftControls(doc, controls, entry, maxContentChars);
}
