/**
 * The cartridge content editor's actions over `vaultUi.cartEditor`: open, field edits, chip inputs, repeat rows,
 * keyboard, cancel/discard, draft autosave across popup closes, and save through UPDATE_LOCAL_CARTRIDGE.
 */
import {
	draftFromCartridge,
	isCartridgeDraft,
	MAX_CUSTOM_FIELDS,
	MAX_CUSTOM_LIST_ITEMS,
	NEW_LOREBOOK_TITLE,
	type CartridgeCustomField,
	type CartridgeDraft,
	type CustomFieldType,
	type DraftGreeting,
	type DraftLorebookEntry,
} from '../cartridgeEdit';
import { DEFAULT_VAULT_ID, itemKind, localCartridgeToSpec, type LocalCartridge } from '../localVault';
import { pickResponse } from './bridge';
import type { ControllerContext } from './controller';
import { cartEditorDirty, cartEditorValid, type CartEditorState } from './state';

/** One draft per cartridge, kept while it is dirty so a popup closed by an outside click loses nothing. */
export const PREF_CART_DRAFT_PREFIX = 'pluto_cart_draft_v1:';
/** The cartridge whose draft was written last, for reopening it when nothing is selected yet. */
export const PREF_CART_DRAFT_LAST = 'pluto_cart_draft_last_v1';
export const DRAFT_SAVE_DELAY_MS = 500;
export const SLIDE_MS = 250;
export const ROW_REMOVE_MS = 200;
export const TOAST_MS = 2_400;

/** Clears the detail pane toast after TOAST_MS unless a newer one replaced `text`. */
export function clearToastLater(ctx: ControllerContext, text: string): void {
	setTimeout(() => {
		if (ctx.get().vaultUi.toast === text) ctx.set((s) => ({ vaultUi: { ...s.vaultUi, toast: null } }));
	}, TOAST_MS);
}

export interface StoredCartDraft {
	version: 1;
	id: string;
	baseUpdatedAt: string;
	vaultId: string;
	draft: CartridgeDraft;
}

/** What the handlers read from a keyboard event (React's or the DOM's). */
export interface KeyInput {
	key: string;
	keyCode?: number;
	isComposing?: boolean;
	nativeEvent?: { isComposing?: boolean };
	metaKey?: boolean;
	ctrlKey?: boolean;
	altKey?: boolean;
	shiftKey?: boolean;
	defaultPrevented?: boolean;
	preventDefault(): void;
}

export type TextField = 'name' | 'characterName' | 'shortDescription' | 'characterPrompt' | 'description' | 'firstMessage' | 'exampleChats';

/** An IME is composing: its Enter confirms the composition and must not act. */
export function isComposingKey(event: KeyInput): boolean {
	return Boolean(event.isComposing || event.nativeEvent?.isComposing || event.keyCode === 229);
}

/** A chip as typed: trimmed, leading `#` removed. */
export function normalizeChip(raw: string): string {
	return raw.trim().replace(/^#+/, '').trim();
}

/** Adds chips in order, skipping empty ones and duplicates. */
export function addChips(chips: readonly string[], raw: readonly string[], max = Number.POSITIVE_INFINITY): string[] {
	const next = [...chips];
	for (const part of raw) {
		const chip = normalizeChip(part);
		if (!chip || next.includes(chip) || next.length >= max) continue;
		next.push(chip);
	}
	return next;
}

/** Text with a comma in it: everything before the last comma becomes chips, the rest stays in the input. */
export function splitChipText(text: string): { chips: string[]; rest: string } {
	const parts = text.split(/[,，]/);
	const rest = parts.pop() ?? '';
	return { chips: parts, rest };
}

/** Every input of the editor in document order, as `data-ce-focus` names them. */
export function editorFocusOrder(draft: CartridgeDraft): string[] {
	return [
		'name',
		'characterName',
		'shortDescription',
		'tags',
		'characterPrompt',
		'description',
		'firstMessage',
		...draft.alternativeGreetings.flatMap((row) => [`g:${row.key}:title`, `g:${row.key}:content`]),
		'exampleChats',
		...draft.lorebooks.flatMap((book) =>
			book.entries.flatMap((row) => [`e:${row.key}:title`, `kw:${row.key}`, `e:${row.key}:content`]),
		),
		...draft.customFields.flatMap((field) => [`cf:${field.id}:label`, `cf:${field.id}`]),
		'vault',
	];
}

function chipsOf(draft: CartridgeDraft, target: string): string[] | null {
	if (target === 'tags') return draft.tags;
	if (target.startsWith('kw:')) {
		const key = target.slice(3);
		for (const book of draft.lorebooks) {
			const entry = book.entries.find((row) => row.key === key);
			if (entry) return entry.keywords;
		}
		return null;
	}
	if (target.startsWith('cf:')) {
		const field = draft.customFields.find((item) => item.id === target.slice(3));
		return field && Array.isArray(field.value) ? field.value : null;
	}
	return null;
}

function withChips(draft: CartridgeDraft, target: string, chips: string[]): CartridgeDraft {
	if (target === 'tags') return { ...draft, tags: chips };
	if (target.startsWith('kw:')) {
		const key = target.slice(3);
		return {
			...draft,
			lorebooks: draft.lorebooks.map((book) => ({
				...book,
				entries: book.entries.map((row) => (row.key === key ? { ...row, keywords: chips } : row)),
			})),
		};
	}
	const id = target.slice(3);
	return {
		...draft,
		customFields: draft.customFields.map((field) => (field.id === id ? { ...field, value: chips } : field)),
	};
}

function chipLimit(target: string): number {
	return target.startsWith('cf:') ? MAX_CUSTOM_LIST_ITEMS : Number.POSITIVE_INFINITY;
}

/** Milliseconds for a motion, or 0 where motion is reduced (or there is no window to animate). */
export function motionMs(ms: number): number {
	const media = globalThis.matchMedia;
	if (typeof media !== 'function') return 0;
	return media('(prefers-reduced-motion: reduce)').matches ? 0 : ms;
}

export interface CartEditActions {
	open(id: string): Promise<void>;
	/** Reopens a draft left by a closed popup (selected cartridge first, else the last one edited). */
	resumeDraft(): Promise<void>;
	setText(field: TextField, value: string): void;
	touchTitle(): void;
	setVault(vaultId: string): void;
	chipText(target: string, text: string): void;
	chipKeyDown(target: string, event: KeyInput): void;
	chipBlur(target: string): void;
	removeChip(target: string, chip: string): void;
	/** Enter in a one-line input moves to the next input. */
	lineKeyDown(target: string, event: KeyInput): void;
	addGreeting(): void;
	patchGreeting(key: string, patch: Partial<Pick<DraftGreeting, 'title' | 'content'>>): void;
	removeGreeting(key: string): void;
	addLorebookEntry(): void;
	patchLorebookEntry(key: string, patch: Partial<Pick<DraftLorebookEntry, 'title' | 'content' | 'alwaysOn'>>): void;
	removeLorebookEntry(key: string): void;
	toggleAddFieldMenu(): void;
	closeAddFieldMenu(): void;
	addCustomField(type: CustomFieldType): void;
	patchCustomField(id: string, patch: Partial<Pick<CartridgeCustomField, 'label' | 'value'>>): void;
	removeCustomField(id: string): void;
	/** Esc, ⌘/Ctrl+S and ⌘/Ctrl+Enter anywhere while the editor is open. */
	handleKey(event: KeyInput): void;
	requestCancel(): void;
	/** A list click while editing: leaves at once when pristine, else asks first. */
	requestLeave(nextId: string): void;
	keepEditing(): void;
	discard(): Promise<void>;
	backdropPointer(phase: 'down' | 'up', onBackdrop: boolean): void;
	/** Drops the restored draft and shows the stored cartridge. */
	resetToStored(): Promise<void>;
	save(): Promise<void>;
}

export function createCartEditActions(ctx: ControllerContext, deps: { select(id: string): Promise<void> }): CartEditActions {
	let draftTimer: ReturnType<typeof setTimeout> | null = null;
	let focusSeq = 0;
	let rowSeq = 0;
	let backdropDown = false;

	const editor = (): CartEditorState | null => ctx.get().vaultUi.cartEditor;
	const setEditor = (next: CartEditorState | null) => ctx.set((s) => ({ vaultUi: { ...s.vaultUi, cartEditor: next } }));
	const patchEditor = (patch: Partial<CartEditorState>) => {
		const current = editor();
		if (current) setEditor({ ...current, ...patch });
	};
	const focusPatch = (target: string, select = false): Pick<CartEditorState, 'focus'> => ({
		focus: { target, select, seq: ++focusSeq },
	});
	const newKey = (prefix: string) => `${prefix}${ctx.now().toString(36)}${(++rowSeq).toString(36)}`;
	const draftKey = (id: string) => `${PREF_CART_DRAFT_PREFIX}${id}`;

	const cancelDraftTimer = () => {
		if (draftTimer) clearTimeout(draftTimer);
		draftTimer = null;
	};

	const dropStoredDraft = async (id: string) => {
		cancelDraftTimer();
		await ctx.bridge.removePref(draftKey(id));
		if ((await ctx.bridge.readPref<string>(PREF_CART_DRAFT_LAST)) === id) await ctx.bridge.removePref(PREF_CART_DRAFT_LAST);
	};

	const persistDraft = async () => {
		draftTimer = null;
		const ed = editor();
		if (!ed || ed.closing) return;
		if (!cartEditorDirty(ed)) {
			await dropStoredDraft(ed.id);
			return;
		}
		const record: StoredCartDraft = {
			version: 1,
			id: ed.id,
			baseUpdatedAt: ed.baseUpdatedAt,
			vaultId: ed.vaultId,
			draft: ed.draft,
		};
		await ctx.bridge.writePref(draftKey(ed.id), record);
		await ctx.bridge.writePref(PREF_CART_DRAFT_LAST, ed.id);
	};

	const scheduleDraftSave = () => {
		cancelDraftTimer();
		draftTimer = setTimeout(() => void persistDraft(), DRAFT_SAVE_DELAY_MS);
	};

	const updateDraft = (fn: (draft: CartridgeDraft) => CartridgeDraft, extra: Partial<CartEditorState> = {}) => {
		const ed = editor();
		if (!ed || ed.closing) return;
		setEditor({ ...ed, ...extra, draft: fn(ed.draft), failed: false });
		scheduleDraftSave();
	};

	const later = (ms: number, fn: () => void) => {
		if (ms <= 0) fn();
		else setTimeout(fn, ms);
	};

	const closePanel = (after?: () => void) => {
		cancelDraftTimer();
		const ed = editor();
		if (!ed) return;
		setEditor({
			...ed,
			closing: true,
			confirmDiscard: false,
			addMenuOpen: false,
		});
		later(motionMs(SLIDE_MS), () => {
			if (editor()?.id === ed.id) setEditor(null);
			after?.();
		});
	};

	const loadItem = async (id: string): Promise<LocalCartridge | null> => {
		const selected = ctx.get().vaultUi.selectedItem;
		if (selected?.id === id) return selected;
		const res = pickResponse(await ctx.bridge.send({ type: 'GET_LOCAL_CARTRIDGE', id }), 'localItem', '');
		return res.ok ? res.value : null;
	};

	const startEditor = (item: LocalCartridge, restoredDraft: StoredCartDraft | null) => {
		const initial = draftFromCartridge(item);
		const initialVaultId = item.vaultId ?? DEFAULT_VAULT_ID;
		ctx.set((s) => ({
			vaultUi: {
				...s.vaultUi,
				openMenu: null,
				menuId: null,
				renamingId: null,
				historyOpen: false,
				editor: null,
				panelDetailOpen: true,
				cartEditor: {
					id: item.id,
					baseUpdatedAt: item.updatedAt,
					initial,
					draft: restoredDraft?.draft ?? initial,
					initialVaultId,
					vaultId: restoredDraft?.vaultId ?? initialVaultId,
					titleTouched: false,
					chipText: {},
					addMenuOpen: false,
					confirmDiscard: false,
					restored: restoredDraft !== null,
					busy: false,
					failed: false,
					focus: null,
					addedKey: null,
					removingKeys: [],
					closing: false,
					pendingSelectId: null,
				},
			},
		}));
		later(motionMs(SLIDE_MS), () => {
			if (editor()?.id === item.id) patchEditor(focusPatch('name', true));
		});
	};

	const commitChipText = (target: string) => {
		const ed = editor();
		if (!ed) return;
		const text = ed.chipText[target] ?? '';
		const chips = chipsOf(ed.draft, target);
		if (!chips) return;
		const nextText = { ...ed.chipText, [target]: '' };
		if (!normalizeChip(text)) {
			if (text) patchEditor({ chipText: nextText });
			return;
		}
		updateDraft((draft) => withChips(draft, target, addChips(chips, [text], chipLimit(target))), { chipText: nextText });
	};

	const flushChipTexts = () => {
		const ed = editor();
		if (!ed) return;
		for (const [target, text] of Object.entries(ed.chipText)) if (text) commitChipText(target);
	};

	const focusNext = (target: string) => {
		const ed = editor();
		if (!ed) return;
		const order = editorFocusOrder(ed.draft);
		const next = order[order.indexOf(target) + 1];
		if (next) patchEditor(focusPatch(next));
	};

	const removeRow = (key: string, remove: (draft: CartridgeDraft) => CartridgeDraft) => {
		const ed = editor();
		if (!ed || ed.removingKeys.includes(key)) return;
		const ms = motionMs(ROW_REMOVE_MS);
		if (ms <= 0) {
			updateDraft(remove);
			return;
		}
		patchEditor({ removingKeys: [...ed.removingKeys, key] });
		setTimeout(() => {
			const current = editor();
			if (!current || !current.removingKeys.includes(key)) return;
			updateDraft(remove, {
				removingKeys: current.removingKeys.filter((item) => item !== key),
			});
		}, ms);
	};

	const actions: CartEditActions = {
		async open(id) {
			const item = await loadItem(id);
			if (!item || itemKind(item) !== 'cartridge') return;
			startEditor(item, null);
		},

		async resumeDraft() {
			const selected = ctx.get().vaultUi.selectedId;
			const last = await ctx.bridge.readPref<string>(PREF_CART_DRAFT_LAST);
			const ids = [...new Set([selected, last].filter((id): id is string => typeof id === 'string' && id.length > 0))];
			for (const id of ids) {
				const record = await ctx.bridge.readPref<StoredCartDraft>(draftKey(id));
				if (record === undefined) continue;
				const item = record?.id === id && isCartridgeDraft(record.draft) ? await loadItem(id) : null;
				if (!item || itemKind(item) !== 'cartridge' || item.updatedAt !== record.baseUpdatedAt) {
					await dropStoredDraft(id);
					continue;
				}
				if (ctx.get().vaultUi.selectedId !== id) {
					ctx.set((s) => ({
						vaultUi: {
							...s.vaultUi,
							selectedId: id,
							selectedItem: item,
							selectedSpec: localCartridgeToSpec(item),
						},
					}));
				}
				const vaultId = typeof record.vaultId === 'string' ? record.vaultId : (item.vaultId ?? DEFAULT_VAULT_ID);
				startEditor(item, { ...record, vaultId });
				return;
			}
		},

		setText(field, value) {
			updateDraft((draft) => ({ ...draft, [field]: value }));
		},

		touchTitle() {
			if (editor() && !editor()!.titleTouched) patchEditor({ titleTouched: true });
		},

		setVault(vaultId) {
			const ed = editor();
			if (!ed || ed.closing) return;
			setEditor({ ...ed, vaultId, failed: false });
			scheduleDraftSave();
		},

		chipText(target, text) {
			const ed = editor();
			if (!ed) return;
			const chips = chipsOf(ed.draft, target);
			if (!chips) return;
			if (!/[,，]/.test(text)) {
				patchEditor({ chipText: { ...ed.chipText, [target]: text } });
				return;
			}
			const { chips: parts, rest } = splitChipText(text);
			updateDraft((draft) => withChips(draft, target, addChips(chips, parts, chipLimit(target))), {
				chipText: { ...ed.chipText, [target]: rest },
			});
		},

		chipKeyDown(target, event) {
			const ed = editor();
			if (!ed) return;
			if (event.key === 'Enter') {
				if (isComposingKey(event) || event.metaKey || event.ctrlKey) return;
				event.preventDefault();
				if (normalizeChip(ed.chipText[target] ?? '')) commitChipText(target);
				else focusNext(target);
				return;
			}
			if (event.key === 'Backspace' && !(ed.chipText[target] ?? '')) {
				const chips = chipsOf(ed.draft, target);
				if (!chips?.length) return;
				event.preventDefault();
				updateDraft((draft) => withChips(draft, target, chips.slice(0, -1)));
			}
		},

		chipBlur: (target) => commitChipText(target),

		removeChip(target, chip) {
			const ed = editor();
			const chips = ed ? chipsOf(ed.draft, target) : null;
			if (!chips) return;
			updateDraft((draft) =>
				withChips(
					draft,
					target,
					chips.filter((item) => item !== chip),
				),
			);
		},

		lineKeyDown(target, event) {
			if (event.key !== 'Enter' || isComposingKey(event) || event.metaKey || event.ctrlKey || event.altKey) return;
			event.preventDefault();
			focusNext(target);
		},

		addGreeting() {
			const key = newKey('ng');
			updateDraft(
				(draft) => ({
					...draft,
					alternativeGreetings: [...draft.alternativeGreetings, { key, origin: null, title: '', content: '' }],
				}),
				{ addedKey: key, ...focusPatch(`g:${key}:content`) },
			);
		},

		patchGreeting(key, patch) {
			updateDraft((draft) => ({
				...draft,
				alternativeGreetings: draft.alternativeGreetings.map((row) => (row.key === key ? { ...row, ...patch } : row)),
			}));
		},

		removeGreeting(key) {
			removeRow(key, (draft) => ({
				...draft,
				alternativeGreetings: draft.alternativeGreetings.filter((row) => row.key !== key),
			}));
		},

		addLorebookEntry() {
			const key = newKey('ne');
			const entry: DraftLorebookEntry = {
				key,
				origin: null,
				title: '',
				keywords: [],
				content: '',
				alwaysOn: false,
			};
			updateDraft(
				(draft) => {
					const books =
						draft.lorebooks.length > 0
							? draft.lorebooks
							: [
									{
										key: newKey('nb'),
										origin: null,
										title: NEW_LOREBOOK_TITLE,
										entries: [],
									},
								];
					const lastIndex = books.length - 1;
					return {
						...draft,
						lorebooks: books.map((book, index) =>
							index === lastIndex ? { ...book, entries: [...book.entries, entry] } : book,
						),
					};
				},
				{ addedKey: key, ...focusPatch(`e:${key}:title`) },
			);
		},

		patchLorebookEntry(key, patch) {
			updateDraft((draft) => ({
				...draft,
				lorebooks: draft.lorebooks.map((book) => ({
					...book,
					entries: book.entries.map((row) => (row.key === key ? { ...row, ...patch } : row)),
				})),
			}));
		},

		removeLorebookEntry(key) {
			removeRow(key, (draft) => ({
				...draft,
				lorebooks: draft.lorebooks.map((book) => ({
					...book,
					entries: book.entries.filter((row) => row.key !== key),
				})),
			}));
		},

		toggleAddFieldMenu() {
			const ed = editor();
			if (ed) patchEditor({ addMenuOpen: !ed.addMenuOpen });
		},

		closeAddFieldMenu() {
			if (editor()?.addMenuOpen) patchEditor({ addMenuOpen: false });
		},

		addCustomField(type) {
			const ed = editor();
			if (!ed || ed.draft.customFields.length >= MAX_CUSTOM_FIELDS) {
				patchEditor({ addMenuOpen: false });
				return;
			}
			const id = newKey('cf');
			updateDraft(
				(draft) => ({
					...draft,
					customFields: [
						...draft.customFields,
						{
							id,
							type,
							label: '',
							value: type === 'list' ? [] : '',
						},
					],
				}),
				{
					addMenuOpen: false,
					addedKey: id,
					...focusPatch(`cf:${id}:label`),
				},
			);
		},

		patchCustomField(id, patch) {
			updateDraft((draft) => ({
				...draft,
				customFields: draft.customFields.map((field) => (field.id === id ? { ...field, ...patch } : field)),
			}));
		},

		removeCustomField(id) {
			removeRow(id, (draft) => ({
				...draft,
				customFields: draft.customFields.filter((field) => field.id !== id),
			}));
		},

		handleKey(event) {
			const ed = editor();
			if (!ed || ed.closing || isComposingKey(event)) return;
			if (event.key === 'Escape') {
				event.preventDefault();
				if (ed.addMenuOpen) patchEditor({ addMenuOpen: false });
				else if (ed.confirmDiscard) actions.keepEditing();
				else actions.requestCancel();
				return;
			}
			const mod = event.metaKey || event.ctrlKey;
			if (mod && (event.key === 'Enter' || event.key.toLowerCase() === 's')) {
				event.preventDefault();
				if (!ed.confirmDiscard) void actions.save();
			}
		},

		requestCancel() {
			const ed = editor();
			if (!ed || ed.closing) return;
			if (cartEditorDirty(ed))
				patchEditor({
					confirmDiscard: true,
					addMenuOpen: false,
					pendingSelectId: null,
				});
			else closePanel(() => void dropStoredDraft(ed.id));
		},

		requestLeave(nextId) {
			const ed = editor();
			if (!ed) return;
			if (ed.closing) return;
			if (cartEditorDirty(ed)) {
				patchEditor({
					confirmDiscard: true,
					addMenuOpen: false,
					pendingSelectId: nextId,
				});
				return;
			}
			closePanel(() => void deps.select(nextId));
		},

		keepEditing() {
			backdropDown = false;
			patchEditor({ confirmDiscard: false, pendingSelectId: null });
		},

		async discard() {
			const ed = editor();
			if (!ed) return;
			backdropDown = false;
			await dropStoredDraft(ed.id);
			const next = ed.pendingSelectId;
			closePanel(next ? () => void deps.select(next) : undefined);
		},

		backdropPointer(phase, onBackdrop) {
			if (phase === 'down') {
				backdropDown = onBackdrop;
				return;
			}
			const close = backdropDown && onBackdrop;
			backdropDown = false;
			if (close) actions.keepEditing();
		},

		async resetToStored() {
			const ed = editor();
			if (!ed) return;
			await dropStoredDraft(ed.id);
			const current = editor();
			if (!current || current.id !== ed.id) return;
			setEditor({
				...current,
				draft: current.initial,
				vaultId: current.initialVaultId,
				chipText: {},
				restored: false,
				failed: false,
				titleTouched: false,
				removingKeys: [],
				...focusPatch('name', true),
			});
		},

		async save() {
			flushChipTexts();
			const ed = editor();
			if (!ed || ed.busy || ed.closing || !cartEditorDirty(ed)) return;
			if (!cartEditorValid(ed)) {
				patchEditor({ titleTouched: true, ...focusPatch('name') });
				return;
			}
			cancelDraftTimer();
			patchEditor({ busy: true, failed: false });
			const res = await ctx.bridge.send({
				type: 'UPDATE_LOCAL_CARTRIDGE',
				id: ed.id,
				draft: ed.draft,
			});
			const saved = pickResponse(res, 'localItem', '');
			const listed = pickResponse(res, 'localCartridges', '');
			if (!saved.ok || !listed.ok) {
				patchEditor({ busy: false, failed: true });
				await persistDraft();
				return;
			}
			let item = saved.value;
			let list = listed.value;
			let message: string | null = null;
			if (ed.vaultId !== ed.initialVaultId) {
				const moved = await ctx.bridge.send({
					type: 'MOVE_ITEM_TO_VAULT',
					id: ed.id,
					vaultId: ed.vaultId,
				});
				const movedItem = pickResponse(moved, 'localItem', '보관함을 옮기지 못했어요.');
				const movedList = pickResponse(moved, 'localCartridges', '보관함을 옮기지 못했어요.');
				if (movedItem.ok && movedList.ok) {
					item = movedItem.value;
					list = movedList.value;
				} else {
					message = movedItem.ok ? (movedList.ok ? null : movedList.error) : movedItem.error;
				}
			}
			await dropStoredDraft(ed.id);
			const spec = localCartridgeToSpec(item);
			const summary = list.find((entry) => entry.id === item.id) ?? null;
			ctx.set((s) => ({
				vault: list,
				vaultUi: {
					...s.vaultUi,
					...(s.vaultUi.selectedId === item.id ? { selectedItem: item, selectedSpec: spec } : {}),
					toast: '저장했어요',
					...(message ? { message } : {}),
				},
				...(s.fill.cartridge?.id === item.id ? { fill: { ...s.fill, cartridge: summary, spec } } : {}),
			}));
			closePanel();
			clearToastLater(ctx, '저장했어요');
		},
	};
	return actions;
}
