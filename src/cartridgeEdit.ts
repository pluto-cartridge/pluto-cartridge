/**
 * The cartridge content editor's data contract: `draftFromCartridge` lays a stored cartridge out as the fields the
 * editor shows, and `applyDraft` writes an edited draft back. Every stored value the draft does not show (adult flag,
 * user alias, platform-only fields, collections, entry switches and unknown entry keys, greeting reply suggestions,
 * sync link, revisions) comes back unchanged, and an untouched draft field keeps its stored form exactly.
 */
import type { LocalCartridge } from './localVault';
import type { ExtensionImportAlternativeGreeting, ExtensionLorebook, ExtensionLorebookEntry } from './types';

export type CustomFieldType = 'text' | 'list' | 'memo';

/** A field the creator made in the editor: kept on the cartridge itself, never in the platform-keyed `extraFields`. */
export interface CartridgeCustomField {
	id: string;
	type: CustomFieldType;
	label: string;
	value: string | string[];
}

export const MAX_CUSTOM_FIELDS = 50;
export const MAX_CUSTOM_FIELD_LABEL = 80;
export const MAX_CUSTOM_LIST_ITEMS = 100;
export const MAX_CARTRIDGE_NAME = 80;
export const NEW_LOREBOOK_TITLE = '로어북';

const CUSTOM_FIELD_TYPES = new Set<CustomFieldType>(['text', 'list', 'memo']);
const CUSTOM_FIELD_ID = /^[A-Za-z0-9._:-]{1,128}$/;

/** `origin` is the index of the stored item a row came from, or null for a row added in the editor. */
export interface DraftGreeting {
	key: string;
	origin: number | null;
	title: string;
	content: string;
}

export interface DraftLorebookEntry {
	key: string;
	origin: number | null;
	title: string;
	keywords: string[];
	content: string;
	alwaysOn: boolean;
}

export interface DraftLorebook {
	key: string;
	origin: number | null;
	title: string;
	entries: DraftLorebookEntry[];
}

export interface CartridgeDraft {
	/** Display name in the vault. */
	name: string;
	/** `fields.name`: the name the character is called by in a chat. */
	characterName: string;
	shortDescription: string;
	tags: string[];
	characterPrompt: string;
	description: string;
	firstMessage: string;
	alternativeGreetings: DraftGreeting[];
	exampleChats: string;
	lorebooks: DraftLorebook[];
	customFields: CartridgeCustomField[];
}

export function cloneCustomField(field: CartridgeCustomField): CartridgeCustomField {
	return {
		...field,
		value: Array.isArray(field.value) ? [...field.value] : field.value,
	};
}

function sanitizeCustomField(raw: unknown): CartridgeCustomField | null {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
	const rec = raw as Record<string, unknown>;
	if (typeof rec.id !== 'string' || !CUSTOM_FIELD_ID.test(rec.id)) return null;
	if (!CUSTOM_FIELD_TYPES.has(rec.type as CustomFieldType)) return null;
	if (typeof rec.label !== 'string') return null;
	const type = rec.type as CustomFieldType;
	const label = rec.label.slice(0, MAX_CUSTOM_FIELD_LABEL);
	if (type === 'list') {
		if (!Array.isArray(rec.value)) return null;
		const items = rec.value.filter((item): item is string => typeof item === 'string' && item.length > 0);
		return {
			id: rec.id,
			type,
			label,
			value: items.slice(0, MAX_CUSTOM_LIST_ITEMS),
		};
	}
	if (typeof rec.value !== 'string') return null;
	return { id: rec.id, type, label, value: rec.value };
}

/** Custom fields as stored or imported: known types only, unique ids, label ≤ 80 chars, ≤ 50 fields, list ≤ 100 items. */
export function sanitizeCustomFields(raw: unknown): CartridgeCustomField[] | undefined {
	if (!Array.isArray(raw)) return undefined;
	const out: CartridgeCustomField[] = [];
	const ids = new Set<string>();
	for (const item of raw) {
		const field = sanitizeCustomField(item);
		if (!field || ids.has(field.id)) continue;
		ids.add(field.id);
		out.push(field);
		if (out.length >= MAX_CUSTOM_FIELDS) break;
	}
	return out.length > 0 ? out : undefined;
}

/** A custom field holds nothing yet: no label and no value. */
export function isBlankCustomField(field: CartridgeCustomField): boolean {
	const empty = Array.isArray(field.value) ? field.value.length === 0 : field.value.length === 0;
	return empty && field.label.trim().length === 0;
}

/** Custom fields whose value goes into a Fill or a full copy (a memo is for the creator only). */
export function sharedCustomFields(fields: readonly CartridgeCustomField[] | undefined): CartridgeCustomField[] {
	return (fields ?? []).filter((field) => field.type !== 'memo');
}

export function greetingKey(index: number): string {
	return `g${index}`;
}

export function lorebookKey(index: number): string {
	return `b${index}`;
}

export function lorebookEntryKey(bookIndex: number, entryIndex: number): string {
	return `b${bookIndex}e${entryIndex}`;
}

/** The editor's view of a stored cartridge. */
export function draftFromCartridge(cartridge: LocalCartridge): CartridgeDraft {
	const fields = cartridge.fields;
	return {
		name: cartridge.name,
		characterName: fields.name ?? '',
		shortDescription: fields.shortDescription ?? '',
		tags: [...(fields.tags ?? [])],
		characterPrompt: fields.characterPrompt ?? '',
		description: fields.description ?? '',
		firstMessage: fields.firstMessage ?? '',
		alternativeGreetings: (fields.alternativeGreetings ?? []).map((item, index) => ({
			key: greetingKey(index),
			origin: index,
			title: typeof item === 'string' ? '' : (item.title ?? ''),
			content: typeof item === 'string' ? item : item.content,
		})),
		exampleChats: fields.exampleChats ?? '',
		lorebooks: (fields.lorebooks ?? []).map((book, bookIndex) => ({
			key: lorebookKey(bookIndex),
			origin: bookIndex,
			title: book.title,
			entries: book.entries.map((entry, entryIndex) => ({
				key: lorebookEntryKey(bookIndex, entryIndex),
				origin: entryIndex,
				title: entry.title,
				keywords: [...entry.keywords],
				content: entry.content,
				alwaysOn: entry.isAlwaysOn === true,
			})),
		})),
		customFields: (cartridge.customFields ?? []).map(cloneCustomField),
	};
}

function sameStrings(a: readonly string[], b: readonly string[]): boolean {
	return a.length === b.length && a.every((item, index) => item === b[index]);
}

/** Same items by identity: every row came back as the stored object, in the stored order. */
function sameItems<T>(stored: readonly T[] | undefined, next: readonly T[]): boolean {
	const base = stored ?? [];
	return base.length === next.length && base.every((item, index) => item === next[index]);
}

/** The stored text when the draft did not change it; else the new text, or no key for an emptied field. */
function nextText(stored: string | undefined, draft: string): string | undefined {
	if (draft === (stored ?? '')) return stored;
	return draft.length > 0 ? draft : undefined;
}

function setOrDelete<T extends object, K extends keyof T>(target: T, key: K, value: T[K] | undefined): void {
	if (value === undefined) delete target[key];
	else target[key] = value;
}

function applyGreeting(stored: ExtensionImportAlternativeGreeting | undefined, row: DraftGreeting): ExtensionImportAlternativeGreeting {
	if (stored === undefined) return row.title ? { title: row.title, content: row.content } : { content: row.content };
	if (typeof stored === 'string') {
		if (!row.title) return row.content === stored ? stored : row.content;
		return { title: row.title, content: row.content };
	}
	const titleSame = row.title === (stored.title ?? '');
	if (titleSame && row.content === stored.content) return stored;
	const next = { ...stored, content: row.content };
	if (!titleSame) setOrDelete(next, 'title', row.title || undefined);
	return next;
}

function applyEntry(stored: ExtensionLorebookEntry | undefined, row: DraftLorebookEntry): ExtensionLorebookEntry {
	if (!stored) {
		return {
			title: row.title,
			content: row.content,
			keywords: [...row.keywords],
			...(row.alwaysOn ? { isAlwaysOn: true } : {}),
		};
	}
	const keywordsSame = sameStrings(stored.keywords, row.keywords);
	const alwaysSame = row.alwaysOn === (stored.isAlwaysOn === true);
	if (row.title === stored.title && row.content === stored.content && keywordsSame && alwaysSame) return stored;
	const next: ExtensionLorebookEntry = {
		...stored,
		title: row.title,
		content: row.content,
		keywords: keywordsSame ? stored.keywords : [...row.keywords],
	};
	if (!alwaysSame) next.isAlwaysOn = row.alwaysOn;
	return next;
}

function applyLorebooks(stored: readonly ExtensionLorebook[] | undefined, rows: readonly DraftLorebook[]): ExtensionLorebook[] {
	const books: ExtensionLorebook[] = [];
	for (const row of rows) {
		const book = row.origin !== null ? stored?.[row.origin] : undefined;
		const entries = row.entries.map((entry) => applyEntry(entry.origin !== null ? book?.entries[entry.origin] : undefined, entry));
		if (!book) {
			if (entries.length > 0) books.push({ title: row.title, entries });
			continue;
		}
		books.push(sameItems(book.entries, entries) ? book : { ...book, entries });
	}
	return books;
}

/** A list that matches the stored one item for item keeps the stored array; an emptied list loses its key. */
function nextList<T>(stored: T[] | undefined, next: T[]): T[] | undefined {
	if (sameItems(stored, next)) return stored;
	return next.length > 0 ? next : undefined;
}

/** Writes the draft over the cartridge, returning a new cartridge; keys the draft does not cover are kept as stored. */
export function applyDraft(cartridge: LocalCartridge, draft: CartridgeDraft): LocalCartridge {
	const stored = cartridge.fields;
	const fields = { ...stored };
	setOrDelete(fields, 'name', nextText(stored.name, draft.characterName));
	setOrDelete(fields, 'shortDescription', nextText(stored.shortDescription, draft.shortDescription));
	setOrDelete(fields, 'characterPrompt', nextText(stored.characterPrompt, draft.characterPrompt));
	setOrDelete(fields, 'description', nextText(stored.description, draft.description));
	setOrDelete(fields, 'firstMessage', nextText(stored.firstMessage, draft.firstMessage));
	setOrDelete(fields, 'exampleChats', nextText(stored.exampleChats, draft.exampleChats));

	const storedTags = stored.tags ?? [];
	if (!sameStrings(storedTags, draft.tags)) setOrDelete(fields, 'tags', draft.tags.length > 0 ? [...draft.tags] : undefined);

	const greetings = draft.alternativeGreetings.map((row) =>
		applyGreeting(row.origin !== null ? stored.alternativeGreetings?.[row.origin] : undefined, row),
	);
	setOrDelete(fields, 'alternativeGreetings', nextList(stored.alternativeGreetings, greetings));
	setOrDelete(fields, 'lorebooks', nextList(stored.lorebooks, applyLorebooks(stored.lorebooks, draft.lorebooks)));

	const next: LocalCartridge = { ...cartridge, fields };
	if (draft.name !== cartridge.name) next.name = draft.name.trim();
	const storedCustom = cartridge.customFields ?? [];
	if (JSON.stringify(storedCustom) !== JSON.stringify(draft.customFields)) {
		setOrDelete(next, 'customFields', sanitizeCustomFields(draft.customFields.filter((field) => !isBlankCustomField(field))));
	}
	return next;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isStringList(value: unknown): value is string[] {
	return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isOrigin(value: unknown): value is number | null {
	return value === null || (typeof value === 'number' && Number.isInteger(value) && value >= 0);
}

function isDraftGreeting(value: unknown): value is DraftGreeting {
	return (
		isRecord(value) &&
		typeof value.key === 'string' &&
		isOrigin(value.origin) &&
		typeof value.title === 'string' &&
		typeof value.content === 'string'
	);
}

function isDraftEntry(value: unknown): value is DraftLorebookEntry {
	return (
		isRecord(value) &&
		typeof value.key === 'string' &&
		isOrigin(value.origin) &&
		typeof value.title === 'string' &&
		isStringList(value.keywords) &&
		typeof value.content === 'string' &&
		typeof value.alwaysOn === 'boolean'
	);
}

function isDraftLorebook(value: unknown): value is DraftLorebook {
	return (
		isRecord(value) &&
		typeof value.key === 'string' &&
		isOrigin(value.origin) &&
		typeof value.title === 'string' &&
		Array.isArray(value.entries) &&
		value.entries.every(isDraftEntry)
	);
}

/** A draft as a message carries it, checked field by field before it reaches the vault. */
export function isCartridgeDraft(value: unknown): value is CartridgeDraft {
	if (!isRecord(value)) return false;
	const texts = ['name', 'characterName', 'shortDescription', 'characterPrompt', 'description', 'firstMessage', 'exampleChats'];
	return (
		texts.every((key) => typeof value[key] === 'string') &&
		isStringList(value.tags) &&
		Array.isArray(value.alternativeGreetings) &&
		value.alternativeGreetings.every(isDraftGreeting) &&
		Array.isArray(value.lorebooks) &&
		value.lorebooks.every(isDraftLorebook) &&
		Array.isArray(value.customFields) &&
		value.customFields.every((field) => sanitizeCustomField(field) !== null)
	);
}
