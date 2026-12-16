/**
 * The list frame's rows, built in the background from the vault: each cartridge's name and what it would write into
 * the box the list opened on. On the name box the second line is the cartridge's short line instead of its name again.
 * On a box for a platform-only value (an extra field such as 작가 코멘트) the second line is that value, and a
 * cartridge without one is listed greyed, after the others, and cannot be chosen. In lorebook mode the rows are the
 * cartridges that hold entries, each with its entries and which of them the page already holds.
 * Nothing here reaches the page; the rows go only to the extension's own list frame.
 */
import { isExtensionCanonicalFieldKey, type ExtensionCanonicalFieldKey } from '../shared/extension/types';
import { mapCartridgeToFillValues, resolveAutoDetectedFillValues, specKeyForRule, type FillValuesMap } from './domEngine';
import { EXTRA_EMPTY_TEXT, rowSubtitle, valuePreview } from './inlineList';
import { LORE_SIGNATURE_MAX } from './inlineLoreList';
import type {
	InlineBox,
	InlineFillSource,
	InlineListField,
	InlineListRow,
	InlineLoreCartridge,
	InlineLoreEntryRow,
	InlineLoreSignature,
} from './inlineProtocol';
import { localCartridgeToSpec, type LocalCartridge } from './localVault';
import { matchExistingEntries } from './pageLorebookPickerLogic';
import type { ExtensionCharacterSpec, ExtensionLorebookEntry, PlatformFormMap } from './types';

function valuesFor(spec: ExtensionCharacterSpec, source: InlineFillSource, map: PlatformFormMap | null): FillValuesMap {
	if (source.kind === 'auto') return resolveAutoDetectedFillValues(spec, new Set(source.slots));
	return map ? mapCartridgeToFillValues(spec, map.id, map) : {};
}

function text(value: FillValuesMap[string]): string {
	if (typeof value === 'string') return value;
	if (Array.isArray(value)) return value.join(', ');
	return '';
}

/**
 * What the box holds: a character field, `'extra'` for a platform-only value kept in the cartridge's extra fields, or
 * null when the form's map is gone and nothing is known.
 */
export function fieldSpecKey(
	field: InlineListField,
	source: InlineFillSource,
	map: PlatformFormMap | null,
): ExtensionCanonicalFieldKey | 'extra' | null {
	if (source.kind === 'auto') return isExtensionCanonicalFieldKey(field.key) ? field.key : 'extra';
	const rule = map?.tabs.flatMap((tab) => tab.fields).find((item) => item.key === field.key);
	if (!rule) return null;
	return specKeyForRule(rule) ?? 'extra';
}

/** Whether the box is the character's name on this form. */
export function isNameField(field: InlineListField, source: InlineFillSource, map: PlatformFormMap | null): boolean {
	return fieldSpecKey(field, source, map) === 'name';
}

export interface ListRowsInput {
	/** Vault cartridges in list order (pinned first, then newest). */
	cartridges: readonly LocalCartridge[];
	maps: readonly PlatformFormMap[];
	field: InlineListField;
	source: InlineFillSource;
	boxes?: InlineBox[];
}

export function listRows({ cartridges, maps, field, source, boxes }: ListRowsInput): InlineListRow[] {
	const map = source.kind === 'map' ? (maps.find((item) => item.id === source.mapId) ?? null) : null;
	const specKey = fieldSpecKey(field, source, map);
	const rows = cartridges.map((cartridge): InlineListRow => {
		const spec = localCartridgeToSpec(cartridge);
		const values = valuesFor(spec, source, map);
		const value = text(values[field.key]);
		const targets = boxes?.filter(box => text(values[box.key]).trim());
		const counts = targets ? {
			fieldEmpty: !value.trim(),
			fieldOccupied: targets.some(box => box.key === field.key && box.occupied),
			fillCount: targets.length,
			replaceCount: targets.filter(box => box.occupied).length,
		} : {};
		if (specKey === 'extra') {
			const preview = valuePreview(value);
			return preview
				? { ...counts, id: cartridge.id, name: cartridge.name, subtitle: preview }
				: { id: cartridge.id, name: cartridge.name, subtitle: EXTRA_EMPTY_TEXT, disabled: true };
		}
		return {
			...counts,
			id: cartridge.id,
			name: cartridge.name,
			subtitle: rowSubtitle({ fieldLabel: field.label, nameField: specKey === 'name', value, shortLine: spec.shortDescription }),
		};
	});
	return [...rows.filter((row) => !row.disabled), ...rows.filter((row) => row.disabled)];
}

const LORE_UNTITLED = '제목 없음';

/** Level 2's second line: the keywords, then the content's first line. */
export function loreEntryDetail(entry: ExtensionLorebookEntry): string {
	const keywords = entry.keywords.map((keyword) => keyword.trim()).filter(Boolean).join(', ');
	const firstLine = (entry.content ?? '').split(/\r?\n/).find((line) => line.trim()) ?? '';
	return valuePreview([keywords, firstLine.trim()].filter(Boolean).join(' · '));
}

export interface LoreSource {
	id: string;
	name: string;
	entries: readonly ExtensionLorebookEntry[];
}

/**
 * The background's rows for the frame: cartridges with at least one entry, in vault order, each entry marked 추가됨
 * when the page holds it (matched one to one by title and content, as the panel's picker does).
 */
export function loreCartridges(sources: readonly LoreSource[], onPage: readonly InlineLoreSignature[]): InlineLoreCartridge[] {
	const signatures = onPage.slice(0, LORE_SIGNATURE_MAX);
	return sources
		.filter((source) => source.entries.length > 0)
		.map((source) => {
			const matched = matchExistingEntries(source.entries, signatures);
			const entries: InlineLoreEntryRow[] = matched.map((item) => ({
				index: item.index,
				title: item.entry.title.trim() || LORE_UNTITLED,
				detail: loreEntryDetail(item.entry),
				added: item.added,
			}));
			return { id: source.id, name: source.name, total: entries.length, onPage: entries.filter((entry) => entry.added).length, entries };
		});
}
