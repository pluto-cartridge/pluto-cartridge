/**
 * What the save prompt's three parts say. The page stages what its form holds after the site's save press and says
 * when to ask; the background decides and, to ask, hands the page a one-time pass for the prompt frame. The frame (an
 * extension page the site cannot read) gets the name and summary by that pass and sends the creator's answer back.
 * The page never learns which cartridge an update would go into.
 */
import type { ToastTheme } from './pageTheme';
import type { ExtensionCartridgeImportPayload } from './types';

/** `chrome.runtime.connect` name of the prompt frame's port. */
export const INLINE_SAVE_PORT = 'pluto-inline-save';
/** The prompt frame's page (web-accessible, like the list's). */
export const INLINE_SAVE_PAGE = 'inline-save.html';
/** The prompt card's width. */
export const SAVE_PROMPT_WIDTH = 340;
/** Room around the card inside its frame for the shadow. */
export const SAVE_FRAME_PAD = 10;
/** Distance from the viewport's top and right edges. */
export const SAVE_PROMPT_INSET = 16;
/** The frame's address: the pass, then the page's theme (theming only; the pass is what lets the frame in). */
export function saveFrameHash(nonce: string, theme: ToastTheme): string {
	return `#${nonce}.${theme}`;
}

export function parseSaveFrameHash(hash: string): { nonce: string; theme: ToastTheme } | null {
	const match = /^#([\w-]+)\.(light|dark)$/.exec(hash);
	return match ? { nonce: match[1]!, theme: match[2] as ToastTheme } : null;
}

/** chrome.storage.local key of 열기's request `{ id, at }`: the panel it opens shows that cartridge. */
export const OPEN_ITEM_PREF = 'pluto_ui_open_item_v1';

/** Largest staged form the background takes (characters of JSON). */
export const STAGE_MAX_CHARS = 2_000_000;

export type SaveFromPage =
	| { type: 'save-direct'; id: number; payload: ExtensionCartridgeImportPayload | null }
	| { type: 'save-stage'; payload: ExtensionCartridgeImportPayload }
	/** The form went away or a moment passed since the press: ask now. */
	| { type: 'save-commit' }
	/** Esc on the page, or the page took the prompt away. */
	| { type: 'save-close'; id: number };

export const PANEL_ERROR = '열지 못했어요. 브라우저의 확장 아이콘을 눌러 주세요.';
export const CONNECTION_ERROR = '연결이 끊겼어요. 페이지를 새로고침해 주세요.';

export type SaveToPage =
	| { type: 'save-read' | 'save-refresh'; id: number }
	| { type: 'save-notice'; id: number; text: string }
	/** Show the prompt frame with this one-time pass. */
	| { type: 'save-session'; id: number; nonce: string }
	| { type: 'save-size'; id: number; height: number }
	/** The prompt is done (answered, dismissed or timed out): take the frame away. */
	| { type: 'save-closed'; id: number };

export type SaveMode = 'new' | 'update';

export type SaveToFrame =
	| {
			type: 'save-init';
			name: string;
			summary: string;
			/** Set when a cartridge of this name was kept from this site: how many of its fields the page changed. */
			update: { name: string; changed: number } | null;
			windowId: number | null;
	  }
	| { type: 'saved'; ok: true }
	| { type: 'saved'; ok: false; error: string };

export type SaveFromFrame =
	| { type: 'hello'; nonce: string }
	| { type: 'size'; height: number }
	| { type: 'save'; name: string; mode: SaveMode }
	| { type: 'later' }
	| { type: 'never' }
	/** 열기 after saving: the side panel opens on the saved cartridge; `opened` when the frame already opened it. */
	| { type: 'open'; opened: boolean }
	/** Timed out or Esc. */
	| { type: 'close' };

function record(value: unknown): Record<string, unknown> | null {
	return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function isHeight(value: unknown): value is number {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 2000;
}

function isPayload(value: unknown): value is ExtensionCartridgeImportPayload {
	const payload = record(value);
	if (!payload || typeof payload.sourcePlatform !== 'string' || !record(payload.fields)) return false;
	if (payload.sourceUrl !== undefined && typeof payload.sourceUrl !== 'string') return false;
	try {
		return JSON.stringify(payload).length <= STAGE_MAX_CHARS;
	} catch {
		return false;
	}
}

export function isSaveFromPage(value: unknown): value is SaveFromPage {
	const msg = record(value);
	if (!msg) return false;
	switch (msg.type) {
		case 'save-direct':
			return Number.isSafeInteger(msg.id) && (msg.payload === null || isPayload(msg.payload));
		case 'save-stage':
			return isPayload(msg.payload);
		case 'save-commit':
			return true;
		case 'save-close':
			return typeof msg.id === 'number';
		default:
			return false;
	}
}

export function isSaveToPage(value: unknown): value is SaveToPage {
	const msg = record(value);
	if (!msg || typeof msg.id !== 'number') return false;
	switch (msg.type) {
		case 'save-read':
		case 'save-refresh':
			return true;
		case 'save-notice':
			return typeof msg.text === 'string';
		case 'save-session':
			return typeof msg.nonce === 'string';
		case 'save-size':
			return isHeight(msg.height);
		case 'save-closed':
			return true;
		default:
			return false;
	}
}

export function isSaveToFrame(value: unknown): value is SaveToFrame {
	const msg = record(value);
	if (!msg) return false;
	if (msg.type === 'saved') return msg.ok === true || (msg.ok === false && typeof msg.error === 'string');
	if (msg.type !== 'save-init') return false;
	const update = msg.update === null ? null : record(msg.update);
	return (
		typeof msg.name === 'string' &&
		typeof msg.summary === 'string' &&
		(msg.update === null || (update !== null && typeof update.name === 'string' && typeof update.changed === 'number')) &&
		(msg.windowId === null || typeof msg.windowId === 'number')
	);
}

export function isSaveFromFrame(value: unknown): value is SaveFromFrame {
	const msg = record(value);
	if (!msg) return false;
	switch (msg.type) {
		case 'hello':
			return typeof msg.nonce === 'string';
		case 'size':
			return isHeight(msg.height);
		case 'save':
			return typeof msg.name === 'string' && msg.name.length <= 200 && (msg.mode === 'new' || msg.mode === 'update');
		case 'open':
			return typeof msg.opened === 'boolean';
		case 'later':
		case 'never':
		case 'close':
			return true;
		default:
			return false;
	}
}
