/**
 * Typed message contract between Popup UI and Background Service Worker.
 */

import type { ApiCallResult, ExtensionConfigView } from './apiClient';
import type { CartridgeDraft } from './cartridgeEdit';
import type { PlutoHint } from './hints';
import type { AutoDetectSlotChoice } from './koreanAutoDetect';
import type { AutoDetectImportResult } from './koreanAutoDetectStore';
import type {
	LocalCartridge,
	LocalCartridgeSummary,
	LocalVaultFolder,
	ManualItemInput,
	VaultFolderColor,
	VaultImportResult,
	VaultWriteResult,
} from './localVault';
import type { FillOverrides } from './pageRunner';
import type { PageToastSpec } from './pageToast';
import type { InlineFillReport, InlineFillScope } from './inlineProtocol';
import type { InlineStateView } from './inlineSites';
import type { FillItemPageResult } from './personaNoteFill';
import type { FillToastContext } from './ui/fillResult';
import type {
	ExtensionCartridgeImportPayload,
	ExtensionCartridgeImportResult,
	ExtensionCartridgeSummary,
	ExtensionCharacterSpec,
	FillPageResult,
	LorebookFillMode,
	LorebookOverLimit,
	PageExtractionResult,
	PageFormInspection,
	PlatformFormMap,
} from './types';

/**
 * Sent by the injected page runner, not a request: the fields the creator can see changed (a wizard step or an in-app
 * section), so an open side panel reads the page again. It carries no page content.
 */
export const PAGE_FORM_CHANGED = 'PLUTO_PAGE_FORM_CHANGED';

export function isPageFormChangedMessage(value: unknown): value is { type: typeof PAGE_FORM_CHANGED } {
	return typeof value === 'object' && value !== null && (value as { type?: unknown }).type === PAGE_FORM_CHANGED;
}

export type ExtensionRequest =
	| { type: 'GET_CONFIG' }
	| { type: 'SET_API_ORIGIN'; apiOrigin: string }
	| { type: 'CONNECT_PLUTO'; key: string }
	| { type: 'DISCONNECT_PLUTO' }
	| { type: 'GET_PLATFORM_MAPS'; forceRefresh?: boolean }
	| { type: 'INSPECT_ACTIVE_TAB' }
	| { type: 'EXTRACT_ACTIVE_TAB' }
	/**
	 * `cartridgeId` names the local cartridge being filled, so a Fill into a second platform is recognized.
	 * `overrides` skips or shortens single boxes; without them every box gets its whole value.
	 */
	| {
			type: 'FILL_ACTIVE_TAB';
			spec: ExtensionCharacterSpec;
			source: 'local' | 'pluto';
			cartridgeId?: string;
			overrides?: FillOverrides;
			/** What to do with the page's lorebook; `append` when absent. */
			lorebook?: LorebookFillMode;
			/** Rows only: an entry over the page's content box is left out (default) or cut to it. */
			lorebookOverLimit?: LorebookOverLimit;
			/** What the result toast says; the page runner shows it when the Fill may outlast the popup. */
			toast?: FillToastContext;
	  }
	| { type: 'SHOW_PAGE_TOAST'; toast: PageToastSpec }
	| {
			type: 'MOUNT_LOREBOOK_PICKER';
			spec: ExtensionCharacterSpec;
			cartridgeName: string;
			persistOnReload?: boolean;
	  }
	| { type: 'UNMOUNT_LOREBOOK_PICKER' }
	| { type: 'LIST_LOCAL_CARTRIDGES' }
	| { type: 'LIST_VAULT_FOLDERS' }
	| { type: 'CREATE_VAULT_FOLDER'; name: string; color?: VaultFolderColor }
	| { type: 'RENAME_VAULT_FOLDER'; id: string; name: string }
	| { type: 'DELETE_VAULT_FOLDER'; id: string }
	| { type: 'SAVE_LOCAL_CARTRIDGE'; payload: ExtensionCartridgeImportPayload; cartridgeId?: string; vaultId?: string }
	| { type: 'SAVE_MANUAL_ITEM'; input: ManualItemInput }
	| { type: 'GET_LOCAL_CARTRIDGE'; id: string }
	| { type: 'RENAME_LOCAL_CARTRIDGE'; id: string; name: string }
	/** Writes the cartridge content editor's draft (cartridgeEdit.ts) over the stored cartridge as one revision. */
	| { type: 'UPDATE_LOCAL_CARTRIDGE'; id: string; draft: CartridgeDraft }
	/** Copies an item under a new id named `<name> 사본` (cartridgeOrganize.ts); answers with the copy. */
	| { type: 'DUPLICATE_LOCAL_CARTRIDGE'; id: string }
	/** Pins an item to the top of every list order, or unpins it. */
	| { type: 'SET_LOCAL_CARTRIDGE_PINNED'; id: string; pinned: boolean }
	| { type: 'MOVE_ITEM_TO_VAULT'; id: string; vaultId: string }
	| { type: 'TRASH_LOCAL_ITEM'; id: string }
	| { type: 'RESTORE_LOCAL_ITEM'; id: string }
	| { type: 'DELETE_LOCAL_CARTRIDGE'; id: string }
	| { type: 'RECORD_ITEM_ACTIVITY'; id: string; website?: string; autofill?: boolean }
	| { type: 'RESTORE_ITEM_REVISION'; id: string; revisionId: string }
	| { type: 'FILL_ITEM_ACTIVE_TAB'; id: string; toast?: PageToastSpec }
	| { type: 'EXPORT_LOCAL_VAULT' }
	| { type: 'IMPORT_LOCAL_VAULT'; text: string }
	| { type: 'LIST_CARTRIDGES' }
	| { type: 'GET_CARTRIDGE_SPEC'; appId: string }
	| { type: 'IMPORT_CARTRIDGE'; payload: ExtensionCartridgeImportPayload }
	/** Sends local cartridges to Pluto (all of them when `ids` is omitted). */
	| { type: 'SYNC_LOCAL_CARTRIDGES'; ids?: string[] }
	/** Copies a Pluto character into this browser's vault. */
	| { type: 'PULL_PLUTO_CARTRIDGE'; appId: string }
	/** Persists a user-corrected slot assignment (or 'skip') for an auto-detected domain scope. */
	| { type: 'SAVE_AUTO_DETECT_MAPPING'; scope: string; fingerprint: string; slot: AutoDetectSlotChoice }
	/** Clears all remembered slot mappings for an auto-detected domain scope. */
	| { type: 'RESET_AUTO_DETECT_MAPPING'; scope: string }
	/** Exports locally saved form mapping profiles as shareable JSON. */
	| { type: 'EXPORT_AUTO_DETECT_MAPPINGS'; scope?: string }
	/** Validates and merges an imported form mapping JSON bundle into local storage. */
	| { type: 'IMPORT_AUTO_DETECT_MAPPINGS'; text: string }
	/** The in-page icon's switches and the sites where it is off. */
	| { type: 'GET_INLINE_STATE' }
	/** The global switch 「칸 옆 아이콘」. */
	| { type: 'SET_INLINE_ENABLED'; enabled: boolean }
	/** A site on or off the list 「아이콘을 끈 사이트」. */
	| { type: 'RESUME_SAVE_PROMPTS'; origin: string }
	| { type: 'SET_INLINE_SITE_PAUSED'; origin: string; paused: boolean }
	| { type: 'SET_INLINE_AUTO_OPEN'; autoOpen: boolean }
	/** Fill a tab whose page runs the in-page icon with a vault cartridge: every recognised box, or only `fieldKey`. */
	| { type: 'INLINE_FILL'; tabId: number; cartridgeId: string; scope: InlineFillScope; fieldKey?: string | null };

export interface VaultSyncResult {
	synced: Array<{ id: string; appId: string; created: boolean }>;
	failed: Array<{ id: string; error: string }>;
	/** Unchanged linked cartridges verified live on Pluto and skipped during bulk sync. */
	skipped?: number;
	/** False when the key stopped working; the remaining cartridges were not tried. */
	authenticated: boolean;
}

/** Responses to the actions a hint can follow carry `hints` (see hints.ts); they never change the action's result. */
export type ExtensionResponse =
	| { ok: true; config: ExtensionConfigView }
	| { ok: true; config: ExtensionConfigView; revoked: boolean }
	| { ok: true; maps: PlatformFormMap[]; version: string; source: 'cache' | 'remote' | 'builtin' }
	| { ok: true; inspection: PageFormInspection }
	| { ok: true; extraction: PageExtractionResult }
	| { ok: true; fillResult: FillPageResult; hints: PlutoHint[] }
	| { ok: true; toastShown: true }
	| {
			ok: true;
			pickerMounted: boolean;
			remaining: number;
			total: number;
			reloadPersistent: boolean;
			/** The field icon's lorebook list opened on the page instead of the dropdown helper. */
			inlineList?: boolean;
	  }
	| { ok: true; pickerUnmounted: true }
	| { ok: true; localCartridges: LocalCartridgeSummary[]; vaultFolders: LocalVaultFolder[]; connected: boolean; hints: PlutoHint[] }
	| { ok: true; vaultFolders: LocalVaultFolder[] }
	| { ok: true; localSaved: VaultWriteResult; hints: PlutoHint[] }
	| { ok: true; localSpec: ExtensionCharacterSpec; localId: string; localItem: LocalCartridge }
	| { ok: true; localItem: LocalCartridge; localCartridges: LocalCartridgeSummary[] }
	| { ok: true; fillItemResult: FillItemPageResult; localCartridges: LocalCartridgeSummary[]; pageUrl?: string }
	| { ok: true; localRenamed: LocalCartridgeSummary[] }
	| { ok: true; localDeleted: boolean }
	| { ok: true; vaultJson: string }
	| { ok: true; vaultImported: VaultImportResult; hints: PlutoHint[] }
	| { ok: true; cartridgesResult: ApiCallResult<ExtensionCartridgeSummary[]> }
	| { ok: true; specResult: ApiCallResult<ExtensionCharacterSpec> }
	| { ok: true; importResult: ApiCallResult<ExtensionCartridgeImportResult>; hints: PlutoHint[] }
	| { ok: true; syncResult: VaultSyncResult }
	| { ok: true; pullResult: ApiCallResult<VaultWriteResult> }
	| { ok: true; autoMappingsSaved: true }
	| { ok: true; mappingsJson: string; scopeCount: number }
	| { ok: true; mappingsImported: AutoDetectImportResult }
	| { ok: true; inline: InlineStateView }
	| { ok: true; inlineFilled: { name: string; report: InlineFillReport } }
	| { ok: false; error: string; busy?: boolean };
