/**
 * Pluto hints: engine-level hook points where the extension can point at something only Pluto does, at the moment the
 * creator runs into it. A hint is a typed reason plus the numbers that explain it; the copy and any UI belong to the
 * caller. Hints never block an action, never appear while a Fill or Save is still running, and are rate limited by
 * `ExtensionLimits.hints` (shared/extension/limits.ts), which the server can tune.
 */

import type { PlutoHintReason } from '../shared/extension/limits';
import type { CompatibilityLevel, CompatibilityReport, ExtensionLimits, ExtensionPlatformId, InspectedField } from './types';
import type { StorageLike } from './platformMaps';

export type { PlutoHintReason } from '../shared/extension/limits';

/** An over-limit Fill field, with the numbers Pluto needs to rewrite or split it. */
export interface HintOverflowField {
	key: string;
	specKey?: string;
	level: CompatibilityLevel;
	currentLength: number;
	/** The platform's live limit; 0 when the platform has no slot for it. */
	liveLimit: number;
	overflowChars: number;
}

export type PlutoHintTarget = { kind: 'pluto_app'; appId: string } | { kind: 'local_cartridge'; cartridgeId: string };

export type PlutoHint =
	| {
			reason: 'shorten_with_ai';
			context: {
				platformId: ExtensionPlatformId;
				converterPlatformId: string | null;
				fields: HintOverflowField[];
			};
	  }
	| { reason: 'split_to_lorebook'; context: { platformId: ExtensionPlatformId; fields: HintOverflowField[] } }
	| {
			reason: 'multi_platform';
			context: { cartridgeId: string; sourcePlatform: ExtensionPlatformId; targetPlatform: ExtensionPlatformId };
	  }
	| { reason: 'sync_devices'; context: { installs: number } }
	| {
			reason: 'backup';
			context: { trigger: 'vault_count' | 'vault_size' | 'first_fill'; cartridges: number; bytes: number; limit: number | null };
	  }
	| { reason: 'edit_in_pluto'; context: { target: PlutoHintTarget } };

/** When several hints qualify for one action, the one closest to what the creator just hit wins. */
const HINT_PRIORITY: Record<PlutoHintReason, number> = {
	shorten_with_ai: 0,
	split_to_lorebook: 1,
	multi_platform: 2,
	edit_in_pluto: 3,
	sync_devices: 4,
	backup: 5,
};

const CONVERTER_PLATFORM: Record<ExtensionPlatformId, string | null> = {
	split: null,
};

export type ShortenWithAiHint = Extract<PlutoHint, { reason: 'shorten_with_ai' }>;

export function overflowField(row: CompatibilityReport['fields'][number], specKey: string | undefined): HintOverflowField {
	return {
		key: row.key,
		...(specKey ? { specKey } : {}),
		level: row.level,
		currentLength: row.currentLength,
		liveLimit: row.liveLimit ?? 0,
		overflowChars: row.overflowChars,
	};
}

/** Pluto rewrites these fields to fit the platform, with its converter when it has a spec for it. */
export function shortenWithAiHint(platformId: ExtensionPlatformId, fields: HintOverflowField[]): ShortenWithAiHint {
	return { reason: 'shorten_with_ai', context: { platformId, converterPlatformId: CONVERTER_PLATFORM[platformId] ?? null, fields } };
}

/**
 * The Fill pains a compatibility report shows: fields that must be shortened or cannot go in (Pluto rewrites them to
 * fit), and fields a lorebook split would fit, as the primary level or as the alternative for an always-on prompt.
 */
export function compatibilityHints(report: CompatibilityReport, inspected: readonly InspectedField[] = []): PlutoHint[] {
	const platformId = report.platformId;
	if (!platformId) return [];
	const specKeys = new Map(inspected.map((field) => [field.key, field.specKey]));
	const shorten = report.fields.filter((row) => row.level === 'trim_needed' || row.level === 'unsupported');
	const split = report.fields.filter((row) => row.level === 'split_lorebook' || row.alternativeLevel === 'split_lorebook');
	const hints: PlutoHint[] = [];
	if (shorten.length > 0) {
		hints.push(shortenWithAiHint(platformId, shorten.map((row) => overflowField(row, specKeys.get(row.key)))));
	}
	if (split.length > 0) {
		hints.push({ reason: 'split_to_lorebook', context: { platformId, fields: split.map((row) => overflowField(row, specKeys.get(row.key))) } });
	}
	return hints;
}

/** A cartridge saved from one platform being filled into another. */
export function multiPlatformHint(
	cartridge: { id: string; sourcePlatform: ExtensionPlatformId | 'unknown' },
	targetPlatform: ExtensionPlatformId | 'unknown',
): PlutoHint | null {
	if (cartridge.sourcePlatform === 'unknown' || targetPlatform === 'unknown' || cartridge.sourcePlatform === targetPlatform) return null;
	return { reason: 'multi_platform', context: { cartridgeId: cartridge.id, sourcePlatform: cartridge.sourcePlatform, targetPlatform } };
}

export function editInPlutoHint(target: PlutoHintTarget): PlutoHint {
	return { reason: 'edit_in_pluto', context: { target } };
}

/** Reasons that point at a Pluto account; a connected extension already has one. */
const ACCOUNT_REASONS: ReadonlySet<PlutoHintReason> = new Set(['sync_devices', 'backup']);

export const HINT_META_KEY = 'pluto_hint_meta_v1';

interface HintMeta {
	lastShownAt?: string;
	reasons?: Partial<Record<PlutoHintReason, string>>;
}

const MINUTE_MS = 60_000;

/**
 * Decides which candidate hints an action may return. One gate per background worker: while a Fill or Save it runs
 * through `during` is in flight, every response gets no hints, so a hint can only follow a finished action.
 */
export class HintGate {
	private running = 0;

	constructor(
		private readonly storage: StorageLike,
		private readonly now: () => Date = () => new Date(),
	) {}

	async during<T>(action: () => Promise<T>): Promise<T> {
		this.running += 1;
		try {
			return await action();
		} finally {
			this.running -= 1;
		}
	}

	/**
	 * The hints to return with a finished action: within the configured cooldowns, at most `maxPerAction`, by priority.
	 * Only returned hints count toward the cooldowns.
	 */
	async offer(limits: ExtensionLimits, candidates: ReadonlyArray<PlutoHint | null>, options: { connected: boolean }): Promise<PlutoHint[]> {
		const config = limits.hints;
		if (this.running > 0 || !config.enabled || config.maxPerAction < 1) return [];
		const eligible = candidates.filter(
			(hint): hint is PlutoHint =>
				hint !== null && !config.disabledReasons.includes(hint.reason) && !(options.connected && ACCOUNT_REASONS.has(hint.reason)),
		);
		if (eligible.length === 0) return [];

		const meta = await this.readMeta();
		const nowMs = this.now().getTime();
		const since = (iso: string | undefined) => (iso ? nowMs - Date.parse(iso) : Number.POSITIVE_INFINITY);
		if (since(meta.lastShownAt) < config.cooldownMinutes * MINUTE_MS) return [];

		const chosen = eligible
			.filter((hint) => since(meta.reasons?.[hint.reason]) >= config.reasonCooldownHours * 60 * MINUTE_MS)
			.filter((hint, index, list) => list.findIndex((other) => other.reason === hint.reason) === index)
			.sort((a, b) => HINT_PRIORITY[a.reason] - HINT_PRIORITY[b.reason])
			.slice(0, config.maxPerAction);
		if (chosen.length === 0) return [];

		const stamp = new Date(nowMs).toISOString();
		const reasons = { ...meta.reasons };
		for (const hint of chosen) reasons[hint.reason] = stamp;
		await this.storage.set({ [HINT_META_KEY]: { lastShownAt: stamp, reasons } satisfies HintMeta });
		return chosen;
	}

	private async readMeta(): Promise<HintMeta> {
		const raw = (await this.storage.get(HINT_META_KEY))[HINT_META_KEY];
		return raw && typeof raw === 'object' ? (raw as HintMeta) : {};
	}
}
