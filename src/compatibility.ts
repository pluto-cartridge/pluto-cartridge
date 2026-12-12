/**
 * 4-level compatibility preview evaluator for Pluto Cartridge autofill.
 *
 * Levels:
 * 1. fit            (green,  check)    - "들어감"
 * 2. split_lorebook (yellow, layers)   - "로어북으로 나누면 들어감"
 * 3. trim_needed    (orange, scissors) - "줄여야 함"
 * 4. unsupported    (red,    ban)      - "못 올림"
 *
 * Copy policy:
 * - Always return icon + label + exact numbers (never rely on color alone).
 * - Never blame, compare negatively, or snark at target platforms; state numbers factually in 해요체.
 */

import { mapCartridgeToFillValues, resolveAutoDetectedFillValues } from './domEngine';
import type {
	CompatibilityIcon,
	CompatibilityLevel,
	CompatibilityReport,
	ExtensionCharacterSpec,
	ExtensionPlatformId,
	FieldCompatibility,
	InspectedField,
	PlatformFormMap,
} from './types';

const NUMBER_FORMAT = new Intl.NumberFormat('ko-KR');

export function formatChars(n: number): string {
	return NUMBER_FORMAT.format(Math.max(0, Math.round(n)));
}

/** Korean subject particle 이/가 helper for natural factual copy. */
function subjectParticle(word: string): string {
	const trimmed = word.trim();
	if (!trimmed) return '가';
	const lastCode = trimmed.charCodeAt(trimmed.length - 1);
	if (lastCode >= 0xac00 && lastCode <= 0xd7a3) {
		return (lastCode - 0xac00) % 28 === 0 ? '가' : '이';
	}
	return '가';
}

const LEVEL_META: Record<
	CompatibilityLevel,
	{ severity: number; icon: CompatibilityIcon; label: string }
> = {
	fit: { severity: 0, icon: 'check', label: '들어감' },
	split_lorebook: { severity: 1, icon: 'layers', label: '로어북으로 나누면 들어감' },
	trim_needed: { severity: 2, icon: 'scissors', label: '줄여야 함' },
	unsupported: { severity: 3, icon: 'ban', label: '못 올림' },
};

/**
 * Text the model reads on every turn. Lorebook entries fire only on their keywords, so moving overflow there changes
 * what the character always knows: overflow here must be shortened, and a lorebook split is only offered as an
 * alternative.
 */
const ALWAYS_ON_FIELDS: ReadonlySet<string> = new Set(['characterPrompt', 'firstMessage']);
/** Reference text that reads the same from lorebook entries: overflow here is split into lorebook first. */
const LOREBOOK_SPLIT_FIELDS: ReadonlySet<string> = new Set(['description']);

/** Platforms that support moving overflow prompt sections into lorebook entries. */
const PLATFORM_LOREBOOK_SPLIT_BUDGET: Record<ExtensionPlatformId, { supported: boolean; maxOverflowChars: number }> = {
	split: { supported: true, maxOverflowChars: 100_000 },
};

export interface EvaluateCompatibilityOptions {
	platformId?: ExtensionPlatformId | null;
	/** Explicit map when evaluating against non-builtin/injected platform maps. */
	targetMap?: PlatformFormMap;
	/** Set false when the target platform's lorebook slots are unavailable or disabled. */
	lorebookSplitAvailable?: boolean;
}

export type CartridgeCompatibilityInput =
	| ExtensionCharacterSpec
	| {
			fields: Record<string, string | string[] | boolean | undefined>;
			jsxComponentCount?: number;
	  };

function isCharacterSpecInput(input: CartridgeCompatibilityInput): input is ExtensionCharacterSpec {
	return !('fields' in input && typeof input.fields === 'object' && input.fields !== null);
}

const JSX_SUPPORTED_PLATFORMS: ReadonlySet<ExtensionPlatformId> = new Set();

function resolveFieldValues(
	input: CartridgeCompatibilityInput,
	platformId: ExtensionPlatformId | null,
	inspectedFields: readonly InspectedField[],
	targetMap?: PlatformFormMap,
): { values: Record<string, string | string[] | boolean | undefined>; jsxComponentCount: number } {
	if (!isCharacterSpecInput(input)) {
		return {
			values: input.fields,
			jsxComponentCount: input.jsxComponentCount ?? 0,
		};
	}

	let mapped: Record<string, string | string[] | boolean | undefined>;
	if (platformId) {
		mapped = mapCartridgeToFillValues(input, platformId, targetMap);
	} else {
		const mountedSlots = new Set(inspectedFields.filter((f) => f.presentInDom).map((f) => f.key));
		const limitBySlot = new Map(inspectedFields.map((f) => [f.key, f.liveLimit]));
		mapped = {
			...resolveAutoDetectedFillValues(input, mountedSlots, limitBySlot),
			userAlias: input.userAlias,
			isNsfw: input.isNsfw,
		};
	}

	const collectionJsxCount = (input.collections ?? input.extensionCollections)?.jsx_components?.length ?? 0;
	return {
		values: mapped,
		jsxComponentCount: Math.max(input.jsxComponentCount ?? 0, collectionJsxCount),
	};
}

function measureValueLength(value: string | string[] | boolean | undefined): number {
	if (typeof value === 'string') return value.length;
	if (Array.isArray(value)) return value.join(', ').length;
	return 0;
}

function buildOverLimitMessage(label: string, currentLength: number, liveLimit: number): string {
	const particle = subjectParticle(label);
	return `이 플랫폼은 ${label}${particle} 최대 ${formatChars(liveLimit)}자라 이 카트리지(${formatChars(currentLength)}자)가 다 들어가지 않아요.`;
}

function formatCountText(currentLength: number, liveLimit: number | null): string {
	if (liveLimit !== null && liveLimit > 0) {
		return `${formatChars(currentLength)} / ${formatChars(liveLimit)}자`;
	}
	if (liveLimit === 0) {
		return `${formatChars(currentLength)} / 0자`;
	}
	return `${formatChars(currentLength)}자 (제한 없음)`;
}

/**
 * Evaluates compatibility between a Pluto cartridge and the inspected target form fields.
 * Returns field-level and overall 4-level status with icons, labels, numbers, and hints.
 */
export function evaluateCompatibility(
	cartridgeFields: CartridgeCompatibilityInput,
	inspectedFields: readonly InspectedField[],
	options: EvaluateCompatibilityOptions = {},
): CompatibilityReport {
	const platformId = options.platformId ?? null;
	const { values, jsxComponentCount } = resolveFieldValues(cartridgeFields, platformId, inspectedFields, options.targetMap);
	const evaluated: FieldCompatibility[] = [];

	for (const field of inspectedFields) {
		if (field.kind === 'lorebook' || field.kind === 'checkbox' || field.kind === 'collection') continue;

		const rawValue = values[field.key];
		const currentLength = measureValueLength(rawValue);
		const liveLimit = field.liveLimit;

		// 1. Explicitly unsupported field or zero-capacity slot
		if (field.unsupported || (liveLimit === 0 && currentLength > 0)) {
			const meta = LEVEL_META.unsupported;
			evaluated.push({
				key: field.key,
				label: field.label,
				level: 'unsupported',
				icon: meta.icon,
				statusLabel: meta.label,
				currentLength,
				liveLimit: 0,
				overflowChars: currentLength,
				countText: formatCountText(currentLength, 0),
				message: `이 플랫폼은 ${field.label} 항목을 지원하지 않아 이 카트리지(${formatChars(currentLength)}자)를 올릴 수 없어요.`,
			});
			continue;
		}

		// 2. Fits within live limit (or unlimited / empty)
		if (currentLength === 0 || liveLimit === null || currentLength <= liveLimit) {
			const meta = LEVEL_META.fit;
			evaluated.push({
				key: field.key,
				label: field.label,
				level: 'fit',
				icon: meta.icon,
				statusLabel: meta.label,
				currentLength,
				liveLimit,
				overflowChars: 0,
				countText: formatCountText(currentLength, liveLimit),
				message:
					currentLength === 0
						? '비어 있는 항목이에요.'
						: liveLimit !== null
							? `${formatChars(currentLength)} / ${formatChars(liveLimit)}자로 그대로 들어가요.`
							: `${formatChars(currentLength)}자 그대로 들어가요.`,
			});
			continue;
		}

		// 3. Exceeds live limit -> decide split_lorebook vs trim_needed
		const overflowChars = currentLength - liveLimit;
		const specKey = field.specKey ?? field.key;
		const splitPolicy = platformId
			? (PLATFORM_LOREBOOK_SPLIT_BUDGET[platformId] ?? { supported: true, maxOverflowChars: 15_000 })
			: { supported: true, maxOverflowChars: 15_000 };
		const lorebookAvailable = options.lorebookSplitAvailable ?? splitPolicy.supported;

		const hint = field.dynamicHint;
		const splitWouldFit = lorebookAvailable && overflowChars <= splitPolicy.maxOverflowChars;
		const offerSplitAlternative = splitWouldFit && ALWAYS_ON_FIELDS.has(specKey);

		if (splitWouldFit && LOREBOOK_SPLIT_FIELDS.has(specKey)) {
			const meta = LEVEL_META.split_lorebook;
			evaluated.push({
				key: field.key,
				label: field.label,
				level: 'split_lorebook',
				icon: meta.icon,
				statusLabel: meta.label,
				currentLength,
				liveLimit,
				overflowChars,
				countText: formatCountText(currentLength, liveLimit),
				message: `${buildOverLimitMessage(field.label, currentLength, liveLimit)} 초과분 ${formatChars(overflowChars)}자를 로어북으로 나누면 들어갈 수 있어요.`,
				...(hint ? { hint } : {}),
			});
		} else {
			const meta = LEVEL_META.trim_needed;
			evaluated.push({
				key: field.key,
				label: field.label,
				level: 'trim_needed',
				icon: meta.icon,
				statusLabel: meta.label,
				currentLength,
				liveLimit,
				overflowChars,
				countText: formatCountText(currentLength, liveLimit),
				message: offerSplitAlternative
					? `${buildOverLimitMessage(field.label, currentLength, liveLimit)} ${formatChars(overflowChars)}자를 줄여야 해요. 로어북으로 옮길 수도 있지만 로어북은 키워드가 나올 때만 읽혀요.`
					: `${buildOverLimitMessage(field.label, currentLength, liveLimit)} ${formatChars(overflowChars)}자를 줄여야 해요.`,
				...(hint ? { hint } : {}),
				...(offerSplitAlternative ? { alternativeLevel: 'split_lorebook' as const } : {}),
			});
		}
	}

	// Platform capability check: reject JSX components on mapped platforms that do not support them.
	if (platformId !== null && !JSX_SUPPORTED_PLATFORMS.has(platformId) && jsxComponentCount > 0) {
		const meta = LEVEL_META.unsupported;
		evaluated.push({
			key: 'jsx_components',
			label: 'JSX 컴포넌트',
			level: 'unsupported',
			icon: meta.icon,
			statusLabel: meta.label,
			currentLength: jsxComponentCount,
			liveLimit: 0,
			overflowChars: jsxComponentCount,
			countText: `${formatChars(jsxComponentCount)} / 0개`,
			message: `이 플랫폼은 JSX 컴포넌트를 지원하지 않아 이 카트리지의 JSX ${formatChars(jsxComponentCount)}개는 올릴 수 없어요.`,
		});
	}

	const counts: Record<CompatibilityLevel, number> = {
		fit: 0,
		split_lorebook: 0,
		trim_needed: 0,
		unsupported: 0,
	};

	let overallLevel: CompatibilityLevel = 'fit';
	for (const item of evaluated) {
		counts[item.level] += 1;
		if (LEVEL_META[item.level].severity > LEVEL_META[overallLevel].severity) {
			overallLevel = item.level;
		}
	}

	const overallMeta = LEVEL_META[overallLevel];
	const summary = buildOverallSummary(overallLevel, counts, evaluated.length);

	return {
		platformId,
		overallLevel,
		overallIcon: overallMeta.icon,
		overallLabel: overallMeta.label,
		summary,
		fields: evaluated,
		counts,
	};
}

function buildOverallSummary(
	level: CompatibilityLevel,
	counts: Record<CompatibilityLevel, number>,
	total: number,
): string {
	if (total === 0) {
		return '현재 탭에서 비교할 입력칸을 찾지 못했어요.';
	}
	switch (level) {
		case 'fit':
			return `확인된 ${formatChars(total)}개 칸에 그대로 들어가요.`;
		case 'split_lorebook':
			return `${formatChars(counts.split_lorebook)}개 칸은 로어북으로 나누면 들어갈 수 있어요.`;
		case 'trim_needed':
			return `${formatChars(counts.trim_needed)}개 칸의 글자 수를 줄여야 해요.`;
		case 'unsupported':
			return `${formatChars(counts.unsupported)}개 항목은 이 플랫폼에서 지원하지 않아 올릴 수 없어요.`;
	}
}
