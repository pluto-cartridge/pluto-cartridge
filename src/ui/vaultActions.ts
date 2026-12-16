/** Vault screen actions: 2-axis vault & type filters, sort, item/folder CRUD, activity recording, and JSON backup. */
import { sharedCustomFields } from '../cartridgeEdit';
import {
	DEFAULT_VAULT_ID,
	TRASH_VAULT_ID,
	itemKind,
	type LocalCartridge,
	type VaultFolderColor,
} from '../localVault';
import type { ExtensionCharacterSpec } from '../types';
import { pickResponse } from './bridge';
import { clearToastLater } from './cartEditActions';
import type { ControllerContext } from './controller';
import {
	EMPTY_FILL,
	EMPTY_VAULT_UI,
	pageSupported,
	visibleCartridges,
	type ExpandableField,
	type HeaderMenu,
	type ItemEditorDraft,
	type VaultSort,
	type VaultTypeFilter,
	type VaultUiState,
} from './state';

export interface VaultActions {
	setQuery(query: string): void;
	select(id: string): Promise<void>;
	closePanelDetail(): void;
	setVaultFilter(vaultFilter: string): void;
	setTypeFilter(typeFilter: VaultTypeFilter): void;
	setSort(sort: VaultSort): void;
	toggleHeaderMenu(menu: Exclude<HeaderMenu, null>): void;
	closeMenus(): void;
	startCreateVault(): void;
	setNewVaultName(name: string): void;
	cancelCreateVault(): void;
	commitCreateVault(color?: VaultFolderColor): Promise<void>;
	deleteVaultFolder(id: string): Promise<void>;
	moveToVault(id: string, vaultId: string): Promise<void>;
	trashItem(id: string): Promise<void>;
	/** 복제: copies the item, selects the copy and says so in the toast. */
	duplicateItem(id: string): Promise<void>;
	/** 맨 위에 고정 / 고정 해제. */
	setPinned(id: string, pinned: boolean): Promise<void>;
	restoreItem(id: string): Promise<void>;
	toggleBulkMode(): void;
	toggleBulkId(id: string): void;
	deleteBulkSelected(): Promise<void>;
	copyField(key: string, text: string): Promise<void>;
	copyAll(name: string, spec: ExtensionCharacterSpec | null, item?: LocalCartridge | null): Promise<void>;
	toggleLorebookPreview(): void;
	toggleExpandField(field: ExpandableField): void;
	toggleMenu(id: string): void;
	startRename(id: string): void;
	setRenameDraft(name: string): void;
	commitRename(): Promise<void>;
	cancelRename(): void;
	askDelete(id: string): void;
	cancelDelete(): void;
	confirmDelete(): Promise<void>;
	openCreateEditor(kind: 'persona' | 'usernote'): void;
	openEditEditor(id: string): Promise<void>;
	patchEditor(patch: Partial<ItemEditorDraft>): void;
	addEditorKeyword(raw: string): void;
	removeEditorKeyword(keyword: string): void;
	addEditorTag(raw: string): void;
	removeEditorTag(tag: string): void;
	closeEditor(): void;
	saveEditor(asCopy?: boolean): Promise<void>;
	openHistory(id: string): Promise<void>;
	closeHistory(): void;
	selectHistoryRevision(revisionId: string | null): void;
	restoreHistoryRevision(id: string, revisionId: string): Promise<void>;
	exportJson(): Promise<void>;
	importJson(text: string): Promise<void>;
}

export function backupFileName(now: number): string {
	const date = new Date(now);
	const pad = (n: number) => String(n).padStart(2, '0');
	return `pluto-cartridges-${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}.json`;
}

export function importMessage(result: { imported: number; renamed: number; unchanged: number }): string {
	if (result.imported === 0 && result.renamed === 0) return '새로 가져온 항목이 없어요. 이미 다 있어요.';
	const parts = [`${result.imported + result.renamed}개를 가져왔어요`];
	if (result.renamed > 0) parts.push(`${result.renamed}개는 같은 이름이 있어 따로 담았어요`);
	if (result.unchanged > 0) parts.push(`${result.unchanged}개는 이미 있어요`);
	return parts.join(' · ');
}

/** The text 전체 복사 puts on the clipboard; a creator's memo fields stay out. */
export function buildCopyAllText(name: string, spec: ExtensionCharacterSpec | null, item: LocalCartridge | null): string {
	const kind = item ? itemKind(item) : 'cartridge';
	if (kind === 'persona' && item?.persona) {
		const p = item.persona;
		return [
			`[페르소나] ${p.personaName || name}`,
			p.appearance?.trim() ? `[외형]\n${p.appearance.trim()}` : '',
			p.personality?.trim() ? `[성격]\n${p.personality.trim()}` : '',
			p.background?.trim() ? `[배경]\n${p.background.trim()}` : '',
			p.extra?.trim() ? `[기타]\n${p.extra.trim()}` : '',
		]
			.filter(Boolean)
			.join('\n\n');
	}
	if (kind === 'usernote' && item?.usernote) {
		const n = item.usernote;
		return [
			`[유저 노트] ${n.title || name}`,
			n.applyScope === 'keyword' && n.keywords?.length ? `[키워드]\n${n.keywords.join(', ')}` : '[적용 조건]\n항상 적용',
			n.content.trim(),
		]
			.filter(Boolean)
			.join('\n\n');
	}
	return [
		name ? `[이름]\n${name}` : '',
		spec?.shortDescription?.trim() ? `[한 줄 소개]\n${spec.shortDescription.trim()}` : '',
		spec?.description?.trim() ? `[소개]\n${spec.description.trim()}` : '',
		spec?.characterPrompt?.trim() ? `[시스템 프롬프트]\n${spec.characterPrompt.trim()}` : '',
		spec?.firstMessage?.trim() ? `[첫 인사말]\n${spec.firstMessage.trim()}` : '',
		...sharedCustomFields(item?.customFields).map((field) => {
			const value = Array.isArray(field.value) ? field.value.join(', ') : field.value.trim();
			return value ? `[${field.label.trim() || '내 필드'}]\n${value}` : '';
		}),
	]
		.filter(Boolean)
		.join('\n\n');
}

export function createVaultActions(ctx: ControllerContext): VaultActions {
	const patch = (next: Partial<VaultUiState>) => ctx.set((s) => ({ vaultUi: { ...s.vaultUi, ...next } }));

	const recordWebsiteOnSelected = async (itemId: string) => {
		const url = ctx.get().page.inspection?.url;
		if (!url) return;
		const res = await ctx.bridge.send({ type: 'RECORD_ITEM_ACTIVITY', id: itemId, website: url });
		if (!res.ok || !('localItem' in res) || !('localCartridges' in res)) return;
		const stillSelected = ctx.get().vaultUi.selectedId === itemId;
		ctx.set((s) => ({
			vault: res.localCartridges,
			...(stillSelected ? { vaultUi: { ...s.vaultUi, selectedItem: res.localItem } } : {}),
		}));
	};

	const loadItemDetails = async (id: string) => {
		const res = await ctx.bridge.send({ type: 'GET_LOCAL_CARTRIDGE', id });
		if (ctx.get().vaultUi.selectedId !== id) return;
		const specRes = pickResponse(res, 'localSpec', '');
		const itemRes = pickResponse(res, 'localItem', '');
		const spec = specRes.ok ? specRes.value : null;
		const item = itemRes.ok ? itemRes.value : null;
		const summary = ctx.get().vault.find((entry) => entry.id === id) ?? null;
		patch({ selectedSpec: spec, selectedItem: item });
		if (ctx.get().screen === 'home' || ctx.get().fill.cartridge?.id !== id) {
			ctx.set({ fill: { ...EMPTY_FILL, cartridge: summary, spec } });
		}
	};

	const syncSelectionAfterFilter = async () => {
		const state = ctx.get();
		const visible = visibleCartridges(state.vault, state.vaultUi);
		if (visible.some((item) => item.id === state.vaultUi.selectedId)) return;
		const fallback = visible[0]?.id ?? null;
		patch({
			selectedId: fallback,
			copiedKey: null,
			lorebookPreviewOpen: false,
			expandedField: null,
			historyOpen: false,
			historyRevId: null,
			editor: null,
		});
		if (!fallback) {
			patch({ selectedSpec: null, selectedItem: null });
			if (ctx.get().screen === 'home') ctx.set({ fill: EMPTY_FILL });
			return;
		}
		await loadItemDetails(fallback);
	};

	const ensureWorkspaceScreen = () => {
		const current = ctx.get().screen;
		if (current !== 'home' && current !== 'vault') {
			ctx.go(pageSupported(ctx.get()) ? 'home' : 'vault');
		}
	};

	const targetCreationVaultId = (): string => {
		const f = ctx.get().vaultUi.vaultFilter;
		return f !== 'all' && f !== TRASH_VAULT_ID ? f : DEFAULT_VAULT_ID;
	};

	const showToast = (toast: string) => {
		patch({ toast });
		clearToastLater(ctx, toast);
	};

	const actions: VaultActions = {
		setQuery: (query) => {
			patch({ query, message: null });
			void syncSelectionAfterFilter();
		},
		async select(id) {
			const summary = ctx.get().vault.find((item) => item.id === id);
			if (!summary) return;
			const editing = ctx.get().vaultUi.cartEditor;
			if (editing) {
				if (editing.id !== id) ctx.leaveCartEditor(id);
				return;
			}
			if (ctx.get().screen === 'fill') {
				await ctx.openFill(id);
				return;
			}
			patch({
				selectedId: id,
				openMenu: null,
				copiedKey: null,
				lorebookPreviewOpen: false,
				expandedField: null,
				confirmDeleteId: null,
				editor: null,
				historyOpen: false,
				historyRevId: null,
				panelDetailOpen: true,
			});
			await loadItemDetails(id);
		},
		closePanelDetail: () => {
			// A supported page opens Home, where the panel always hides its list.
			if (ctx.get().layout === 'panel' && ctx.get().screen === 'home') ctx.go('vault');
			patch({ panelDetailOpen: false, openMenu: null, menuId: null, editor: null, historyOpen: false });
		},
		setVaultFilter: (vaultFilter) => {
			patch({
				vaultFilter,
				message: null,
				openMenu: null,
				creatingVault: false,
				bulkMode: false,
				bulkIds: [],
				confirmDeleteId: null,
				editor: null,
				historyOpen: false,
				historyRevId: null,
			});
			void syncSelectionAfterFilter();
		},
		setTypeFilter: (typeFilter) => {
			patch({ typeFilter, openMenu: null, message: null });
			void syncSelectionAfterFilter();
		},
		setSort: (sort) => patch({ sort, openMenu: null }),
		toggleHeaderMenu: (menu) =>
			patch({
				openMenu: ctx.get().vaultUi.openMenu === menu ? null : menu,
				menuId: null,
				creatingVault: false,
			}),
		closeMenus: () => patch({ openMenu: null, menuId: null, creatingVault: false }),
		startCreateVault: () => patch({ creatingVault: true, newVaultName: '', message: null }),
		setNewVaultName: (newVaultName) => patch({ newVaultName }),
		cancelCreateVault: () => patch({ creatingVault: false, newVaultName: '' }),
		async commitCreateVault(color = 'coral') {
			const name = ctx.get().vaultUi.newVaultName.trim();
			if (!name) return;
			const res = await ctx.bridge.send({ type: 'CREATE_VAULT_FOLDER', name, color });
			const picked = pickResponse(res, 'vaultFolders', '보관함을 만들지 못했어요.');
			if (!picked.ok) {
				patch({ message: picked.error });
				return;
			}
			const created = picked.value.at(-1);
			ctx.set((s) => ({
				vaultFolders: picked.value,
				vaultUi: {
					...s.vaultUi,
					creatingVault: false,
					newVaultName: '',
					openMenu: null,
					vaultFilter: created?.id ?? s.vaultUi.vaultFilter,
					message: null,
				},
			}));
			void syncSelectionAfterFilter();
		},
		async deleteVaultFolder(id) {
			const res = await ctx.bridge.send({ type: 'DELETE_VAULT_FOLDER', id });
			const picked = pickResponse(res, 'vaultFolders', '보관함을 삭제하지 못했어요.');
			if (!picked.ok) {
				patch({ message: picked.error });
				return;
			}
			ctx.set((s) => ({
				vaultFolders: picked.value,
				vaultUi: {
					...s.vaultUi,
					vaultFilter: s.vaultUi.vaultFilter === id ? 'all' : s.vaultUi.vaultFilter,
					openMenu: null,
				},
			}));
			await ctx.reloadVault();
		},
		async moveToVault(id, vaultId) {
			const res = await ctx.bridge.send({ type: 'MOVE_ITEM_TO_VAULT', id, vaultId });
			const itemPicked = pickResponse(res, 'localItem', '보관함을 옮기지 못했어요.');
			if (!itemPicked.ok) {
				patch({ message: itemPicked.error });
				return;
			}
			const listPicked = pickResponse(res, 'localCartridges', '보관함을 옮기지 못했어요.');
			if (!listPicked.ok) {
				patch({ message: listPicked.error });
				return;
			}
			ctx.set((s) => ({
				vault: listPicked.value,
				vaultUi: {
					...s.vaultUi,
					openMenu: null,
					menuId: null,
					...(s.vaultUi.selectedId === id ? { selectedItem: itemPicked.value } : {}),
				},
			}));
			await syncSelectionAfterFilter();
		},
		async trashItem(id) {
			const res = await ctx.bridge.send({ type: 'TRASH_LOCAL_ITEM', id });
			if (!res.ok) {
				patch({ message: res.error });
				return;
			}
			patch({ openMenu: null, menuId: null, confirmDeleteId: null });
			await ctx.reloadVault();
		},
		async duplicateItem(id) {
			patch({ openMenu: null, menuId: null });
			const res = await ctx.bridge.send({ type: 'DUPLICATE_LOCAL_CARTRIDGE', id });
			const copy = pickResponse(res, 'localItem', '복제하지 못했어요.');
			const list = pickResponse(res, 'localCartridges', '복제하지 못했어요.');
			if (!copy.ok || !list.ok) {
				patch({ message: copy.ok ? (list.ok ? null : list.error) : copy.error });
				return;
			}
			ctx.set({ vault: list.value });
			await actions.select(copy.value.id);
			showToast(`「${copy.value.name}」을 만들었어요`);
		},
		async setPinned(id, pinned) {
			patch({ openMenu: null, menuId: null });
			const res = await ctx.bridge.send({ type: 'SET_LOCAL_CARTRIDGE_PINNED', id, pinned });
			const item = pickResponse(res, 'localItem', '고정하지 못했어요.');
			const list = pickResponse(res, 'localCartridges', '고정하지 못했어요.');
			if (!item.ok || !list.ok) {
				patch({ message: item.ok ? (list.ok ? null : list.error) : item.error });
				return;
			}
			ctx.set((s) => ({
				vault: list.value,
				vaultUi: { ...s.vaultUi, ...(s.vaultUi.selectedId === id ? { selectedItem: item.value } : {}) },
			}));
			showToast(pinned ? '맨 위에 고정했어요' : '고정을 해제했어요');
		},
		async restoreItem(id) {
			const res = await ctx.bridge.send({ type: 'RESTORE_LOCAL_ITEM', id });
			if (!res.ok) {
				patch({ message: res.error });
				return;
			}
			patch({ openMenu: null, menuId: null, vaultFilter: 'all', typeFilter: 'all', query: '', message: null });
			await ctx.reloadVault();
			await actions.select(id);
			showToast('보관함으로 복원했어요');
		},
		toggleBulkMode: () =>
			patch({
				bulkMode: !ctx.get().vaultUi.bulkMode,
				bulkIds: [],
				openMenu: null,
				menuId: null,
				confirmDeleteId: null,
			}),
		toggleBulkId: (id) => {
			const current = ctx.get().vaultUi.bulkIds;
			const next = current.includes(id) ? current.filter((item) => item !== id) : [...current, id];
			patch({ bulkIds: next });
		},
		async deleteBulkSelected() {
			const { bulkIds, vaultFilter } = ctx.get().vaultUi;
			const ids = [...bulkIds];
			if (ids.length === 0) return;
			let error: string | null = null;
			for (const id of ids) {
				if (vaultFilter === TRASH_VAULT_ID) {
					const res = pickResponse(await ctx.bridge.send({ type: 'DELETE_LOCAL_CARTRIDGE', id }), 'localDeleted', '지우지 못했어요.');
					if (!res.ok) error = res.error;
				} else {
					const res = await ctx.bridge.send({ type: 'TRASH_LOCAL_ITEM', id });
					if (!res.ok) error = res.error;
				}
			}
			patch({ bulkMode: false, bulkIds: [], confirmDeleteId: null, message: error });
			await ctx.reloadVault();
		},
		async copyField(key, text) {
			if (!text) return;
			try {
				await globalThis.navigator?.clipboard?.writeText?.(text);
			} catch {
				// Headless test runs have no clipboard permission; state feedback remains consistent.
			}
			patch({ copiedKey: key });
			const selectedId = ctx.get().vaultUi.selectedId;
			if (selectedId && !key.startsWith('rev-') && ctx.get().vaultUi.vaultFilter !== TRASH_VAULT_ID) {
				void recordWebsiteOnSelected(selectedId);
			}
		},
		async copyAll(name, spec, item = ctx.get().vaultUi.selectedItem) {
			const full = buildCopyAllText(name, spec, item);
			if (!full) return;
			try {
				await globalThis.navigator?.clipboard?.writeText?.(full);
			} catch {
				// Headless test runs have no clipboard permission; feedback badge updates reliably.
			}
			patch({ copiedKey: 'all' });
			const selectedId = item?.id ?? ctx.get().vaultUi.selectedId;
			if (selectedId && ctx.get().vaultUi.vaultFilter !== TRASH_VAULT_ID) {
				void recordWebsiteOnSelected(selectedId);
			}
		},
		toggleLorebookPreview: () => patch({ lorebookPreviewOpen: !ctx.get().vaultUi.lorebookPreviewOpen }),
		toggleExpandField: (field) => patch({ expandedField: ctx.get().vaultUi.expandedField === field ? null : field }),
		toggleMenu: (id) =>
			patch({
				menuId: ctx.get().vaultUi.menuId === id ? null : id,
				confirmDeleteId: null,
				renamingId: null,
				openMenu: null,
			}),
		startRename(id) {
			const item = ctx.get().vault.find((cartridge) => cartridge.id === id);
			if (item) {
				patch({
					selectedId: id,
					renamingId: id,
					renameDraft: item.name,
					menuId: null,
					openMenu: null,
					confirmDeleteId: null,
					message: null,
				});
			}
		},
		setRenameDraft: (renameDraft) => patch({ renameDraft }),
		async commitRename() {
			const { renamingId, renameDraft } = ctx.get().vaultUi;
			const name = renameDraft.trim();
			if (!renamingId || !name) return;
			const res = pickResponse(
				await ctx.bridge.send({ type: 'RENAME_LOCAL_CARTRIDGE', id: renamingId, name }),
				'localRenamed',
				'이름을 바꾸지 못했어요.',
			);
			if (!res.ok) {
				patch({ message: res.error });
				return;
			}
			ctx.set((s) => ({ vault: res.value, vaultUi: { ...s.vaultUi, renamingId: null, renameDraft: '' } }));
			if (ctx.get().vaultUi.selectedId === renamingId) {
				await loadItemDetails(renamingId);
			}
		},
		cancelRename: () => patch({ renamingId: null, renameDraft: '' }),
		askDelete: (id) => patch({ confirmDeleteId: id, menuId: null, openMenu: null }),
		cancelDelete: () => patch({ confirmDeleteId: null }),
		async confirmDelete() {
			const id = ctx.get().vaultUi.confirmDeleteId;
			if (!id) return;
			const res = pickResponse(await ctx.bridge.send({ type: 'DELETE_LOCAL_CARTRIDGE', id }), 'localDeleted', '지우지 못했어요.');
			patch({
				confirmDeleteId: null,
				openMenu: null,
				selectedId: ctx.get().vaultUi.selectedId === id ? null : ctx.get().vaultUi.selectedId,
				selectedSpec: ctx.get().vaultUi.selectedId === id ? null : ctx.get().vaultUi.selectedSpec,
				selectedItem: ctx.get().vaultUi.selectedId === id ? null : ctx.get().vaultUi.selectedItem,
				message: res.ok ? null : res.error,
			});
			await ctx.reloadVault();
		},
		openCreateEditor(kind) {
			ensureWorkspaceScreen();
			const vaultId = targetCreationVaultId();
			const draft: ItemEditorDraft =
				kind === 'persona'
					? {
							mode: 'create',
							kind: 'persona',
							id: null,
							vaultId,
							personaName: '',
							appearance: '',
							personality: '',
							background: '',
							extra: '',
							tags: [],
							tagDraft: '',
							busy: false,
							error: null,
					  }
					: {
							mode: 'create',
							kind: 'usernote',
							id: null,
							vaultId,
							title: '',
							content: '',
							applyScope: 'always',
							keywords: [],
							keywordDraft: '',
							tags: [],
							tagDraft: '',
							busy: false,
							error: null,
					  };
			patch({ editor: draft, openMenu: null, menuId: null, historyOpen: false, historyRevId: null, panelDetailOpen: true });
		},
		async openEditEditor(id) {
			ensureWorkspaceScreen();
			let item = ctx.get().vaultUi.selectedItem;
			if (!item || item.id !== id) {
				const fetched = pickResponse(await ctx.bridge.send({ type: 'GET_LOCAL_CARTRIDGE', id }), 'localItem', '');
				if (!fetched.ok) return;
				item = fetched.value;
			}
			const kind = itemKind(item);
			if (kind === 'persona') {
				const p = item.persona;
				patch({
					openMenu: null,
					menuId: null,
					historyOpen: false,
					panelDetailOpen: true,
					editor: {
						mode: 'edit',
						base: { name: item.name, vaultId: item.vaultId, persona: item.persona, usernote: item.usernote },
						kind: 'persona',
						id: item.id,
						vaultId: item.vaultId ?? DEFAULT_VAULT_ID,
						personaName: p?.personaName ?? item.name,
						appearance: p?.appearance ?? '',
						personality: p?.personality ?? '',
						background: p?.background ?? '',
						extra: p?.extra ?? '',
						tags: [...(p?.tags ?? [])],
						tagDraft: '',
						busy: false,
						error: null,
					},
				});
			} else if (kind === 'usernote') {
				const n = item.usernote;
				patch({
					openMenu: null,
					menuId: null,
					historyOpen: false,
					panelDetailOpen: true,
					editor: {
						mode: 'edit',
						base: { name: item.name, vaultId: item.vaultId, persona: item.persona, usernote: item.usernote },
						kind: 'usernote',
						id: item.id,
						vaultId: item.vaultId ?? DEFAULT_VAULT_ID,
						title: n?.title ?? item.name,
						content: n?.content ?? '',
						applyScope: n?.applyScope ?? 'always',
						keywords: [...(n?.keywords ?? [])],
						keywordDraft: '',
						tags: [...(n?.tags ?? [])],
						tagDraft: '',
						busy: false,
						error: null,
					},
				});
			}
		},
		patchEditor(nextPatch) {
			const ed = ctx.get().vaultUi.editor;
			if (!ed) return;
			patch({ editor: { ...ed, ...nextPatch } as ItemEditorDraft });
		},
		addEditorKeyword(raw) {
			const ed = ctx.get().vaultUi.editor;
			if (!ed || ed.kind !== 'usernote') return;
			const kw = raw.trim().replace(/^#+/, '').trim();
			if (!kw || ed.keywords.includes(kw)) {
				patch({ editor: { ...ed, keywordDraft: '' } });
				return;
			}
			patch({ editor: { ...ed, keywords: [...ed.keywords, kw], keywordDraft: '' } });
		},
		removeEditorKeyword(keyword) {
			const ed = ctx.get().vaultUi.editor;
			if (!ed || ed.kind !== 'usernote') return;
			patch({ editor: { ...ed, keywords: ed.keywords.filter((k) => k !== keyword) } });
		},
		addEditorTag(raw) {
			const ed = ctx.get().vaultUi.editor;
			if (!ed) return;
			const tag = raw.trim().replace(/^#+/, '').trim();
			if (!tag || ed.tags.includes(tag)) {
				patch({ editor: { ...ed, tagDraft: '' } });
				return;
			}
			patch({ editor: { ...ed, tags: [...ed.tags, tag], tagDraft: '' } });
		},
		removeEditorTag(tag) {
			const ed = ctx.get().vaultUi.editor;
			if (!ed) return;
			patch({ editor: { ...ed, tags: ed.tags.filter((t) => t !== tag) } });
		},
		closeEditor: () => patch({ editor: null }),
		async saveEditor(asCopy = false) {
			const pending = ctx.get().vaultUi.editor;
			if (!pending || pending.busy) return;
			if (pending.tagDraft.trim()) actions.addEditorTag(pending.tagDraft);
			if (pending.kind === 'usernote' && pending.applyScope === 'keyword' && pending.keywordDraft.trim()) {
				actions.addEditorKeyword(pending.keywordDraft);
			}
			const ed = ctx.get().vaultUi.editor;
			if (!ed || ed.busy) return;
			patch({ editor: { ...ed, busy: true, error: null } });
			const input =
				ed.kind === 'persona'
					? {
							...(ed.id && !asCopy ? { id: ed.id, base: ed.base } : {}),
							kind: 'persona' as const,
							vaultId: ed.vaultId,
							name: ed.personaName.trim(),
							persona: {
								personaName: ed.personaName.trim(),
								...(ed.appearance.trim() ? { appearance: ed.appearance.trim() } : {}),
								...(ed.personality.trim() ? { personality: ed.personality.trim() } : {}),
								...(ed.background.trim() ? { background: ed.background.trim() } : {}),
								...(ed.extra.trim() ? { extra: ed.extra.trim() } : {}),
								...(ed.tags.length > 0 ? { tags: ed.tags } : {}),
							},
					  }
					: {
							...(ed.id && !asCopy ? { id: ed.id, base: ed.base } : {}),
							kind: 'usernote' as const,
							vaultId: ed.vaultId,
							name: ed.title.trim(),
							usernote: {
								title: ed.title.trim(),
								content: ed.content,
								applyScope: ed.applyScope,
								...(ed.applyScope === 'keyword' && ed.keywords.length > 0 ? { keywords: ed.keywords } : {}),
								...(ed.tags.length > 0 ? { tags: ed.tags } : {}),
							},
					  };
			const res = await ctx.bridge.send({ type: 'SAVE_MANUAL_ITEM', input });
			const saved = pickResponse(res, 'localSaved', '저장하지 못했어요.');
			if (!saved.ok) {
				const current = ctx.get().vaultUi.editor;
				if (current) patch({ editor: { ...current, busy: false, error: saved.error } });
				return;
			}
			const savedItem = saved.value.cartridge;
			const targetFilter =
				ctx.get().vaultUi.vaultFilter === TRASH_VAULT_ID ? 'all' : ctx.get().vaultUi.vaultFilter;
			patch({
				editor: null,
				selectedId: savedItem.id,
				selectedItem: savedItem,
				vaultFilter: targetFilter,
				openMenu: null,
			});
			await ctx.reloadVault();
		},
		async openHistory(id) {
			patch({ historyOpen: true, historyRevId: null, openMenu: null, menuId: null, panelDetailOpen: true });
			if (ctx.get().vaultUi.selectedItem?.id !== id) {
				await loadItemDetails(id);
			}
		},
		closeHistory: () => patch({ historyOpen: false, historyRevId: null }),
		selectHistoryRevision: (historyRevId) => patch({ historyRevId }),
		async restoreHistoryRevision(id, revisionId) {
			const res = await ctx.bridge.send({ type: 'RESTORE_ITEM_REVISION', id, revisionId });
			const itemPicked = pickResponse(res, 'localItem', '이전 버전을 복원하지 못했어요.');
			if (!itemPicked.ok) {
				patch({ message: itemPicked.error });
				return;
			}
			const listPicked = pickResponse(res, 'localCartridges', '이전 버전을 복원하지 못했어요.');
			if (!listPicked.ok) {
				patch({ message: listPicked.error });
				return;
			}
			ctx.set((s) => ({
				vault: listPicked.value,
				vaultUi: {
					...s.vaultUi,
					selectedItem: itemPicked.value,
					historyOpen: false,
					historyRevId: null,
					message: '이전 버전으로 복원했어요.',
				},
			}));
			await ctx.reloadVault();
		},
		async exportJson() {
			const res = pickResponse(await ctx.bridge.send({ type: 'EXPORT_LOCAL_VAULT' }), 'vaultJson', '백업 파일을 만들지 못했어요.');
			if (!res.ok) {
				patch({ message: res.error });
				return;
			}
			ctx.bridge.download(backupFileName(ctx.now()), res.value);
			patch({ openMenu: null, message: null });
		},
		async importJson(text) {
			const response = await ctx.bridge.send({ type: 'IMPORT_LOCAL_VAULT', text });
			const res = pickResponse(response, 'vaultImported', '이 파일은 가져올 수 없어요.');
			if (!res.ok) {
				patch({ message: res.error });
				return;
			}
			ctx.set({ vaultUi: { ...EMPTY_VAULT_UI, message: importMessage(res.value) } });
			await ctx.reloadVault();
			await ctx.offerNudge(response);
		},
	};
	return actions;
}
