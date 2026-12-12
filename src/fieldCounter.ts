/**
 * Field counters next to form controls: "0 / 5,000자" limits characters, "2/5개" or a tag box's "0/5" counts entries.
 * Shared by the platform-map engine and the auto-detector so both read a counter the same way.
 */

const COUNTER_PATTERN = /\b(\d[\d,]*)\s*\/\s*(\d[\d,]*)(?![\d,])\s*(글자|자|chars?|characters?|개|items?|tags?)?/i;
const ITEM_COUNTER_UNIT_RE = /^(?:개|items?|tags?)$/i;
const MAX_REASONABLE_LIMIT = 500_000;

/**
 * `unit` is 'items' when the counter names entries ("개", items, tags), 'chars' when it names characters, and null when
 * it names no unit; the caller decides what a bare "0/5" next to a tag box means.
 */
export interface CounterReading {
	used: number;
	limit: number;
	unit: 'chars' | 'items' | null;
}

function toCount(raw: string | undefined): number | null {
	const cleaned = (raw ?? '').replace(/,/g, '');
	if (!/^\d+$/.test(cleaned)) return null;
	const value = Number(cleaned);
	return Number.isSafeInteger(value) ? value : null;
}

export function parseCounterText(text: string): CounterReading | null {
	const match = COUNTER_PATTERN.exec(text);
	if (!match) return null;
	const limit = toCount(match[2]);
	if (limit === null || limit <= 0 || limit >= MAX_REASONABLE_LIMIT) return null;
	const unitRaw = match[3] ?? '';
	const unit = unitRaw ? (ITEM_COUNTER_UNIT_RE.test(unitRaw) ? 'items' : 'chars') : null;
	return { used: toCount(match[1]) ?? 0, limit, unit };
}

