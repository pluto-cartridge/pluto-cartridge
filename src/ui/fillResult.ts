/**
 * The copy of a Fill's result, shared by the popup and the page runner: a lorebook written through the page's own rows
 * can outlast the popup, so the runner then composes and shows the final toast itself.
 */
import type { PageToastSpec } from '../pageToast';
import type { CollectionFillResult, FillPageResult, LorebookFillMode, LorebookFillResult } from '../types';
import type { ArtPalette } from './cartridgeArt';
import { countsText } from './format';

export const FILL_FOOTER = '등록 버튼은 직접 눌러 주세요';

/** What the plan meant for the lorebook, as much as the result line needs. */
export type LorebookNotePlan =
	| { kind: 'manual'; count: number }
	| { kind: 'assisted'; count: number }
	| { kind: 'write' | 'rows'; choice: LorebookFillMode };

/** What a Fill's toast says besides the page's answer: the cartridge, and what the plan held. */
export interface FillToastContext {
	name: string;
	art: ArtPalette | null;
	/** Boxes the cartridge has something for on the open tab. */
	total: number;
	toPluto: number;
	lorebook: LorebookNotePlan | null;
}

export interface FillOutcome {
	filled: number;
	skipped: number;
	toPluto: number;
	lorebook: number;
	collections: number;
	lorebookNote: string | null;
	collectionNote: string | null;
}

/** The title of a Fill result: "5칸 · 로어북 8개를 채웠어요". */
export function fillResultTitle(filled: number, lorebook: number, collections = 0): string {
	if (filled === 0 && lorebook === 0 && collections === 0) return '채울 칸을 찾지 못했어요';
	const suffix = lorebook > 0 || collections > 0 ? '를' : '을';
	return `${countsText(filled, lorebook, collections)}${suffix} 채웠어요`;
}

/** What became of the lorebook, for the result line; null when everything planned went in. */
export function lorebookResultNote(plan: LorebookNotePlan | null, result: LorebookFillResult | undefined): string | null {
	if (!plan) return null;
	if (plan.kind === 'assisted') return `로어북 ${plan.count}개는 드롭다운으로 채우기`;
	if (plan.kind === 'manual') return `로어북 ${plan.count}개는 직접 넣기`;
	if (!result || result.status === 'skipped') return plan.choice === 'skip' ? '로어북 건너뜀' : null;
	if (result.status === 'written') {
		const notes: string[] = [];
		if (result.present) notes.push(`로어북 ${result.present}개는 이미 있음`);
		if (result.skipped > 0) notes.push(`로어북 ${result.skipped}개 건너뜀`);
		return notes.length > 0 ? notes.join(' · ') : null;
	}
	if (result.status === 'manual') return `로어북 ${result.count}개는 직접 넣기`;
	if (result.status === 'stopped') return `로어북 ${result.left}개는 직접 넣어 주세요`;
	return `로어북 ${result.count}개를 넣지 못함`;
}

function collectionResultNote(results: readonly CollectionFillResult[] | undefined): string | null {
	if (!results?.length) return null;
	let stoppedLeft = 0;
	let manualSavedWork = 0;
	let truncated = 0;
	for (const r of results) {
		if (r.status === 'stopped') stoppedLeft += r.left;
		else if (r.status === 'manual' && r.reason === 'saved_work') manualSavedWork += r.left;
		if (r.truncated && r.truncated > 0) truncated += r.truncated;
	}
	const notes: string[] = [];
	if (stoppedLeft > 0) notes.push(`부가 항목 ${stoppedLeft}개는 직접 넣어 주세요`);
	else if (manualSavedWork > 0) notes.push(`부가 항목 ${manualSavedWork}개는 직접 넣기`);
	if (truncated > 0) notes.push(`글자 수 초과 ${truncated}칸 잘림`);
	return notes.length > 0 ? notes.join(' · ') : null;
}

/** The muted line under a Fill result: the cartridge, then what went to Pluto and what was left out. */
export function fillResultDetail(
	name: string,
	skipped: number,
	toPluto: number,
	lorebookNote: string | null = null,
	collectionNote: string | null = null,
): string {
	const parts = [name];
	if (toPluto > 0) parts.push(`Pluto로 줄이기 ${toPluto}칸`);
	if (skipped > toPluto) parts.push(`${skipped - toPluto}칸 건너뜀`);
	if (lorebookNote) parts.push(lorebookNote);
	if (collectionNote) parts.push(collectionNote);
	return parts.join(' · ');
}

export function fillOutcome(context: FillToastContext, result: FillPageResult): FillOutcome {
	const filled = result.filled.length;
	const lorebook = result.lorebook?.status === 'written' || result.lorebook?.status === 'stopped' ? result.lorebook.applied : 0;
	const collections = (result.collections ?? []).reduce(
		(sum, item) => sum + (item.status === 'written' || item.status === 'stopped' ? item.applied : 0),
		0,
	);
	return {
		filled,
		skipped: Math.max(0, context.total - filled),
		toPluto: context.toPluto,
		lorebook,
		collections,
		lorebookNote: lorebookResultNote(context.lorebook, result.lorebook),
		collectionNote: collectionResultNote(result.collections),
	};
}

export function fillToast(context: FillToastContext, outcome: FillOutcome): PageToastSpec {
	return {
		title: fillResultTitle(outcome.filled, outcome.lorebook, outcome.collections),
		detail: fillResultDetail(context.name, outcome.skipped, outcome.toPluto, outcome.lorebookNote, outcome.collectionNote),
		art: context.art,
		undo: outcome.filled > 0 || outcome.lorebook > 0 || outcome.collections > 0,
		footer: FILL_FOOTER,
	};
}
