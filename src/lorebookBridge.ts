/**
 * The extension side of the `split-studio/1` page bridge. A lorebook is a list editor, not one input the engine can set,
 * so Split Studio exposes its entries through DOM events instead:
 *
 * - While the editor is mounted the page sets `data-pluto-bridge="split-studio/1"` on `<html>`.
 * - Requests and responses are `pluto-cartridge:request` / `pluto-cartridge:response` CustomEvents on `document`. Their
 *   `detail` is always a JSON string: objects do not cross the extension's isolated world reliably.
 * - A write only changes a new work's unsaved list (`draft`); a saved work answers `saved_work` and keeps its entries,
 *   because the creator, not the extension, presses the button that reaches the server.
 * - No answer within 1,500 ms means no bridge.
 */
import { tabsForUrl } from './domEngine';
import { entriesMissingFromPage } from './lorebookIdentity';
import type {
	ExtensionCharacterSpec,
	ExtensionLorebookEntry,
	FieldSelectorRule,
	LorebookEditor,
	LorebookFillMode,
	LorebookFillResult,
	LorebookLimits,
	PageLorebook,
	PlatformFormMap,
} from './types';

export const BRIDGE_TIMEOUT_MS = 1_500;
export const BRIDGE_REQUEST_EVENT = 'pluto-cartridge:request';
export const BRIDGE_RESPONSE_EVENT = 'pluto-cartridge:response';
export const MAX_BRIDGE_RESPONSE_CHARS = 2_000_000;
export const MAX_BRIDGE_ENTRIES = 500;
const BRIDGE_ATTRIBUTE = 'data-pluto-bridge';

export interface BridgeEntry {
	title: string;
	content: string;
	keywords: string[];
	enabled: boolean;
	alwaysOn: boolean;
}

export type BridgeRequest =
	| { op: 'lorebook.read' }
	| { op: 'lorebook.write'; entries: BridgeEntry[]; mode: 'append' | 'replace' };

export interface BridgeSkip {
	index: number;
	reason: 'invalid' | 'over_limit';
}

export interface BridgeResponse {
	id: string;
	ok: boolean;
	editor: LorebookEditor;
	/** The page's list after the request. */
	entries: BridgeEntry[];
	/** Writes only: the list before, for undo. */
	previous?: BridgeEntry[];
	applied?: number;
	skipped?: BridgeSkip[];
	limits: LorebookLimits;
	reason?: 'saved_work' | 'invalid_request' | 'not_ready';
}

export interface LorebookBridge {
	/** The bridge contract the page announces right now, or null. */
	protocol(): string | null;
	/** One request; null when the page does not answer in time. */
	send(request: BridgeRequest): Promise<BridgeResponse | null>;
}

/** The part of `document` the bridge uses. */
export interface BridgeDocument {
	documentElement: { getAttribute(name: string): string | null };
	addEventListener(type: string, listener: (event: Event) => void): void;
	removeEventListener(type: string, listener: (event: Event) => void): void;
	dispatchEvent(event: Event): boolean;
}

export interface DomBridgeOptions {
	/** Builds a request event; in a page, `new CustomEvent(type, { detail })`. */
	createEvent(type: string, detail: string): Event;
	timeoutMs?: number;
	newId?: () => string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
	return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function parseEntry(value: unknown): BridgeEntry | null {
	if (!isRecord(value)) return null;
	const { title, content, keywords, enabled, alwaysOn } = value;
	if (typeof title !== 'string' || typeof content !== 'string') return null;
	if (!Array.isArray(keywords) || !keywords.every((keyword) => typeof keyword === 'string')) return null;
	if (typeof enabled !== 'boolean' || typeof alwaysOn !== 'boolean') return null;
	return { title, content, keywords: [...keywords], enabled, alwaysOn };
}

function parseEntries(value: unknown): BridgeEntry[] | null {
	if (!Array.isArray(value)) return null;
	const entries: BridgeEntry[] = [];
	for (const item of value) {
		const entry = parseEntry(item);
		if (!entry) return null;
		entries.push(entry);
	}
	return entries;
}

function parseLimits(value: unknown): LorebookLimits | null {
	if (!isRecord(value)) return null;
	const { maxEntries, maxContentChars, maxKeywords } = value;
	if (!isCount(maxEntries) || !isCount(maxContentChars) || !isCount(maxKeywords)) return null;
	return { maxEntries, maxContentChars, maxKeywords };
}

function parseSkips(value: unknown): BridgeSkip[] | null {
	if (!Array.isArray(value)) return null;
	const skips: BridgeSkip[] = [];
	for (const item of value) {
		if (!isRecord(item) || !isCount(item.index) || (item.reason !== 'invalid' && item.reason !== 'over_limit')) return null;
		skips.push({ index: item.index, reason: item.reason });
	}
	return skips;
}

const FAILURE_REASONS: ReadonlySet<unknown> = new Set(['saved_work', 'invalid_request', 'not_ready']);

/** A response `detail` in the contract's exact shape, or null (anything else is ignored, never evaluated). */
export function parseBridgeResponse(detail: unknown): BridgeResponse | null {
	if (typeof detail !== 'string' || detail.length > MAX_BRIDGE_RESPONSE_CHARS) return null;
	let raw: unknown;
	try {
		raw = JSON.parse(detail);
	} catch {
		return null;
	}
	if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.ok !== 'boolean') return null;
	if (raw.editor !== 'draft' && raw.editor !== 'saved') return null;
	const entries = parseEntries(raw.entries);
	const limits = parseLimits(raw.limits);
	if (!entries || !limits) return null;
	const entryCap = Math.min(limits.maxEntries || MAX_BRIDGE_ENTRIES, MAX_BRIDGE_ENTRIES);
	if (entries.length > entryCap) return null;
	const response: BridgeResponse = { id: raw.id, ok: raw.ok, editor: raw.editor, entries, limits };
	if (raw.previous !== undefined) {
		const previous = parseEntries(raw.previous);
		if (!previous || previous.length > MAX_BRIDGE_ENTRIES) return null;
		response.previous = previous;
	}
	if (raw.applied !== undefined) {
		if (!isCount(raw.applied)) return null;
		response.applied = raw.applied;
	}
	if (raw.skipped !== undefined) {
		const skipped = parseSkips(raw.skipped);
		if (!skipped) return null;
		response.skipped = skipped;
	}
	if (raw.reason !== undefined) {
		if (!FAILURE_REASONS.has(raw.reason)) return null;
		response.reason = raw.reason as BridgeResponse['reason'];
	}
	return response;
}

function eventDetail(event: Event): unknown {
	return 'detail' in event ? event.detail : undefined;
}

/** The bridge over a page's `document`: one listener per request, removed on the answer or the timeout. */
export function domLorebookBridge(doc: BridgeDocument, options: DomBridgeOptions): LorebookBridge {
	const timeoutMs = options.timeoutMs ?? BRIDGE_TIMEOUT_MS;
	const newId = options.newId ?? (() => crypto.randomUUID());
	return {
		protocol: () => doc.documentElement.getAttribute(BRIDGE_ATTRIBUTE),
		send(request) {
			const id = newId();
			return new Promise((resolve) => {
				const finish = (response: BridgeResponse | null) => {
					clearTimeout(timer);
					doc.removeEventListener(BRIDGE_RESPONSE_EVENT, onResponse);
					resolve(response);
				};
				const onResponse = (event: Event) => {
					const response = parseBridgeResponse(eventDetail(event));
					if (response?.id === id) finish(response);
				};
				const timer = setTimeout(() => finish(null), timeoutMs);
				doc.addEventListener(BRIDGE_RESPONSE_EVENT, onResponse);
				doc.dispatchEvent(options.createEvent(BRIDGE_REQUEST_EVENT, JSON.stringify({ id, ...request })));
			});
		},
	};
}

/** A cartridge entry as the bridge takes it; a missing flag keeps Pluto's default (enabled, keyword-triggered). */
export function entryToBridge(entry: ExtensionLorebookEntry): BridgeEntry {
	return {
		title: entry.title,
		content: entry.content,
		keywords: [...entry.keywords],
		enabled: entry.isEnabled ?? true,
		alwaysOn: entry.isAlwaysOn ?? false,
	};
}

/** A page entry as the cartridge keeps it, both flags written out. */
export function entryFromBridge(entry: BridgeEntry): ExtensionLorebookEntry {
	return {
		title: entry.title,
		content: entry.content,
		keywords: [...entry.keywords],
		isEnabled: entry.enabled,
		isAlwaysOn: entry.alwaysOn,
	};
}

/** Every entry of every lorebook the cartridge holds, in order. */
export function cartridgeLorebookEntries(spec: ExtensionCharacterSpec): ExtensionLorebookEntry[] {
	return (spec.lorebooks ?? []).flatMap((book) => book.entries);
}

export function lorebookChars(entries: ReadonlyArray<{ content: string }>): number {
	return entries.reduce((sum, entry) => sum + entry.content.length, 0);
}

export function lorebookRule(map: PlatformFormMap, url?: string): FieldSelectorRule | null {
	return tabsForUrl(url, map)
		.flatMap((tab) => tab.fields)
		.find((rule) => rule.kind === 'lorebook') ?? null;
}

export interface PageLorebookRead {
	state: PageLorebook;
	entries: BridgeEntry[];
}

/** The page's lorebook through its bridge; null when the map has no lorebook field at all. */
export async function readPageLorebook(
	map: PlatformFormMap,
	bridge: LorebookBridge | undefined,
	url?: string,
): Promise<PageLorebookRead | null> {
	const rule = lorebookRule(map, url);
	if (!rule) return null;
	const response = rule.bridge && bridge?.protocol() === rule.bridge ? await bridge.send({ op: 'lorebook.read' }) : null;
	if (!response?.ok) return { state: { supported: false }, entries: [] };
	return {
		state: {
			supported: true,
			channel: 'bridge',
			editor: response.editor,
			count: response.entries.length,
			chars: lorebookChars(response.entries),
			limits: response.limits,
		},
		entries: response.entries,
	};
}

export interface LorebookWrite {
	result: LorebookFillResult;
	/** The page's list before the write, kept for undo; null when nothing was written. */
	previous: BridgeEntry[] | null;
}

/**
 * Writes the cartridge's entries into a new work's unsaved list. The page is read first, so a saved work (whose editor
 * saves straight to the server) never receives a write.
 */
export async function writePageLorebook(
	map: PlatformFormMap,
	bridge: LorebookBridge | undefined,
	entries: readonly ExtensionLorebookEntry[],
	mode: LorebookFillMode,
	url?: string,
): Promise<LorebookWrite> {
	const count = entries.length;
	if (mode === 'skip') return { result: { status: 'skipped', count }, previous: null };
	const read = await readPageLorebook(map, bridge, url);
	if (!bridge || !read?.state.supported || read.state.channel !== 'bridge') {
		return { result: { status: 'manual', reason: 'no_bridge', count }, previous: null };
	}
	if (read.state.editor === 'saved') return { result: { status: 'manual', reason: 'saved_work', count }, previous: null };
	const all = entries.map(entryToBridge);
	const { missing, present } = mode === 'append' ? entriesMissingFromPage(all, read.entries) : { missing: all, present: 0 };
	const presentPart = present > 0 ? { present } : {};
	if (missing.length === 0) {
		return { result: { status: 'written', mode, applied: 0, skipped: 0, ...presentPart }, previous: null };
	}
	const response = await bridge.send({ op: 'lorebook.write', entries: missing, mode });
	if (!response) return { result: { status: 'failed', count }, previous: null };
	if (!response.ok) {
		const result: LorebookFillResult =
			response.reason === 'saved_work' ? { status: 'manual', reason: 'saved_work', count } : { status: 'failed', count };
		return { result, previous: null };
	}
	const skipped = response.skipped?.length ?? 0;
	return {
		result: { status: 'written', mode, applied: response.applied ?? missing.length - skipped, skipped, ...presentPart },
		previous: response.previous ?? read.entries,
	};
}

/** Puts a page's list back as it was before a Fill (undo). */
export async function restorePageLorebook(bridge: LorebookBridge, previous: BridgeEntry[]): Promise<boolean> {
	const response = await bridge.send({ op: 'lorebook.write', entries: previous, mode: 'replace' });
	return response?.ok === true;
}
