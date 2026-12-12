/**
 * Per-domain local persistence for creator-corrected auto-detect field mappings.
 * Stored strictly inside the extension browser (chrome.storage.local), never sent externally.
 */

import { AUTO_DETECT_SLOTS, type AutoDetectSlotChoice } from './koreanAutoDetect';
import type { StorageLike } from './platformMaps';
import { isPlutoHost } from './plutoOrigin';

export const AUTO_DETECT_MAPPINGS_KEY = 'pluto_auto_detect_mappings_v1';
export const MAX_AUTO_DETECT_SCOPES = 100;
export const FORM_MAPPING_EXPORT_FORMAT = 'pluto-cartridge-form-mappings';
export const FORM_MAPPING_EXPORT_VERSION = 1;
export const MAX_FORM_MAPPING_IMPORT_BYTES = 256 * 1024;
export const MAX_SLOTS_PER_SCOPE = 50;

export interface DomainAutoDetectRecord {
	slots: Record<string, AutoDetectSlotChoice>;
	updatedAt: string;
}

export type AutoDetectMappingsMap = Record<string, DomainAutoDetectRecord>;
export type AutoDetectSlotsByScope = Record<string, Record<string, AutoDetectSlotChoice>>;

export interface FormMappingProfileBundle {
	format: typeof FORM_MAPPING_EXPORT_FORMAT;
	version: typeof FORM_MAPPING_EXPORT_VERSION;
	exportedAt: string;
	mappings: AutoDetectMappingsMap;
}

export interface AutoDetectImportResult {
	importedScopes: number;
	importedFields: number;
	totalScopes: number;
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const NUMERIC_SEGMENT_RE = /^\d+$/;
const UUID_SEGMENT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ID_TOKEN_SEGMENT_RE = /^[a-z0-9_-]{12,}$/i;
const VALID_SCOPE_HOST_RE =
	/^(?:localhost|[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+)$/;
const SPLIT_FIRST_PARTY_HOST = 'thesplit.ai';

function isValidSlotChoice(value: unknown): value is AutoDetectSlotChoice {
	return value === 'skip' || (typeof value === 'string' && (AUTO_DETECT_SLOTS as readonly string[]).includes(value));
}

function isDynamicIdSegment(seg: string): boolean {
	if (NUMERIC_SEGMENT_RE.test(seg) || UUID_SEGMENT_RE.test(seg)) return true;
	return ID_TOKEN_SEGMENT_RE.test(seg) && /\d/.test(seg);
}

/**
 * Normalizes an authoring page URL into a stable domain + route pattern scope
 * (e.g. `example.kr/character/edit/*`) so mappings carry over across character IDs.
 */
export function autoDetectScopeKey(url: string): string | null {
	try {
		const parsed = new URL(url);
		if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
		const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
		if (!host) return null;
		const segments = parsed.pathname
			.split('/')
			.filter(Boolean)
			.map((seg) => (isDynamicIdSegment(seg) ? '*' : seg));
		const normPath = segments.length > 0 ? `/${segments.join('/')}` : '/';
		return `${host}${normPath}`;
	} catch {
		return null;
	}
}

export function autoDetectDisplayName(url: string): string {
	try {
		const host = new URL(url).hostname.toLowerCase().replace(/^www\./, '');
		return host || '이 사이트';
	} catch {
		return '이 사이트';
	}
}

function sanitizeSlots(raw: unknown): Record<string, AutoDetectSlotChoice> {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
	const clean: Record<string, AutoDetectSlotChoice> = {};
	for (const [k, v] of Object.entries(raw)) {
		if (!k || FORBIDDEN_KEYS.has(k) || !isValidSlotChoice(v)) continue;
		clean[k] = v;
	}
	return clean;
}

export async function loadAutoDetectMappings(storage: StorageLike): Promise<AutoDetectMappingsMap> {
	const stored = await storage.get(AUTO_DETECT_MAPPINGS_KEY);
	const raw = stored[AUTO_DETECT_MAPPINGS_KEY];
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};

	const clean: AutoDetectMappingsMap = {};
	for (const [scope, rec] of Object.entries(raw)) {
		if (!scope || FORBIDDEN_KEYS.has(scope) || !rec || typeof rec !== 'object' || Array.isArray(rec)) continue;
		const record = rec as Partial<DomainAutoDetectRecord>;
		const slots = sanitizeSlots(record.slots);
		if (Object.keys(slots).length === 0) continue;
		clean[scope] = {
			slots,
			updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : new Date(0).toISOString(),
		};
	}
	return clean;
}

export function toSlotsByScope(mappings: AutoDetectMappingsMap): AutoDetectSlotsByScope {
	const out: AutoDetectSlotsByScope = {};
	for (const [scope, rec] of Object.entries(mappings)) {
		out[scope] = rec.slots;
	}
	return out;
}

function enforceScopeLimit(mappings: AutoDetectMappingsMap): AutoDetectMappingsMap {
	const entries = Object.entries(mappings);
	if (entries.length <= MAX_AUTO_DETECT_SCOPES) return mappings;
	entries.sort((a, b) => Date.parse(b[1].updatedAt) - Date.parse(a[1].updatedAt));
	return Object.fromEntries(entries.slice(0, MAX_AUTO_DETECT_SCOPES));
}

export async function saveDomainAutoDetectSlot(
	storage: StorageLike,
	scope: string,
	fingerprint: string,
	slot: AutoDetectSlotChoice,
	now: () => number = Date.now,
): Promise<AutoDetectMappingsMap> {
	if (!scope || FORBIDDEN_KEYS.has(scope) || !fingerprint || FORBIDDEN_KEYS.has(fingerprint)) {
		return loadAutoDetectMappings(storage);
	}
	const existing = await loadAutoDetectMappings(storage);
	const prevSlots = { ...(existing[scope]?.slots ?? {}) };
	// Keep 1:1 uniqueness across user-pinned slots on the same page scope.
	if (slot !== 'skip') {
		for (const [fp, chosen] of Object.entries(prevSlots)) {
			if (fp !== fingerprint && chosen === slot) delete prevSlots[fp];
		}
	}
	prevSlots[fingerprint] = slot;

	const next: AutoDetectMappingsMap = enforceScopeLimit({
		...existing,
		[scope]: {
			slots: prevSlots,
			updatedAt: new Date(now()).toISOString(),
		},
	});
	await storage.set({ [AUTO_DETECT_MAPPINGS_KEY]: next });
	return next;
}

export async function resetDomainAutoDetectScope(storage: StorageLike, scope: string): Promise<AutoDetectMappingsMap> {
	const existing = await loadAutoDetectMappings(storage);
	if (!Object.hasOwn(existing, scope)) return existing;
	const next = { ...existing };
	delete next[scope];
	await storage.set({ [AUTO_DETECT_MAPPINGS_KEY]: next });
	return next;
}

function isFirstPartyProtectedHost(host: string): boolean {
	return isPlutoHost(host) || host === SPLIT_FIRST_PARTY_HOST || host.endsWith(`.${SPLIT_FIRST_PARTY_HOST}`);
}

/**
 * Validates and normalizes an imported domain+path scope string (e.g. `site.example/char/*`).
 * Rejects URLs, queries, fragments, prototype-pollution keys, invalid hosts, and first-party Pluto/Split domains.
 */
export function normalizeImportedScope(raw: string): string | null {
	if (typeof raw !== 'string') return null;
	const trimmed = raw.trim();
	if (!trimmed || trimmed.length > 200 || FORBIDDEN_KEYS.has(trimmed)) return null;
	if (/\s/.test(trimmed) || trimmed.includes('://') || trimmed.includes('?') || trimmed.includes('#')) {
		return null;
	}
	const slashIdx = trimmed.indexOf('/');
	const rawHost = slashIdx >= 0 ? trimmed.slice(0, slashIdx) : trimmed;
	const rawPath = slashIdx >= 0 ? trimmed.slice(slashIdx) : '/';
	const host = rawHost.toLowerCase().replace(/^www\./, '');
	if (!host || FORBIDDEN_KEYS.has(host) || !VALID_SCOPE_HOST_RE.test(host) || isFirstPartyProtectedHost(host)) {
		return null;
	}
	const segments: string[] = [];
	for (const seg of rawPath.split('/').filter(Boolean)) {
		if (seg === '.' || seg === '..' || FORBIDDEN_KEYS.has(seg)) return null;
		segments.push(isDynamicIdSegment(seg) ? '*' : seg);
	}
	const normPath = segments.length > 0 ? `/${segments.join('/')}` : '/';
	return `${host}${normPath}`;
}

export async function exportAutoDetectMappings(
	storage: StorageLike,
	options?: { scope?: string; now?: () => number },
): Promise<{ json: string; scopeCount: number }> {
	const now = options?.now ?? Date.now;
	const all = await loadAutoDetectMappings(storage);
	const scoped: AutoDetectMappingsMap = {};
	if (options?.scope) {
		if (Object.hasOwn(all, options.scope)) {
			scoped[options.scope] = all[options.scope]!;
		}
	} else {
		for (const [k, v] of Object.entries(all)) {
			scoped[k] = v;
		}
	}
	const bundle: FormMappingProfileBundle = {
		format: FORM_MAPPING_EXPORT_FORMAT,
		version: FORM_MAPPING_EXPORT_VERSION,
		exportedAt: new Date(now()).toISOString(),
		mappings: scoped,
	};
	return {
		json: JSON.stringify(bundle, null, 2),
		scopeCount: Object.keys(scoped).length,
	};
}

function utf8ByteLength(text: string): number {
	return typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(text).byteLength : text.length * 3;
}

function sanitizeImportedScopeSlots(rawSlots: Record<string, unknown>): Record<string, AutoDetectSlotChoice> {
	const clean: Record<string, AutoDetectSlotChoice> = {};
	let count = 0;
	for (const [rawFp, rawChoice] of Object.entries(rawSlots)) {
		if (count >= MAX_SLOTS_PER_SCOPE) break;
		const fp = rawFp.trim();
		if (!fp || fp.length > 160 || FORBIDDEN_KEYS.has(fp) || !isValidSlotChoice(rawChoice)) continue;
		if (rawChoice !== 'skip') {
			for (const [existingFp, existingSlot] of Object.entries(clean)) {
				if (existingFp !== fp && existingSlot === rawChoice) {
					delete clean[existingFp];
				}
			}
		}
		if (!Object.hasOwn(clean, fp)) count += 1;
		clean[fp] = rawChoice;
	}
	return clean;
}

export async function importAutoDetectMappings(
	storage: StorageLike,
	rawText: string,
	now: () => number = Date.now,
): Promise<AutoDetectImportResult> {
	if (typeof rawText !== 'string' || utf8ByteLength(rawText) > MAX_FORM_MAPPING_IMPORT_BYTES) {
		throw new Error('폼 매핑 파일 크기가 256KB 제한을 넘었어요.');
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(rawText);
	} catch {
		throw new Error('유효한 JSON 파일이 아니에요.');
	}
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		throw new Error('Pluto Cartridge 폼 매핑 JSON 형식이 아니에요.');
	}
	const bundle = parsed as Partial<FormMappingProfileBundle>;
	if (
		bundle.format !== FORM_MAPPING_EXPORT_FORMAT ||
		bundle.version !== FORM_MAPPING_EXPORT_VERSION ||
		!bundle.mappings ||
		typeof bundle.mappings !== 'object' ||
		Array.isArray(bundle.mappings)
	) {
		throw new Error('지원하지 않는 폼 매핑 파일 형식이나 버전이에요.');
	}

	const importedTimestamp = new Date(now()).toISOString();
	const imported: AutoDetectMappingsMap = {};
	let importedFields = 0;

	for (const [rawScope, rawRec] of Object.entries(bundle.mappings)) {
		const normScope = normalizeImportedScope(rawScope);
		if (!normScope || !rawRec || typeof rawRec !== 'object' || Array.isArray(rawRec)) continue;
		const recSlots = (rawRec as Partial<DomainAutoDetectRecord>).slots;
		if (!recSlots || typeof recSlots !== 'object' || Array.isArray(recSlots)) continue;
		const slots = sanitizeImportedScopeSlots(recSlots as Record<string, unknown>);
		const fieldCount = Object.keys(slots).length;
		if (fieldCount === 0) continue;
		imported[normScope] = { slots, updatedAt: importedTimestamp };
		importedFields += fieldCount;
	}

	const importedScopes = Object.keys(imported).length;
	if (importedScopes === 0) {
		throw new Error('가져올 수 있는 유효한 폼 매핑이 없어요.');
	}

	const existing = await loadAutoDetectMappings(storage);
	const merged = enforceScopeLimit({ ...existing, ...imported });
	await storage.set({ [AUTO_DETECT_MAPPINGS_KEY]: merged });

	return {
		importedScopes,
		importedFields,
		totalScopes: Object.keys(merged).length,
	};
}
