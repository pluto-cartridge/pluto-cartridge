/**
 * The background end of the save prompt. A page stages its form after the site's save press; the stage is kept per tab
 * in session storage so it outlives the page (a save that navigates). When the page says to ask, or the tab's next page
 * connects, the hub decides (inlineSave.ts `decideSavePrompt`) and hands that page a one-time pass for the prompt
 * frame. The frame gets the name and summary, and only a real click there saves; an update writes into the matched
 * cartridge, which keeps the previous version in its history.
 */
import { decideSavePrompt, LONG_FIELD_CHARS, worthSaving, saveSummary, STAGE_TTL_MS, withName, type SaveCandidate, type SaveDecision } from './inlineSave';
import {
	INLINE_SAVE_PAGE,
	PANEL_ERROR,
	CONNECTION_ERROR,
	isSaveFromFrame,
	type SaveFromFrame,
	type SaveFromPage,
	type SaveToFrame,
	type SaveToPage,
} from './inlineSaveProtocol';
import { inlineOriginFromUrl, readInlineSettings, type InlineSettingsStorage } from './inlineSites';
import type { ExtensionCartridgeImportPayload } from './types';

export interface SaveStage {
	payload: ExtensionCartridgeImportPayload;
	origin: string;
	at: number;
}

export interface SaveStageStore {
	get(tabId: number): Promise<SaveStage | null>;
	set(tabId: number, stage: SaveStage): Promise<void>;
	delete(tabId: number): Promise<void>;
}

export interface SaveFramePort {
	sender?: { id?: string; url?: string; frameId?: number; tab?: { id?: number } };
	postMessage(message: SaveToFrame): void;
	disconnect(): void;
	onMessage: { addListener(listener: (message: unknown) => void): void };
	onDisconnect: { addListener(listener: () => void): void };
}

/** The page side the hub talks to: one connected tab. */
export interface SavePage {
	tabId: number;
	windowId: number | null;
	url: string;
	post(message: SaveToPage): void;
}

export interface InlineSaveDeps {
	runtimeId: string | undefined;
	storage: InlineSettingsStorage;
	stages: SaveStageStore;
	/** The vault's cartridges, as the prompt compares them. */
	candidates(): Promise<SaveCandidate[]>;
	/** Saves the form: into `cartridgeId` (a new revision) or as a new cartridge. */
	save(payload: ExtensionCartridgeImportPayload, cartridgeId: string | null): Promise<{ id: string }>;
	rename(id: string, name: string): Promise<void>;
	setNoAsk(origin: string): Promise<void>;
	/** Opens the side panel on a cartridge (the frame opens the panel itself when Chrome lets it). */
	openItem(id: string, windowId: number | null, panelOpened: boolean): Promise<void>;
	/** Tells a tab's new page to connect: a prompt waits for it. */
	signal(tabId: number): Promise<void>;
	nonce?(): string;
	now?(): number;
}

interface Session {
	id: number;
	nonce: string;
	page: SavePage;
	stage: SaveStage;
	decision: Extract<SaveDecision, { kind: 'new' | 'update' }>;
	frame: SaveFramePort | null;
	savedId: string | null;
	/** Answered (or dismissed): the stage is spent. */
	done: boolean;
	direct: boolean;
	saving: boolean;
}

const HELLO_TIMEOUT_MS = 5_000;
/** A wake the new page was not ready for is sent again after this long. */
export const SIGNAL_RETRY_MS = 500;

export class InlineSaveHub {
	private readonly sessions = new Map<number, Session>();
	private nextId = 1;

	constructor(private readonly deps: InlineSaveDeps) {}

	private now(): number {
		return this.deps.now?.() ?? Date.now();
	}

	async onPageMessage(page: SavePage, message: SaveFromPage): Promise<void> {
		switch (message.type) {
			case 'save-stage': {
				const origin = inlineOriginFromUrl(page.url);
				if (!origin) return;
				await this.deps.stages.set(page.tabId, { payload: message.payload, origin, at: this.now() });
				return;
			}
			case 'save-commit':
				await this.commit(page);
				return;
			case 'save-close': {
				const session = this.sessions.get(page.tabId);
				if (session?.id === message.id) await this.finish(session, false);
				return;
			}
		}
	}

	/** A page of the tab connected: a stage left by the previous page is offered here. */
	async onPageReady(page: SavePage): Promise<void> {
		if (await this.deps.stages.get(page.tabId)) await this.commit(page);
	}

	/** The tab's page went away: an unanswered prompt waits for the next page, within the stage's lifetime. */
	onPageGone(tabId: number): void {
		const session = this.sessions.get(tabId);
		if (!session) return;
		this.sessions.delete(tabId);
		session.frame?.disconnect();
	}

	/** The tab finished loading a page: wake it when a stage waits, so it asks without a focus. */
	async onTabLoaded(tabId: number): Promise<void> {
		const stage = await this.deps.stages.get(tabId);
		if (!stage) return;
		if (this.now() - stage.at > STAGE_TTL_MS) {
			await this.deps.stages.delete(tabId);
			return;
		}
		if (this.sessions.has(tabId)) return;
		// The page's script may not be listening yet when the tab reports it loaded: try once more shortly after.
		const sent = await this.deps.signal(tabId).then(
			() => true,
			() => false,
		);
		if (!sent) setTimeout(() => void this.deps.signal(tabId).catch(() => undefined), SIGNAL_RETRY_MS);
	}

	/** Whether a session is open on the tab (tests). */
	has(tabId: number): boolean {
		return this.sessions.has(tabId);
	}

	private async commit(page: SavePage): Promise<void> {
		const stage = await this.deps.stages.get(page.tabId);
		if (!stage) return;
		if (this.now() - stage.at > STAGE_TTL_MS) {
			await this.deps.stages.delete(page.tabId);
			return;
		}
		const current = this.sessions.get(page.tabId);
		if (current && !current.done) return;
		const decision = decideSavePrompt({
			payload: stage.payload,
			origin: stage.origin,
			settings: await readInlineSettings(this.deps.storage),
			candidates: await this.deps.candidates().catch((): SaveCandidate[] => []),
		});
		if (decision.kind === 'skip') {
			await this.deps.stages.delete(page.tabId);
			return;
		}
		if (!this.sessions.has(page.tabId)) this.show(page, stage, decision, false);
	}

	/** Only a verified list can request this. Explicit saves never stage or consume a site's pending form. */
	async direct(page: SavePage, payload: ExtensionCartridgeImportPayload | null, active: () => boolean): Promise<string | null> {
		const origin = inlineOriginFromUrl(page.url);
		if (!origin) return CONNECTION_ERROR;
		if (!payload || !worthSaving(payload.fields)) {
			if (!payload || !Object.values(payload.fields).some(value => typeof value === 'string' && value.trim()))
				return '저장할 내용이 아직 없어요. 칸을 채운 뒤 눌러 주세요.';
			return payload.fields.name?.trim()
				? `소개, 프롬프트, 첫 대사 중 한 칸에 ${LONG_FIELD_CHARS}자 이상 입력해 주세요.`
				: '캐릭터 이름을 입력한 뒤 다시 눌러 주세요.';
		}
		const previous = this.sessions.get(page.tabId);
		if (previous?.savedId) await this.finish(previous, false);
		if (this.sessions.has(page.tabId)) return '이미 열린 저장 창을 확인해 주세요.';
		const [settings, candidates] = await Promise.all([readInlineSettings(this.deps.storage), this.deps.candidates()]);
		if (!active() || this.sessions.has(page.tabId)) return '이미 열린 저장 창을 확인해 주세요.';
		const decision = decideSavePrompt({ payload, origin, settings: { ...settings, noAsk: [] }, candidates });
		if (decision.kind === 'skip') {
			return decision.reason === 'unchanged' ? '이미 같은 내용이 저장돼 있어요.' : '이 사이트의 아이콘 설정을 확인해 주세요.';
		}
		this.show(page, { payload, origin, at: this.now() }, decision, true);
		return null;
	}

	private show(page: SavePage, stage: SaveStage, decision: Session['decision'], direct: boolean): void {
		const session: Session = {
			direct,
			saving: false,
			id: this.nextId++,
			nonce: (this.deps.nonce ?? (() => crypto.randomUUID()))(),
			page,
			stage,
			decision,
			frame: null,
			savedId: null,
			done: false,
		};
		this.sessions.set(page.tabId, session);
		page.post({ type: 'save-session', id: session.id, nonce: session.nonce });
	}

	/**
	 * The prompt frame: this extension's prompt page in a child frame of a tab with an open session. Its first message
	 * must be that session's pass; a pass works once.
	 */
	acceptFrame(port: SaveFramePort): boolean {
		const sender = port.sender;
		const tabId = sender?.tab?.id;
		const allowed =
			Boolean(this.deps.runtimeId) &&
			sender?.id === this.deps.runtimeId &&
			typeof tabId === 'number' &&
			typeof sender?.frameId === 'number' &&
			sender.frameId > 0 &&
			isSavePageUrl(sender.url, this.deps.runtimeId);
		if (!allowed || typeof tabId !== 'number') {
			port.disconnect();
			return false;
		}
		let session: Session | null = null;
		const timer = setTimeout(() => {
			if (!session) port.disconnect();
		}, HELLO_TIMEOUT_MS);
		port.onMessage.addListener((message) => {
			if (!isSaveFromFrame(message)) return;
			if (session) {
				void this.onFrameMessage(session, message);
				return;
			}
			const open = this.sessions.get(tabId);
			clearTimeout(timer);
			if (message.type !== 'hello' || !open || open.frame || open.done || message.nonce !== open.nonce) {
				port.disconnect();
				return;
			}
			open.frame = port;
			open.nonce = '';
			session = open;
			port.postMessage({
				type: 'save-init',
				name: open.stage.payload.fields.name?.trim() ?? '',
				summary: saveSummary(open.stage.payload.fields),
				update: open.decision.kind === 'update' ? { name: open.decision.name, changed: open.decision.changed } : null,
				windowId: open.page.windowId,
			});
		});
		port.onDisconnect.addListener(() => {
			clearTimeout(timer);
			if (session && this.sessions.get(tabId) === session && !session.done) void this.finish(session, true);
		});
		return true;
	}

	private async onFrameMessage(session: Session, message: SaveFromFrame): Promise<void> {
		if (this.sessions.get(session.page.tabId) !== session) return;
		switch (message.type) {
			case 'hello':
				return;
			case 'size':
				session.page.post({ type: 'save-size', id: session.id, height: message.height });
				return;
			case 'save': {
				if (session.savedId || session.done || session.saving) return;
				session.saving = true;
				const update = message.mode === 'update' && session.decision.kind === 'update' ? session.decision : null;
				try {
					const typed = message.name.trim();
					const payload = update ? session.stage.payload : withName(session.stage.payload, typed);
					const saved = await this.deps.save(payload, update ? update.id : null);
					if (update && typed && typed !== update.name) await this.deps.rename(saved.id, typed);
					session.savedId = saved.id;
					if (!session.direct) await this.deps.stages.delete(session.page.tabId).catch(() => undefined);
				} catch {
					session.saving = false;
					if (this.sessions.get(session.page.tabId) !== session) return;
					session.frame?.postMessage({ type: 'saved', ok: false, error: '저장하지 못했어요. 다시 눌러 주세요.' });
					return;
				}
				if (this.sessions.get(session.page.tabId) !== session) return;
				session.frame?.postMessage({ type: 'saved', ok: true });
				if (session.direct) session.page.post({ type: 'save-refresh', id: session.id });
				return;
			}
			case 'never':
				try {
					await this.deps.setNoAsk(session.stage.origin);
					session.page.post({ type: 'save-notice', id: session.id, text: '저장 제안을 껐어요. 칸 옆 아이콘 설정에서 다시 켤 수 있어요.' });
				} catch {
					session.page.post({ type: 'save-notice', id: session.id, text: '저장 제안을 끄지 못했어요. 다시 시도해 주세요.' });
				}
				await this.finish(session, false);
				return;
			case 'open':
				try {
					if (session.savedId) await this.deps.openItem(session.savedId, session.page.windowId, message.opened);
				} catch {
					session.page.post({ type: 'save-notice', id: session.id, text: PANEL_ERROR });
				}
				await this.finish(session, false);
				return;
			case 'later':
			case 'close':
				await this.finish(session, false);
				return;
		}
	}

	/** Ends the prompt; the stage is spent unless the frame went away with the page before an answer. */
	private async finish(session: Session, frameGone: boolean): Promise<void> {
		if (session.done) return;
		session.done = true;
		if (this.sessions.get(session.page.tabId) === session) this.sessions.delete(session.page.tabId);
		if (frameGone) session.page.post({ type: 'save-notice', id: session.id, text: CONNECTION_ERROR });
		if (!session.direct && (!frameGone || session.savedId)) await this.deps.stages.delete(session.page.tabId).catch(() => undefined);
		if (!frameGone) session.frame?.disconnect();
		session.page.post({ type: 'save-closed', id: session.id });
	}
}

function isSavePageUrl(url: string | undefined, runtimeId: string | undefined): boolean {
	if (!url || !runtimeId) return false;
	try {
		const parsed = new URL(url);
		return parsed.protocol === 'chrome-extension:' && parsed.host === runtimeId && parsed.pathname === `/${INLINE_SAVE_PAGE}`;
	} catch {
		return false;
	}
}
