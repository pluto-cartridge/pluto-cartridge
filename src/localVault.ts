/**
 * Local cartridge vault: Save and Fill work with no Pluto account and no network. Cartridges live in
 * chrome.storage.local (the manifest asks for unlimitedStorage), one key per cartridge plus a small index, in the same
 * field shape the Pluto import endpoint takes. Text is stored exactly as read: nothing is clipped or trimmed.
 */

import { EXTENSION_PLATFORM_IDS } from '../shared/extension/types';
import { applyDraft, cloneCustomField, sanitizeCustomFields, type CartridgeCustomField, type CartridgeDraft } from './cartridgeEdit';
import { DUPLICATE_REVISION_SUMMARY, duplicateCartridge, sortPinnedFirst, withPinned } from './cartridgeOrganize';
import type { VaultUsage } from './limits';
import type { StorageLike } from './platformMaps';
import type {
	ExtensionCartridgeCharCounts,
	ExtensionCartridgeImportFields,
	ExtensionCartridgeImportPayload,
	ExtensionCharacterSpec,
	ExtensionCollectionItem,
	ExtensionCollections,
	ExtensionImportAlternativeGreeting,
	ExtensionPlatformId,
} from './types';

export const VAULT_INDEX_KEY = 'pluto_vault_index_v1';
export const VAULT_FOLDERS_KEY = 'pluto_vault_folders_v1';
export const VAULT_ITEM_PREFIX = 'pluto_vault_item_v1:';
export const VAULT_EXPORT_FORMAT = 'pluto-cartridge-vault';
export const VAULT_EXPORT_VERSION = 1;
export const DEFAULT_VAULT_ID = 'personal';
export const DEFAULT_VAULT_NAME = '개인 보관함';
export const TRASH_VAULT_ID = 'trash';
export const MAX_REVISIONS_PER_ITEM = 15;
export const MAX_ITEM_WEBSITES = 20;
export const MAX_IMPORT_JSON_BYTES = 20 * 1024 * 1024;
export const MAX_IMPORT_CARTRIDGES = 5_000;
const MAX_VAULT_FOLDERS = 50;
const COLLECTION_KEY_PATTERN = /^[a-zA-Z0-9_.]{1,64}$/;
const MAX_COLLECTION_KEYS = 20;
const MAX_COLLECTION_ITEMS = 100;
const MAX_COLLECTION_ITEM_FIELDS = 20;
const FORBIDDEN_RECORD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const VAULT_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

export type VaultItemKind = 'cartridge' | 'persona' | 'usernote';
export type VaultFolderColor = 'coral' | 'sage' | 'sand' | 'slate';
export type UserNoteScope = 'always' | 'keyword';

const VALID_ITEM_KINDS = new Set<VaultItemKind>(['cartridge', 'persona', 'usernote']);
const VALID_FOLDER_COLORS = new Set<VaultFolderColor>(['coral', 'sage', 'sand', 'slate']);

export interface LocalVaultFolder {
	id: string;
	name: string;
	color: VaultFolderColor;
	createdAt: string;
	updatedAt: string;
}

export interface PersonaData {
	personaName: string;
	appearance?: string;
	personality?: string;
	background?: string;
	extra?: string;
	tags?: string[];
}

export interface UserNoteData {
	title: string;
	content: string;
	applyScope?: UserNoteScope;
	keywords?: string[];
	tags?: string[];
}

export interface VaultItemRevision {
	id: string;
	updatedAt: string;
	summary: string;
	snapshot: {
		name: string;
		kind: VaultItemKind;
		vaultId?: string;
		fields?: ExtensionCartridgeImportFields;
		customFields?: CartridgeCustomField[];
		persona?: PersonaData;
		usernote?: UserNoteData;
	};
}

export type ManualBase = Pick<LocalCartridge, 'name' | 'vaultId' | 'persona' | 'usernote'>;

export const MANUAL_CONFLICT = '다른 창에서 같은 항목을 변경했어요. 현재 입력을 사본으로 저장할 수 있어요.';

/** Compare against the opening snapshot inside the vault write queue, including field deletions. */
function mergeManual(input: ManualItemInput, current: LocalCartridge, base: ManualBase): ManualItemInput {
	if (isTrashedItem(current) || itemKind(current) !== input.kind) throw new VaultError(MANUAL_CONFLICT);
	const pick = <T>(before: T, stored: T, typed: T): T => {
		const a = JSON.stringify(before), b = JSON.stringify(stored), c = JSON.stringify(typed);
		if (a === c) return stored;
		if (a !== b && b !== c) throw new VaultError(MANUAL_CONFLICT);
		return typed;
	};
	const vaultId = pick(base.vaultId ?? DEFAULT_VAULT_ID, itemVaultId(current), input.vaultId ?? DEFAULT_VAULT_ID);
	const name = pick(base.name, current.name, input.name ?? base.name);
	if (input.kind === 'persona' && input.persona && current.persona && base.persona) {
		const a = base.persona, b = current.persona, c = input.persona;
		return { ...input, vaultId, name, persona: {
			personaName: pick(a.personaName, b.personaName, c.personaName),
			appearance: pick(a.appearance, b.appearance, c.appearance),
			personality: pick(a.personality, b.personality, c.personality),
			background: pick(a.background, b.background, c.background),
			extra: pick(a.extra, b.extra, c.extra),
			tags: pick(a.tags ?? [], b.tags ?? [], c.tags ?? []),
		} };
	}
	if (input.kind === 'usernote' && input.usernote && current.usernote && base.usernote) {
		const a = base.usernote, b = current.usernote, c = input.usernote;
		const condition = (note: UserNoteData) => ({ applyScope: note.applyScope ?? 'always', keywords: note.keywords ?? [] });
		return { ...input, vaultId, name, usernote: {
			title: pick(a.title, b.title, c.title),
			content: pick(a.content, b.content, c.content),
			...pick(condition(a), condition(b), condition(c)),
			tags: pick(a.tags ?? [], b.tags ?? [], c.tags ?? []),
		} };
	}
	throw new VaultError(MANUAL_CONFLICT);
}

export interface ManualItemInput {
	base?: ManualBase;
	id?: string;
	kind: 'persona' | 'usernote';
	vaultId?: string;
	name?: string;
	persona?: PersonaData;
	usernote?: UserNoteData;
	website?: string;
}

export function itemKind(item: Pick<LocalCartridge, 'kind'> | Pick<LocalCartridgeSummary, 'kind'>): VaultItemKind {
	return item.kind && VALID_ITEM_KINDS.has(item.kind) ? item.kind : 'cartridge';
}

export function itemVaultId(
	item: Pick<LocalCartridge, 'vaultId' | 'trashedAt'> | Pick<LocalCartridgeSummary, 'vaultId' | 'trashedAt'>,
): string {
	if (item.trashedAt) return TRASH_VAULT_ID;
	return typeof item.vaultId === 'string' && item.vaultId.trim() && item.vaultId !== TRASH_VAULT_ID
		? item.vaultId
		: DEFAULT_VAULT_ID;
}

export function isTrashedItem(
	item: Pick<LocalCartridge, 'trashedAt'> | Pick<LocalCartridgeSummary, 'trashedAt'>,
): boolean {
	return typeof item.trashedAt === 'string' && item.trashedAt.length > 0;
}

function isValidSummaryRecord(item: unknown): item is LocalCartridgeSummary {
	if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
	const rec = item as Partial<LocalCartridgeSummary>;
	return (
		typeof rec.id === 'string' &&
		VAULT_ID_PATTERN.test(rec.id) &&
		typeof rec.name === 'string' &&
		typeof rec.updatedAt === 'string' &&
		typeof rec.bytes === 'number' &&
		Number.isFinite(rec.bytes)
	);
}

function isValidStoredCartridge(item: unknown, expectedId: string): item is LocalCartridge {
	if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
	const rec = item as Partial<LocalCartridge>;
	return (
		rec.id === expectedId &&
		typeof rec.name === 'string' &&
		typeof rec.createdAt === 'string' &&
		typeof rec.updatedAt === 'string' &&
		typeof rec.fields === 'object' &&
		rec.fields !== null &&
		!Array.isArray(rec.fields)
	);
}

function stripSyncLink(cartridge: LocalCartridge): LocalCartridge {
	const { plutoAppId: _appId, syncedHash: _hash, deletedCollections: _deleted, ...rest } = cartridge;
	return rest;
}

export interface VaultStorage extends StorageLike {
	remove(keys: string | string[]): Promise<void>;
}

export type CartridgeSource = ExtensionPlatformId | 'unknown';

export interface LocalCartridge {
	id: string;
	/** Display name in the vault; starts as the saved name and can be renamed without touching the fields. */
	name: string;
	kind?: VaultItemKind;
	vaultId?: string;
	trashedAt?: string | null;
	/** Listed before unpinned items in every sort order (맨 위에 고정); local only, never synced. */
	pinned?: boolean;
	createdAt: string;
	updatedAt: string;
	lastAutofillAt?: string | null;
	websites?: string[];
	sourcePlatform: CartridgeSource;
	sourceUrl?: string;
	fields: ExtensionCartridgeImportFields;
	/** Fields the creator added in the editor; local only (not synced, not filled). */
	customFields?: CartridgeCustomField[];
	persona?: PersonaData;
	usernote?: UserNoteData;
	revisions?: VaultItemRevision[];
	/** Keys emptied locally on same-platform merge and queued for deletion on next sync to Pluto. */
	deletedCollections?: string[];
	/** The Pluto character this cartridge was synced to, once connected. */
	plutoAppId?: string;
	/** SHA-256 fingerprint of source/fields when last synced or pulled from Pluto. */
	syncedHash?: string;
}

export interface LocalCartridgeSummary {
	id: string;
	name: string;
	kind?: VaultItemKind;
	vaultId?: string;
	trashedAt?: string | null;
	pinned?: boolean;
	shortDescription: string;
	updatedAt: string;
	lastAutofillAt?: string | null;
	websites?: string[];
	sourcePlatform: CartridgeSource;
	applyScope?: UserNoteScope;
	keywords?: string[];
	revisionCount?: number;
	charCounts: ExtensionCartridgeCharCounts;
	/** UTF-8 size of the stored cartridge, for the vault-size soft limit. */
	bytes: number;
	plutoAppId?: string;
}

export interface VaultExport {
	format: typeof VAULT_EXPORT_FORMAT;
	version: typeof VAULT_EXPORT_VERSION;
	exportedAt: string;
	cartridges: LocalCartridge[];
	folders?: LocalVaultFolder[];
}

export interface VaultWriteResult {
	cartridge: LocalCartridge;
	created: boolean;
	/** The vault after the write, for the soft limits. */
	usage: VaultUsage;
}

export interface VaultImportResult {
	imported: number;
	/** Cartridges whose id already held different content: kept side by side under a new id, never overwritten. */
	renamed: number;
	unchanged: number;
	usage: VaultUsage;
}

export class VaultError extends Error {}

export interface LocalVaultOptions {
	now?: () => Date;
	newId?: () => string;
}

const UNNAMED = '이름 없는 카트리지';

function byteLength(value: unknown): number {
	return new TextEncoder().encode(JSON.stringify(value)).length;
}

function canonicalJson(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(canonicalJson);
	if (value && typeof value === 'object') {
		const out: Record<string, unknown> = {};
		for (const key of Object.keys(value as Record<string, unknown>).sort()) {
			const v = (value as Record<string, unknown>)[key];
			if (v !== undefined) out[key] = canonicalJson(v);
		}
		return out;
	}
	return value;
}

/** Deterministic SHA-256 fingerprint of synced cartridge content for unchanged-skip and idempotent retries. */
export async function cartridgeSyncFingerprint(
	cartridge: Pick<LocalCartridge, 'sourcePlatform' | 'sourceUrl' | 'fields' | 'deletedCollections'>,
): Promise<string> {
	const deleted = cartridge.deletedCollections?.length ? [...cartridge.deletedCollections].sort() : undefined;
	const payload = canonicalJson({
		sourcePlatform: cartridge.sourcePlatform,
		...(cartridge.sourceUrl ? { sourceUrl: cartridge.sourceUrl } : {}),
		fields: cartridge.fields,
		...(deleted ? { deletedCollections: deleted } : {}),
	});
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(payload)));
	return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function usageOf(index: readonly LocalCartridgeSummary[]): VaultUsage {
	return { count: index.length, bytes: index.reduce((total, item) => total + item.bytes, 0) };
}

function hasText(value: string | undefined): value is string {
	return typeof value === 'string' && value.trim().length > 0;
}

function cloneImportGreeting(item: ExtensionImportAlternativeGreeting): ExtensionImportAlternativeGreeting {
	if (typeof item === 'string') return item;
	return {
		...(item.title !== undefined ? { title: item.title } : {}),
		content: item.content,
		...(item.suggestedReplies ? { suggestedReplies: [...item.suggestedReplies] } : {}),
	};
}

/**
 * Applies a new capture over stored fields with the import endpoint's rule: a present, non-empty field replaces the
 * stored one as written; an absent or empty field keeps it. Platform-only values merge key by key, so Saving each tab
 * of a one-tab-at-a-time form builds one cartridge.
 */
export function mergeCapturedFields(
	current: ExtensionCartridgeImportFields,
	incoming: ExtensionCartridgeImportFields,
	options: { allowEmptyCollectionDelete?: boolean } = {},
): ExtensionCartridgeImportFields {
	const allowEmptyCollectionDelete = options.allowEmptyCollectionDelete ?? true;
	const next: ExtensionCartridgeImportFields = { ...current };
	for (const key of ['name', 'shortDescription', 'description', 'characterPrompt', 'firstMessage', 'userAlias', 'exampleChats'] as const) {
		const value = incoming[key];
		if (hasText(value)) next[key] = value;
	}
	if (incoming.tags?.length) next.tags = [...incoming.tags];
	if (incoming.alternativeGreetings?.length) {
		next.alternativeGreetings = incoming.alternativeGreetings.map(cloneImportGreeting);
	}
	if (incoming.isNsfw !== undefined) next.isNsfw = incoming.isNsfw;
	if (incoming.lorebooks?.length) next.lorebooks = incoming.lorebooks;

	const extraFields: Record<string, string | string[]> = current.extraFields ? copySafeStringRecord(current.extraFields) : {};
	if (incoming.collections && Object.keys(incoming.collections).length > 0) {
		const nextCollections = copySafeCollections(current.collections);
		for (const [key, rawList] of Object.entries(incoming.collections)) {
			if (!COLLECTION_KEY_PATTERN.test(key) || FORBIDDEN_RECORD_KEYS.has(key) || !Array.isArray(rawList)) continue;
			const cleaned = copySafeCollections({ [key]: rawList })[key];
			if (cleaned && cleaned.length > 0) {
				if (nextCollections[key] === undefined && Object.keys(nextCollections).length >= MAX_COLLECTION_KEYS) {
					continue;
				}
				nextCollections[key] = cleaned;
				if (key === 'suggested_replies') {
					delete extraFields['replySuggestions.0'];
					delete extraFields['replySuggestions.1'];
					delete extraFields['replySuggestions.2'];
				}
			} else if (allowEmptyCollectionDelete) {
				delete nextCollections[key];
				if (key === 'suggested_replies') {
					delete extraFields['replySuggestions.0'];
					delete extraFields['replySuggestions.1'];
					delete extraFields['replySuggestions.2'];
				}
			}
		}
		if (Object.keys(nextCollections).length > 0) next.collections = nextCollections;
		else delete next.collections;
	}
	if (incoming.extraFields && Object.keys(incoming.extraFields).length > 0) {
		Object.assign(extraFields, copySafeStringRecord(incoming.extraFields));
	}
	if (Object.keys(extraFields).length > 0) next.extraFields = extraFields;
	else delete next.extraFields;
	return next;
}

function personaSubtitle(persona: PersonaData | undefined): string {
	if (!persona) return '';
	const line = [persona.personality, persona.appearance, persona.background, persona.extra]
		.find((part) => typeof part === 'string' && part.trim().length > 0)
		?.trim();
	return line ? line.slice(0, 80) : '';
}

function usernoteSubtitle(note: UserNoteData | undefined): string {
	if (!note) return '';
	if (note.applyScope === 'keyword' && note.keywords?.length) {
		return note.keywords.map((kw) => `#${kw}`).join(' ');
	}
	const line = note.content
		.split(/\r?\n/)
		.map((s) => s.trim())
		.find(Boolean);
	return line ? line.slice(0, 80) : '항상 적용';
}

function summarize(cartridge: LocalCartridge): LocalCartridgeSummary {
	const kind = itemKind(cartridge);
	const fields = cartridge.fields;
	const shortDescription =
		kind === 'persona'
			? personaSubtitle(cartridge.persona)
			: kind === 'usernote'
				? usernoteSubtitle(cartridge.usernote)
				: (fields.shortDescription ?? '');
	const personaTextLen =
		kind === 'persona' && cartridge.persona
			? [
					cartridge.persona.personaName,
					cartridge.persona.appearance,
					cartridge.persona.personality,
					cartridge.persona.background,
					cartridge.persona.extra,
				].reduce((n, part) => n + (part?.length ?? 0), 0)
			: 0;
	const noteLen = kind === 'usernote' && cartridge.usernote ? cartridge.usernote.content.length : 0;

	return {
		id: cartridge.id,
		name: cartridge.name,
		...(kind !== 'cartridge' ? { kind } : {}),
		...(cartridge.vaultId && cartridge.vaultId !== DEFAULT_VAULT_ID ? { vaultId: cartridge.vaultId } : {}),
		...(cartridge.trashedAt ? { trashedAt: cartridge.trashedAt } : {}),
		...(cartridge.pinned === true ? { pinned: true } : {}),
		shortDescription,
		updatedAt: cartridge.updatedAt,
		...(cartridge.lastAutofillAt ? { lastAutofillAt: cartridge.lastAutofillAt } : {}),
		...(cartridge.websites?.length ? { websites: [...cartridge.websites] } : {}),
		sourcePlatform: cartridge.sourcePlatform,
		...(kind === 'usernote' && cartridge.usernote?.applyScope ? { applyScope: cartridge.usernote.applyScope } : {}),
		...(kind === 'usernote' && cartridge.usernote?.keywords?.length ? { keywords: [...cartridge.usernote.keywords] } : {}),
		...(cartridge.revisions?.length ? { revisionCount: cartridge.revisions.length } : {}),
		charCounts: {
			name: (kind === 'persona' ? cartridge.persona?.personaName.length : kind === 'usernote' ? cartridge.usernote?.title.length : fields.name?.length) ?? 0,
			shortDescription: shortDescription.length,
			description: kind === 'persona' ? personaTextLen : kind === 'usernote' ? noteLen : (fields.description ?? '').length,
			characterPrompt: (fields.characterPrompt ?? '').length,
			firstMessage: (fields.firstMessage ?? '').length,
			lorebookEntryCount: (fields.lorebooks ?? []).reduce((total, book) => total + book.entries.length, 0),
		},
		bytes: byteLength(cartridge),
		...(cartridge.plutoAppId ? { plutoAppId: cartridge.plutoAppId } : {}),
	};
}

/** A local cartridge as the spec shape Fill and the compatibility preview read. */
export function localCartridgeToSpec(cartridge: LocalCartridge): ExtensionCharacterSpec {
	const fields = cartridge.fields;
	const jsxCount = fields.collections?.jsx_components?.length;
	return {
		name: fields.name ?? '',
		shortDescription: fields.shortDescription ?? '',
		description: fields.description ?? '',
		characterPrompt: fields.characterPrompt ?? '',
		firstMessage: fields.firstMessage ?? '',
		...(fields.alternativeGreetings
			? {
					alternativeGreetings: fields.alternativeGreetings.map((item) =>
						typeof item === 'string'
							? { content: item }
							: {
									...(item.title !== undefined ? { title: item.title } : {}),
									content: item.content,
									...(item.suggestedReplies ? { suggestedReplies: [...item.suggestedReplies] } : {}),
								},
					),
				}
			: {}),
		...(fields.tags ? { tags: fields.tags } : {}),
		...(fields.isNsfw !== undefined ? { isNsfw: fields.isNsfw } : {}),
		...(fields.userAlias !== undefined ? { userAlias: fields.userAlias } : {}),
		...(fields.exampleChats !== undefined ? { exampleChats: fields.exampleChats } : {}),
		...(fields.lorebooks ? { lorebooks: fields.lorebooks } : {}),
		...(fields.extraFields ? { extraFields: fields.extraFields } : {}),
		...(fields.collections ? { collections: fields.collections } : {}),
		sourcePlatform: cartridge.sourcePlatform,
		...(jsxCount && jsxCount > 0 ? { jsxComponentCount: jsxCount } : {}),
	};
}

function isStringRecord(value: unknown): value is Record<string, string | string[]> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
	return Object.entries(value).every(
		([key, item]) =>
			!FORBIDDEN_RECORD_KEYS.has(key) &&
			(typeof item === 'string' || (Array.isArray(item) && item.every((part) => typeof part === 'string'))),
	);
}

function copySafeStringRecord(value: Record<string, string | string[]>): Record<string, string | string[]> {
	const clean: Record<string, string | string[]> = {};
	for (const [key, item] of Object.entries(value)) {
		if (FORBIDDEN_RECORD_KEYS.has(key)) continue;
		clean[key] = Array.isArray(item) ? [...item] : item;
	}
	return clean;
}

function copySafeCollections(value: unknown): ExtensionCollections {
	const clean: ExtensionCollections = {};
	if (!value || typeof value !== 'object' || Array.isArray(value)) return clean;
	for (const [key, rawList] of Object.entries(value)) {
		if (Object.keys(clean).length >= MAX_COLLECTION_KEYS) break;
		if (!COLLECTION_KEY_PATTERN.test(key) || FORBIDDEN_RECORD_KEYS.has(key) || !Array.isArray(rawList)) continue;
		const items: ExtensionCollectionItem[] = [];
		for (const rawItem of rawList.slice(0, MAX_COLLECTION_ITEMS)) {
			if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) continue;
			const item: ExtensionCollectionItem = {};
			let hasNonEmpty = false;
			for (const [fieldKey, fieldVal] of Object.entries(rawItem)) {
				if (Object.keys(item).length >= MAX_COLLECTION_ITEM_FIELDS) break;
				if (!COLLECTION_KEY_PATTERN.test(fieldKey) || FORBIDDEN_RECORD_KEYS.has(fieldKey) || typeof fieldVal !== 'string') {
					continue;
				}
				item[fieldKey] = fieldVal;
				if (fieldVal.length > 0) hasNonEmpty = true;
			}
			if (hasNonEmpty) items.push(item);
		}
		if (items.length > 0) clean[key] = items;
	}
	return clean;
}

function parseCollectionsRecord(value: unknown): ExtensionCollections | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const clean = copySafeCollections(value);
	return clean;
}

function safeSourceUrl(raw: unknown): string | undefined {
	if (typeof raw !== 'string' || !raw.trim()) return undefined;
	try {
		const parsed = new URL(raw);
		return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? raw : undefined;
	} catch {
		return undefined;
	}
}

/** Normalizes copy/autofill URLs to scheme + host + pathname so query secrets and hashes never persist. */
export function normalizeActivityWebsite(raw: unknown): string | null {
	if (typeof raw !== 'string' || !raw.trim()) return null;
	try {
		const parsed = new URL(raw.trim());
		if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
		const path = parsed.pathname === '/' ? '' : parsed.pathname;
		return `${parsed.origin}${path}`;
	} catch {
		return null;
	}
}

function appendWebsiteList(existing: readonly string[] | undefined, rawUrl: unknown): string[] | undefined {
	const base = existing ? [...existing] : [];
	const normalized = normalizeActivityWebsite(rawUrl);
	if (!normalized) return base.length > 0 ? base : undefined;
	const deduped = [normalized, ...base.filter((item) => item !== normalized)].slice(0, MAX_ITEM_WEBSITES);
	return deduped;
}

function sanitizePersonaData(raw: unknown): PersonaData | undefined {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
	const rec = raw as Record<string, unknown>;
	if (typeof rec.personaName !== 'string') return undefined;
	const tags = isStringArray(rec.tags) ? rec.tags.map((t) => t.trim()).filter(Boolean) : undefined;
	return {
		personaName: rec.personaName,
		...(typeof rec.appearance === 'string' && rec.appearance ? { appearance: rec.appearance } : {}),
		...(typeof rec.personality === 'string' && rec.personality ? { personality: rec.personality } : {}),
		...(typeof rec.background === 'string' && rec.background ? { background: rec.background } : {}),
		...(typeof rec.extra === 'string' && rec.extra ? { extra: rec.extra } : {}),
		...(tags?.length ? { tags } : {}),
	};
}

function sanitizeUserNoteData(raw: unknown): UserNoteData | undefined {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
	const rec = raw as Record<string, unknown>;
	if (typeof rec.title !== 'string' || typeof rec.content !== 'string') return undefined;
	const applyScope: UserNoteScope | undefined = rec.applyScope === 'keyword' ? 'keyword' : rec.applyScope === 'always' ? 'always' : undefined;
	const keywords = isStringArray(rec.keywords) ? rec.keywords.map((k) => k.trim()).filter(Boolean) : undefined;
	const tags = isStringArray(rec.tags) ? rec.tags.map((t) => t.trim()).filter(Boolean) : undefined;
	return {
		title: rec.title,
		content: rec.content,
		...(applyScope ? { applyScope } : {}),
		...(keywords?.length ? { keywords } : {}),
		...(tags?.length ? { tags } : {}),
	};
}

function sanitizeWebsites(raw: unknown): string[] | undefined {
	if (!Array.isArray(raw)) return undefined;
	const seen = new Set<string>();
	const out: string[] = [];
	for (const entry of raw) {
		const norm = normalizeActivityWebsite(entry);
		if (!norm || seen.has(norm)) continue;
		seen.add(norm);
		out.push(norm);
		if (out.length >= MAX_ITEM_WEBSITES) break;
	}
	return out.length > 0 ? out : undefined;
}

function sanitizeRevisions(raw: unknown): VaultItemRevision[] | undefined {
	if (!Array.isArray(raw)) return undefined;
	const out: VaultItemRevision[] = [];
	for (const entry of raw) {
		if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
		const r = entry as Record<string, unknown>;
		if (typeof r.id !== 'string' || !VAULT_ID_PATTERN.test(r.id)) continue;
		if (typeof r.updatedAt !== 'string' || Number.isNaN(Date.parse(r.updatedAt))) continue;
		if (typeof r.summary !== 'string') continue;
		if (!r.snapshot || typeof r.snapshot !== 'object' || Array.isArray(r.snapshot)) continue;
		const snap = r.snapshot as Record<string, unknown>;
		if (typeof snap.name !== 'string') continue;
		const kind: VaultItemKind = VALID_ITEM_KINDS.has(snap.kind as VaultItemKind) ? (snap.kind as VaultItemKind) : 'cartridge';
		const fields = snap.fields !== undefined ? parseImportedFields(snap.fields) : undefined;
		const customFields = sanitizeCustomFields(snap.customFields);
		const persona = snap.persona !== undefined ? sanitizePersonaData(snap.persona) : undefined;
		const usernote = snap.usernote !== undefined ? sanitizeUserNoteData(snap.usernote) : undefined;
		out.push({
			id: r.id,
			updatedAt: r.updatedAt,
			summary: r.summary,
			snapshot: {
				name: snap.name,
				kind,
				...(typeof snap.vaultId === 'string' && VAULT_ID_PATTERN.test(snap.vaultId) ? { vaultId: snap.vaultId } : {}),
				...(fields ? { fields } : {}),
				...(customFields ? { customFields } : {}),
				...(persona ? { persona } : {}),
				...(usernote ? { usernote } : {}),
			},
		});
		if (out.length >= MAX_REVISIONS_PER_ITEM) break;
	}
	return out.length > 0 ? out : undefined;
}

function sanitizeVaultFolder(raw: unknown): LocalVaultFolder | null {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
	const r = raw as Record<string, unknown>;
	if (typeof r.id !== 'string' || !VAULT_ID_PATTERN.test(r.id) || r.id === TRASH_VAULT_ID) return null;
	if (typeof r.name !== 'string' || !r.name.trim()) return null;
	const color: VaultFolderColor = VALID_FOLDER_COLORS.has(r.color as VaultFolderColor)
		? (r.color as VaultFolderColor)
		: 'sage';
	const createdAt = typeof r.createdAt === 'string' && !Number.isNaN(Date.parse(r.createdAt)) ? r.createdAt : new Date(0).toISOString();
	const updatedAt = typeof r.updatedAt === 'string' && !Number.isNaN(Date.parse(r.updatedAt)) ? r.updatedAt : createdAt;
	return { id: r.id, name: r.name.trim(), color, createdAt, updatedAt };
}

function snapshotRevision(cartridge: LocalCartridge, id: string, summary: string): VaultItemRevision {
	const kind = itemKind(cartridge);
	return {
		id,
		updatedAt: cartridge.updatedAt,
		summary,
		snapshot: {
			name: cartridge.name,
			kind,
			...(cartridge.vaultId ? { vaultId: cartridge.vaultId } : {}),
			...(kind === 'cartridge' ? { fields: mergeCapturedFields({}, cartridge.fields) } : {}),
			...(cartridge.customFields?.length ? { customFields: cartridge.customFields.map(cloneCustomField) } : {}),
			...(kind === 'persona' && cartridge.persona ? { persona: { ...cartridge.persona } } : {}),
			...(kind === 'usernote' && cartridge.usernote ? { usernote: { ...cartridge.usernote } } : {}),
		},
	};
}

function prependRevision(existing: LocalCartridge, id: string, summary: string): VaultItemRevision[] {
	const next = snapshotRevision(existing, id, summary);
	return [next, ...(existing.revisions ?? [])].slice(0, MAX_REVISIONS_PER_ITEM);
}

function isStringArray(value: unknown): value is string[] {
	return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function parseImportGreetings(value: unknown): ExtensionImportAlternativeGreeting[] | null {
	if (!Array.isArray(value)) return null;
	const out: ExtensionImportAlternativeGreeting[] = [];
	for (const item of value) {
		if (typeof item === 'string') {
			out.push(item);
			continue;
		}
		if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
		const rec = item as Record<string, unknown>;
		if (typeof rec.content !== 'string') return null;
		if (rec.title !== undefined && typeof rec.title !== 'string') return null;
		if (rec.suggestedReplies !== undefined && !isStringArray(rec.suggestedReplies)) return null;
		out.push({
			...(typeof rec.title === 'string' ? { title: rec.title } : {}),
			content: rec.content,
			...(Array.isArray(rec.suggestedReplies) ? { suggestedReplies: [...rec.suggestedReplies] } : {}),
		});
	}
	return out;
}

function parseLorebookList(value: unknown): ExtensionCartridgeImportFields['lorebooks'] | null {
	if (!Array.isArray(value)) return null;
	const books: NonNullable<ExtensionCartridgeImportFields['lorebooks']> = [];
	for (const book of value) {
		if (!book || typeof book !== 'object' || Array.isArray(book)) return null;
		const record = book as Record<string, unknown>;
		if (typeof record.title !== 'string' || !Array.isArray(record.entries)) return null;
		const entries: NonNullable<ExtensionCartridgeImportFields['lorebooks']>[number]['entries'] = [];
		for (const entry of record.entries) {
			if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
			const e = entry as Record<string, unknown>;
			if (typeof e.title !== 'string' || typeof e.content !== 'string' || !isStringArray(e.keywords)) return null;
			if (e.isAlwaysOn !== undefined && typeof e.isAlwaysOn !== 'boolean') return null;
			if (e.isEnabled !== undefined && typeof e.isEnabled !== 'boolean') return null;
			entries.push({
				title: e.title,
				content: e.content,
				keywords: [...e.keywords],
				...(e.isAlwaysOn !== undefined ? { isAlwaysOn: e.isAlwaysOn } : {}),
				...(e.isEnabled !== undefined ? { isEnabled: e.isEnabled } : {}),
			});
		}
		books.push({ title: record.title, entries });
	}
	return books;
}

/** Only the known field shapes survive an import file; anything else in it is dropped. */
function parseImportedFields(value: unknown): ExtensionCartridgeImportFields | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const raw = value as Record<string, unknown>;
	const fields: ExtensionCartridgeImportFields = {};
	for (const key of ['name', 'shortDescription', 'description', 'characterPrompt', 'firstMessage', 'userAlias', 'exampleChats'] as const) {
		const item = raw[key];
		if (typeof item === 'string') fields[key] = item;
	}
	if (isStringArray(raw.tags)) fields.tags = [...raw.tags];
	if (raw.alternativeGreetings !== undefined) {
		const greetings = parseImportGreetings(raw.alternativeGreetings);
		if (greetings) fields.alternativeGreetings = greetings;
	}
	if (typeof raw.isNsfw === 'boolean') fields.isNsfw = raw.isNsfw;
	if (raw.lorebooks !== undefined) {
		const lorebooks = parseLorebookList(raw.lorebooks);
		if (!lorebooks) return null;
		fields.lorebooks = lorebooks;
	}
	if (isStringRecord(raw.extraFields)) fields.extraFields = copySafeStringRecord(raw.extraFields);
	if (raw.collections !== undefined) {
		const collections = parseCollectionsRecord(raw.collections);
		if (collections && Object.keys(collections).length > 0) fields.collections = collections;
	}
	return fields;
}

const SOURCES: readonly CartridgeSource[] = [...EXTENSION_PLATFORM_IDS, 'unknown'];

function parseImportedCartridge(value: unknown): LocalCartridge | null {
	if (!value || typeof value !== 'object') return null;
	const raw = value as Record<string, unknown>;
	const kind: VaultItemKind | undefined = VALID_ITEM_KINDS.has(raw.kind as VaultItemKind) ? (raw.kind as VaultItemKind) : undefined;
	const rawFields = kind === 'persona' || kind === 'usernote' ? (raw.fields ?? {}) : raw.fields;
	const fields = parseImportedFields(rawFields);
	if (!fields || typeof raw.id !== 'string' || !VAULT_ID_PATTERN.test(raw.id)) return null;
	if (raw.plutoAppId !== undefined && (typeof raw.plutoAppId !== 'string' || !VAULT_ID_PATTERN.test(raw.plutoAppId))) {
		return null;
	}
	const source = SOURCES.find((item) => item === raw.sourcePlatform) ?? 'unknown';
	const stamp = (input: unknown): string | null =>
		typeof input === 'string' && !Number.isNaN(Date.parse(input)) ? input : null;
	const createdAt = stamp(raw.createdAt);
	const updatedAt = stamp(raw.updatedAt) ?? createdAt;
	if (!createdAt || !updatedAt) return null;
	const sourceUrl = safeSourceUrl(raw.sourceUrl);
	const syncedHash =
		typeof raw.plutoAppId === 'string' && typeof raw.syncedHash === 'string' && /^[0-9a-f]{64}$/.test(raw.syncedHash)
			? raw.syncedHash
			: undefined;
	const vaultId =
		typeof raw.vaultId === 'string' && VAULT_ID_PATTERN.test(raw.vaultId) && raw.vaultId !== TRASH_VAULT_ID
			? raw.vaultId
			: undefined;
	const trashedAt = stamp(raw.trashedAt);
	const lastAutofillAt = stamp(raw.lastAutofillAt);
	const websites = sanitizeWebsites(raw.websites);
	const persona = sanitizePersonaData(raw.persona);
	const usernote = sanitizeUserNoteData(raw.usernote);
	const revisions = sanitizeRevisions(raw.revisions);
	const customFields = sanitizeCustomFields(raw.customFields);
	if (kind === 'persona' && !persona) return null;
	if (kind === 'usernote' && !usernote) return null;

	return {
		id: raw.id,
		name: typeof raw.name === 'string' && raw.name.trim() ? raw.name : (fields.name ?? UNNAMED),
		...(kind && kind !== 'cartridge' ? { kind } : {}),
		...(vaultId && vaultId !== DEFAULT_VAULT_ID ? { vaultId } : {}),
		...(trashedAt ? { trashedAt } : {}),
		...(raw.pinned === true ? { pinned: true } : {}),
		createdAt,
		updatedAt,
		...(lastAutofillAt ? { lastAutofillAt } : {}),
		...(websites ? { websites } : {}),
		sourcePlatform: source,
		...(sourceUrl ? { sourceUrl } : {}),
		fields,
		...(customFields ? { customFields } : {}),
		...(persona ? { persona } : {}),
		...(usernote ? { usernote } : {}),
		...(revisions ? { revisions } : {}),
		...(typeof raw.plutoAppId === 'string' ? { plutoAppId: raw.plutoAppId } : {}),
		...(syncedHash ? { syncedHash } : {}),
	};
}

export class LocalVault {
	private readonly now: () => Date;
	private readonly newId: () => string;
	private writeChain: Promise<unknown> = Promise.resolve();

	constructor(
		private readonly storage: VaultStorage,
		options: LocalVaultOptions = {},
	) {
		this.now = options.now ?? (() => new Date());
		this.newId = options.newId ?? (() => crypto.randomUUID());
	}

	async list(): Promise<LocalCartridgeSummary[]> {
		const stored = await this.storage.get(VAULT_INDEX_KEY);
		const index = stored[VAULT_INDEX_KEY];
		if (!Array.isArray(index)) return [];
		return sortPinnedFirst(index.filter(isValidSummaryRecord), (a, b) => b.updatedAt.localeCompare(a.updatedAt));
	}

	async get(id: string): Promise<LocalCartridge | null> {
		if (!VAULT_ID_PATTERN.test(id)) return null;
		const key = `${VAULT_ITEM_PREFIX}${id}`;
		const stored = await this.storage.get(key);
		const item = stored[key];
		return isValidStoredCartridge(item, id) ? item : null;
	}

	private runExclusive<T>(fn: () => Promise<T>): Promise<T> {
		const next = this.writeChain.then(fn, fn);
		this.writeChain = next.catch(() => undefined);
		return next;
	}

	async listFolders(): Promise<LocalVaultFolder[]> {
		const raw = (await this.storage.get(VAULT_FOLDERS_KEY))[VAULT_FOLDERS_KEY];
		const custom = Array.isArray(raw)
			? raw.map(sanitizeVaultFolder).filter((item): item is LocalVaultFolder => Boolean(item))
			: [];
		if (custom.some((folder) => folder.id === DEFAULT_VAULT_ID)) {
			return custom;
		}
		const epoch = new Date(0).toISOString();
		return [
			{
				id: DEFAULT_VAULT_ID,
				name: DEFAULT_VAULT_NAME,
				color: 'sage',
				createdAt: epoch,
				updatedAt: epoch,
			},
			...custom,
		];
	}

	async createFolder(name: string, color: VaultFolderColor = 'coral'): Promise<LocalVaultFolder> {
		return this.runExclusive(async () => {
			const trimmed = name.trim();
			if (!trimmed) throw new VaultError('보관함 이름을 입력해 주세요.');
			const safeColor: VaultFolderColor = VALID_FOLDER_COLORS.has(color) ? color : 'coral';
			const folders = await this.listFolders();
			if (folders.length >= MAX_VAULT_FOLDERS) {
				throw new VaultError('보관함을 더 이상 추가할 수 없어요.');
			}
			const stamp = this.now().toISOString();
			const folder: LocalVaultFolder = {
				id: `v_${this.newId()}`,
				name: trimmed.slice(0, 48),
				color: safeColor,
				createdAt: stamp,
				updatedAt: stamp,
			};
			const custom = folders.filter((f) => f.id !== DEFAULT_VAULT_ID);
			await this.storage.set({ [VAULT_FOLDERS_KEY]: [...custom, folder] });
			return folder;
		});
	}

	async renameFolder(id: string, name: string): Promise<LocalVaultFolder> {
		return this.runExclusive(async () => {
			if (id === TRASH_VAULT_ID) throw new VaultError('휴지통 이름은 바꿀 수 없어요.');
			const trimmed = name.trim();
			if (!trimmed) throw new VaultError('보관함 이름을 입력해 주세요.');
			const folders = await this.listFolders();
			const idx = folders.findIndex((f) => f.id === id);
			if (idx < 0) throw new VaultError('보관함을 찾지 못했어요.');
			const stamp = this.now().toISOString();
			const updated: LocalVaultFolder = { ...folders[idx]!, name: trimmed.slice(0, 48), updatedAt: stamp };
			const next = [...folders];
			next[idx] = updated;
			const custom =
				id === DEFAULT_VAULT_ID
					? next
					: next.filter((f) => f.id !== DEFAULT_VAULT_ID || f.updatedAt !== new Date(0).toISOString());
			await this.storage.set({ [VAULT_FOLDERS_KEY]: custom });
			return updated;
		});
	}

	async deleteFolder(id: string): Promise<LocalVaultFolder[]> {
		return this.runExclusive(async () => {
			if (id === DEFAULT_VAULT_ID || id === TRASH_VAULT_ID) {
				throw new VaultError('기본 보관함은 삭제할 수 없어요.');
			}
			const folders = await this.listFolders();
			const remaining = folders.filter((f) => f.id !== id);
			const custom = remaining.filter(
				(f) => f.id !== DEFAULT_VAULT_ID || f.updatedAt !== new Date(0).toISOString(),
			);
			const index = await this.list();
			const affectedIds = index.filter((item) => item.vaultId === id).map((item) => item.id);
			if (affectedIds.length > 0) {
				const rawMap = await this.storage.get(affectedIds.map((sid) => `${VAULT_ITEM_PREFIX}${sid}`));
				const updates: LocalCartridge[] = [];
				for (const sid of affectedIds) {
					const raw = rawMap[`${VAULT_ITEM_PREFIX}${sid}`];
					if (isValidStoredCartridge(raw, sid)) {
						const { vaultId: _oldVault, ...rest } = raw;
						updates.push(rest);
					}
				}
				if (updates.length > 0) await this.writeAll(updates);
			}
			await this.storage.set({ [VAULT_FOLDERS_KEY]: custom });
			return remaining;
		});
	}

	/**
	 * Saves what Save read from a form: into `cartridgeId` when given (merged field by field), else as a new cartridge.
	 * Always writes, whatever the soft limits say.
	 */
	async saveCapture(
		payload: ExtensionCartridgeImportPayload,
		cartridgeId?: string,
		options?: { vaultId?: string },
	): Promise<VaultWriteResult> {
		return this.runExclusive(async () => {
			const stamp = this.now().toISOString();
			const existing = cartridgeId ? await this.get(cartridgeId) : null;
			if (cartridgeId && !existing) throw new VaultError('저장할 카트리지를 찾지 못했어요.');

			let cartridge: LocalCartridge;
			if (existing) {
				const allowEmptyCollectionDelete =
					existing.sourcePlatform === payload.sourcePlatform && payload.sourcePlatform !== 'unknown';
				const nextFields = mergeCapturedFields(existing.fields, payload.fields, { allowEmptyCollectionDelete });
				const deletedSet = new Set(existing.deletedCollections ?? []);
				for (const [key, rawList] of Object.entries(payload.fields.collections ?? {})) {
					if (!COLLECTION_KEY_PATTERN.test(key) || FORBIDDEN_RECORD_KEYS.has(key) || !Array.isArray(rawList)) continue;
					if (nextFields.collections?.[key]?.length) {
						deletedSet.delete(key);
					} else if (allowEmptyCollectionDelete && rawList.length === 0 && existing.fields.collections?.[key]?.length) {
						deletedSet.add(key);
					}
				}
				const { deletedCollections: _prevDeleted, ...restExisting } = existing;
				const nextDeleted = deletedSet.size > 0 ? Array.from(deletedSet).sort() : undefined;
				const nextWebsites = appendWebsiteList(existing.websites, payload.sourceUrl);
				const revisions = prependRevision(existing, this.newId(), '페이지 캡처 업데이트');
				cartridge = {
					...restExisting,
					updatedAt: stamp,
					fields: nextFields,
					revisions,
					...(nextWebsites ? { websites: nextWebsites } : {}),
					...(nextDeleted ? { deletedCollections: nextDeleted } : {}),
					...(hasText(payload.fields.name) && existing.name === (existing.fields.name ?? UNNAMED)
						? { name: payload.fields.name }
						: {}),
				};
			} else {
				const safeVaultId =
					options?.vaultId && VAULT_ID_PATTERN.test(options.vaultId) && options.vaultId !== DEFAULT_VAULT_ID && options.vaultId !== TRASH_VAULT_ID
						? options.vaultId
						: undefined;
				const websites = appendWebsiteList(undefined, payload.sourceUrl);
				cartridge = {
					id: this.newId(),
					name: hasText(payload.fields.name) ? payload.fields.name : UNNAMED,
					...(safeVaultId ? { vaultId: safeVaultId } : {}),
					createdAt: stamp,
					updatedAt: stamp,
					...(websites ? { websites } : {}),
					sourcePlatform: payload.sourcePlatform,
					...(payload.sourceUrl ? { sourceUrl: payload.sourceUrl } : {}),
					fields: mergeCapturedFields({}, payload.fields),
				};
			}
			const index = await this.writeAll([cartridge]);
			return { cartridge, created: !existing, usage: usageOf(index) };
		});
	}

	async saveManualItem(input: ManualItemInput): Promise<VaultWriteResult> {
		return this.runExclusive(async () => {
			const stamp = this.now().toISOString();
			const existing = input.id ? await this.get(input.id) : null;
			if (input.id && !existing) throw new VaultError(input.base ? MANUAL_CONFLICT : '수정할 항목을 찾지 못했어요.');
			if (input.base && existing) input = mergeManual(input, existing, input.base);

			const targetVaultId =
				input.vaultId && VAULT_ID_PATTERN.test(input.vaultId) && input.vaultId !== DEFAULT_VAULT_ID && input.vaultId !== TRASH_VAULT_ID
					? input.vaultId
					: undefined;

			let item: LocalCartridge;
			if (input.kind === 'persona') {
				const persona = sanitizePersonaData(input.persona);
				if (!persona || !persona.personaName.trim()) {
					throw new VaultError('페르소나 이름을 입력해 주세요.');
				}
				const nextName = (input.name ?? persona.personaName).trim() || '이름 없는 페르소나';
				const websites = appendWebsiteList(existing?.websites, input.website);
				if (existing) {
					const revisions = prependRevision(existing, this.newId(), '페르소나 수정');
					const { vaultId: _prevV, ...restExisting } = existing;
					item = {
						...restExisting,
						kind: 'persona',
						...(targetVaultId ? { vaultId: targetVaultId } : {}),
						name: nextName,
						updatedAt: stamp,
						persona,
						revisions,
						...(websites ? { websites } : {}),
					};
				} else {
					item = {
						id: this.newId(),
						kind: 'persona',
						...(targetVaultId ? { vaultId: targetVaultId } : {}),
						name: nextName,
						createdAt: stamp,
						updatedAt: stamp,
						...(websites ? { websites } : {}),
						sourcePlatform: 'unknown',
						fields: {},
						persona,
					};
				}
			} else {
				const usernote = sanitizeUserNoteData(input.usernote);
				if (!usernote || (!usernote.title.trim() && !usernote.content.trim())) {
					throw new VaultError('유저 노트 제목 또는 내용을 입력해 주세요.');
				}
				const nextName = (input.name ?? usernote.title).trim() || '이름 없는 유저 노트';
				const websites = appendWebsiteList(existing?.websites, input.website);
				if (existing) {
					const revisions = prependRevision(existing, this.newId(), '유저 노트 수정');
					const { vaultId: _prevV, ...restExisting } = existing;
					item = {
						...restExisting,
						kind: 'usernote',
						...(targetVaultId ? { vaultId: targetVaultId } : {}),
						name: nextName,
						updatedAt: stamp,
						usernote,
						revisions,
						...(websites ? { websites } : {}),
					};
				} else {
					item = {
						id: this.newId(),
						kind: 'usernote',
						...(targetVaultId ? { vaultId: targetVaultId } : {}),
						name: nextName,
						createdAt: stamp,
						updatedAt: stamp,
						...(websites ? { websites } : {}),
						sourcePlatform: 'unknown',
						fields: {},
						usernote,
					};
				}
			}

			const index = await this.writeAll([item]);
			return { cartridge: item, created: !existing, usage: usageOf(index) };
		});
	}

	/**
	 * Replaces the local cartridge's stored fields from a canonical Pluto Pull snapshot (instead of merging over stale
	 * local fields that were deleted or cleared on Pluto).
	 */
	async replaceFromPluto(payload: ExtensionCartridgeImportPayload, cartridgeId?: string): Promise<VaultWriteResult> {
		return this.runExclusive(async () => {
			const stamp = this.now().toISOString();
			const existing = cartridgeId ? await this.get(cartridgeId) : null;
			if (cartridgeId && !existing) throw new VaultError('저장할 카트리지를 찾지 못했어요.');

			const replacedFields = mergeCapturedFields({}, payload.fields);
			const nextName = hasText(payload.fields.name) ? payload.fields.name : (existing?.name ?? UNNAMED);
			const cartridge: LocalCartridge = existing
				? (() => {
						const { deletedCollections: _deleted, ...restExisting } = existing;
						return {
							...restExisting,
							name: nextName,
							updatedAt: stamp,
							fields: replacedFields,
						};
					})()
				: {
						id: this.newId(),
						name: nextName,
						createdAt: stamp,
						updatedAt: stamp,
						sourcePlatform: payload.sourcePlatform,
						...(payload.sourceUrl ? { sourceUrl: payload.sourceUrl } : {}),
						fields: replacedFields,
					};
			const index = await this.writeAll([cartridge]);
			return { cartridge, created: !existing, usage: usageOf(index) };
		});
	}

	async rename(id: string, name: string): Promise<LocalCartridge> {
		return this.runExclusive(async () => {
			const existing = await this.get(id);
			if (!existing) throw new VaultError('카트리지를 찾지 못했어요.');
			if (!name.trim()) throw new VaultError('이름을 입력해 주세요.');
			const revisions = prependRevision(existing, this.newId(), '이름 변경');
			const cartridge = { ...existing, name, updatedAt: this.now().toISOString(), revisions };
			await this.writeAll([cartridge]);
			return cartridge;
		});
	}

	/** Writes the content editor's draft (cartridgeEdit.applyDraft) as one revision; the sync fingerprint then reads changed. */
	async updateCartridge(id: string, draft: CartridgeDraft): Promise<LocalCartridge> {
		return this.runExclusive(async () => {
			const existing = await this.get(id);
			if (!existing || itemKind(existing) !== 'cartridge') throw new VaultError('카트리지를 찾지 못했어요.');
			if (!draft.name.trim()) throw new VaultError('이름을 입력해 주세요.');
			const revisions = prependRevision(existing, this.newId(), '카트리지 수정');
			const cartridge = { ...applyDraft(existing, draft), updatedAt: this.now().toISOString(), revisions };
			await this.writeAll([cartridge]);
			return cartridge;
		});
	}

	/** Copies an item under a new id (duplicateCartridge) with one 복제 revision; the original is not touched. */
	async duplicate(id: string): Promise<VaultWriteResult> {
		return this.runExclusive(async () => {
			const existing = await this.get(id);
			if (!existing || isTrashedItem(existing)) throw new VaultError('복제할 항목을 찾지 못했어요.');
			const copy = duplicateCartridge(existing, this.newId(), this.now().toISOString());
			const cartridge = { ...copy, revisions: [snapshotRevision(copy, this.newId(), DUPLICATE_REVISION_SUMMARY)] };
			const index = await this.writeAll([cartridge]);
			return { cartridge, created: true, usage: usageOf(index) };
		});
	}

	async setPinned(id: string, pinned: boolean): Promise<LocalCartridge> {
		return this.runExclusive(async () => {
			const existing = await this.get(id);
			if (!existing) throw new VaultError('항목을 찾지 못했어요.');
			const next = withPinned(existing, pinned);
			await this.writeAll([next]);
			return next;
		});
	}

	async moveToVault(id: string, vaultId: string): Promise<LocalCartridge> {
		return this.runExclusive(async () => {
			const existing = await this.get(id);
			if (!existing) throw new VaultError('항목을 찾지 못했어요.');
			if (vaultId === TRASH_VAULT_ID) {
				return this.trashUnsafe(existing);
			}
			const { vaultId: _prevVault, trashedAt: _trashed, ...rest } = existing;
			const safeVault =
				vaultId && VAULT_ID_PATTERN.test(vaultId) && vaultId !== DEFAULT_VAULT_ID ? vaultId : undefined;
			const next: LocalCartridge = {
				...rest,
				...(safeVault ? { vaultId: safeVault } : {}),
				updatedAt: this.now().toISOString(),
			};
			await this.writeAll([next]);
			return next;
		});
	}

	private async trashUnsafe(existing: LocalCartridge): Promise<LocalCartridge> {
		const next: LocalCartridge = {
			...existing,
			trashedAt: this.now().toISOString(),
		};
		await this.writeAll([next]);
		return next;
	}

	async trash(id: string): Promise<LocalCartridge> {
		return this.runExclusive(async () => {
			const existing = await this.get(id);
			if (!existing) throw new VaultError('항목을 찾지 못했어요.');
			return this.trashUnsafe(existing);
		});
	}

	async restore(id: string): Promise<LocalCartridge> {
		return this.runExclusive(async () => {
			const existing = await this.get(id);
			if (!existing) throw new VaultError('항목을 찾지 못했어요.');
			const { trashedAt: _trashed, ...rest } = existing;
			await this.writeAll([rest]);
			return rest;
		});
	}

	/** Records website provenance and/or lastAutofillAt without changing updatedAt or creating an edit revision. */
	async recordActivity(id: string, options: { website?: string; autofill?: boolean }): Promise<LocalCartridge | null> {
		return this.runExclusive(async () => {
			const existing = await this.get(id);
			if (!existing) return null;
			const nextWebsites = options.website ? appendWebsiteList(existing.websites, options.website) : existing.websites;
			const nextAutofillAt = options.autofill ? this.now().toISOString() : existing.lastAutofillAt;
			const changedWebsite =
				nextWebsites !== undefined &&
				JSON.stringify(nextWebsites) !== JSON.stringify(existing.websites ?? null);
			const changedAutofill = Boolean(options.autofill && nextAutofillAt !== existing.lastAutofillAt);
			if (!changedWebsite && !changedAutofill) return existing;
			const updated: LocalCartridge = {
				...existing,
				...(nextWebsites?.length ? { websites: nextWebsites } : {}),
				...(nextAutofillAt ? { lastAutofillAt: nextAutofillAt } : {}),
			};
			await this.writeAll([updated]);
			return updated;
		});
	}

	async restoreRevision(id: string, revisionId: string): Promise<LocalCartridge> {
		return this.runExclusive(async () => {
			const existing = await this.get(id);
			if (!existing) throw new VaultError('항목을 찾지 못했어요.');
			const rev = existing.revisions?.find((r) => r.id === revisionId);
			if (!rev) throw new VaultError('복원할 기록을 찾지 못했어요.');
			const stamp = this.now().toISOString();
			const revisions = prependRevision(existing, this.newId(), '이전 버전으로 복원');
			const {
				trashedAt: _trashed,
				fields: _prevFields,
				customFields: _prevCustom,
				persona: _prevPersona,
				usernote: _prevNote,
				...rest
			} = existing;
			const snap = rev.snapshot;
			const next: LocalCartridge = {
				...rest,
				name: snap.name,
				...(snap.kind !== 'cartridge' ? { kind: snap.kind } : {}),
				...(snap.vaultId && snap.vaultId !== DEFAULT_VAULT_ID ? { vaultId: snap.vaultId } : {}),
				updatedAt: stamp,
				fields: snap.fields ? mergeCapturedFields({}, snap.fields) : {},
				...(snap.customFields?.length ? { customFields: snap.customFields.map(cloneCustomField) } : {}),
				...(snap.persona ? { persona: { ...snap.persona } } : {}),
				...(snap.usernote ? { usernote: { ...snap.usernote } } : {}),
				revisions,
			};
			await this.writeAll([next]);
			return next;
		});
	}

	/** Records the Pluto character a cartridge now lives in (and synced content hash, or null to clear), keeping 1-to-1 plutoAppId ownership. */
	async linkToPluto(
		id: string,
		plutoAppId: string,
		syncedHash?: string | null,
		options?: { clearDeletedCollections?: boolean | readonly string[] },
	): Promise<LocalCartridge> {
		return this.runExclusive(async () => {
			const existing = await this.get(id);
			if (!existing) throw new VaultError('카트리지를 찾지 못했어요.');
			const index = await this.list();
			const siblingIds = index.filter((item) => item.id !== id && item.plutoAppId === plutoAppId).map((item) => item.id);
			const unlinkedSiblings: LocalCartridge[] = [];
			if (siblingIds.length > 0) {
				const siblingStore = await this.storage.get(siblingIds.map((sid) => `${VAULT_ITEM_PREFIX}${sid}`));
				for (const sid of siblingIds) {
					const raw = siblingStore[`${VAULT_ITEM_PREFIX}${sid}`];
					if (isValidStoredCartridge(raw, sid)) {
						unlinkedSiblings.push(stripSyncLink(raw));
					}
				}
			}
			const { syncedHash: prevHash, deletedCollections: prevDeleted, ...rest } = existing;
			const clearOpt = options?.clearDeletedCollections;
			let keepDeleted: string[] | undefined;
			if (clearOpt === true) {
				keepDeleted = undefined;
			} else if (Array.isArray(clearOpt)) {
				const cleared = new Set(clearOpt);
				const remaining = (prevDeleted ?? []).filter((k) => !cleared.has(k));
				keepDeleted = remaining.length > 0 ? remaining : undefined;
			} else {
				keepDeleted = prevDeleted?.length ? prevDeleted : undefined;
			}
			// If newer deletions were queued while this sync was in flight, clear syncedHash so the next sync sends them.
			const nextHash =
				keepDeleted?.length && Array.isArray(clearOpt)
					? undefined
					: syncedHash === null
						? undefined
						: (syncedHash ?? prevHash);
			const cartridge: LocalCartridge = {
				...rest,
				...(keepDeleted ? { deletedCollections: keepDeleted } : {}),
				plutoAppId,
				...(nextHash ? { syncedHash: nextHash } : {}),
			};
			await this.writeAll([...unlinkedSiblings, cartridge]);
			return cartridge;
		});
	}

	async remove(id: string): Promise<boolean> {
		return this.runExclusive(async () => {
			const index = await this.list();
			if (!index.some((item) => item.id === id)) return false;
			await this.storage.remove(`${VAULT_ITEM_PREFIX}${id}`);
			await this.storage.set({ [VAULT_INDEX_KEY]: index.filter((item) => item.id !== id) });
			return true;
		});
	}

	async exportAll(): Promise<VaultExport> {
		const index = await this.list();
		const keys = index.map((item) => `${VAULT_ITEM_PREFIX}${item.id}`);
		const stored = keys.length ? await this.storage.get(keys) : {};
		const cartridges = keys
			.map((key) => stored[key])
			.filter((item): item is LocalCartridge => Boolean(item && typeof item === 'object'));
		const rawFolders = (await this.storage.get(VAULT_FOLDERS_KEY))[VAULT_FOLDERS_KEY];
		const folders = Array.isArray(rawFolders)
			? rawFolders.map(sanitizeVaultFolder).filter((f): f is LocalVaultFolder => Boolean(f))
			: [];
		return {
			format: VAULT_EXPORT_FORMAT,
			version: VAULT_EXPORT_VERSION,
			exportedAt: this.now().toISOString(),
			cartridges,
			...(folders.length > 0 ? { folders } : {}),
		};
	}

	/**
	 * Restores a backup made by exportAll. Identical cartridges are skipped; a different cartridge under an id the vault
	 * already uses is kept as a new cartridge, so an import never overwrites local work.
	 */
	async importAll(text: string): Promise<VaultImportResult> {
		if (new TextEncoder().encode(text).length > MAX_IMPORT_JSON_BYTES) {
			throw new VaultError('백업 파일 크기가 너무 커서 가져올 수 없어요.');
		}
		let parsed: unknown;
		try {
			parsed = JSON.parse(text);
		} catch {
			throw new VaultError('백업 파일을 읽지 못했어요.');
		}
		const record = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
		if (!record || record.format !== VAULT_EXPORT_FORMAT || !Array.isArray(record.cartridges)) {
			throw new VaultError('플루토 카트리지 백업 파일이 아니에요.');
		}
		if (typeof record.version !== 'number' || record.version > VAULT_EXPORT_VERSION) {
			throw new VaultError('더 새 버전의 확장에서 만든 백업이에요. 확장을 업데이트한 뒤 다시 가져와 주세요.');
		}

		if (record.cartridges.length > MAX_IMPORT_CARTRIDGES) {
			throw new VaultError('백업 파일에 담긴 카트리지가 너무 많아요.');
		}

		const incoming = record.cartridges.map(parseImportedCartridge);
		if (incoming.some((item) => item === null)) throw new VaultError('백업 파일의 카트리지 형식이 올바르지 않아요.');
		const incomingFolders = Array.isArray(record.folders)
			? record.folders.map(sanitizeVaultFolder).filter((f): f is LocalVaultFolder => Boolean(f))
			: [];

		return this.runExclusive(async () => {
			if (incomingFolders.length > 0) {
				const rawExistingFolders = (await this.storage.get(VAULT_FOLDERS_KEY))[VAULT_FOLDERS_KEY];
				const existingFolders = Array.isArray(rawExistingFolders)
					? rawExistingFolders.map(sanitizeVaultFolder).filter((f): f is LocalVaultFolder => Boolean(f))
					: [];
				const byFolderId = new Map(existingFolders.map((f) => [f.id, f]));
				for (const folder of incomingFolders) {
					if (!byFolderId.has(folder.id) && byFolderId.size < MAX_VAULT_FOLDERS) {
						byFolderId.set(folder.id, folder);
					}
				}
				await this.storage.set({ [VAULT_FOLDERS_KEY]: Array.from(byFolderId.values()) });
			}
			const parsedList = incoming as LocalCartridge[];
			const keys = Array.from(new Set(parsedList.map((item) => `${VAULT_ITEM_PREFIX}${item.id}`)));
			const existingStore = keys.length ? await this.storage.get(keys) : {};
			const writes: LocalCartridge[] = [];
			let renamed = 0;
			let unchanged = 0;
			for (const cartridge of parsedList) {
				const rawExisting = existingStore[`${VAULT_ITEM_PREFIX}${cartridge.id}`];
				const existing = isValidStoredCartridge(rawExisting, cartridge.id) ? rawExisting : null;
				if (
					existing &&
					JSON.stringify(canonicalJson(stripSyncLink(existing))) === JSON.stringify(canonicalJson(stripSyncLink(cartridge)))
				) {
					unchanged += 1;
					continue;
				}
				// Untrusted backup files never inherit plutoAppId/syncedHash so syncing cannot overwrite an existing Pluto character (P1-4).
				const safeCartridge = stripSyncLink(cartridge);
				if (existing || writes.some((item) => item.id === safeCartridge.id)) {
					renamed += 1;
					writes.push({ ...safeCartridge, id: this.newId() });
				} else {
					writes.push(safeCartridge);
				}
			}
			const index = writes.length ? await this.writeAll(writes) : await this.list();
			return { imported: writes.length, renamed, unchanged, usage: usageOf(index) };
		});
	}

	async usage(): Promise<VaultUsage> {
		return usageOf(await this.list());
	}

	private async writeAll(cartridges: LocalCartridge[]): Promise<LocalCartridgeSummary[]> {
		const index = await this.list();
		const byId = new Map(index.map((item) => [item.id, item]));
		const items: Record<string, unknown> = {};
		for (const cartridge of cartridges) {
			items[`${VAULT_ITEM_PREFIX}${cartridge.id}`] = cartridge;
			byId.set(cartridge.id, summarize(cartridge));
		}
		const nextIndex = Array.from(byId.values());
		// Items first, index last: an interrupted write leaves an unlisted item, never a listed one that is missing.
		await this.storage.set(items);
		await this.storage.set({ [VAULT_INDEX_KEY]: nextIndex });
		return nextIndex;
	}
}
