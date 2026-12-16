/**
 * The background end of the in-page icon: one port per tab from the inline content script, accepted only from this
 * extension's own script in the top frame of a site that is on, and one from the list frame while the list is open.
 *
 * The page side asks for the config and for a list session; it never names a cartridge. The list frame (an extension
 * page) gets the rows and is let in once, by the session's single-use nonce, from a child frame of the same tab. A Fill
 * goes down the page port only after a choice in that frame or a request from the popup or side panel (INLINE_FILL).
 * On a lorebook editor the session runs in lorebook mode: the frame gets the cartridges that hold entries, and an
 * entry goes down the page port only inside the `lore-fill` that follows a choice of it, or of 모두 넣기.
 */
import type { InlineMenuAction } from './inlineList';
import {
	INLINE_LIST_PAGE,
	INLINE_LIST_PORT,
	INLINE_PAGE_PORT,
	isInlineFromList,
	isInlineFromPage,
	type InlineConfig,
	type InlineFillReport,
	type InlineFillScope,
	type InlineFillSource,
	type InlineFromList,
	type InlineFromPage,
	type InlineListField,
	type InlineListRow,
	type InlineLoreCartridge,
	type InlineLoreSignature,
	type InlineLoreTarget,
	type InlineToList,
	type InlineToPage,
} from './inlineProtocol';
import type { InlineSaveHub, SaveFramePort, SavePage } from './inlineSaveHub';
import { CONNECTION_ERROR, INLINE_SAVE_PORT, PANEL_ERROR } from './inlineSaveProtocol';
import { inlineOriginFromUrl, isInlineSiteActive, readInlineSettings, type InlineSettingsStorage } from './inlineSites';
import { localCartridgeToSpec, type LocalCartridge } from './localVault';
import { cartridgeLorebookEntries } from './lorebookBridge';

export interface InlinePortSender {
	id?: string;
	url?: string;
	frameId?: number;
	tab?: { id?: number; url?: string; windowId?: number };
}

export interface InlinePortLike {
	name: string;
	sender?: InlinePortSender;
	postMessage(message: InlineToPage | InlineToList): void;
	disconnect(): void;
	onMessage: { addListener(listener: (message: unknown) => void): void };
	onDisconnect: { addListener(listener: () => void): void };
}

export interface InlineHubDeps {
	runtimeId: string | undefined;
	storage: InlineSettingsStorage;
	/** Maps, saved auto-detect slots, the switch and the vault's size, read fresh for every page. */
	config(): Promise<InlineConfig>;
	vault: {
		get(id: string): Promise<LocalCartridge | null>;
		recordActivity(id: string, options: { website?: string; autofill?: boolean }): Promise<unknown>;
	};
	/** The list's rows for the box it opened on, in vault order. */
	rows(field: InlineListField, source: InlineFillSource, boxes?: import('./inlineProtocol').InlineBox[]): Promise<InlineListRow[]>;
	/** The lorebook list's cartridges, with the entries the page already holds marked. */
	loreRows(onPage: InlineLoreSignature[]): Promise<InlineLoreCartridge[]>;
	sites: {
		setAutoOpen(autoOpen: boolean): Promise<void>;
		setPaused(origin: string, paused: boolean): Promise<void>;
	};
	/** Opens the side panel (or the popup where Chrome has no side panel) for a window. */
	openPanel(windowId: number | null): Promise<void>;
	/** The save prompt's end (inlineSaveHub.ts); absent, pages' save messages are ignored. */
	save?: InlineSaveHub;
	/** A fresh unguessable list pass. */
	nonce?(): string;
	now?(): number;
	/** How long a page may take to answer a Fill. */
	fillTimeoutMs?: number;
}

export interface InlineFillRequest {
	tabId: number;
	cartridgeId: string;
	scope: InlineFillScope;
	fieldKey: string | null;
}

export type InlineFillResult = { ok: true; name: string; report: InlineFillReport } | { ok: false; error: string };

interface Pending {
	resolve(result: InlineFillResult): void;
	timer: ReturnType<typeof setTimeout>;
}

type ListOpen = Extract<InlineFromPage, { type: 'list-open' | 'lore-open' }>;

interface ListSession {
	id: number;
	nonce: string;
	open: ListOpen;
	frame: InlinePortLike | null;
	/** Ids of the rows the frame was sent: the only cartridges it may choose. */
	rowIds: Set<string>;
	/** Lorebook mode: per cartridge, the entries the frame may choose (not on the page yet). */
	choosable: Map<string, Set<number>>;
	/** Keys, queries and placement that came before the frame had its rows. */
	queued: InlineToList[];
	started: boolean;
	reading?: boolean;
}

interface TabPort {
	tabId: number;
	windowId: number | null;
	port: InlinePortLike;
	url: string;
	pending: Map<number, Pending>;
	/** The panel's lorebook hand-offs waiting for the page's answer. */
	focusing: Map<number, (ok: boolean) => void>;
	list: ListSession | null;
	/** When the creator last turned the site off from this tab's list; 되돌리기 is honoured shortly after. */
	pausedAt: number | null;
}

const FILL_TIMEOUT_MS = 20_000;
/** A frame that connects but does not show its pass in time is dropped. */
const LIST_HELLO_TIMEOUT_MS = 5_000;
/** How long after a pause from the list the page's 되돌리기 can turn the site back on. */
export const RESUME_WINDOW_MS = 120_000;

function randomNonce(): string {
	return crypto.randomUUID();
}

export class InlineHub {
	private readonly tabs = new Map<number, TabPort>();
	private nextFillId = 1;

	constructor(private readonly deps: InlineHubDeps) {}

	/** Takes a new port; true when it is the inline content script of a site that is on, or the list frame. */
	async accept(port: InlinePortLike): Promise<boolean> {
		if (port.name === INLINE_LIST_PORT) return this.acceptList(port);
		if (port.name === INLINE_SAVE_PORT) {
			if (this.deps.save) return this.deps.save.acceptFrame(port as unknown as SaveFramePort);
			port.disconnect();
			return false;
		}
		if (port.name !== INLINE_PAGE_PORT) return false;
		// The page says hello as soon as it connects; Chrome drops port messages nobody listens for, so listen now and
		// hold what arrives until the port is let in.
		let entry: TabPort | null = null;
		let closed = false;
		const early: unknown[] = [];
		port.onMessage.addListener((message) => {
			if (entry) void this.onPageMessage(entry, message);
			else early.push(message);
		});
		port.onDisconnect.addListener(() => {
			closed = true;
			if (entry && this.tabs.get(entry.tabId) === entry) this.drop(entry.tabId);
		});
		const sender = port.sender;
		const tabId = sender?.tab?.id;
		const url = sender?.url ?? sender?.tab?.url ?? '';
		const origin = inlineOriginFromUrl(url);
		const allowed =
			Boolean(this.deps.runtimeId) &&
			sender?.id === this.deps.runtimeId &&
			typeof tabId === 'number' &&
			sender?.frameId === 0 &&
			origin !== null &&
			isInlineSiteActive(await readInlineSettings(this.deps.storage), origin);
		if (!allowed || typeof tabId !== 'number') {
			port.disconnect();
			return false;
		}
		if (closed) return false;
		this.drop(tabId);
		const windowId = sender?.tab?.windowId;
		const accepted: TabPort = {
			tabId,
			windowId: typeof windowId === 'number' ? windowId : null,
			port,
			url,
			pending: new Map(),
			focusing: new Map(),
			list: null,
			pausedAt: null,
		};
		entry = accepted;
		this.tabs.set(tabId, accepted);
		for (const message of early.splice(0)) void this.onPageMessage(accepted, message);
		return true;
	}

	/** Whether a tab's page currently has the icon running. */
	has(tabId: number): boolean {
		return this.tabs.has(tabId);
	}

	/** Sends the latest config to every page (after the switch changes or the vault gains or loses a cartridge). */
	async refreshConfig(): Promise<void> {
		if (this.tabs.size === 0) return;
		const config = await this.deps.config();
		for (const entry of this.tabs.values()) entry.port.postMessage({ type: 'config', config });
	}

	async fill(request: InlineFillRequest): Promise<InlineFillResult> {
		const entry = this.tabs.get(request.tabId);
		if (!entry) return { ok: false, error: '이 탭에서는 칸 옆 아이콘이 꺼져 있어요.' };
		const cartridge = await this.deps.vault.get(request.cartridgeId);
		if (!cartridge) return { ok: false, error: '카트리지를 찾지 못했어요.' };
		const result = await this.send(entry, (id) => ({
			type: 'fill',
			id,
			spec: localCartridgeToSpec(cartridge),
			name: cartridge.name,
			scope: request.scope,
			fieldKey: request.fieldKey,
		}));
		if (result.ok && result.report.filled > 0) {
			await this.deps.vault.recordActivity(cartridge.id, { website: entry.url, autofill: true }).catch(() => null);
		}
		return result.ok ? { ...result, name: cartridge.name } : result;
	}

	/**
	 * The panel's lorebook helper on a tab whose icon is on: the page focuses its lorebook editor's first box and opens
	 * the lorebook list there. False when the page has no lorebook editor, or did not answer.
	 */
	async focusLorebook(tabId: number): Promise<boolean> {
		const entry = this.tabs.get(tabId);
		if (!entry) return false;
		const id = this.nextFillId++;
		return new Promise<boolean>((resolve) => {
			const timer = setTimeout(() => {
				entry.focusing.delete(id);
				resolve(false);
			}, this.deps.fillTimeoutMs ?? FILL_TIMEOUT_MS);
			entry.focusing.set(id, (ok) => {
				clearTimeout(timer);
				entry.focusing.delete(id);
				resolve(ok);
			});
			entry.port.postMessage({ type: 'lore-focus', id });
		});
	}

	/** Sends a Fill down the page port and waits for the page's result. */
	private send(entry: TabPort, message: (id: number) => InlineToPage): Promise<InlineFillResult> {
		const id = this.nextFillId++;
		return new Promise<InlineFillResult>((resolve) => {
			const timer = setTimeout(() => {
				entry.pending.delete(id);
				resolve({ ok: false, error: '페이지가 응답하지 않아요. 새로고침한 뒤 다시 눌러 주세요.' });
			}, this.deps.fillTimeoutMs ?? FILL_TIMEOUT_MS);
			entry.pending.set(id, {
				resolve: (value) => {
					clearTimeout(timer);
					resolve(value);
				},
				timer,
			});
			entry.port.postMessage(message(id));
		});
	}

	/** A lorebook Fill after a choice in the frame: one entry into the box's row or draft, or every entry (모두 넣기). */
	private async loreFill(entry: TabPort, cartridgeId: string, target: InlineLoreTarget, index: number | null): Promise<void> {
		const cartridge = await this.deps.vault.get(cartridgeId);
		if (!cartridge || this.tabs.get(entry.tabId) !== entry) return;
		const all = cartridgeLorebookEntries(localCartridgeToSpec(cartridge));
		const picked = index === null ? all : all.slice(index, index + 1);
		if (picked.length === 0) return;
		const result = await this.send(entry, (id) => ({ type: 'lore-fill', id, name: cartridge.name, entries: picked, target }));
		if (result.ok && result.report.filled > 0) {
			await this.deps.vault.recordActivity(cartridge.id, { website: entry.url, autofill: true }).catch(() => null);
		}
	}

	/**
	 * The list frame: this extension's list page in a child frame of a tab whose page port is open. Its first message
	 * must be the pass of that tab's open list; a pass works once.
	 */
	private acceptList(port: InlinePortLike): boolean {
		const sender = port.sender;
		const runtimeId = this.deps.runtimeId;
		const tabId = sender?.tab?.id;
		const allowed =
			Boolean(runtimeId) &&
			sender?.id === runtimeId &&
			typeof tabId === 'number' &&
			typeof sender?.frameId === 'number' &&
			sender.frameId > 0 &&
			isListPageUrl(sender.url, runtimeId);
		if (!allowed || typeof tabId !== 'number') {
			port.disconnect();
			return false;
		}
		let session: ListSession | null = null;
		const timer = setTimeout(() => {
			if (!session) port.disconnect();
		}, LIST_HELLO_TIMEOUT_MS);
		port.onMessage.addListener((message) => {
			if (!isInlineFromList(message)) return;
			if (session) {
				void this.onListMessage(tabId, session, message);
				return;
			}
			const entry = this.tabs.get(tabId);
			const list = entry?.list;
			if (message.type !== 'hello' || !entry || !list || list.frame || message.nonce !== list.nonce) {
				clearTimeout(timer);
				port.disconnect();
				return;
			}
			clearTimeout(timer);
			list.frame = port;
			list.nonce = '';
			session = list;
			void this.startList(entry, list);
		});
		port.onDisconnect.addListener(() => {
			clearTimeout(timer);
			const entry = this.tabs.get(tabId);
			if (session && entry?.list === session) {
				entry.list = null;
				entry.port.postMessage({ type: 'save-notice', id: session.id, text: CONNECTION_ERROR });
				entry.port.postMessage({ type: 'list-closed', id: session.id });
			}
		});
		return true;
	}

	private async startList(entry: TabPort, list: ListSession): Promise<void> {
		const open = list.open;
		if (open.type === 'lore-open') {
			const cartridges = await this.deps.loreRows(open.onPage).catch(() => null);
			if (entry.list !== list || !list.frame) return;
			if (!cartridges) {
				this.endList(entry, true);
				entry.port.postMessage({ type: 'save-notice', id: list.id, text: '로어북을 읽지 못했어요. 목록을 다시 열어 주세요.' });
				return;
			}
			list.rowIds = new Set(cartridges.map((cartridge) => cartridge.id));
			list.choosable = new Map(
				cartridges.map((cartridge) => [
					cartridge.id,
					new Set(cartridge.entries.filter((row) => !row.added).map((row) => row.index)),
				]),
			);
			list.frame.postMessage({
				type: 'lore-init',
				cartridges,
				layout: open.layout,
				query: open.query,
				theme: open.theme,
				windowId: entry.windowId,
			});
			for (const message of list.queued.splice(0)) list.frame.postMessage(message);
			list.started = true;
			return;
		}
		const rows = await this.deps.rows(open.field, open.source, open.boxes).catch(() => null);
		if (entry.list !== list || !list.frame) return;
		if (!rows) {
			this.endList(entry, true);
			entry.port.postMessage({ type: 'save-notice', id: list.id, text: '보관함을 읽지 못했어요. 목록을 다시 열어 주세요.' });
			return;
		}
		list.rowIds = new Set(rows.map((row) => row.id));
		list.frame.postMessage({
			type: 'init',
			rows,
			field: open.field,
			fields: open.fields,
			query: open.query,
			theme: open.theme,
			windowId: entry.windowId,
		});
		for (const message of list.queued.splice(0)) list.frame.postMessage(message);
		list.started = true;
	}

	private async onListMessage(tabId: number, list: ListSession, message: InlineFromList): Promise<void> {
		const entry = this.tabs.get(tabId);
		if (!entry || entry.list !== list) return;
		switch (message.type) {
			case 'hello':
				return;
			case 'size':
				entry.port.postMessage({ type: 'list-size', id: list.id, size: message.size });
				return;
			case 'close':
				this.endList(entry, true);
				return;
			case 'request-save':
				if (!list.started || list.reading || list.open.type !== 'list-open') return;
				list.reading = true;
				entry.port.postMessage({ type: 'save-read', id: list.id });
				return;
			case 'choose': {
				const open = list.open;
				if (open.type !== 'list-open' || !list.rowIds.has(message.cartridgeId)) return;
				this.endList(entry, true);
				const result = await this.fill({ tabId, cartridgeId: message.cartridgeId, scope: message.scope, fieldKey: open.field.key })
					.catch(() => ({ ok: false as const, error: '채우지 못했어요. 다시 시도해 주세요.' }));
				if (this.tabs.get(tabId) === entry && (!result.ok || !result.report.filled)) {
					entry.port.postMessage({ type: 'save-notice', id: list.id, text: result.ok ? '채울 내용이 없어요. 다른 카트리지를 골라 주세요.' : result.error });
				}
				return;
			}
			case 'lore-choose': {
				const choosable = list.choosable.get(message.cartridgeId);
				if (list.open.type !== 'lore-open' || !choosable?.has(message.entryIndex)) return;
				this.endList(entry, true);
				await this.loreFill(entry, message.cartridgeId, 'focused', message.entryIndex);
				return;
			}
			case 'lore-all': {
				const open = list.open;
				if (open.type !== 'lore-open' || open.layout === 'draft' || !list.rowIds.has(message.cartridgeId)) return;
				this.endList(entry, true);
				await this.loreFill(entry, message.cartridgeId, 'all', null);
				return;
			}
			case 'menu':
				await this.onMenu(entry, message.action);
				return;
		}
	}

	private async onMenu(entry: TabPort, action: InlineMenuAction): Promise<void> {
		this.endList(entry, true);
		switch (action) {
			case 'sidepanel':
				try {
					await this.deps.openPanel(entry.windowId);
				} catch {
					if (this.tabs.get(entry.tabId) === entry) entry.port.postMessage({ type: 'save-notice', id: 0, text: PANEL_ERROR });
				}
				return;
			case 'auto-off':
				try {
					await this.deps.sites.setAutoOpen(false);
					entry.port.postMessage({ type: 'save-notice', id: 0, text: '목록 자동 열기를 껐어요. 칸 옆 아이콘을 누르면 열려요.' });
				} catch {
					entry.port.postMessage({ type: 'save-notice', id: 0, text: '자동 열기를 끄지 못했어요. 다시 시도해 주세요.' });
				}
				return;
			case 'pause-site': {
				const origin = inlineOriginFromUrl(entry.url);
				if (!origin) return;
				entry.pausedAt = this.now();
				// The page hears first, so it keeps its toast up when the stop for the site arrives.
				entry.port.postMessage({ type: 'paused' });
				try {
					await this.deps.sites.setPaused(origin, true);
				} catch {
					entry.pausedAt = null;
					entry.port.postMessage({ type: 'pause-failed' });
				}
				return;
			}
		}
	}

	/** Ends the tab's list session; `tellPage` when the page did not close it itself. */
	private endList(entry: TabPort, tellPage: boolean): void {
		const list = entry.list;
		if (!list) return;
		entry.list = null;
		list.frame?.disconnect();
		if (tellPage) entry.port.postMessage({ type: 'list-closed', id: list.id });
	}

	private toList(list: ListSession, message: InlineToList): void {
		if (list.frame && list.started) list.frame.postMessage(message);
		else list.queued.push(message);
	}

	private now(): number {
		return this.deps.now?.() ?? Date.now();
	}

	private async onPageMessage(entry: TabPort, message: unknown): Promise<void> {
		if (!isInlineFromPage(message)) return;
		switch (message.type) {
			case 'hello':
				entry.port.postMessage({ type: 'config', config: await this.deps.config() });
				// A save on the tab's previous page is offered here.
				await this.deps.save?.onPageReady(savePage(entry)).catch(() => undefined);
				return;
			case 'save-direct': {
				const list = entry.list;
				if (!list?.reading || list.id !== message.id) return;
				const error = this.deps.save
					? await this.deps.save.direct(savePage(entry), message.payload, () => this.tabs.get(entry.tabId) === entry && entry.list === list)
						.catch(() => '보관함을 읽지 못했어요. 다시 시도해 주세요.')
					: CONNECTION_ERROR;
				if (entry.list !== list) return;
				list.reading = false;
				if (error) this.toList(list, { type: 'feedback', text: error });
				else this.endList(entry, true);
				return;
			}
			case 'save-stage':
			case 'save-commit':
			case 'save-close':
				await this.deps.save?.onPageMessage(savePage(entry), message).catch(() => undefined);
				return;
			case 'list-open':
			case 'lore-open': {
				this.endList(entry, false);
				const nonce = (this.deps.nonce ?? randomNonce)();
				entry.list = {
					id: message.id,
					nonce,
					open: message,
					frame: null,
					rowIds: new Set(),
					choosable: new Map(),
					queued: [],
					started: false,
				};
				entry.port.postMessage({ type: 'list-session', id: message.id, nonce });
				return;
			}
			case 'list-key':
			case 'list-query':
			case 'list-placed': {
				const list = entry.list;
				if (!list || list.id !== message.id) return;
				this.toList(
					list,
					message.type === 'list-key'
						? { type: 'key', key: message.key, composing: message.composing }
						: message.type === 'list-query'
							? { type: 'query', query: message.query }
							: { type: 'placed', above: message.above, room: message.room },
				);
				return;
			}
			case 'list-close':
				if (entry.list?.id === message.id) this.endList(entry, false);
				return;
			case 'resume': {
				const origin = inlineOriginFromUrl(entry.url);
				const recent = entry.pausedAt !== null && this.now() - entry.pausedAt <= RESUME_WINDOW_MS;
				entry.pausedAt = null;
				if (!origin || !recent) {
					entry.port.postMessage({ type: 'resumed', ok: false });
					return;
				}
				try {
					await this.deps.sites.setPaused(origin, false);
				} catch {
					entry.port.postMessage({ type: 'resumed', ok: false });
					return;
				}
				// Turned off for good in the meantime (settings or Chrome's site access): stays off.
				const active = isInlineSiteActive(await readInlineSettings(this.deps.storage), origin);
				entry.port.postMessage({ type: 'resumed', ok: active });
				return;
			}
			case 'lore-focus-result':
				entry.focusing.get(message.id)?.(message.ok);
				return;
		}
		const pending = entry.pending.get(message.id);
		if (!pending) return;
		entry.pending.delete(message.id);
		pending.resolve(message.ok ? { ok: true, name: '', report: message.report } : { ok: false, error: message.error });
	}

	private drop(tabId: number): void {
		const entry = this.tabs.get(tabId);
		if (!entry) return;
		this.tabs.delete(tabId);
		this.deps.save?.onPageGone(tabId);
		entry.list?.frame?.disconnect();
		entry.list = null;
		for (const pending of entry.pending.values()) {
			clearTimeout(pending.timer);
			pending.resolve({ ok: false, error: '페이지가 닫히거나 바뀌었어요.' });
		}
		entry.pending.clear();
		for (const done of [...entry.focusing.values()]) done(false);
	}
}

function savePage(entry: TabPort): SavePage {
	return { tabId: entry.tabId, windowId: entry.windowId, url: entry.url, post: (message) => entry.port.postMessage(message) };
}

function isListPageUrl(url: string | undefined, runtimeId: string | undefined): boolean {
	if (!url || !runtimeId) return false;
	try {
		const parsed = new URL(url);
		return parsed.protocol === 'chrome-extension:' && parsed.host === runtimeId && parsed.pathname === `/${INLINE_LIST_PAGE}`;
	} catch {
		return false;
	}
}
