/**
 * Turns the engine's compatibility report into the cream fill card: boxes that fit as they are, boxes over the
 * limit with the creator's choice, boxes this page cannot take, and the form's other tabs (filled once opened).
 */
import { allCollectionRules } from '../collectionRows';
import { evaluateCompatibility } from '../compatibility';
import { mapCollectionItemsForFill, tabsForUrl } from '../domEngine';
import { overflowField, shortenWithAiHint, type ShortenWithAiHint } from '../hints';
import { normalizeImageCallTokensToPluto } from '../tokenNormalize';
import { cartridgeLorebookEntries, lorebookChars, lorebookRule } from '../lorebookBridge';
import { graphemeLength, planRowEntries, type RowPlan } from '../lorebookRowPlan';
import type { FillOverrides } from '../pageRunner';
import type {
	ExtensionCharacterSpec,
	ExtensionLorebookEntry,
	FieldCompatibility,
	InspectedField,
	LorebookFillMode,
	LorebookOverLimit,
	PageFormInspection,
	PlatformFormMap,
	RowLorebookLimits,
} from '../types';
import { countsText, formatChars } from './format';

/** How an over-limit box goes in: left out, cut to the limit, or left out here and rewritten to fit in Pluto. */
export type FillChoice = 'skip' | 'head' | 'pluto';

export const FILL_CHOICES: ReadonlyArray<{ id: FillChoice; label: string }> = [
	{ id: 'skip', label: '건너뛰기' },
	{ id: 'head', label: '앞부분만' },
	{ id: 'pluto', label: 'Pluto로 줄이기' },
];

/** What happens to the page's own lorebook entries when it already has some. */
export const LOREBOOK_CHOICES: ReadonlyArray<{ id: LorebookFillMode; label: string }> = [
	{ id: 'append', label: '이어 붙이기' },
	{ id: 'replace', label: '바꾸기' },
	{ id: 'skip', label: '건너뛰기' },
];

/** The same choice on a page written through its own rows: the creator's entries are never removed there. */
export const ROW_LOREBOOK_CHOICES = LOREBOOK_CHOICES.filter((choice) => choice.id !== 'replace');

/** How an entry over the page's content box goes in. */
export const LOREBOOK_OVER_CHOICES: ReadonlyArray<{ id: LorebookOverLimit; label: string }> = FILL_CHOICES.filter(
	(choice): choice is { id: LorebookOverLimit; label: string } => choice.id === 'skip' || choice.id === 'head',
);

interface PlanLorebookList {
	count: number;
	chars: number;
	/** Entries the page already has; the choice only shows when there are some. */
	existing: number;
	choice: LorebookFillMode;
	/** Entries the page will take with this choice. */
	accepted: number;
	/** Entries the page will refuse or change, in one muted line, or null. */
	refusedNote: string | null;
}

/**
 * The cartridge's lorebook on this page: written through the page's bridge (`write`) or its own rows (`rows`), assisted
 * via an inline draft picker (`assisted`) on saved-work pages with new-item inputs, or left to the creator (`manual`).
 */
export type PlanLorebook =
	| ({ kind: 'write' } & PlanLorebookList)
	| ({
			kind: 'rows';
			/** Entries over the page's content box and how they go in; null when none is over. */
			over: { count: number; maxChars: number; choice: LorebookOverLimit } | null;
	  } & PlanLorebookList)
	| {
			kind: 'assisted';
			count: number;
			chars: number;
			existing: number;
			maxContentChars: number | null;
			overCount: number;
			note: string;
	  }
	| { kind: 'manual'; count: number; note: string };

export interface PlanChoiceRow {
	key: string;
	label: string;
	from: number;
	to: number;
	why: string;
	choice: FillChoice;
}

export interface PlanFitRow {
	key: string;
	label: string;
	value: string;
}

export interface PlanManualRow {
	key: string;
	label: string;
	note: string;
}

export interface PlanOtherTab {
	id: string;
	label: string;
	summary: string;
	fitText: string;
}

export interface PlanCollection {
	key: string;
	label: string;
	count: number;
	accepted: number;
	existing: number;
	maxItems: number | null;
	mode: 'write' | 'manual';
	note: string | null;
}

export interface FillPlan {
	/** Boxes this cartridge has something for on the open tab. */
	total: number;
	/** Boxes the Fill button writes with the current choices. */
	count: number;
	/** Over-limit boxes left for Pluto to shorten. */
	toPluto: number;
	choiceRows: PlanChoiceRow[];
	fitRows: PlanFitRow[];
	manualRows: PlanManualRow[];
	otherTabs: PlanOtherTab[];
	overrides: FillOverrides;
	/** The over-limit boxes as the engine's shorten_with_ai hint: what the Pluto link carries. */
	shorten: ShortenWithAiHint | null;
	tabLabel: string | null;
	/** Null when the cartridge has no lorebook entries. */
	lorebook: PlanLorebook | null;
	/** Structured collections mapped onto the open tab. */
	collections: PlanCollection[];
	/** What the Fill tells the page runner to do with the lorebook (`skip` unless the plan writes it). */
	lorebookMode: LorebookFillMode;
	lorebookOverLimit: LorebookOverLimit;
	/** Guidance banner shown when cross-platform fill converted image call syntax. */
	imageSyntaxNote: string | null;
}

export interface FillPlanInput {
	inspection: PageFormInspection;
	maps: readonly PlatformFormMap[];
	spec: ExtensionCharacterSpec;
	choices: Readonly<Record<string, FillChoice>>;
	lorebookChoice?: LorebookFillMode | null;
	lorebookOverLimit?: LorebookOverLimit;
}

/** Entries the page will refuse, counted from the limits its bridge reported. */
function refusedNote(tooLong: number, maxContentChars: number, beyond: number, maxEntries: number): string | null {
	if (tooLong > 0 && beyond > 0) {
		return `${tooLong}개는 ${formatChars(maxContentChars)}자를 넘고 ${beyond}개는 최대 ${formatChars(maxEntries)}개를 넘어 건너뛰어요`;
	}
	if (tooLong > 0) return `${tooLong}개는 ${formatChars(maxContentChars)}자를 넘어 건너뛰어요`;
	if (beyond > 0) return `${beyond}개는 최대 ${formatChars(maxEntries)}개를 넘어 건너뛰어요`;
	return null;
}

/** "3개는 500자를 넘어 건너뛰어요 · 로어북은 5개까지 들어가요": what the page's rows will not take as it is. */
function rowsNote(plan: RowPlan, limits: RowLorebookLimits, place: string): string | null {
	const parts: string[] = [];
	const max = limits.maxContentChars === null ? '' : formatChars(limits.maxContentChars);
	if (plan.tooLong > 0) parts.push(`${plan.tooLong}개는 ${max}자를 넘어 건너뛰어요`);
	if (plan.cut > 0) parts.push(`${plan.cut}개는 앞 ${max}자만 넣어요`);
	if (plan.noTrigger > 0) parts.push(`항상 켜진 ${plan.noTrigger}개는 키워드가 없어 건너뛰어요`);
	if (plan.keywordsDropped > 0) parts.push(`키워드 ${plan.keywordsDropped}개는 빼요`);
	if (plan.beyond > 0 && limits.maxEntries !== null) {
		parts.push(`${plan.beyond}개는 자리가 없어 건너뛰어요`, `${place} 로어북은 ${formatChars(limits.maxEntries)}개까지 들어가요`);
	}
	return parts.length > 0 ? parts.join(' · ') : null;
}

function rowsLorebookPlan(
	input: FillPlanInput,
	entries: ExtensionLorebookEntry[],
	existing: number,
	limits: RowLorebookLimits,
): PlanLorebook {
	const choice: LorebookFillMode = existing > 0 && input.lorebookChoice === 'skip' ? 'skip' : 'append';
	const overLimit = input.lorebookOverLimit ?? 'skip';
	const tooLong = planRowEntries(entries, limits, existing, 'skip').tooLong;
	const maxChars = limits.maxContentChars;
	const base = {
		kind: 'rows' as const,
		count: entries.length,
		chars: lorebookChars(entries),
		existing,
		choice,
		over: tooLong > 0 && maxChars !== null ? { count: tooLong, maxChars, choice: overLimit } : null,
	};
	if (choice === 'skip') return { ...base, accepted: 0, refusedNote: null };
	const plan = planRowEntries(entries, limits, existing, overLimit);
	const place = input.inspection.platformDisplayName ?? '이 사이트';
	return { ...base, accepted: plan.items.length, refusedNote: rowsNote(plan, limits, place) };
}

function lorebookPlan(input: FillPlanInput): PlanLorebook | null {
	const entries = cartridgeLorebookEntries(input.spec);
	const count = entries.length;
	if (count === 0) return null;
	const page = input.inspection.lorebook;
	if (page?.supported === false && page.tab) return null;
	if (!page?.supported) return { kind: 'manual', count, note: `로어북 ${count}개는 이 페이지에 직접 넣어 주세요` };
	if (page.editor === 'saved') {
		if (page.channel === 'rows' && page.hasDraftForm) {
			const maxContentChars = page.limits.maxContentChars;
			const overCount =
				maxContentChars !== null && maxContentChars > 0
					? entries.filter((entry) => graphemeLength(entry.content) > maxContentChars).length
					: 0;
			return {
				kind: 'assisted',
				count,
				chars: lorebookChars(entries),
				existing: page.count,
				maxContentChars,
				overCount,
				note: '항목마다 바로 저장되는 화면이라 제목 입력칸에 드롭다운 도우미를 붙여 드려요 · 고른 뒤 항목 추가만 직접 눌러 주세요',
			};
		}
		const place = input.inspection.platformDisplayName ?? '이 사이트';
		return { kind: 'manual', count, note: `저장된 작품의 로어북은 ${place} 화면에서 직접 넣어 주세요` };
	}
	if (page.channel === 'rows') return rowsLorebookPlan(input, entries, page.count, page.limits);
	const choice = page.count > 0 ? (input.lorebookChoice ?? 'append') : 'append';
	const base = { kind: 'write' as const, count, chars: lorebookChars(entries), existing: page.count, choice };
	if (choice === 'skip') return { ...base, accepted: 0, refusedNote: null };
	const { maxContentChars, maxEntries } = page.limits;
	const tooLong = entries.filter((entry) => entry.content.length > maxContentChars).length;
	const fitting = count - tooLong;
	const room = Math.max(0, maxEntries - (choice === 'replace' ? 0 : page.count));
	const beyond = Math.max(0, fitting - room);
	return { ...base, accepted: fitting - beyond, refusedNote: refusedNote(tooLong, maxContentChars, beyond, maxEntries) };
}

/** Lorebook entries the Fill writes with the current choice. */
export function plannedLorebook(plan: FillPlan | null): number {
	return plan?.lorebook && (plan.lorebook.kind === 'write' || plan.lorebook.kind === 'rows') ? plan.lorebook.accepted : 0;
}

/** Whether the plan offers the inline dropdown helper for a server-saved lorebook page. */
export function planHasLorebookAssist(plan: FillPlan | null): boolean {
	return plan?.lorebook?.kind === 'assisted';
}

/** Collection items the Fill writes on the open tab. */
export function plannedCollections(plan: FillPlan | null): number {
	return (plan?.collections ?? []).reduce((sum, item) => sum + (item.mode === 'write' ? item.accepted : 0), 0);
}

/** Whether the Fill button has anything to write. */
export function planWrites(plan: FillPlan | null): boolean {
	return plan !== null && (plan.count > 0 || plannedLorebook(plan) > 0 || plannedCollections(plan) > 0);
}

const COLLECTION_LABELS: Record<string, string> = {
	jsx_components: 'JSX 컴포넌트',
	skills: '스킬',
	commands: '커맨드',
	stats: '스탯',
	endings: '엔딩',
	personas: '페르소나',
	presets: '프롬프트/로어 프리셋',
	cast: '등장인물',
	example_pairs: '예시 대화',
	situations: '시작 상황',
	suggested_replies: '추천 답변',
};

function scalarHandledCollectionKeys(map: PlatformFormMap): Set<string> {
	const handled = new Set<string>();
	for (const tab of map.tabs) {
		for (const rule of tab.fields) {
			if (rule.kind === 'collection') continue;
			if (
				rule.specKey === 'exampleChats' ||
				rule.key === 'exampleChats' ||
				rule.key === 'example_input' ||
				rule.key === 'example_output'
			) {
				handled.add('example_pairs');
			}
			if (rule.key.startsWith('replySuggestions.')) {
				handled.add('suggested_replies');
			}
			if (rule.specKey === 'alternativeGreetings' || rule.key === 'alternativeGreetings') {
				handled.add('situations');
			}
		}
	}
	return handled;
}

function planCollections(input: FillPlanInput, map: PlatformFormMap | undefined): PlanCollection[] {
	if (!map) return [];
	const { inspection, spec } = input;
	const validTabs = new Set(tabsForUrl(inspection.url, map).map((t) => t.id));
	const allRules = allCollectionRules(map);
	const ruleKeysOnMap = new Set(allRules.map((r) => r.key));
	const scalarHandled = scalarHandledCollectionKeys(map);
	const out: PlanCollection[] = [];
	const emittedKeys = new Set<string>();
	for (const resolved of allRules) {
		if (!validTabs.has(resolved.tabId)) continue;
		const state = inspection.collections?.find((c) => c.key === resolved.key);
		if (state?.closedTab) continue;
		const items = mapCollectionItemsForFill(spec, resolved.key);
		if (items.length === 0) continue;

		const notes: string[] = [];
		if (resolved.key === 'jsx_components' && inspection.platformId && spec.sourcePlatform !== inspection.platformId) {
			notes.push('플랫폼마다 JSX 문법이 다를 수 있어서 채운 뒤 코드를 확인해 주세요');
		}

		if (state?.readOnly) {
			notes.push(`저장된 화면에서는 ${resolved.label} ${items.length}개를 직접 넣어 주세요`);
			out.push({
				key: resolved.key,
				label: resolved.label,
				count: items.length,
				accepted: 0,
				existing: state.count,
				maxItems: state.maxItems,
				mode: 'manual',
				note: notes.join(' · '),
			});
			emittedKeys.add(resolved.key);
			continue;
		}

		const maxItems = state?.maxItems ?? resolved.collection.limits.maxItems;
		const existing = state?.count ?? 0;
		const accepted = maxItems !== null ? Math.max(0, Math.min(items.length, maxItems - existing)) : items.length;
		if (accepted < items.length && maxItems !== null) {
			notes.push(`${items.length - accepted}개는 최대 ${maxItems}개 제한으로 건너뛰어요`);
		}
		out.push({
			key: resolved.key,
			label: resolved.label,
			count: items.length,
			accepted,
			existing,
			maxItems,
			mode: 'write',
			note: notes.length > 0 ? notes.join(' · ') : null,
		});
		emittedKeys.add(resolved.key);
	}

	const specCollections = spec.collections ?? spec.extensionCollections ?? {};
	for (const [key, items] of Object.entries(specCollections)) {
		if (ruleKeysOnMap.has(key) || scalarHandled.has(key) || emittedKeys.has(key)) continue;
		if (!Array.isArray(items) || items.length === 0) continue;
		out.push({
			key,
			label: COLLECTION_LABELS[key] ?? key,
			count: items.length,
			accepted: 0,
			existing: 0,
			maxItems: null,
			mode: 'manual',
			note: '이 플랫폼에서는 올릴 수 없어요',
		});
		emittedKeys.add(key);
	}
	if (!ruleKeysOnMap.has('jsx_components') && !emittedKeys.has('jsx_components') && (spec.jsxComponentCount ?? 0) > 0) {
		out.push({
			key: 'jsx_components',
			label: COLLECTION_LABELS.jsx_components,
			count: spec.jsxComponentCount!,
			accepted: 0,
			existing: 0,
			maxItems: null,
			mode: 'manual',
			note: '이 플랫폼에서는 올릴 수 없어요',
		});
	}
	return out;
}


function fitValue(row: FieldCompatibility): string {
	return row.liveLimit !== null && row.liveLimit > 0
		? `${formatChars(row.currentLength)} / ${formatChars(row.liveLimit)}자`
		: `${formatChars(row.currentLength)}자`;
}

function otherTabs(input: FillPlanInput): PlanOtherTab[] {
	const { inspection, spec } = input;
	const map = input.maps.find((item) => item.id === inspection.platformId);
	if (!map || !inspection.platformId) return [];
	const mountedTabs = new Set(inspection.fields.filter((field) => field.presentInDom).map((field) => field.tabId));
	const result: PlanOtherTab[] = [];
	for (const tab of tabsForUrl(inspection.url, map)) {
		if (tab.id === inspection.activeTabId || mountedTabs.has(tab.id)) continue;
		const fields: InspectedField[] = tab.fields
			.filter((rule) => rule.kind !== 'lorebook' && rule.kind !== 'checkbox' && rule.kind !== 'collection')
			.map((rule) => ({
				key: rule.key,
				label: rule.label,
				tabId: tab.id,
				tabLabel: tab.label,
				kind: rule.kind,
				matchedSelector: null,
				presentInDom: false,
				currentLength: 0,
				liveLimit: rule.fallbackMaxLength ?? null,
				limitSource: 'fallback',
				fallbackMaxLength: rule.fallbackMaxLength ?? null,
			}));
		const rows = evaluateCompatibility(spec, fields, { platformId: inspection.platformId, targetMap: map }).fields.filter(
			(row) => row.currentLength > 0 && row.key !== 'jsx_components',
		);
		if (rows.length === 0) continue;
		const fit = rows.filter((row) => row.level === 'fit').length;
		const named = rows.slice(0, 2).map((row) => `${row.label} ${formatChars(row.currentLength)}자`);
		result.push({
			id: tab.id,
			label: tab.label,
			summary: rows.length > 2 ? `${named.join(' · ')} 외 ${rows.length - 2}칸` : named.join(' · '),
			fitText: fit === rows.length ? `${rows.length}칸 들어감` : `${rows.length}칸 중 ${fit}칸 들어감`,
		});
	}
	const lorebook = lorebookTab(input, map);
	const shared = lorebook && result.find((tab) => tab.id === lorebook.id);
	if (shared) shared.summary = `${shared.summary} · ${lorebook.summary}`;
	else if (lorebook) result.push(lorebook);

	const validTabs = new Set(tabsForUrl(inspection.url, map).map((t) => t.id));
	for (const resolved of allCollectionRules(map)) {
		if (!validTabs.has(resolved.tabId) || resolved.tabId === inspection.activeTabId) continue;
		const state = inspection.collections?.find((c) => c.key === resolved.key);
		if (!state?.closedTab) continue;
		const items = mapCollectionItemsForFill(spec, resolved.key);
		if (items.length === 0) continue;
		const summary = `${resolved.label} ${items.length}개`;
		const max = resolved.collection.limits.maxItems;
		const fitText = max !== null && items.length > max ? `${items.length}개 중 ${max}개 들어감` : `${items.length}개 들어감`;
		const existingTab = result.find((tab) => tab.id === resolved.tabId);
		if (existingTab) existingTab.summary = `${existingTab.summary} · ${summary}`;
		else result.push({ id: resolved.tabId, label: resolved.tabLabel, summary, fitText });
	}
	return result;
}

/** The lorebook's own tab while another tab is open: its rows are written only once it is opened. */
function lorebookTab(input: FillPlanInput, map: PlatformFormMap): PlanOtherTab | null {
	const page = input.inspection.lorebook;
	const count = cartridgeLorebookEntries(input.spec).length;
	if (page?.supported !== false || !page.tab || count === 0) return null;
	const max = lorebookRule(map, input.inspection.url)?.rows?.limits.maxEntries ?? null;
	return {
		id: page.tab.id,
		label: page.tab.label,
		summary: `로어북 ${count}개`,
		fitText: max !== null && count > max ? `${count}개 중 ${max}개 들어감` : `${count}개 들어감`,
	};
}

function imageSyntaxNoteForPlan(
	spec: ExtensionCharacterSpec,
	platformId: PageFormInspection['platformId'],
): string | null {
	if (!platformId || spec.sourcePlatform === platformId) return null;
	const extra = spec.extraFields ?? spec.extensionFields ?? {};
	const chunks: string[] = [
		spec.shortDescription ?? '',
		spec.description ?? '',
		spec.characterPrompt ?? '',
		spec.firstMessage ?? '',
	];
	for (const val of Object.values(extra)) {
		if (typeof val === 'string') chunks.push(val);
	}
	let convertedAny = false;
	let manualMapping = false;
	for (const chunk of chunks) {
		if (!chunk) continue;
		const res = normalizeImageCallTokensToPluto(chunk);
		if (res.converted.length > 0) convertedAny = true;
		if (res.needsManualAssetMapping) manualMapping = true;
	}
	if (!convertedAny) return null;
	return manualMapping
		? '이미지 호출 문법을 {{img::코드}} 형식으로 바꿨어요. 업로드한 이미지 번호와 맞는지 확인해 주세요.'
		: '이미지 호출 문법을 {{img::코드}} 형식으로 바꿨어요. 이미지 순서만 확인해 주세요.';
}

export function buildFillPlan(input: FillPlanInput): FillPlan {
	const { inspection, spec, choices } = input;
	const mounted = inspection.fields.filter((field) => field.presentInDom);
	const fieldByKey = new Map(mounted.map((field) => [field.key, field]));
	const targetMap = inspection.platformId ? input.maps.find((m) => m.id === inspection.platformId) : undefined;
	const report = evaluateCompatibility(spec, mounted, { platformId: inspection.platformId, targetMap });
	const choiceRows: PlanChoiceRow[] = [];
	const fitRows: PlanFitRow[] = [];
	const manualRows: PlanManualRow[] = [];
	const overrides: FillOverrides = {};
	const specKeys = new Map(mounted.map((field) => [field.key, field.specKey]));
	const overflow: ShortenWithAiHint['context']['fields'] = [];

	for (const row of report.fields) {
		if (row.currentLength === 0 || row.key === 'jsx_components') continue;
		if (inspection.autoDetected && fieldByKey.get(row.key)?.autoDetected?.defaultChecked === false) {
			overrides[row.key] = { mode: 'skip' };
			continue;
		}
		if (row.level === 'fit') {
			fitRows.push({ key: row.key, label: row.label, value: fitValue(row) });
		} else if (row.level === 'unsupported') {
			manualRows.push({ key: row.key, label: row.label, note: '이 페이지에서는 쓸 수 없어요' });
			overrides[row.key] = { mode: 'skip' };
		} else {
			const choice = choices[row.key] ?? 'skip';
			const to = row.liveLimit ?? row.currentLength;
			overflow.push(overflowField(row, specKeys.get(row.key)));
			choiceRows.push({
				key: row.key,
				label: row.label,
				from: row.currentLength,
				to,
				why: row.hint ? `${row.message} ${row.hint}` : row.message,
				choice,
			});
			overrides[row.key] = choice === 'head' ? { mode: 'head', maxChars: to } : { mode: 'skip' };
		}
	}

	const chosen = choiceRows.filter((row) => row.choice === 'head').length;
	const lorebook = lorebookPlan(input);
	const map = input.maps.find((item) => item.id === inspection.platformId);
	const collections = planCollections(input, map);
	return {
		total: fitRows.length + choiceRows.length + manualRows.length,
		count: fitRows.length + chosen,
		toPluto: choiceRows.filter((row) => row.choice === 'pluto').length,
		choiceRows,
		fitRows,
		manualRows,
		otherTabs: otherTabs(input),
		overrides,
		shorten: report.platformId && overflow.length > 0 ? shortenWithAiHint(report.platformId, overflow) : null,
		tabLabel: inspection.activeTabLabel,
		lorebook,
		collections,
		lorebookMode: lorebook && (lorebook.kind === 'write' || lorebook.kind === 'rows') ? lorebook.choice : 'skip',
		lorebookOverLimit: lorebook?.kind === 'rows' && lorebook.over ? lorebook.over.choice : 'skip',
		imageSyntaxNote: imageSyntaxNoteForPlan(spec, inspection.platformId),
	};
}

/** The one bold line of the fill card: "9칸 중 7칸 바로 채워요", "6칸 모두 그대로 들어가요", ... */
export function planVerdict(plan: FillPlan): string {
	const lorebook = plannedLorebook(plan);
	const cols = plannedCollections(plan);
	if (plan.total === 0) {
		if (lorebook > 0 && cols === 0) return `로어북 ${lorebook}개를 채워요`;
		if (lorebook > 0 || cols > 0) return `${countsText(0, lorebook, cols)}를 채워요`;
		if (planHasLorebookAssist(plan) && plan.lorebook) return `로어북 ${plan.lorebook.count}개 드롭다운 도우미 준비됨`;
		return '이 탭에 채울 칸이 없어요';
	}
	if (plan.choiceRows.length === 0 && plan.manualRows.length === 0) return `${plan.total}칸 모두 그대로 들어가요`;
	if (plan.count === 0 && plan.choiceRows.length > 0) return `${plan.choiceRows.length}칸이 이 페이지 글자 수를 넘어요`;
	if (plan.count === 0) return '이 페이지에 바로 채울 칸이 없어요';
	if (plan.count === plan.total) return `${plan.total}칸 모두 채워요`;
	return `${plan.total}칸 중 ${plan.count}칸 바로 채워요`;
}

/** The Fill button's label; with nothing to write it waits for a choice instead of asking for one. */
export function fillCtaLabel(plan: FillPlan | null, panel: boolean): string {
	const count = plan?.count ?? 0;
	const lorebook = plannedLorebook(plan);
	const cols = plannedCollections(plan);
	if (count === 0 && lorebook === 0 && cols === 0) {
		if (plan && plan.choiceRows.length > 0) return '넣을 방법을 고르면 채워요';
		if (planHasLorebookAssist(plan)) return '입력칸 드롭다운 도우미 켜기';
		return '채울 칸이 없어요';
	}
	const what = countsText(count, lorebook, cols);
	return panel && count > 0 ? `이 탭 ${what} 채우기` : `${what} 채우기`;
}
