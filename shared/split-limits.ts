/**
 * Split's character limits and the way Split counts them.
 */
export const SPLIT_LIMITS = {
	name: 30,
	shortDescription: 100,
	description: 10_000,
	/** Work-weight lane (on in production): CHARACTER_PROMPT_HARD_MAX. */
	characterPrompt: 200_000,
	externalImagePromptBonus: 1_000,
	firstMessage: 3_000,
	userAlias: 30,
	alternativeGreetings: 10,
	alternativeGreetingTitle: 80,
	suggestedReplies: 3,
	suggestedReplyLength: 1_000,
	/** Split reads at most this many raw suggested replies before refusing the list. */
	suggestedRepliesRaw: 20,
	exampleChats: 600,
	tags: 10,
	tagLength: 20,
	lorebookEntries: 1_000,
	lorebookEntryTitle: 50,
	lorebookEntryContent: 6_000,
	lorebookEntryContentRaw: 18_000,
	lorebookAlwaysOnContent: 6_000,
	/** What every always-on entry of a character may fill in one turn together (content trimmed, whitespace counted). */
	lorebookAlwaysOnTurnBudget: 6_000,
	lorebookKeywords: 10,
	lorebookKeywordLength: 50,
} as const;

/** Split's prompt-budget count: every character except whitespace. */
export function countPromptBudgetCharacters(value: string): number {
	return value.replace(/\s/g, '').length;
}

/** The characterPrompt limit for a body with or without Split's external-image bonus. */
export function splitCharacterPromptMax(useExternalImagePrompt: boolean): number {
	return SPLIT_LIMITS.characterPrompt + (useExternalImagePrompt ? SPLIT_LIMITS.externalImagePromptBonus : 0);
}

/** Text fields Split checks, with how Split counts each (budget = whitespace excluded, else raw length). */
export const SPLIT_TEXT_FIELDS = {
	name: { max: SPLIT_LIMITS.name, budget: false },
	shortDescription: { max: SPLIT_LIMITS.shortDescription, budget: false },
	description: { max: SPLIT_LIMITS.description, budget: true },
	firstMessage: { max: SPLIT_LIMITS.firstMessage, budget: true },
	userAlias: { max: SPLIT_LIMITS.userAlias, budget: false },
} as const;

export type SplitTextField = keyof typeof SPLIT_TEXT_FIELDS;

/** A value's length the way Split counts it for this field. */
export function splitTextLength(field: SplitTextField | 'characterPrompt', value: string): number {
	return field === 'characterPrompt' || SPLIT_TEXT_FIELDS[field].budget ? countPromptBudgetCharacters(value) : value.length;
}

export interface SplitLimitExcess {
	current: number;
	max: number;
}

/** Null when Split accepts the field's length. */
export function checkSplitTextField(field: SplitTextField, value: string): SplitLimitExcess | null {
	const current = splitTextLength(field, value);
	const max = SPLIT_TEXT_FIELDS[field].max;
	return current > max ? { current, max } : null;
}

export function checkSplitCharacterPrompt(value: string, useExternalImagePrompt: boolean): SplitLimitExcess | null {
	const current = countPromptBudgetCharacters(value);
	const max = splitCharacterPromptMax(useExternalImagePrompt);
	return current > max ? { current, max } : null;
}

/** Split rejects `{{` and `}}` in a character name (the name fills {{char}}). */
export function hasNameMacroBraces(name: string): boolean {
	return /\{\{|\}\}/.test(name);
}

/** Split's tag form: trimmed, lower case, duplicates removed (Split would clip the rest; Pluto refuses instead). */
export function normalizeSplitTags(tags: readonly string[]): string[] {
	return [...new Set(tags.map((tag) => tag.trim().toLowerCase()).filter(Boolean))];
}

export function checkSplitTags(tags: readonly string[]): { count: number; tooLong: string[] } | null {
	const normalized = normalizeSplitTags(tags);
	const tooLong = normalized.filter((tag) => tag.length > SPLIT_LIMITS.tagLength);
	return normalized.length > SPLIT_LIMITS.tags || tooLong.length > 0 ? { count: normalized.length, tooLong } : null;
}

/** Split's example budget: user and char of every pair, whitespace excluded. */
export function exampleChatsBudgetLength(chats: ReadonlyArray<{ user: string; char: string }>): number {
	return chats.reduce((total, chat) => total + countPromptBudgetCharacters(chat.user) + countPromptBudgetCharacters(chat.char), 0);
}

export type GreetingProblem =
	| { kind: 'title_missing' }
	| { kind: 'title_too_long'; current: number; max: number }
	| { kind: 'content_missing' }
	| { kind: 'content_too_long'; current: number; max: number }
	| { kind: 'replies_invalid' }
	| { kind: 'too_many_replies'; current: number; max: number }
	| { kind: 'reply_too_long'; current: number; max: number };

/** What Split's normalizeAlternativeGreetings would refuse in one greeting (empty when Split accepts it). */
export function greetingProblems(greeting: { title: string; content: string; suggestedReplies?: readonly string[] }): GreetingProblem[] {
	const problems: GreetingProblem[] = [];
	const title = greeting.title.trim();
	const content = greeting.content.trim();
	if (!title) problems.push({ kind: 'title_missing' });
	else if (title.length > SPLIT_LIMITS.alternativeGreetingTitle)
		problems.push({ kind: 'title_too_long', current: title.length, max: SPLIT_LIMITS.alternativeGreetingTitle });
	if (!content) problems.push({ kind: 'content_missing' });
	else if (countPromptBudgetCharacters(content) > SPLIT_LIMITS.firstMessage)
		problems.push({ kind: 'content_too_long', current: countPromptBudgetCharacters(content), max: SPLIT_LIMITS.firstMessage });
	const replies = greeting.suggestedReplies;
	if (replies) {
		if (replies.length > SPLIT_LIMITS.suggestedRepliesRaw) problems.push({ kind: 'replies_invalid' });
		const distinct = new Set<string>();
		for (const reply of replies) {
			const text = reply.trim();
			if (!text || distinct.has(text)) continue;
			const current = Math.max(text.length, countPromptBudgetCharacters(text));
			if (current > SPLIT_LIMITS.suggestedReplyLength)
				problems.push({ kind: 'reply_too_long', current, max: SPLIT_LIMITS.suggestedReplyLength });
			distinct.add(text);
		}
		if (distinct.size > SPLIT_LIMITS.suggestedReplies)
			problems.push({ kind: 'too_many_replies', current: distinct.size, max: SPLIT_LIMITS.suggestedReplies });
	}
	return problems;
}

/** Split's keyword form: trimmed, empty dropped, duplicates removed. */
export function normalizeSplitKeywords(keywords: readonly string[]): string[] {
	return [...new Set(keywords.map((keyword) => keyword.trim()).filter(Boolean))];
}

/** An entry Split cannot take because something is missing (Pluto leaves such a draft out of a deploy). */
export type LorebookEntryGap = 'title_missing' | 'content_missing' | 'keywords_missing';

export type LorebookEntryExcess =
	| { kind: 'title_too_long'; current: number; max: number }
	| { kind: 'content_too_long'; current: number; max: number }
	| { kind: 'content_raw_too_long'; current: number; max: number }
	| { kind: 'always_on_too_long'; current: number; max: number }
	| { kind: 'too_many_keywords'; current: number; max: number }
	| { kind: 'keyword_too_long'; current: number; max: number };

export interface LorebookEntryCheck {
	gaps: LorebookEntryGap[];
	excess: LorebookEntryExcess[];
}

/** Split's lorebook entry validation (normalizeLorebookEntryPayload) split into missing parts and values over a limit. */
export function checkLorebookEntry(entry: { title: string; content: string; keywords: readonly string[]; isAlwaysOn: boolean }): LorebookEntryCheck {
	const gaps: LorebookEntryGap[] = [];
	const excess: LorebookEntryExcess[] = [];
	const title = entry.title.trim();
	const content = entry.content.trim();
	if (!title) gaps.push('title_missing');
	else if (title.length > SPLIT_LIMITS.lorebookEntryTitle)
		excess.push({ kind: 'title_too_long', current: title.length, max: SPLIT_LIMITS.lorebookEntryTitle });
	if (entry.content.length > SPLIT_LIMITS.lorebookEntryContentRaw)
		excess.push({ kind: 'content_raw_too_long', current: entry.content.length, max: SPLIT_LIMITS.lorebookEntryContentRaw });
	if (!content) gaps.push('content_missing');
	else if (countPromptBudgetCharacters(content) > SPLIT_LIMITS.lorebookEntryContent)
		excess.push({ kind: 'content_too_long', current: countPromptBudgetCharacters(content), max: SPLIT_LIMITS.lorebookEntryContent });
	if (entry.isAlwaysOn && content.length > SPLIT_LIMITS.lorebookAlwaysOnContent)
		excess.push({ kind: 'always_on_too_long', current: content.length, max: SPLIT_LIMITS.lorebookAlwaysOnContent });
	const keywords = normalizeSplitKeywords(entry.keywords);
	if (keywords.length === 0 && !entry.isAlwaysOn) gaps.push('keywords_missing');
	if (keywords.length > SPLIT_LIMITS.lorebookKeywords)
		excess.push({ kind: 'too_many_keywords', current: keywords.length, max: SPLIT_LIMITS.lorebookKeywords });
	const longest = keywords.reduce((max, keyword) => Math.max(max, keyword.length), 0);
	if (longest > SPLIT_LIMITS.lorebookKeywordLength)
		excess.push({ kind: 'keyword_too_long', current: longest, max: SPLIT_LIMITS.lorebookKeywordLength });
	return { gaps, excess };
}
