/**
 * Shared types for the Pluto Cartridge Chrome MV3 extension.
 * Aligned with the PR-1 backend API contract (shared/extension/types.ts).
 */

import type {
	ExtensionCanonicalFieldKey,
	ExtensionCartridgeImportPayload as SharedImportPayload,
	ExtensionCollections,
	ExtensionFieldKind,
	ExtensionImportLorebook,
	ExtensionImportLorebookEntry,
	ExtensionPlatformId,
} from '../shared/extension/types';

export type {
	ChipFieldMap,
	CollectionFieldSpec,
	CollectionRowsMap,
	ExtensionCollectionItem,
	ExtensionCollections,
	ExtensionFieldKind as FieldKind,
	ExtensionImportAlternativeGreeting,
	ExtensionPlatformId,
	ExtensionPlatformMapsResponse as PlatformMapsResponse,
	FieldSelectorRule,
	LorebookDraftFormMap,
	LorebookRowsButton,
	LorebookRowsMap,
	PlatformFormMap,
	PlatformFormTab as PlatformTabMap,
} from '../shared/extension/types';
export type { ExtensionLimits } from '../shared/extension/limits';
import type { AutoDetectSlot, ConfidenceLevel } from './koreanAutoDetect';

export type ExtensionLorebookEntry = ExtensionImportLorebookEntry;
export type ExtensionLorebook = ExtensionImportLorebook;
export type ExtensionCartridgeImportPayload = SharedImportPayload;
export type ExtensionCartridgeImportFields = SharedImportPayload['fields'];

export interface ExtensionCartridgeImportResult {
	appId: string;
	spec: ExtensionCharacterSpec;
	created: boolean;
}

export interface ExtensionCartridgeCharCounts {
	name: number;
	shortDescription: number;
	description: number;
	characterPrompt: number;
	firstMessage: number;
	lorebookEntryCount: number;
}

export interface ExtensionCartridgeSummary {
	id: string;
	name: string;
	shortDescription: string;
	updatedAt: string | number | null;
	charCounts: ExtensionCartridgeCharCounts;
}

export interface ExtensionCharacterSpec {
	name: string;
	shortDescription: string;
	description: string;
	characterPrompt: string;
	firstMessage: string;
	alternativeGreetings?: Array<{
		title?: string;
		content?: string;
		suggestedReplies?: string[];
	}>;
	tags?: string[];
	isNsfw?: boolean;
	userAlias?: string;
	exampleChats?: Array<{ user: string; char: string }> | string;
	lorebooks?: Array<{
		id?: string;
		title: string;
		entries: Array<{
			id?: string;
			title: string;
			content: string;
			keywords: string[];
			isAlwaysOn?: boolean;
			isEnabled?: boolean;
		}>;
	}>;
	/** Optional extra fields (e.g. playGuide, creator_comment, jsxComponents) when available */
	extraFields?: Record<string, string | string[]>;
	/** Remote Pluto specs use extensionFields while local specs use extraFields */
	extensionFields?: Record<string, string | string[]>;
	/** Structured collections stored in the local vault */
	collections?: ExtensionCollections;
	/** Structured collections stored in Pluto CharacterSpec */
	extensionCollections?: ExtensionCollections;
	/** Source platform recorded in local vault for cross-platform notices */
	sourcePlatform?: ExtensionPlatformId | 'unknown';
	/** Optional count of JSX/HTML components attached to this cartridge */
	jsxComponentCount?: number;
}

export type LimitSource = 'dom_maxlength' | 'dom_counter' | 'fallback' | 'none';

/** What the page's lorebook editor accepts, as its bridge reports it (never hard-coded in the extension). */
export interface LorebookLimits {
	maxEntries: number;
	maxContentChars: number;
	maxKeywords: number;
}

/** `draft`: a new, unsaved work (entries saved when the creator publishes). `saved`: edits go straight to the server. */
export type LorebookEditor = 'draft' | 'saved';

/**
 * What a lorebook driven through the page's own rows takes, read from the page where it shows it (box `maxLength`, the
 * capacity control) and from the map otherwise. Null: no known limit.
 */
export interface RowLorebookLimits {
	maxEntries: number | null;
	maxContentChars: number | null;
	maxKeywords: number | null;
	maxKeywordChars: number | null;
	/** Whether an entry can be set to always on. */
	alwaysOn: boolean;
}

/**
 * The open page's lorebook. Absent when the platform's map has no lorebook field.
 *
 * - `bridge`: the page's bridge answered (Split Studio).
 * - `rows`: the extension drives the page's own list editor; `count` leaves out the blank rows a new
 *   work starts with, which a Fill reuses.
 * - `supported: false`: the entries can only be moved by hand here. `tab` names the lorebook's own tab when it is
 *   closed: opening it lets Save and Fill reach the entries.
 */
export type PageLorebook =
	| { supported: true; channel: 'bridge'; editor: LorebookEditor; count: number; chars: number; limits: LorebookLimits }
	| {
			supported: true;
			channel: 'rows';
			editor?: LorebookEditor;
			hasDraftForm?: true;
			bookTitle?: string;
			count: number;
			limits: RowLorebookLimits;
	  }
	| { supported: false; tab?: { id: string; label: string } };

/** Status of one structured collection on the active (or closed) tab. */
export interface PageCollectionState {
	key: string;
	label: string;
	tabId: string;
	tabLabel: string;
	supported: boolean;
	closedTab?: boolean;
	readOnly?: boolean;
	confirmedEmpty?: boolean;
	count: number;
	maxItems: number | null;
}

/** Result of writing one structured collection during Fill. */
export interface CollectionFillResult {
	key: string;
	label: string;
	status: 'written' | 'stopped' | 'skipped' | 'manual' | 'failed';
	reason?: 'saved_work' | 'closed_tab' | 'no_bridge';
	applied: number;
	skipped: number;
	left: number;
	truncated?: number;
}

/** How a Fill treats the page's lorebook: add after its entries, replace them, or leave it alone. */
export type LorebookFillMode = 'append' | 'replace' | 'skip';

/** How a Fill treats an entry longer than the page's content box: leave it out, or write only the first part. */
export type LorebookOverLimit = 'skip' | 'head';

/**
 * What a Fill did with the cartridge's lorebook entries (present only when the cartridge has some). `stopped`: a step
 * on the page did not complete, so the Fill kept what it had written and left the rest. `present`: entries an append left
 * out because the page already held them (same title and content), so filling again never doubles the lorebook.
 */
export type LorebookFillResult =
	| { status: 'written'; mode: 'append' | 'replace'; applied: number; skipped: number; present?: number }
	| { status: 'stopped'; applied: number; skipped: number; left: number }
	| { status: 'skipped'; count: number }
	| { status: 'manual'; reason: 'saved_work' | 'no_bridge'; count: number }
	| { status: 'failed'; count: number };

export interface AutoDetectFieldMeta {
	fingerprint: string;
	confidence: ConfidenceLevel;
	ambiguousPromptDescription: boolean;
	defaultChecked: boolean;
	remembered: boolean;
	rawLabel: string;
	suggestedSlot: AutoDetectSlot | null;
}

export interface AutoDetectCandidateSummary {
	fingerprint: string;
	candidateIndex: number;
	kind: 'text' | 'textarea';
	rawLabel: string;
	placeholder: string;
	liveLimit: number | null;
	currentLength: number;
	assignedSlot: AutoDetectSlot | null;
	suggestedSlot: AutoDetectSlot | null;
	confidence: ConfidenceLevel;
	ambiguousPromptDescription: boolean;
	defaultChecked: boolean;
	remembered: boolean;
}

export interface InspectedField {
	key: string;
	/** The canonical spec field a platform-named key fills (FieldSelectorRule.specKey). */
	specKey?: ExtensionCanonicalFieldKey;
	label: string;
	tabId: string;
	tabLabel: string;
	kind: ExtensionFieldKind;
	matchedSelector: string | null;
	presentInDom: boolean;
	currentLength: number;
	liveLimit: number | null;
	limitSource: LimitSource;
	fallbackMaxLength: number | null;
	dynamicHint?: string;
	/** Explicit unsupported marker for platform capability checks */
	unsupported?: boolean;
	/** Metadata attached when inspected via platform-agnostic Korean auto-detection. */
	autoDetected?: AutoDetectFieldMeta;
}

export interface PageFormInspection {
	supported: boolean;
	url: string;
	platformId: ExtensionPlatformId | null;
	platformDisplayName: string | null;
	activeTabId: string | null;
	activeTabLabel: string | null;
	fields: InspectedField[];
	lorebook?: PageLorebook;
	collections?: PageCollectionState[];
	/** True when this page was matched by the Korean auto-detector rather than an official platform map. */
	autoDetected?: boolean;
	/** Normalized host + route scope key used to remember per-domain user mappings. */
	autoDetectScope?: string;
	/** All editable candidates discovered by auto-detection so UI can allow 1-click slot correction. */
	autoDetectCandidates?: AutoDetectCandidateSummary[];
}

export interface ExtractedFieldPreview {
	key: string;
	label: string;
	tabId: string;
	kind: ExtensionFieldKind;
	value: string | boolean | string[];
	length: number;
	preview: string;
}

export interface PageExtractionResult {
	platformId: ExtensionPlatformId | 'unknown';
	platformDisplayName: string;
	activeTabId: string | null;
	activeTabLabel: string | null;
	extractedFields: ExtractedFieldPreview[];
	importPayload: ExtensionCartridgeImportPayload;
	/** The page's lorebook; its entries are in `importPayload.fields.lorebooks`. */
	lorebook?: PageLorebook;
	/** Collections present on the inspected/active form. */
	collections?: PageCollectionState[];
	/** True when extracted via Korean auto-detection rather than an official platform map. */
	autoDetected?: boolean;
}

export interface FillFieldResult {
	key: string;
	label: string;
	status: 'filled' | 'skipped_missing' | 'skipped_empty' | 'blocked_forbidden';
	writtenLength: number;
	liveLimit: number | null;
	exceeded: boolean;
	overflowChars: number;
}

export interface FillPageResult {
	platformId: ExtensionPlatformId | 'unknown';
	filled: FillFieldResult[];
	skipped: FillFieldResult[];
	exceeded: FillFieldResult[];
	blocked: FillFieldResult[];
	clickedAnyButton: false;
	lorebook?: LorebookFillResult;
	collections?: CollectionFillResult[];
	/** The page runner showed the result toast itself (a lorebook/collection written through page controls). */
	toastShown?: true;
}

export type CompatibilityLevel = 'fit' | 'split_lorebook' | 'trim_needed' | 'unsupported';

export type CompatibilityIcon = 'check' | 'layers' | 'scissors' | 'ban';

export interface FieldCompatibility {
	key: string;
	label: string;
	level: CompatibilityLevel;
	icon: CompatibilityIcon;
	statusLabel: string;
	currentLength: number;
	liveLimit: number | null;
	overflowChars: number;
	countText: string;
	message: string;
	hint?: string;
	/** A second way to make it fit, below the primary level (an always-on prompt could move to lorebook entries). */
	alternativeLevel?: 'split_lorebook';
}

export interface CompatibilityReport {
	platformId: ExtensionPlatformId | null;
	overallLevel: CompatibilityLevel;
	overallIcon: CompatibilityIcon;
	overallLabel: string;
	summary: string;
	fields: FieldCompatibility[];
	counts: Record<CompatibilityLevel, number>;
}
