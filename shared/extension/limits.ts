/**
 * Soft limits and Pluto hints for the Pluto Cartridge extension. The extension works without a Pluto account;
 * these numbers only decide when it points at something Pluto does better. Reaching a limit never blocks a Save or a
 * Fill and never drops data.
 *
 * Vault limits default to null (unlimited). The server can tune everything here through the platform-maps payload, so
 * a change reaches installed extensions without a store review.
 */

/** Why a hint is offered: each names something only Pluto does, at the moment the creator needs it. */
export const PLUTO_HINT_REASONS = [
	/** A Fill field must be shortened or cannot go in: Pluto's converter rewrites it to fit the platform. */
	'shorten_with_ai',
	/** A Fill field fits if split into lorebook entries: Pluto does the split. */
	'split_to_lorebook',
	/** A cartridge saved from one platform was filled into another: Pluto keeps one original for every platform. */
	'multi_platform',
	/** The same Chrome profile uses the extension on a second install: the local vault does not follow, an account does. */
	'sync_devices',
	/** The local vault grew (soft limit, or the first Fill): it lives only in this browser until it is synced. */
	'backup',
	/** A cartridge was just saved: it can be opened in Pluto's AI editor. */
	'edit_in_pluto',
] as const;

export type PlutoHintReason = (typeof PLUTO_HINT_REASONS)[number];

/** How often hints may appear. Hints are never blocking and never appear while a Fill or Save is still running. */
export interface ExtensionHintLimits {
	enabled: boolean;
	/** Hints returned with one finished action (0 turns hints off). */
	maxPerAction: number;
	/** Minimum gap between any two hints. */
	cooldownMinutes: number;
	/** Minimum gap before the same reason is offered again. */
	reasonCooldownHours: number;
	disabledReasons: PlutoHintReason[];
}

export interface ExtensionLimits {
	/** Local cartridges before the vault suggests an account. */
	maxLocalCartridges: number | null;
	/** Serialized vault size (UTF-8 bytes) before the vault suggests an account. */
	maxLocalVaultBytes: number | null;
	/** Offer a backup hint once, after the first Fill from the local vault succeeds. */
	nudgeAfterFirstFill: boolean;
	/** Offer the sync hint when the same Chrome profile has used the extension on a second install. */
	nudgeOnSecondDevice: boolean;
	hints: ExtensionHintLimits;
}

export const DEFAULT_EXTENSION_HINT_LIMITS: ExtensionHintLimits = {
	enabled: true,
	maxPerAction: 1,
	cooldownMinutes: 30,
	reasonCooldownHours: 24,
	disabledReasons: [],
};

export const DEFAULT_EXTENSION_LIMITS: ExtensionLimits = {
	maxLocalCartridges: null,
	maxLocalVaultBytes: null,
	nudgeAfterFirstFill: true,
	nudgeOnSecondDevice: true,
	hints: DEFAULT_EXTENSION_HINT_LIMITS,
};

function positiveIntOrNull(value: unknown, fallback: number | null): number | null {
	if (value === null) return null;
	if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value;
	return fallback;
}

function nonNegativeNumber(value: unknown, fallback: number): number {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function booleanOr(value: unknown, fallback: boolean): boolean {
	return typeof value === 'boolean' ? value : fallback;
}

function isHintReason(value: unknown): value is PlutoHintReason {
	return typeof value === 'string' && (PLUTO_HINT_REASONS as readonly string[]).includes(value);
}

function resolveHintLimits(override: unknown): ExtensionHintLimits {
	const defaults = DEFAULT_EXTENSION_HINT_LIMITS;
	if (!override || typeof override !== 'object') return { ...defaults, disabledReasons: [...defaults.disabledReasons] };
	const raw = override as Record<string, unknown>;
	const maxPerAction = nonNegativeNumber(raw.maxPerAction, defaults.maxPerAction);
	return {
		enabled: booleanOr(raw.enabled, defaults.enabled),
		maxPerAction: Number.isSafeInteger(maxPerAction) ? maxPerAction : defaults.maxPerAction,
		cooldownMinutes: nonNegativeNumber(raw.cooldownMinutes, defaults.cooldownMinutes),
		reasonCooldownHours: nonNegativeNumber(raw.reasonCooldownHours, defaults.reasonCooldownHours),
		disabledReasons: Array.isArray(raw.disabledReasons) ? raw.disabledReasons.filter(isHintReason) : [...defaults.disabledReasons],
	};
}

/** Defaults with any well-formed override applied; malformed values keep the default. */
export function resolveExtensionLimits(override?: unknown): ExtensionLimits {
	const raw = override && typeof override === 'object' ? (override as Record<string, unknown>) : {};
	return {
		maxLocalCartridges: positiveIntOrNull(raw.maxLocalCartridges, DEFAULT_EXTENSION_LIMITS.maxLocalCartridges),
		maxLocalVaultBytes: positiveIntOrNull(raw.maxLocalVaultBytes, DEFAULT_EXTENSION_LIMITS.maxLocalVaultBytes),
		nudgeAfterFirstFill: booleanOr(raw.nudgeAfterFirstFill, DEFAULT_EXTENSION_LIMITS.nudgeAfterFirstFill),
		nudgeOnSecondDevice: booleanOr(raw.nudgeOnSecondDevice, DEFAULT_EXTENSION_LIMITS.nudgeOnSecondDevice),
		hints: resolveHintLimits(raw.hints),
	};
}
