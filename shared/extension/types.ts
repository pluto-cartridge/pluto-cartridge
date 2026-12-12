/**
 * Pluto Cartridge browser extension contract.
 *
 * The extension reads a platform's character form through a remote form map, saves the fields it finds as Pluto's
 * own character spec, and fills another platform's form from that spec. The maps live on the server so a selector
 * fix reaches installed extensions without a store release.
 */

import type { ExtensionLimits } from './limits';

/** First-party platforms with a built-in extension form map (universal forms resolve via auto-detection as `'unknown'`). */
export const EXTENSION_PLATFORM_IDS = ['split'] as const;

export type ExtensionPlatformId = (typeof EXTENSION_PLATFORM_IDS)[number];

export function isExtensionPlatformId(value: unknown): value is ExtensionPlatformId {
	return typeof value === 'string' && (EXTENSION_PLATFORM_IDS as readonly string[]).includes(value);
}

/** What an input holds; the extension uses it to read and write the right element. */
export type ExtensionFieldKind = 'text' | 'textarea' | 'tags' | 'checkbox' | 'lorebook' | 'collection';

/**
 * Page bridges a lorebook field can be reached through. A lorebook is a list editor, not one input, so the extension
 * reads and writes it only through a bridge the page itself mounts (`split-studio/1`: see extension/src/lorebookBridge.ts).
 */
export const LOREBOOK_BRIDGE_PROTOCOLS = ['split-studio/1'] as const;

export type LorebookBridgeProtocol = (typeof LOREBOOK_BRIDGE_PROTOCOLS)[number];

/** A button found by its text and/or aria-label under a scope; `selector` narrows candidates (default: buttons). */
export interface LorebookRowsButton {
	text?: string;
	textContains?: string;
	ariaLabel?: string;
	ariaLabelEndsWith?: string;
	selector?: string;
	/** Zero-based match index when multiple icon buttons share `selector` in the scope. */
	nth?: number;
	/** Dispatch pointerdown before `.click()` for Radix DropdownMenuTrigger controls. */
	pointerDown?: boolean;
}

/** How a tag/chip input reads rendered chips, adds tags (Enter), counts limits, and undoes added chips on a field. */
export interface ChipFieldMap {
	/** Ancestor levels to walk up from the matched input to the section holding both the input and rendered chips. */
	containerDepth: number;
	/** Optional selector inside that section narrowing the container holding rendered chips (e.g. `#tag-list`). */
	containerSelector?: string;
	/** Selector for each rendered chip inside that container. */
	chipSelector: string;
	/** Descendant selector inside each chip holding its text when the chip wraps icons or a remove control. */
	chipTextSelector?: string;
	/** Descendant selector inside each chip to click on Undo; omit when the chip element itself is the remove button. */
	removeSelector?: string;
	/** Prefix stripped from rendered chip text when reading (e.g. `#`). */
	chipPrefix?: string;
	/** Maximum number of chips allowed on this page. */
	maxChips?: number | null;
	/** Maximum length of a single chip tag in characters. */
	maxTagChars?: number | null;
}

/**
 * Inline draft input selectors for readonly/server-saved lorebook editors (e.g. standalone lorebook edit pages).
 * The extension never clicks `addButtonHint` or calls save APIs; it fills these local inputs only when picked by the user.
 */
export interface LorebookDraftFormMap {
	anchorSelector: string;
	titleSelector: string;
	contentSelector: string;
	keywordSelector?: string;
	alwaysCheckboxSelector?: string;
	addButtonHint?: string;
}

/**
 * How the extension drives a lorebook list editor that has no bridge, through the page's own controls.
 * Selectors are simple compounds (tag, class, attribute); structure (which row a box belongs to) is resolved in code.
 * The extension clicks only the buttons named here, and never one that saves, publishes, moves on or imports, whatever a
 * remote map says.
 */
export interface LorebookRowsMap {
	/** `inline`: every entry is an editable row. `editor`: a list + panel. `accordion`: collapsible cards. `readonly`: server-saved card list read without mutations. */
	layout: 'inline' | 'editor' | 'accordion' | 'readonly';
	/** The element the lorebook lives in; every lookup but portaled menus/dialogs is scoped to its first match. */
	rootSelector: string;
	/** Adds an entry (omitted for `readonly`). */
	add?: LorebookRowsButton;
	/** Inline: one entry's container. Editor: one list item. Accordion/Readonly: one card element. */
	rowSelector: string;
	/** Optional descendant selector a `rowSelector` candidate must contain to count as a lorebook row/card. */
	rowMarkerSelector?: string;
	/** Editor only: the part of a list item that opens it, the item's name element, and the mark of the open item. */
	openSelector?: string;
	itemNameSelector?: string;
	openMarker?: LorebookRowsButton;
	/** Accordion only: child index inside each card (`children[headerChildIndex]`) holding header buttons and title. */
	headerChildIndex?: number;
	/** Accordion only: buttons inside the card header (or card) to expand and collapse a card. */
	expand?: LorebookRowsButton;
	collapse?: LorebookRowsButton;
	/** The entry's content box (inline: inside its row; editor: in the panel; accordion: inside expanded body; readonly: card body selector). */
	contentSelector: string;
	/** Optional child selector whose text is stripped when reading `titleSelector` in `readonly` layout (e.g. `.row-handle`). */
	titleStripSelector?: string;
	/** The entry's title box. */
	titleSelector: string;
	/** Readonly only: selector for the lorebook title input outside rows (e.g. `input[name="lorebook_title"]`). */
	bookTitleSelector?: string;
	/** Inline/Accordion: the buttons that open and confirm the title box; absent when the title box is always there. */
	titleEdit?: LorebookRowsButton;
	titleConfirm?: LorebookRowsButton;
	/** Titles the page gives new entries (`로어북 3`), a regular expression; read as no title. */
	defaultTitlePattern?: string;
	/** The keyword box (the first match in the entry's scope; omitted for `readonly`). */
	keywordSelector?: string;
	/** Readonly only: prefix stripped from keyword summary text before comma splitting (e.g. `키워드:`). */
	keywordPrefix?: string;
	/** Chips in the keyword box's section, and the prefix their text carries (`#`). */
	chipSelector?: string;
	/** Ancestor levels to walk up from keyword box to find the keyword section (default: 2). */
	chipContainerDepth?: number;
	/** Descendant selector inside each keyword chip holding its text when the chip wraps icons (`p`, `span`). */
	chipTextSelector?: string;
	chipPrefix?: string;
	/** The button beside the keyword box that adds the typed keyword, used when Enter does not. */
	keywordAdd?: LorebookRowsButton;
	/** Deletes the entry (or opens the dropdown menu when `removeMenu` is set), confirmed in `dialogSelector`/`dialogConfirm` when present. */
	remove?: LorebookRowsButton;
	/** Optional portaled menu item clicked after `remove` opens a dropdown menu (e.g. row menu -> Delete). */
	removeMenu?: LorebookRowsButton;
	dialogSelector?: string;
	dialogConfirm?: LorebookRowsButton;
	/** Editor only: the panel tabs and the always-on choice ("항상"); `selectedClass` is the class token of a chosen one. */
	trigger?: {
		basicTab: LorebookRowsButton;
		advancedTab: LorebookRowsButton;
		always: LorebookRowsButton;
		selectedClass: string;
	};
	/** Inline/Accordion switch-based always-on trigger (e.g. advanced settings accordion -> `role="switch"`). */
	alwaysSwitch?: {
		toggle?: LorebookRowsButton;
		switchSelector: string;
	};
	/** Limits when the page does not show them; `capacitySelector` reads the entry capacity from a control's value. */
	limits: {
		capacitySelector?: string;
		maxEntries: number | null;
		maxContentChars: number | null;
		maxKeywords: number | null;
		maxKeywordChars: number | null;
	};
	/** Readonly only: new-item draft form inputs assisted locally without clicking Add/Save. */
	draftForm?: LorebookDraftFormMap;
}

/** One editable or readable field inside a structured collection item. */
export interface CollectionFieldSpec {
	key: string;
	label: string;
	selector: string;
	fallbackSelector?: string;
	/** Optional selector used only when reading rendered cards (e.g. `modal` list cards). */
	readSelector?: string;
	/** Optional child selector whose text is stripped when reading `readSelector` (e.g. `.row-handle`). */
	stripSelector?: string;
	maxLength?: number | null;
	/** Optional zero-based match index when multiple elements share `selector` in scope (default 0). */
	nth?: number;
	/** Preserve leading/trailing indentation and line breaks verbatim (e.g. JSX/TSX code). */
	preserveWhitespace?: boolean;
}

/**
 * How the extension drives a structured repeatable item collection (JSX components, skills, commands, stats, endings,
 * personas, presets, cast, example pairs, start situations, suggested replies).
 */
export interface CollectionRowsMap {
	layout: 'inline' | 'editor' | 'accordion' | 'modal';
	rootSelector: string;
	add: LorebookRowsButton;
	rowSelector: string;
	rowMarkerSelector?: string;
	insertPosition?: 'append' | 'prepend';
	/** Editor only: `'self'` clicks the row itself, else a child matching `openSelector` at index `openNth` (default 0). */
	openSelector?: string;
	openNth?: number;
	openMarker?: LorebookRowsButton;
	itemNameSelector?: string;
	headerChildIndex?: number;
	expand?: LorebookRowsButton;
	collapse?: LorebookRowsButton;
	modalSelector?: string;
	modalConfirm?: LorebookRowsButton;
	modalCancel?: LorebookRowsButton;
	/** Modal only: button inside each row to open the full edit modal for lossless read. */
	editButton?: LorebookRowsButton;
	/** Unique button or landmark distinguishing this sub-tab when multiple collection tabs share a URL. */
	tabLandmark?: LorebookRowsButton;
	fields: CollectionFieldSpec[];
	defaultValuePattern?: string;
	remove: LorebookRowsButton;
	removeInRow?: boolean;
	removeMenu?: LorebookRowsButton;
	dialogSelector?: string;
	dialogConfirm?: LorebookRowsButton;
	/** True when programmatic delete invokes a blocking native confirm/alert dialog. */
	undoManual?: boolean;
	/** URL pathname glob where collection UI is read-only / server-saved and must not be mutated. */
	readOnlyUrlPattern?: string;
	limits: {
		maxItems: number | null;
	};
}

/** One item inside a structured extension collection (field key -> raw string value). */
export type ExtensionCollectionItem = Record<string, string>;

/** Structured platform collections kept by extension key. */
export type ExtensionCollections = Record<string, ExtensionCollectionItem[]>;

/**
 * One form field on a platform page.
 *
 * `key` is the name the field travels under. Keys in {@link EXTENSION_CANONICAL_FIELD_KEYS} fill the matching
 * CharacterSpec field; every other key is kept verbatim in the spec's `extensionFields` (a platform-only field such as
 * an author comment) and may be sent back when the same platform is filled.
 */
export interface FieldSelectorRule {
	/** Field name: a canonical spec field, or a platform-only key kept in `extensionFields`. */
	key: string;
	/** Label the extension shows on the Save card. */
	label: string;
	/** CSS selectors, tried in order; the first match on the page wins. */
	selectors: string[];
	/** Tab id the field lives in, when a page keeps fields behind tabs. */
	tab?: string;
	kind: ExtensionFieldKind;
	/**
	 * Canonical spec field a platform-named key fills (e.g. a site-named prompt field mapping to `characterPrompt`).
	 * The value still travels under `key` in the form; Save stores it in this spec field, Fill reads it back from there.
	 */
	specKey?: ExtensionCanonicalFieldKey;
	/** Limit to show when the element's live `maxLength` and counter text cannot be read. Null/absent: unknown. */
	fallbackMaxLength?: number | null;
	/** How the platform's limit changes (shown next to the numeric limit), e.g. optional prompt expansion modes. */
	dynamicHint?: string;
	/** Lorebook fields only: the page bridge that reads and writes the entries. Without one the entries stay manual. */
	bridge?: LorebookBridgeProtocol;
	/** Lorebook fields only: how to drive the page's own list editor when it has no bridge. */
	rows?: LorebookRowsMap;
	/** Structured collection fields only: how to drive repeatable items/cards/components. */
	collection?: CollectionRowsMap;
	/** Tag fields only: how to read, Enter-add, count, and undo chip-based tags. */
	chips?: ChipFieldMap;
}

export interface PlatformFormTab {
	id: string;
	label: string;
	/** Optional URL pathname glob when one host serves distinct multi-tab builders. */
	urlPattern?: string;
	/** Optional `tabParam` query value when different from `id`. */
	tabParamValue?: string;
	fields: FieldSelectorRule[];
}

export interface PlatformFormMap {
	id: ExtensionPlatformId;
	/** Version of the map itself (PLATFORM_MAPS_VERSION when shipped). */
	version: string;
	displayName: string;
	/** Hostname globs (`*.example.com`); a URL matches when its host matches any. */
	hostPatterns: string[];
	/** Path globs (`/create*`) the create/edit form lives under. */
	createUrlPatterns: string[];
	/** Query parameter that names the active tab, when the page keeps it in the URL. */
	tabParam?: string;
	tabs: PlatformFormTab[];
	/** Buttons the extension must never click: publish, register, submit, finish. */
	neverClickSelectors: string[];
}

/** Spec fields an extension import fills directly; every other key is platform-only. */
export const EXTENSION_CANONICAL_FIELD_KEYS = [
	'name',
	'shortDescription',
	'description',
	'characterPrompt',
	'firstMessage',
	'alternativeGreetings',
	'tags',
	'isNsfw',
	'userAlias',
	'exampleChats',
	'lorebooks',
] as const;

export type ExtensionCanonicalFieldKey = (typeof EXTENSION_CANONICAL_FIELD_KEYS)[number];

export function isExtensionCanonicalFieldKey(key: string): key is ExtensionCanonicalFieldKey {
	return (EXTENSION_CANONICAL_FIELD_KEYS as readonly string[]).includes(key);
}

/** One lorebook entry as the extension extracts it (ids are assigned when Pluto stores it). */
export interface ExtensionImportLorebookEntry {
	title: string;
	content: string;
	keywords: string[];
	isAlwaysOn?: boolean;
	isEnabled?: boolean;
}

export interface ExtensionImportLorebook {
	title: string;
	entries: ExtensionImportLorebookEntry[];
}

export type ExtensionImportAlternativeGreeting =
	| string
	| {
			title?: string;
			content: string;
			suggestedReplies?: string[];
	  };

/**
 * What the extension sends to `POST /api/extension/cartridges/import`.
 *
 * Text is stored as written: nothing is clipped to a platform limit. Only fields that are present and non-empty
 * replace what a character already has.
 */
export interface ExtensionCartridgeImportPayload {
	/** An existing Pluto character to merge into; omitted for a new cartridge. */
	appId?: string;
	/** Optional caller-supplied idempotency key (also accepted via Idempotency-Key header). */
	idempotencyKey?: string;
	sourcePlatform: ExtensionPlatformId | 'unknown';
	sourceUrl?: string;
	fields: {
		name?: string;
		shortDescription?: string;
		description?: string;
		characterPrompt?: string;
		firstMessage?: string;
		alternativeGreetings?: ExtensionImportAlternativeGreeting[];
		tags?: string[];
		isNsfw?: boolean;
		userAlias?: string;
		exampleChats?: string;
		lorebooks?: ExtensionImportLorebook[];
		/** Platform-only fields (canonical keys are never stored here). */
		extraFields?: Record<string, string | string[]>;
		/** Structured multi-item collections (JSX components, skills, commands, stats, endings, cast, etc.). */
		collections?: ExtensionCollections;
	};
}

export interface ExtensionCartridgeCharCounts {
	name: number;
	shortDescription: number;
	description: number;
	characterPrompt: number;
	firstMessage: number;
	lorebookEntryCount: number;
}

/** One card in the extension's Fill tab. */
export interface ExtensionCartridgeSummary {
	id: string;
	name: string;
	shortDescription: string;
	/** ISO timestamp of the last spec/app write, or null when neither recorded one. */
	updatedAt: string | null;
	charCounts: ExtensionCartridgeCharCounts;
}

export interface ExtensionCartridgeListResponse {
	cartridges: ExtensionCartridgeSummary[];
}

export interface ExtensionPlatformMapsResponse {
	version: string;
	platforms: PlatformFormMap[];
	/** Soft limits and hint rate limits (never blocking); a missing or malformed field keeps the default. */
	limits?: Partial<ExtensionLimits>;
}

/** The extension's key as `GET /api/extension/keys` lists it: never the key itself. */
export interface ExtensionKeySummary {
	id: string;
	name: string;
	keyPreview: string;
	createdAt: string | null;
	lastUsedAt: string | null;
}

export interface ExtensionKeyListResponse {
	keys: ExtensionKeySummary[];
}

/** `POST /api/extension/keys`: the raw key is in this response only. Issuing a key revokes the previous one. */
export interface ExtensionKeyCreateResponse extends ExtensionKeySummary {
	key: string;
}

export interface ExtensionKeyRevokeResponse {
	revoked: boolean;
}
