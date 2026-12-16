/**
 * The in-page icon's Fill and 되돌리기, on the page's DOM through the same engine and undo stack as the popup's Fill.
 * Only the form's value boxes are written (never the lorebook or collections, never a button). A value longer than a
 * box's live limit is cut to the limit and reported, so the creator sees which boxes lost text.
 */
import {
	addedChipElements,
	fillValuesForPage,
	locateFillFields,
	pageFillPath,
	type DocumentLike,
	type ElementLike,
	type FillValuesMap,
	type LocatedFillField,
} from './domEngine';
import { autoDetectScopeKey } from './koreanAutoDetectStore';
import type { InlineConfig, InlineFillReport, InlineFillScope, InlineFillSource, InlineTruncation } from './inlineProtocol';
import { runPageCommand, undoFillRecord, type FillOverrides, type FillUndoRecord, type PageSession } from './pageRunner';
import type { UndoOutcome } from './pageToast';
import type { ExtensionCharacterSpec } from './types';

export interface InlineFillCommand {
	spec: ExtensionCharacterSpec;
	scope: InlineFillScope;
	fieldKey: string | null;
}

export interface InlineFilledField {
	key: string;
	el: ElementLike;
	/** The box's limit when the value was cut to it. */
	cutAt: number | null;
}

export interface InlineFillDone {
	ok: true;
	report: InlineFillReport;
	/** What the Fill wrote, in form order, for the flashes. */
	fields: InlineFilledField[];
	/** Tag chips the Fill added, in the order added. */
	chips: ElementLike[];
	/** The undo stack entry of this Fill; null when nothing was written. */
	record: FillUndoRecord | null;
}

export type InlineFillOutcome = InlineFillDone | { ok: false; error: string };

export function locateInlineFields(doc: DocumentLike, url: string, config: InlineConfig): LocatedFillField[] {
	return locateFillFields(doc, url, config.maps, savedSlots(url, config));
}

export interface InlineForm {
	fields: LocatedFillField[];
	/** How the Fill finds its values here, for the list's previews; null off a recognised form. */
	source: InlineFillSource | null;
}

export function locateInlineForm(doc: DocumentLike, url: string, config: InlineConfig): InlineForm {
	const slots = savedSlots(url, config);
	const path = pageFillPath(doc, url, config.maps, slots);
	const source: InlineFillSource | null = !path
		? null
		: path.auto
			? { kind: 'auto', slots: path.matches.map((match) => match.slot) }
			: { kind: 'map', mapId: path.map.id };
	return { fields: locateFillFields(doc, url, config.maps, slots), source };
}

function savedSlots(url: string, config: InlineConfig) {
	const scope = autoDetectScopeKey(url);
	return scope ? config.savedAutoMappingsByScope?.[scope] : undefined;
}

export interface InlineFillPlan {
	overrides: FillOverrides;
	truncated: InlineTruncation[];
}

/**
 * What the Fill leaves out and cuts: with `field` scope every other located box is skipped, and a text value longer
 * than its box's live limit is cut to the limit inside the engine's one write (the page's maxlength never stops a
 * scripted write, and a second write could land on a box the page already re-rendered).
 */
export function planInlineFill(
	fields: readonly LocatedFillField[],
	values: FillValuesMap,
	scope: InlineFillScope,
	fieldKey: string | null,
): InlineFillPlan {
	const overrides: FillOverrides = {};
	const truncated: InlineTruncation[] = [];
	for (const field of fields) {
		if (scope === 'field' && field.key !== fieldKey) {
			overrides[field.key] = { mode: 'skip' };
			continue;
		}
		const value = values[field.key];
		if (typeof value === 'string' && field.liveLimit !== null && field.liveLimit > 0 && value.length > field.liveLimit) {
			overrides[field.key] = { mode: 'head', maxChars: field.liveLimit };
			truncated.push({ key: field.key, limit: field.liveLimit });
		}
	}
	return { overrides, truncated };
}

export async function runInlineFill(
	doc: DocumentLike,
	url: string,
	session: PageSession,
	command: InlineFillCommand,
	config: InlineConfig,
): Promise<InlineFillOutcome> {
	const slots = savedSlots(url, config);
	const located = locateFillFields(doc, url, config.maps, slots);
	if (command.scope === 'field' && (!command.fieldKey || !located.some((field) => field.key === command.fieldKey))) {
		return { ok: false, error: '채울 칸을 찾지 못했어요.' };
	}
	const plan = planInlineFill(
		located,
		fillValuesForPage(doc, url, command.spec, config.maps, slots),
		command.scope,
		command.fieldKey,
	);
	const before = session.undoStack?.at(-1);
	const res = await runPageCommand(
		doc,
		url,
		{
			action: 'fill',
			maps: config.maps,
			...(config.savedAutoMappingsByScope ? { savedAutoMappingsByScope: config.savedAutoMappingsByScope } : {}),
			spec: command.spec,
			overrides: plan.overrides,
			valuesOnly: true,
		},
		session,
	);
	if (!res.ok) return { ok: false, error: res.error };
	if (res.action !== 'fill') return { ok: false, error: '응답 형식이 올바르지 않아요.' };
	const latest = session.undoStack?.at(-1);
	const record = latest && latest !== before ? latest : null;

	const written = new Set(res.fillResult.filled.map((field) => field.key));
	const truncated = plan.truncated.filter((cut) => written.has(cut.key));
	const cutAt = new Map(truncated.map((cut) => [cut.key, cut.limit]));
	const fields: InlineFilledField[] = [];
	for (const field of located) {
		if (written.has(field.key)) fields.push({ key: field.key, el: field.el, cutAt: cutAt.get(field.key) ?? null });
	}
	return {
		ok: true,
		report: { filled: res.fillResult.filled.length, truncated },
		fields,
		chips: record ? record.fill.flatMap(addedChipElements) : [],
		record,
	};
}

export interface InlineUndoDone {
	outcome: UndoOutcome;
	/** The boxes put back, for the neutral flash. */
	restored: ElementLike[];
}

export async function undoInlineFill(doc: DocumentLike, session: PageSession, record: FillUndoRecord): Promise<InlineUndoDone> {
	const outcome = await undoFillRecord(doc, session, record);
	return { outcome, restored: outcome.fields > 0 ? record.fill.map((entry) => entry.el) : [] };
}
