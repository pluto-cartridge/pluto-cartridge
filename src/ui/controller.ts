/**
 * Everything the UI does, as plain async actions over one state object. React only subscribes (App.tsx), so the same
 * controller drives the popup, the side panel and the tests. With no Pluto key nothing here asks the background for
 * Pluto data.
 */
import { DEFAULT_VAULT_ID, TRASH_VAULT_ID, VAULT_INDEX_KEY, VAULT_FOLDERS_KEY } from '../localVault';
import type { ExtensionResponse } from '../messages';
import type { PageToastSpec } from '../pageToast';
import { createAccountActions, type AccountActions } from './accountActions';
import { createCartEditActions, type CartEditActions } from './cartEditActions';
import { pickResponse, type ExtensionBridge } from './bridge';
import { cartridgePalette } from './cartridgeArt';
import { savedCountsText } from './format';
import type { FillChoice } from './fillPlan';
import { fillOutcome, fillToast, type FillToastContext } from './fillResult';
import type { AutoDetectSlotChoice } from '../koreanAutoDetect';
import { autoDetectDisplayName } from '../koreanAutoDetectStore';
import type { LorebookFillMode, LorebookOverLimit } from '../types';
import { shortenInPlutoUrl } from './plutoLinks';
import { accountHint, isSnoozed, snooze, type AccountHint, type NudgeSnoozes } from './nudges';
import {
	EMPTY_FILL,
	FIRST_USE_ACK_VERSION,
	initialState,
	isFirstUseAcked,
	isFresh,
	OPEN_ITEM_TTL_MS,
	pageCollections,
	pageContent,
	pageLorebook,
	pageSupported,
	PREF_CARRY,
	PREF_FIRST_USE_ACK,
	PREF_LAST_SAVE,
	PREF_NUDGE_SNOOZE,
	PREF_ONBOARDED,
	PREF_OPEN_ITEM,
	PREF_PENDING_NUDGE,
	selectFillPlan,
	visibleCartridges,
	type CarryPref,
	type FirstUseAck,
	type Layout,
	type Screen,
	type UiState,
	type ItemEditorDraft,
} from './state';
import { createInlineActions, type InlineActions } from './inlineActions';
import { createVaultActions, type VaultActions } from './vaultActions';

type Patch = Partial<UiState> | ((state: UiState) => Partial<UiState>);

export interface ControllerContext {
	get(): UiState;
	set(patch: Patch): void;
	bridge: ExtensionBridge;
	now(): number;
	go(screen: Screen): void;
	back(): void;
	reloadVault(): Promise<void>;
	/** Shows the account hint a response carries, unless dismissed earlier. */
	offerNudge(res: ExtensionResponse): Promise<void>;
	openFill(cartridgeId: string): Promise<void>;
	/** A list pick while the cartridge editor is open (asks first when its draft is dirty). */
	leaveCartEditor(nextId: string): void;
}

const SAVE_FOOTER_TEXT_DEFAULT = '글자 수 제한 없이 원문 그대로 담았어요';
export const SAVE_FOOTER = SAVE_FOOTER_TEXT_DEFAULT;
const PANEL_POLL_MS = 2_500;

function formMappingFileName(now: number, scope?: string): string {
	const date = new Date(now);
	const pad = (n: number) => String(n).padStart(2, '0');
	const datePart = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
	if (!scope) return `pluto-form-mappings-${datePart}.json`;
	const hostPart = scope
		.split('/')[0]!
		.toLowerCase()
		.replace(/[^a-z0-9.-]+/g, '-')
		.replace(/^-+|-+$/g, '');
	return hostPart ? `pluto-form-mapping-${hostPart}-${datePart}.json` : `pluto-form-mappings-${datePart}.json`;
}

export interface ControllerOptions {
	bridge: ExtensionBridge;
	layout: Layout;
	now?: () => number;
	initialSelectedId?: string | null;
	draft?: ItemEditorDraft;
}

export class UiController {
	readonly vault: VaultActions;
	readonly account: AccountActions;
	readonly cartEdit: CartEditActions;
	readonly inline: InlineActions;
	private state: UiState;
	private readonly listeners = new Set<() => void>();
	private readonly bridge: ExtensionBridge;
	private readonly now: () => number;
	private refreshing: Promise<void> | null = null;
	private refreshQueued = false;
	private extracting = false;
	private armedCarry: { cartridgeId: string; fromUrl: string | null; at: number } | null = null;
	/** This browser confirmed the first-use sheet at the current version. */
	private acknowledged = false;
	private onboarded = false;
	private pendingOpenId: string | null = null;
	private initialDraft?: ItemEditorDraft;
	private initialSelectedId: string | null;

	constructor(options: ControllerOptions) {
		this.bridge = options.bridge;
		this.now = options.now ?? Date.now;
		this.initialDraft = options.draft;
		this.initialSelectedId = options.initialSelectedId ?? null;
		this.state = initialState(options.layout);
		const ctx: ControllerContext = {
			get: () => this.state,
			set: (patch) => this.set(patch),
			bridge: this.bridge,
			now: this.now,
			go: (screen) => this.go(screen),
			back: () => this.back(),
			reloadVault: () => this.reloadVault(),
			offerNudge: (res) => this.showNudge(accountHint(res)),
			openFill: (id) => this.openFill(id),
			leaveCartEditor: (id) => this.cartEdit.requestLeave(id),
		};
		this.vault = createVaultActions(ctx);
		this.account = createAccountActions(ctx);
		this.cartEdit = createCartEditActions(ctx, { select: (id) => this.vault.select(id) });
		this.inline = createInlineActions(ctx);
	}

	subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	};

	getState = (): UiState => this.state;

	private set(patch: Patch): void {
		const next = typeof patch === 'function' ? patch(this.state) : patch;
		this.state = { ...this.state, ...next };
		for (const listener of this.listeners) listener();
	}

	async init(): Promise<void> {
		const [onboarded, ack, pending, carry] = await Promise.all([
			this.bridge.readPref<boolean>(PREF_ONBOARDED),
			this.bridge.readPref<FirstUseAck>(PREF_FIRST_USE_ACK),
			this.bridge.readPref<AccountHint>(PREF_PENDING_NUDGE),
			this.bridge.readPref<CarryPref>(PREF_CARRY),
		]);
		this.onboarded = Boolean(onboarded);
		this.acknowledged = isFirstUseAcked(ack);
		const mapsRes = await this.bridge.send({ type: 'GET_PLATFORM_MAPS' });
		const maps = pickResponse(mapsRes, 'maps', '');
		if (maps.ok) this.set({ maps: maps.value });
		if (this.state.layout === 'window') {
			this.set({
				page: { status: 'unsupported', inspection: null, extraction: null, error: null, autoDetectMessage: null },
			});
			await Promise.all([this.reloadVault(), this.account.load()]);
		} else {
			await Promise.all([this.reloadVault(), this.account.load(), this.refreshPage()]);
		}
		if (pending) {
			await this.bridge.writePref(PREF_PENDING_NUDGE, null);
			await this.showNudge(pending);
		}

		if (!this.onboarded || !this.acknowledged) {
			await this.openRequestedItem(await this.bridge.readPref(PREF_OPEN_ITEM));
		}
		if (!this.onboarded) {
			this.set({ screen: 'intro', ready: true });
			return;
		}
		if (!this.acknowledged) {
			this.set({ screen: 'ack', ready: true });
			return;
		}
		this.set({ screen: this.rootScreen(), ready: true });
		if (this.initialDraft) {
			const editor = this.initialDraft;
			this.initialDraft = undefined;
			this.set((s) => ({ vaultUi: { ...s.vaultUi, editor, panelDetailOpen: true } }));
			return;
		}
		await this.cartEdit.resumeDraft();
		if (this.state.vaultUi.cartEditor) return;
		// Opened by 열기 on the in-page save prompt: show the cartridge just saved.
		if (await this.openRequestedItem(await this.bridge.readPref(PREF_OPEN_ITEM))) return;
		const platformId = this.state.page.inspection?.platformId ?? null;
		const carried =
			carry && isFresh(carry, this.now()) && (carry.platformId === null || carry.platformId === platformId);
		if (carried && pageSupported(this.state) && pageContent(this.state).fields === 0) {
			await this.openFill(carry.cartridgeId);
		}
	}

	/** 열기 on the in-page save prompt asked for a cartridge (`{ id, at }`): show it once, while the request is fresh. */
	private async openRequestedItem(value: unknown, reload = false): Promise<boolean> {
		const request = value as { id?: unknown; at?: unknown } | null | undefined;
		if (!request || typeof request.id !== 'string' || typeof request.at !== 'number') return false;
		if (!this.state.ready && this.onboarded && this.acknowledged) return false;
		const id = request.id;
		await this.bridge.writePref(PREF_OPEN_ITEM, null);
		if (this.now() - request.at > OPEN_ITEM_TTL_MS) return false;
		if (!this.onboarded || !this.acknowledged) {
			// Preserve a fresh request while the user reads the first-use screens.
			this.pendingOpenId = id;
			return false;
		}
		return this.showRequestedItem(id, reload);
	}

	private async showRequestedItem(id: string | null, reload: boolean): Promise<boolean> {
		this.pendingOpenId = null;
		if (!id) return false;
		if (reload) await this.reloadVault();
		if (!this.state.vault.some((item) => item.id === id)) return false;
		this.go('vault');
		await this.vault.select(id);
		return true;
	}

	/** Side panel already open when 열기 is pressed on the in-page save prompt: show that cartridge here. */
	watchOpenItem(): () => void {
		return this.bridge.onPrefChange?.(PREF_OPEN_ITEM, (value) => void this.openRequestedItem(value, true)) ?? (() => undefined);
	}

	/**
	 * Side panel: follow the creator across tabs, form tabs and in-page changes (the page runner reports when the visible
	 * fields change). Returns the stop function.
	 */
	watchActiveTab(): () => void {
		const stopEvents = this.bridge.onActiveTabChange(() => void this.refreshPage());
		const stopFormChanges = this.bridge.onPageFormChange(() => void this.refreshPage());
		const timer = setInterval(() => {
			if (
				(this.state.screen === 'fill' || this.state.screen === 'home' || this.state.screen === 'saved') &&
				!this.state.fill.busy &&
				!this.state.save.busy
			) {
				void this.refreshPage();
			}
		}, PANEL_POLL_MS);
		return () => {
			stopEvents();
			stopFormChanges();
			clearInterval(timer);
		};
	}

	async start(): Promise<void> {
		await this.bridge.writePref(PREF_ONBOARDED, true);
		this.onboarded = true;
		this.set({ screen: this.acknowledged ? this.rootScreen() : 'ack', history: [] });
		if (this.acknowledged) await this.showRequestedItem(this.pendingOpenId, true);
	}

	/** The one-time confirmation: stored in this browser only, then straight to the page or the vault. */
	async acknowledgeFirstUse(): Promise<void> {
		const ack: FirstUseAck = { version: FIRST_USE_ACK_VERSION, at: new Date(this.now()).toISOString() };
		await this.bridge.writePref(PREF_FIRST_USE_ACK, ack);
		this.acknowledged = true;
		this.set({ screen: this.rootScreen(), history: [] });
		if (await this.showRequestedItem(this.pendingOpenId, true)) return;
		if (this.state.vaultUi.selectedId && !this.state.vaultUi.selectedSpec) {
			void this.vault.select(this.state.vaultUi.selectedId);
		}
	}

	/** Save and Fill wait for the confirmation: until then the sheet is the screen. */
	private needsAck(): boolean {
		if (this.acknowledged) return false;
		this.set({ screen: 'ack', history: [] });
		return true;
	}

	private rootScreen(): Screen {
		return pageSupported(this.state) ? 'home' : 'vault';
	}

	go(screen: Screen): void {
		if (screen === this.state.screen) return;
		if (screen === 'vault') this.armedCarry = null;
		this.set((s) => ({
			screen,
			history: [...s.history, s.screen].filter((item) => item !== 'saved'),
			vaultUi: { ...s.vaultUi, openMenu: null, menuId: null },
			...(screen === 'vault' && s.save.carrying ? { save: { ...s.save, carrying: false } } : {}),
		}));
	}

	back(): void {
		this.set((s) => {
			const history = [...s.history];
			const previous = history.pop();
			return {
				screen: previous ?? this.rootScreen(),
				history,
				vaultUi: { ...s.vaultUi, openMenu: null, menuId: null },
			};
		});
	}

	home(): void {
		this.armedCarry = null;
		this.set((s) => ({
			screen: this.rootScreen(),
			history: [],
			vaultUi: { ...s.vaultUi, openMenu: null, menuId: null },
			...(s.save.carrying ? { save: { ...s.save, carrying: false } } : {}),
		}));
	}

	pin(): void {
		if (this.state.vaultUi.editor) {
			this.vault.patchEditor({ error: '패널로 옮기기 전에 작성 중인 항목을 저장해 주세요.' });
			return;
		}
		this.bridge.openSidePanel();
	}

	openLargerWindow(): void {
		const { editor, selectedId } = this.state.vaultUi;
		if (!editor?.busy) this.bridge.openLargerWindow(selectedId, editor ?? undefined);
	}

	/** Reads the page; a request that arrives mid-read gets one more read, since the page may have changed after it began. */
	async refreshPage(): Promise<void> {
		if (this.pageBusy()) return;
		if (this.refreshing) {
			this.refreshQueued = true;
			return this.refreshing;
		}
		this.refreshing = (async () => {
			do {
				this.refreshQueued = false;
				await this.readPage();
			} while (this.refreshQueued && !this.pageBusy());
		})().finally(() => {
			this.refreshing = null;
			this.refreshQueued = false;
		});
		return this.refreshing;
	}

	private pageBusy(): boolean {
		return this.extracting || this.state.fill.busy || this.state.save.busy;
	}

	private async readPage(): Promise<void> {
		if (this.armedCarry && !isFresh(this.armedCarry, this.now())) {
			this.armedCarry = null;
			this.set((s) => ({ save: { ...s.save, carrying: false } }));
		}
		const inspected = pickResponse(await this.bridge.send({ type: 'INSPECT_ACTIVE_TAB' }), 'inspection', '');
		if (!inspected.ok) {
			if (inspected.busy) return;
			this.set({
				page: { status: 'unsupported', inspection: null, extraction: null, error: inspected.error, autoDetectMessage: null },
			});
			this.settleScreen();
			return;
		}
		const inspection = inspected.value;
		if (!inspection.supported) {
			this.set({ page: { status: 'unsupported', inspection, extraction: null, error: null, autoDetectMessage: null } });
			this.settleScreen();
			return;
		}
		const previous = this.state.page.inspection;
		const moved = previous?.url !== inspection.url || previous?.activeTabId !== inspection.activeTabId;
		this.set((s) => ({
			page: {
				status: 'ready',
				inspection,
				extraction: moved ? null : s.page.extraction,
				error: null,
				autoDetectMessage: moved ? null : (s.page.autoDetectMessage ?? null),
			},
			fill:
				moved && s.fill.result
					? { ...s.fill, result: null, pickerMounted: false, choices: {}, lorebookChoice: null, lorebookOverLimit: 'skip' }
					: moved
						? { ...s.fill, pickerMounted: false }
						: s.fill,
		}));
		if (this.armedCarry && isFresh(this.armedCarry, this.now())) {
			if (inspection.url !== this.armedCarry.fromUrl) {
				const carryId = this.armedCarry.cartridgeId;
				this.armedCarry = null;
				this.set((s) => ({ save: { ...s.save, carrying: false } }));
				await this.openFill(carryId);
				return;
			}
		} else if (this.state.screen === 'saved' && moved) {
			this.set((s) => ({ save: { ...s.save, carrying: false } }));
			this.home();
			return;
		}
		this.settleScreen();
	}

	/** The panel outlives page changes: leave page-bound screens the new page cannot show. */
	private settleScreen(): void {
		if (!this.state.ready) return;
		const supported = pageSupported(this.state);
		const { screen } = this.state;
		if (
			!supported &&
			(screen === 'home' || screen === 'fill' || screen === 'save' || screen === 'picker' || (screen === 'saved' && !this.armedCarry))
		) {
			this.home();
		} else if (supported && screen === 'vault' && this.state.history.length === 0) {
			this.home();
		}
	}

	watchVault(): () => void {
		let timer: ReturnType<typeof setTimeout> | undefined;
		const refresh = () => {
			clearTimeout(timer);
			timer = setTimeout(() => {
				if (this.state.ready) void this.reloadVault(true);
			}, 100);
		};
		const listeners = [VAULT_INDEX_KEY, VAULT_FOLDERS_KEY].map(key => this.bridge.onPrefChange?.(key, refresh));
		window.addEventListener('focus', refresh);
		return () => {
			clearTimeout(timer);
			window.removeEventListener('focus', refresh);
			for (const stop of listeners) stop?.();
		};
	}

	async reloadVault(refresh = false): Promise<void> {
		const res = await this.bridge.send({ type: 'LIST_LOCAL_CARTRIDGES' });
		const listed = pickResponse(res, 'localCartridges', '');
		if (listed.ok) {
			const items = listed.value;
			const foldersRes = pickResponse(res, 'vaultFolders', '');
			const folders = foldersRes.ok ? foldersRes.value : this.state.vaultFolders;
			const requestedId = this.initialSelectedId;
			this.initialSelectedId = null;
			const prevId = requestedId ?? this.state.vaultUi.selectedId;
			const visible = visibleCartridges(items, this.state.vaultUi);
			const nextId =
				requestedId && items.some((item) => item.id === requestedId)
					? requestedId
					: prevId && visible.some((item) => item.id === prevId)
						? prevId
						: (visible[0]?.id ?? null);
			let nextSpec = nextId && nextId === prevId ? this.state.vaultUi.selectedSpec : null;
			let nextItem = nextId && nextId === prevId ? this.state.vaultUi.selectedItem : null;
			if (this.onboarded && this.acknowledged && nextId && (refresh || !nextSpec || !nextItem || nextId !== prevId)) {
				const detailRes = await this.bridge.send({ type: 'GET_LOCAL_CARTRIDGE', id: nextId });
				const loaded = pickResponse(detailRes, 'localSpec', '');
				const itemPicked = pickResponse(detailRes, 'localItem', '');
				nextSpec = loaded.ok ? loaded.value : null;
				nextItem = itemPicked.ok ? itemPicked.value : null;
			}
			if (refresh && prevId !== this.state.vaultUi.selectedId) return;
			const nextSummary = nextId ? (items.find((item) => item.id === nextId) ?? null) : null;
			const syncHomeFill =
				this.onboarded &&
				this.acknowledged &&
				this.state.screen !== 'fill' &&
				(this.state.fill.cartridge?.id !== nextId || !this.state.fill.spec ||
					(refresh && !this.state.fill.busy && this.state.fill.cartridge?.updatedAt !== nextSummary?.updatedAt));
			this.set((s) => ({
				vault: items,
				vaultFolders: folders,
				vaultUi: {
					...s.vaultUi,
					selectedId: nextId,
					selectedSpec: nextId ? nextSpec : null,
					selectedItem: nextId ? nextItem : null,
				},
				...(syncHomeFill ? { fill: { ...EMPTY_FILL, cartridge: nextSummary, spec: nextSpec } } : {}),
			}));
		}
		await this.showNudge(accountHint(res));
	}

	async showNudge(nudge: AccountHint | null): Promise<void> {
		if (!nudge || this.state.account.connected) return;
		const snoozes = (await this.bridge.readPref<NudgeSnoozes>(PREF_NUDGE_SNOOZE)) ?? {};
		if (!isSnoozed(snoozes, nudge.reason, this.now())) this.set({ nudge });
	}

	async dismissNudge(): Promise<void> {
		const { nudge } = this.state;
		if (!nudge) return;
		this.set({ nudge: null });
		const snoozes = (await this.bridge.readPref<NudgeSnoozes>(PREF_NUDGE_SNOOZE)) ?? {};
		await this.bridge.writePref(PREF_NUDGE_SNOOZE, snooze(snoozes, nudge.reason, this.now()));
	}

	openNudge(): void {
		this.set({ nudge: null });
		this.openAccount();
	}

	openAccount(): void {
		this.go('account');
		void this.account.loadPlutoCharacters();
	}

	// Save

	private defaultSaveName(extraction: UiState['page']['extraction']): string {
		const fieldName = extraction?.importPayload.fields.name?.trim();
		if (fieldName) return fieldName;
		if (extraction?.lorebook?.supported && extraction.lorebook.channel === 'rows' && extraction.lorebook.bookTitle) {
			const bookTitle = extraction.lorebook.bookTitle.trim();
			if (bookTitle && bookTitle !== '로어북') return bookTitle;
		}
		return '';
	}

	async openSave(): Promise<void> {
		if (this.needsAck() || this.extracting) return;
		this.armedCarry = null;
		this.extracting = true;
		let extracted: ReturnType<typeof pickResponse<'extraction'>>;
		try {
			extracted = pickResponse(
				await this.bridge.send({ type: 'EXTRACT_ACTIVE_TAB' }),
				'extraction',
				'페이지 내용을 읽지 못했어요.',
			);
		} finally {
			this.extracting = false;
		}
		const extraction = extracted.ok ? extracted.value : this.state.page.extraction;
		if (extracted.ok) {
			this.set((s) => ({ page: { ...s.page, extraction: extracted.value } }));
		}
		const last = await this.bridge.readPref<CarryPref>(PREF_LAST_SAVE);
		const inspection = this.state.page.inspection;
		const platformId = inspection?.platformId ?? null;
		const currentHost = inspection?.autoDetected ? autoDetectDisplayName(inspection.url) : undefined;
		const sameSaveSource =
			last &&
			isFresh(last, this.now()) &&
			(platformId !== null
				? last.platformId === platformId
				: Boolean(currentHost && last.platformId === null && last.autoDetectHost === currentHost));
		const mergeInto = sameSaveSource ? (this.state.vault.find((item) => item.id === last.cartridgeId) ?? null) : null;
		const mergeCollectionCounts: Record<string, number> = {};
		if (mergeInto && platformId && mergeInto.sourcePlatform === platformId) {
			const stored = pickResponse(
				await this.bridge.send({ type: 'GET_LOCAL_CARTRIDGE', id: mergeInto.id }),
				'localSpec',
				'',
			);
			if (stored.ok) {
				for (const [key, items] of Object.entries(stored.value.collections ?? {})) {
					if (Array.isArray(items) && items.length > 0) mergeCollectionCounts[key] = items.length;
				}
			}
		}
		const name = mergeInto?.name ?? this.defaultSaveName(extraction);
		const currentFilter = this.state.vaultUi.vaultFilter;
		const defaultVaultId =
			mergeInto?.vaultId ?? (currentFilter !== 'all' && currentFilter !== TRASH_VAULT_ID ? currentFilter : DEFAULT_VAULT_ID);
		this.set({
			save: {
				name: name || '이름 없는 카트리지',
				vaultId: defaultVaultId,
				mergeInto,
				mergeCollectionCounts,
				busy: false,
				error: extracted.ok || extraction ? null : extracted.error,
				lorebookOpen: false,
				carrying: false,
				saved: null,
			},
		});
		this.go('save');
	}

	setSaveName(name: string): void {
		this.set((s) => ({ save: { ...s.save, name } }));
	}

	setSaveVaultId(vaultId: string): void {
		this.set((s) => ({ save: { ...s.save, vaultId } }));
	}

	toggleSaveLorebook(): void {
		this.set((s) => ({ save: { ...s.save, lorebookOpen: !s.save.lorebookOpen } }));
	}

	/** Save as a new cartridge instead of adding to the one the previous tab went into. */
	saveAsNew(): void {
		const fallback = this.defaultSaveName(this.state.page.extraction) || '이름 없는 카트리지';
		this.set((s) => ({ save: { ...s.save, mergeInto: null, mergeCollectionCounts: {}, name: fallback } }));
	}

	async saveToVault(): Promise<void> {
		const { save } = this.state;
		if (this.needsAck() || save.busy) return;
		this.armedCarry = null;
		this.set({ save: { ...save, busy: true, error: null, carrying: false } });
		let { extraction, inspection } = this.state.page;
		if (!extraction) {
			this.extracting = true;
			try {
				const extracted = pickResponse(
					await this.bridge.send({ type: 'EXTRACT_ACTIVE_TAB' }),
					'extraction',
					'페이지 내용을 읽지 못했어요.',
				);
				if (!extracted.ok) {
					this.set((s) => ({ save: { ...s.save, busy: false, error: extracted.error } }));
					return;
				}
				extraction = extracted.value;
				this.set((s) => ({ page: { ...s.page, extraction } }));
			} finally {
				this.extracting = false;
			}
		}
		const res = await this.bridge.send({
			type: 'SAVE_LOCAL_CARTRIDGE',
			payload: extraction.importPayload,
			...(save.mergeInto ? { cartridgeId: save.mergeInto.id } : {}),
			...(save.vaultId ? { vaultId: save.vaultId } : {}),
		});
		const written = pickResponse(res, 'localSaved', '보관함에 담지 못했어요.');
		if (!written.ok) {
			this.set((s) => ({ save: { ...s.save, busy: false, error: written.error } }));
			return;
		}
		const { cartridge } = written.value;
		const name = save.name.trim();
		if (name && name !== cartridge.name) await this.bridge.send({ type: 'RENAME_LOCAL_CARTRIDGE', id: cartridge.id, name });
		this.set((s) => ({
			vaultUi: {
				...s.vaultUi,
				selectedId: cartridge.id,
				openMenu: null,
				...(s.vaultUi.vaultFilter === TRASH_VAULT_ID ? { vaultFilter: 'all' } : {}),
			},
		}));
		await this.reloadVault();
		await this.bridge.writePref(PREF_LAST_SAVE, {
			cartridgeId: cartridge.id,
			platformId: inspection?.platformId ?? null,
			...(inspection?.autoDetected ? { autoDetectHost: autoDetectDisplayName(inspection.url) } : {}),
			at: this.now(),
		} satisfies CarryPref);
		const summary = this.state.vault.find((item) => item.id === cartridge.id);
		const content = pageContent(this.state);
		const lorebook = pageLorebook(this.state).entries.length;
		const collections = pageCollections(this.state).totalItems;
		const displayName = summary?.name ?? (name || cartridge.name);
		this.set((s) => ({
			save: {
				...s.save,
				busy: false,
				carrying: false,
				saved: summary ? { cartridge: summary, ...content, lorebook, collections } : null,
			},
			screen: 'saved',
		}));
		await this.showNudge(accountHint(res));
		void this.toast({
			title: '보관함에 담았어요',
			detail: `${displayName} · ${savedCountsText(content, lorebook, collections)}`,
			art: cartridgePalette(cartridge.id, displayName),
			undo: false,
			footer: SAVE_FOOTER,
		});
	}

	/** "다른 곳에 채우기": carry the cartridge to whichever create page opens next. */
	async carryToAnotherPage(cartridgeId: string): Promise<void> {
		await this.bridge.writePref(PREF_CARRY, { cartridgeId, platformId: null, at: this.now() } satisfies CarryPref);
		if (this.state.layout === 'popup') {
			this.bridge.close();
			return;
		}
		this.armedCarry = {
			cartridgeId,
			fromUrl: this.state.page.inspection?.url ?? null,
			at: this.now(),
		};
		this.set((s) => ({ save: { ...s.save, carrying: true } }));
	}

	// Pick and fill

	async openPicker(): Promise<void> {
		if (this.needsAck()) return;
		this.armedCarry = null;
		const carry = await this.bridge.readPref<CarryPref>(PREF_CARRY);
		const known = (id: string | undefined) => (id && this.state.vault.some((item) => item.id === id) ? id : null);
		this.set((s) => ({
			pickerQuery: '',
			pickerId: known(carry?.cartridgeId) ?? this.state.vault[0]?.id ?? null,
			...(s.save.carrying ? { save: { ...s.save, carrying: false } } : {}),
		}));
		this.go('picker');
	}

	setPickerQuery(query: string): void {
		this.set({ pickerQuery: query });
	}

	selectCartridge(id: string): void {
		this.set({ pickerId: id });
	}

	async confirmPick(): Promise<void> {
		if (this.state.pickerId) await this.openFill(this.state.pickerId);
	}

	async openFill(cartridgeId: string): Promise<void> {
		if (this.needsAck()) return;
		this.armedCarry = null;
		const cartridge = this.state.vault.find((item) => item.id === cartridgeId);
		if (!cartridge) return;
		const res = await this.bridge.send({ type: 'GET_LOCAL_CARTRIDGE', id: cartridgeId });
		const loaded = pickResponse(res, 'localSpec', '');
		const itemRes = pickResponse(res, 'localItem', '');
		const spec = loaded.ok ? loaded.value : null;
		const fullItem = itemRes.ok ? itemRes.value : null;
		if (!loaded.ok) {
			this.set((s) => ({
				fill: { ...EMPTY_FILL, cartridge, error: loaded.error },
				vaultUi: { ...s.vaultUi, selectedId: cartridgeId, selectedSpec: null, selectedItem: fullItem, openMenu: null, copiedKey: null },
				...(s.save.carrying ? { save: { ...s.save, carrying: false } } : {}),
			}));
		} else {
			this.set((s) => ({
				fill: { ...EMPTY_FILL, cartridge, spec },
				vaultUi: { ...s.vaultUi, selectedId: cartridgeId, selectedSpec: spec, selectedItem: fullItem, openMenu: null, copiedKey: null },
				...(s.save.carrying ? { save: { ...s.save, carrying: false } } : {}),
			}));
		}
		this.set((s) => ({ screen: 'fill', history: s.screen === 'fill' ? s.history : [...s.history, s.screen] }));
	}

	async fillItem(itemId: string): Promise<void> {
		if (this.needsAck()) return;
		const summary = this.state.vault.find((item) => item.id === itemId);
		if (!summary) return;
		const res = await this.bridge.send({ type: 'FILL_ITEM_ACTIVE_TAB', id: itemId });
		const filledRes = pickResponse(res, 'fillItemResult', '현재 탭에 채우지 못했어요.');
		if (!filledRes.ok) {
			this.set((s) => ({ vaultUi: { ...s.vaultUi, message: filledRes.error } }));
			return;
		}
		if (filledRes.value.filled.length === 0) {
			this.set((s) => ({ vaultUi: { ...s.vaultUi, message: '현재 탭에서 채울 입력칸을 찾지 못했어요.' } }));
			return;
		}
		const kindLabel = filledRes.value.kind === 'persona' ? '페르소나' : '유저 노트';
		const shown = await this.toast({
			title: `${filledRes.value.filled.length}칸을 채웠어요`,
			detail: `${summary.name} · ${kindLabel}${filledRes.value.fallbackCombined ? ' 통합 입력' : ''}`,
			art: null,
			undo: true,
			footer: '저장·전송 버튼은 직접 눌러 주세요',
		});
		if (shown && this.state.layout === 'popup') {
			this.bridge.close();
			return;
		}
		await this.reloadVault();
	}

	/** Opens `cartridgeId` for Fill and immediately runs Fill when ready without unresolved choices. */
	async fillSelectedFromDetail(cartridgeId: string): Promise<void> {
		if (this.needsAck()) return;
		const sameLoaded =
			this.state.fill.cartridge?.id === cartridgeId && this.state.fill.spec !== null;
		if (!sameLoaded) {
			await this.openFill(cartridgeId);
		}
		const plan = selectFillPlan(this.state);
		if (
			plan &&
			(plan.count > 0 ||
				(plan.lorebook && (plan.lorebook.kind === 'write' || plan.lorebook.kind === 'rows') && plan.lorebook.accepted > 0) ||
				plan.collections.some((c) => c.mode === 'write' && c.accepted > 0))
		) {
			await this.fill();
			return;
		}
		if (!sameLoaded) return;
		await this.openFill(cartridgeId);
	}

	setLorebookChoice(choice: LorebookFillMode): void {
		this.set((s) => ({ fill: { ...s.fill, lorebookChoice: choice } }));
	}

	setLorebookOverLimit(choice: LorebookOverLimit): void {
		this.set((s) => ({ fill: { ...s.fill, lorebookOverLimit: choice } }));
	}

	setChoice(key: string, choice: FillChoice): void {
		this.set((s) => ({ fill: { ...s.fill, choices: { ...s.fill.choices, [key]: choice } } }));
	}

	/** "열기" under a Pluto로 줄이기 choice: Pluto, in a new tab, with that box's numbers. */
	openShortenInPluto(key: string): void {
		const hint = selectFillPlan(this.state)?.shorten;
		const url = hint ? shortenInPlutoUrl(this.state.account.apiOrigin, hint, key) : null;
		if (url) this.bridge.openTab(url);
	}

	toggleWhy(key: string): void {
		this.set((s) => ({ fill: { ...s.fill, whyOpen: s.fill.whyOpen === key ? null : key } }));
	}

	toggleFit(): void {
		this.set((s) => ({ fill: { ...s.fill, fitOpen: !s.fill.fitOpen } }));
	}

	/**
	 * Fills the open tab once; the page toast is the result and the popup closes behind it. A lorebook written through
	 * the page's rows can outlast the popup, so the page runner shows that toast itself from `toast`.
	 */
	async fill(): Promise<void> {
		const { fill } = this.state;
		const plan = selectFillPlan(this.state);
		if (this.needsAck() || fill.busy || !fill.spec || !fill.cartridge || !plan) return;
		const cartridge = fill.cartridge;
		this.set({ fill: { ...fill, busy: true, error: null } });
		const context: FillToastContext = {
			name: cartridge.name,
			art: cartridgePalette(cartridge.id, cartridge.name),
			total: plan.total,
			toPluto: plan.toPluto,
			lorebook: plan.lorebook,
		};
		const res = await this.bridge.send({
			type: 'FILL_ACTIVE_TAB',
			spec: fill.spec,
			source: 'local',
			cartridgeId: cartridge.id,
			overrides: plan.overrides,
			lorebook: plan.lorebookMode,
			lorebookOverLimit: plan.lorebookOverLimit,
			toast: context,
		});
		const filledRes = pickResponse(res, 'fillResult', '현재 탭에 내용을 채우지 못했어요.');
		if (!filledRes.ok) {
			this.set((s) => ({ fill: { ...s.fill, busy: false, error: filledRes.error } }));
			return;
		}
		const outcome = fillOutcome(context, filledRes.value);
		const nudge = accountHint(res);
		await this.bridge.writePref(PREF_CARRY, {
			cartridgeId: cartridge.id,
			platformId: filledRes.value.platformId === 'unknown' ? null : filledRes.value.platformId,
			at: this.now(),
		} satisfies CarryPref);

		const shown = filledRes.value.toastShown === true || (await this.toast(fillToast(context, outcome)));
		if (shown && this.state.layout === 'popup') {
			if (nudge) await this.bridge.writePref(PREF_PENDING_NUDGE, nudge);
			this.bridge.close();
			return;
		}
		this.set((s) => ({
			fill: { ...s.fill, busy: false, result: outcome },
		}));
		await this.showNudge(nudge);
	}

	private async toast(toast: PageToastSpec): Promise<boolean> {
		const res = await this.bridge.send({ type: 'SHOW_PAGE_TOAST', toast });
		return res.ok;
	}

	/** Mounts the inline dropdown helper on the active saved lorebook editor tab. */
	async mountLorebookPicker(cartridgeId?: string): Promise<void> {
		if (this.needsAck() || this.state.fill.busy) return;
		const persistOnReload = false;

		this.set((s) => ({ fill: { ...s.fill, busy: true, error: null } }));
		const targetId = cartridgeId ?? this.state.fill.cartridge?.id ?? this.state.vaultUi.selectedId;
		let targetCartridge =
			(targetId ? this.state.vault.find((item) => item.id === targetId) : undefined) ?? this.state.fill.cartridge;
		let spec =
			targetId && this.state.fill.cartridge?.id === targetId
				? this.state.fill.spec
				: targetId && this.state.vaultUi.selectedId === targetId
					? this.state.vaultUi.selectedSpec
					: !targetId
						? this.state.fill.spec
						: null;

		if (!spec && targetId) {
			const loaded = pickResponse(await this.bridge.send({ type: 'GET_LOCAL_CARTRIDGE', id: targetId }), 'localSpec', '');
			if (!loaded.ok) {
				this.set((s) => ({ fill: { ...s.fill, busy: false, error: loaded.error } }));
				return;
			}
			spec = loaded.value;
		}
		if (!spec || !targetCartridge) {
			this.set((s) => ({ fill: { ...s.fill, busy: false, error: '채울 카트리지를 찾지 못했어요.' } }));
			return;
		}

		const res = await this.bridge.send({
			type: 'MOUNT_LOREBOOK_PICKER',
			spec,
			cartridgeName: targetCartridge.name,
			persistOnReload,
		});
		if (res.ok && 'inlineList' in res && res.inlineList) {
			this.set((s) => ({ fill: { ...s.fill, cartridge: targetCartridge, spec, busy: false, pickerMounted: false, error: null } }));
			if (this.state.layout === 'popup') this.bridge.close();
			return;
		}
		const mounted = pickResponse(res, 'pickerMounted', '드롭다운 도우미를 켜지 못했어요.');
		if (!mounted.ok) {
			this.set((s) => ({ fill: { ...s.fill, busy: false, error: mounted.error } }));
			return;
		}
		if (!mounted.value) {
			this.set((s) => ({
				fill: { ...s.fill, busy: false, pickerMounted: false, error: '현재 페이지에서 로어북 입력칸을 찾지 못했어요.' },
			}));
			return;
		}
		this.set((s) => ({
			fill: {
				...s.fill,
				cartridge: targetCartridge,
				spec,
				busy: false,
				pickerMounted: true,
				error: null,
			},
		}));
		if (this.state.layout === 'popup') {
			this.bridge.close();
		}
	}

	async unmountLorebookPicker(): Promise<void> {
		if (this.state.fill.busy) return;
		const res = await this.bridge.send({ type: 'UNMOUNT_LOREBOOK_PICKER' });
		if (res.ok) {
			this.set((s) => ({ fill: { ...s.fill, pickerMounted: false, error: null } }));
		}
	}

	private async refreshAfterAutoDetectChange(): Promise<void> {
		await this.readPage();
		if (this.state.screen === 'save') {
			const extracted = pickResponse(await this.bridge.send({ type: 'EXTRACT_ACTIVE_TAB' }), 'extraction', '');
			if (extracted.ok) {
				this.set((s) => ({ page: { ...s.page, extraction: extracted.value } }));
			}
		}
	}

	async setAutoDetectSlot(fingerprint: string, slot: AutoDetectSlotChoice): Promise<void> {
		const scope = this.state.page.inspection?.autoDetectScope;
		if (!scope) return;
		await this.bridge.send({ type: 'SAVE_AUTO_DETECT_MAPPING', scope, fingerprint, slot });
		await this.refreshAfterAutoDetectChange();
	}

	async resetAutoDetectMappings(): Promise<void> {
		const scope = this.state.page.inspection?.autoDetectScope;
		if (!scope) return;
		await this.bridge.send({ type: 'RESET_AUTO_DETECT_MAPPING', scope });
		await this.refreshAfterAutoDetectChange();
		this.set((s) => ({ page: { ...s.page, autoDetectMessage: null } }));
	}

	async exportAutoDetectMappings(scope?: string): Promise<void> {
		const res = await this.bridge.send({
			type: 'EXPORT_AUTO_DETECT_MAPPINGS',
			...(scope ? { scope } : {}),
		});
		const picked = pickResponse(res, 'mappingsJson', '폼 매핑 파일을 만들지 못했어요.');
		if (!picked.ok) {
			this.set((s) => ({
				page: { ...s.page, autoDetectMessage: picked.error },
				vaultUi: { ...s.vaultUi, message: picked.error },
			}));
			return;
		}
		const scopeCount = 'scopeCount' in res && typeof res.scopeCount === 'number' ? res.scopeCount : 0;
		if (scopeCount === 0) {
			const msg = '저장된 폼 매핑이 아직 없어요.';
			this.set((s) => ({
				page: { ...s.page, autoDetectMessage: msg },
				vaultUi: { ...s.vaultUi, message: msg },
			}));
			return;
		}
		this.bridge.download(formMappingFileName(this.now(), scope), picked.value);
		const msg = '폼 매핑 파일을 내보냈어요.';
		this.set((s) => ({
			page: { ...s.page, autoDetectMessage: msg },
			vaultUi: { ...s.vaultUi, message: msg },
		}));
	}

	async importAutoDetectMappings(text: string): Promise<void> {
		const res = await this.bridge.send({ type: 'IMPORT_AUTO_DETECT_MAPPINGS', text });
		const picked = pickResponse(res, 'mappingsImported', '폼 매핑 파일을 가져오지 못했어요.');
		if (!picked.ok) {
			this.set((s) => ({
				page: { ...s.page, autoDetectMessage: picked.error },
				vaultUi: { ...s.vaultUi, message: picked.error },
			}));
			return;
		}
		const { importedScopes, importedFields } = picked.value;
		const msg = `폼 매핑 ${importedScopes}개 사이트(${importedFields}칸)를 가져왔어요.`;
		await this.refreshAfterAutoDetectChange();
		this.set((s) => ({
			page: { ...s.page, autoDetectMessage: msg },
			vaultUi: { ...s.vaultUi, message: msg },
		}));
	}
}
