/**
 * Account nudges: one quiet dismissible line, never a modal and never the orange button. The engine decides when
 * (hints.ts, rate limited there); this file picks the account hints, holds the words and how long a dismissal lasts.
 */
import type { PlutoHint } from '../hints';
import type { ExtensionResponse } from '../messages';

export type AccountHint = Extract<PlutoHint, { reason: 'backup' | 'sync_devices' }>;
type AccountReason = AccountHint['reason'];

export interface NudgeCopy {
	icon: 'devices' | 'cloud';
	lead: string;
	strong: string;
	tail: string;
	action: string;
}

const SYNC_DEVICES: NudgeCopy = { icon: 'devices', lead: '다른 기기에서도 이 보관함을 쓰려면 ', strong: '계정을 연결', tail: '해요', action: '연결' };
const BACKUP: NudgeCopy = { icon: 'cloud', lead: '브라우저를 지워도 카트리지가 남게 ', strong: '계정을 연결', tail: '해 두세요', action: '연결' };

export function nudgeCopy(nudge: AccountHint): NudgeCopy {
	return nudge.reason === 'backup' ? BACKUP : SYNC_DEVICES;
}

/** The account hint a response carries, if any; the Pluto-feature hints have no line in this UI yet. */
export function accountHint(res: ExtensionResponse): AccountHint | null {
	if (!res.ok || !('hints' in res)) return null;
	return res.hints.find((hint): hint is AccountHint => hint.reason === 'backup' || hint.reason === 'sync_devices') ?? null;
}

export const NUDGE_SNOOZE_DAYS: Record<AccountReason, number> = {
	backup: 14,
	sync_devices: 30,
};

/** reason → ISO time until which it stays hidden. */
export type NudgeSnoozes = Partial<Record<AccountReason, string>>;

export function isSnoozed(snoozes: NudgeSnoozes, reason: AccountReason, now: number = Date.now()): boolean {
	const until = snoozes[reason];
	return until !== undefined && Date.parse(until) > now;
}

export function snooze(snoozes: NudgeSnoozes, reason: AccountReason, now: number = Date.now()): NudgeSnoozes {
	return { ...snoozes, [reason]: new Date(now + NUDGE_SNOOZE_DAYS[reason] * 86_400_000).toISOString() };
}
