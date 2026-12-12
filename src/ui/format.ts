/** Numbers and times in the extension's Korean copy. */
import { formatChars } from '../compatibility';

export { formatChars };

/** "5칸 · 로어북 8개 · 부가 항목 2개": boxes, lorebook entries, and collection items when present. */
export function countsText(fields: number, lorebook: number, collections = 0): string {
	const parts = fields > 0 || (lorebook === 0 && collections === 0) ? [`${fields}칸`] : [];
	if (lorebook > 0) parts.push(`로어북 ${lorebook}개`);
	if (collections > 0) parts.push(`부가 항목 ${collections}개`);
	return parts.join(' · ');
}

/** What Save kept: "5칸 · 1,234자", or counts summary when lorebook / collections came along. */
export function savedCountsText(content: { fields: number; chars: number }, lorebook: number, collections = 0): string {
	return lorebook > 0 || collections > 0
		? countsText(content.fields, lorebook, collections)
		: `${content.fields}칸 · ${formatChars(content.chars)}자`;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** 방금 · 12분 전 · 3시간 전 · 어제 · 3일 전 · 지난주 · 11월 12일 */
export function relativeTime(iso: string | number | null | undefined, now: number = Date.now()): string {
	if (iso === null || iso === undefined) return '';
	const at = typeof iso === 'number' ? iso : Date.parse(iso);
	if (!Number.isFinite(at)) return '';
	const diff = Math.max(0, now - at);
	if (diff < 5 * MINUTE) return '방금';
	if (diff < HOUR) return `${Math.floor(diff / MINUTE)}분 전`;
	const today = new Date(now);
	today.setHours(0, 0, 0, 0);
	const days = Math.ceil((today.getTime() - at) / DAY);
	if (days <= 0) return `${Math.floor(diff / HOUR)}시간 전`;
	if (days === 1) return '어제';
	if (days < 7) return `${days}일 전`;
	if (days < 14) return '지난주';
	const date = new Date(at);
	return `${date.getMonth() + 1}월 ${date.getDate()}일`;
}

/** 980B · 12KB · 4.2MB */
export function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes}B`;
	if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)}KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

/** Formats activity/history timestamps cleanly: 오늘 HH:MM · 어제 HH:MM · YYYY년 M월 D일 HH:MM */
export function formatActivityTime(iso: string | null | undefined, now: number = Date.now()): string {
	if (!iso) return '기록 없음';
	const at = Date.parse(iso);
	if (!Number.isFinite(at)) return '기록 없음';
	const date = new Date(at);
	const pad = (n: number) => String(n).padStart(2, '0');
	const hhmm = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
	const today = new Date(now);
	today.setHours(0, 0, 0, 0);
	const dayStart = new Date(at);
	dayStart.setHours(0, 0, 0, 0);
	const days = Math.round((today.getTime() - dayStart.getTime()) / DAY);
	if (days === 0) return `오늘 ${hhmm}`;
	if (days === 1) return `어제 ${hhmm}`;
	return `${date.getFullYear()}년 ${date.getMonth() + 1}월 ${date.getDate()}일 ${hhmm}`;
}
