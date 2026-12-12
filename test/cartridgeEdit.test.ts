/** Seeded property tests for the editor's data contract (draftFromCartridge / applyDraft) and custom-field backups. */
import { describe, expect, it } from 'vitest';
import {
	applyDraft,
	draftFromCartridge,
	isCartridgeDraft,
	MAX_CUSTOM_FIELD_LABEL,
	MAX_CUSTOM_FIELDS,
	MAX_CUSTOM_LIST_ITEMS,
	sanitizeCustomFields,
	type CartridgeCustomField,
	type CartridgeDraft,
} from '../src/cartridgeEdit';
import { LocalVault, VAULT_EXPORT_FORMAT, VAULT_EXPORT_VERSION, type LocalCartridge } from '../src/localVault';
import type { ExtensionImportAlternativeGreeting, ExtensionLorebook, ExtensionLorebookEntry } from '../src/types';
import { memoryStorage } from './fixtures';
import { rng, type Rng } from './seededRng';

const CASES = 240;

const WORDS = ['서윤', '달빛', 'Mira', '{{user}}', '🌙', 'é́', '"따옴표"', '\\', '줄\n바꿈', '탭\t', '  ', '#태그', '검', 'the', '로어'];

function text(r: Rng, allowEmpty = true): string {
	if (allowEmpty && r.bool(0.15)) return '';
	const n = 1 + r.int(6);
	return Array.from({ length: n }, () => r.pick(WORDS)).join(r.pick([' ', '', ', ']));
}

function words(r: Rng, max: number): string[] {
	return Array.from({ length: r.int(max + 1) }, () => text(r, false));
}

function maybe<T>(r: Rng, value: () => T, p = 0.6): T | undefined {
	return r.bool(p) ? value() : undefined;
}

function greeting(r: Rng): ExtensionImportAlternativeGreeting {
	if (r.bool(0.4)) return text(r);
	const out: {
		title?: string;
		content: string;
		suggestedReplies?: string[];
	} & Record<string, unknown> = { content: text(r) };
	if (r.bool()) out.title = text(r);
	if (r.bool(0.3)) out.suggestedReplies = words(r, 3);
	if (r.bool(0.2)) out.platformOnly = { keep: text(r) };
	return out;
}

function entry(r: Rng): ExtensionLorebookEntry {
	const out: ExtensionLorebookEntry & Record<string, unknown> = {
		title: text(r),
		content: text(r),
		keywords: words(r, 4),
	};
	if (r.bool(0.4)) out.isAlwaysOn = r.bool();
	if (r.bool(0.4)) out.isEnabled = r.bool();
	if (r.bool(0.2)) out.priority = r.int(10);
	return out;
}

function lorebook(r: Rng): ExtensionLorebook {
	return {
		title: text(r),
		entries: Array.from({ length: r.int(4) }, () => entry(r)),
	};
}

function customField(r: Rng, index: number): CartridgeCustomField {
	const type = r.pick(['text', 'list', 'memo'] as const);
	return {
		id: `cf${index}x${r.int(1000)}`,
		type,
		label: text(r).slice(0, MAX_CUSTOM_FIELD_LABEL),
		value: type === 'list' ? [...new Set(words(r, 4))] : text(r),
	};
}

function cartridge(r: Rng, seed: number): LocalCartridge {
	const fields: LocalCartridge['fields'] = {};
	const set = <K extends keyof LocalCartridge['fields']>(key: K, value: LocalCartridge['fields'][K] | undefined) => {
		if (value !== undefined) fields[key] = value;
	};
	set(
		'name',
		maybe(r, () => text(r)),
	);
	set(
		'shortDescription',
		maybe(r, () => text(r)),
	);
	set(
		'description',
		maybe(r, () => text(r)),
	);
	set(
		'characterPrompt',
		maybe(r, () => text(r)),
	);
	set(
		'firstMessage',
		maybe(r, () => text(r)),
	);
	set(
		'alternativeGreetings',
		maybe(r, () => Array.from({ length: r.int(4) }, () => greeting(r))),
	);
	set(
		'tags',
		maybe(r, () => words(r, 4)),
	);
	set(
		'isNsfw',
		maybe(r, () => r.bool(), 0.3),
	);
	set(
		'userAlias',
		maybe(r, () => text(r), 0.3),
	);
	set(
		'exampleChats',
		maybe(r, () => text(r)),
	);
	set(
		'lorebooks',
		maybe(r, () => Array.from({ length: r.int(3) }, () => lorebook(r))),
	);
	set(
		'extraFields',
		maybe(r, () => ({ 'platform.mood': text(r), 'platform.list': words(r, 3) }), 0.3),
	);
	const custom = maybe(r, () => Array.from({ length: 1 + r.int(4) }, (_, index) => customField(r, index)), 0.5);
	return {
		id: `c${seed}`,
		name: text(r, false),
		...(r.bool(0.3) ? { vaultId: 'v-work' } : {}),
		createdAt: '2026-12-01T00:00:00.000Z',
		updatedAt: '2026-12-02T00:00:00.000Z',
		sourcePlatform: r.pick(['split', 'unknown'] as const),
		fields,
		...(custom ? { customFields: custom } : {}),
		...(r.bool(0.3) ? { websites: ['https://example.test/a'] } : {}),
		...(r.bool(0.2) ? { plutoAppId: 'app-1', syncedHash: 'a'.repeat(64) } : {}),
	};
}

/** Every leaf path where two JSON values differ (a missing key and an `undefined` count as the same). */
function diffPaths(a: unknown, b: unknown, path = ''): string[] {
	if (Object.is(a, b)) return [];
	if (a && b && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b)) {
		const ra = a as Record<string, unknown>;
		const rb = b as Record<string, unknown>;
		const keys = new Set([...Object.keys(ra), ...Object.keys(rb)]);
		return [...keys].flatMap((key) => diffPaths(ra[key], rb[key], `${path}/${key}`));
	}
	return [path];
}

interface Mutation {
	/** The only cartridge path the change may touch. */
	path: string;
	apply(draft: CartridgeDraft): CartridgeDraft;
}

function different(r: Rng, current: string): string {
	let next = text(r, false);
	while (next === current) next = `${next}!`;
	return next;
}

/** One random single-field change the draft can express, with the stored path it must land on. */
function mutation(r: Rng, draft: CartridgeDraft): Mutation {
	const options: Mutation[] = [];
	options.push({
		path: '/name',
		apply: (d) => ({ ...d, name: different(r, d.name.trim()) }),
	});
	const texts = [
		['characterName', '/fields/name'],
		['shortDescription', '/fields/shortDescription'],
		['characterPrompt', '/fields/characterPrompt'],
		['description', '/fields/description'],
		['firstMessage', '/fields/firstMessage'],
		['exampleChats', '/fields/exampleChats'],
	] as const;
	for (const [key, path] of texts) {
		options.push({
			path,
			apply: (d) => ({
				...d,
				[key]: r.bool(0.2) && d[key] ? '' : different(r, d[key]),
			}),
		});
	}
	options.push({
		path: '/fields/tags',
		apply: (d) => ({
			...d,
			tags: [...d.tags, different(r, '')].filter((t, i, all) => all.indexOf(t) === i),
		}),
	});
	if (draft.tags.length > 0)
		options.push({
			path: '/fields/tags',
			apply: (d) => ({ ...d, tags: d.tags.slice(1) }),
		});
	draft.alternativeGreetings.forEach((row, index) => {
		const path = `/fields/alternativeGreetings`;
		options.push({
			path: `${path}/${index}`,
			apply: (d) => ({
				...d,
				alternativeGreetings: d.alternativeGreetings.map((g) =>
					g.key === row.key ? { ...g, content: different(r, g.content) } : g,
				),
			}),
		});
		options.push({
			path: `${path}/${index}`,
			apply: (d) => ({
				...d,
				alternativeGreetings: d.alternativeGreetings.map((g) => (g.key === row.key ? { ...g, title: different(r, g.title) } : g)),
			}),
		});
		options.push({
			path,
			apply: (d) => ({
				...d,
				alternativeGreetings: d.alternativeGreetings.filter((g) => g.key !== row.key),
			}),
		});
	});
	options.push({
		path: '/fields/alternativeGreetings',
		apply: (d) => ({
			...d,
			alternativeGreetings: [
				...d.alternativeGreetings,
				{
					key: 'new',
					origin: null,
					title: '',
					content: different(r, ''),
				},
			],
		}),
	});
	draft.lorebooks.forEach((book, b) => {
		book.entries.forEach((row, e) => {
			const path = `/fields/lorebooks/${b}/entries/${e}`;
			const patchEntry =
				(patch: (entry: CartridgeDraft['lorebooks'][number]['entries'][number]) => object) => (d: CartridgeDraft) => ({
					...d,
					lorebooks: d.lorebooks.map((bk) => ({
						...bk,
						entries: bk.entries.map((en) => (en.key === row.key ? { ...en, ...patch(en) } : en)),
					})),
				});
			options.push({
				path,
				apply: patchEntry((en) => ({ title: different(r, en.title) })),
			});
			options.push({
				path,
				apply: patchEntry((en) => ({
					content: different(r, en.content),
				})),
			});
			options.push({
				path,
				apply: patchEntry((en) => ({ alwaysOn: !en.alwaysOn })),
			});
			options.push({
				path,
				apply: patchEntry((en) => ({
					keywords: [...en.keywords, `${different(r, '')}#${en.keywords.length}`],
				})),
			});
		});
	});
	draft.customFields.forEach((field) => {
		options.push({
			path: '/customFields',
			apply: (d) => ({
				...d,
				customFields: d.customFields.map((f) => (f.id === field.id ? { ...f, label: different(r, f.label).slice(0, 60) } : f)),
			}),
		});
	});
	options.push({
		path: '/customFields',
		apply: (d) => ({
			...d,
			customFields: [
				...d.customFields,
				{
					id: 'cf-new',
					type: 'text',
					label: '작가 코멘트',
					value: different(r, ''),
				},
			],
		}),
	});
	return r.pick(options);
}

describe('cartridge draft contract (seeded property tests)', () => {
	it(`(a) applying an untouched draft returns the cartridge byte for byte (${CASES} seeds)`, () => {
		for (let seed = 1; seed <= CASES; seed += 1) {
			const c = cartridge(rng(seed), seed);
			const before = JSON.stringify(c);
			const draft = draftFromCartridge(c);
			expect(isCartridgeDraft(draft), `seed ${seed}`).toBe(true);
			const out = applyDraft(c, draft);
			expect(out, `seed ${seed}`).toStrictEqual(c);
			expect(JSON.stringify(out), `seed ${seed}`).toBe(before);
			expect(JSON.stringify(c), `seed ${seed} input untouched`).toBe(before);
		}
	});

	it(`(b) changing one draft field changes only that stored path (${CASES} seeds)`, () => {
		for (let seed = 1; seed <= CASES; seed += 1) {
			const r = rng(seed * 7919);
			const c = cartridge(r, seed);
			const draft = draftFromCartridge(c);
			const change = mutation(r, draft);
			const out = applyDraft(c, change.apply(draft));
			const paths = diffPaths(c, out);
			expect(paths.length, `seed ${seed}: ${change.path} changed nothing`).toBeGreaterThan(0);
			const stray = paths.filter((path) => path !== change.path && !path.startsWith(`${change.path}/`));
			expect(stray, `seed ${seed}: ${change.path}`).toEqual([]);
		}
	});

	it('keeps stored-only entry and greeting keys when an edited row is written back', () => {
		const c: LocalCartridge = {
			id: 'c1',
			name: '서윤',
			createdAt: '2026-12-01T00:00:00.000Z',
			updatedAt: '2026-12-01T00:00:00.000Z',
			sourcePlatform: 'split',
			fields: {
				alternativeGreetings: [{ title: '밤', content: '안녕', suggestedReplies: ['응'] }, '두 번째'],
				lorebooks: [
					{
						title: '마을',
						entries: [
							{
								title: '대장간',
								content: '불',
								keywords: ['불'],
								isEnabled: false,
							},
						],
					},
				],
			},
		};
		const draft = draftFromCartridge(c);
		draft.alternativeGreetings[0] = {
			...draft.alternativeGreetings[0],
			content: '반가워',
		};
		draft.alternativeGreetings[1] = {
			...draft.alternativeGreetings[1],
			title: '아침',
		};
		draft.lorebooks[0].entries[0] = {
			...draft.lorebooks[0].entries[0],
			alwaysOn: true,
		};
		const out = applyDraft(c, draft);
		expect(out.fields.alternativeGreetings).toEqual([
			{ title: '밤', content: '반가워', suggestedReplies: ['응'] },
			{ title: '아침', content: '두 번째' },
		]);
		expect(out.fields.lorebooks?.[0].entries[0]).toEqual({
			title: '대장간',
			content: '불',
			keywords: ['불'],
			isEnabled: false,
			isAlwaysOn: true,
		});
	});

	it(`(c) export then import round-trips custom fields and pins (${CASES} cartridges)`, async () => {
		let t = Date.UTC(2026, 11, 1);
		let n = 0;
		const source = new LocalVault(memoryStorage(), {
			now: () => new Date((t += 1_000)),
			newId: () => `id${++n}`,
		});
		const expected = new Map<string, CartridgeCustomField[] | undefined>();
		const pinnedNames = new Set<string>();
		for (let seed = 1; seed <= CASES; seed += 1) {
			const r = rng(seed * 104729);
			const saved = await source.saveCapture({
				sourcePlatform: 'split',
				fields: {
					name: `카트리지 ${seed}`,
					characterPrompt: text(r, false),
				},
			});
			const fields = Array.from({ length: r.int(5) }, (_, index) => customField(r, index));
			const draft = {
				...draftFromCartridge(saved.cartridge),
				customFields: fields,
			};
			const updated = await source.updateCartridge(saved.cartridge.id, draft);
			expected.set(`카트리지 ${seed}`, updated.customFields);
			if (r.bool(0.3)) {
				await source.setPinned(saved.cartridge.id, true);
				pinnedNames.add(updated.name);
			}
		}
		const backup = JSON.stringify(await source.exportAll());

		const target = new LocalVault(memoryStorage(), {
			now: () => new Date((t += 1_000)),
			newId: () => `t${++n}`,
		});
		const result = await target.importAll(backup);
		expect(result.imported).toBe(CASES);
		const restored = (await target.exportAll()).cartridges;
		expect(restored).toHaveLength(CASES);
		let withFields = 0;
		for (const item of restored) {
			expect(item.customFields, item.name).toEqual(expected.get(item.name));
			expect(item.pinned === true, item.name).toBe(pinnedNames.has(item.name));
			if (item.customFields) withFields += 1;
		}
		expect(withFields).toBeGreaterThan(CASES / 2);
		expect(pinnedNames.size).toBeGreaterThan(CASES / 5);
		const listed = await target.list();
		expect(listed.slice(0, pinnedNames.size).every((item) => item.pinned === true)).toBe(true);
		expect(listed.slice(pinnedNames.size).some((item) => item.pinned)).toBe(false);
	});

	it('sanitises imported custom fields: label ≤ 80, ≤ 50 fields, list ≤ 100 items, unknown shapes dropped', async () => {
		const raw = [
			{ id: 'long', type: 'text', label: '가'.repeat(200), value: '값' },
			{
				id: 'many',
				type: 'list',
				label: '목록',
				value: Array.from({ length: 140 }, (_, i) => `항목${i}`),
			},
			{ id: 'bad-type', type: 'html', label: 'x', value: 'y' },
			{ id: 'bad value', type: 'text', label: 'x', value: 'y' },
			{ id: 'list-not-array', type: 'list', label: 'x', value: 'y' },
			{ id: 'long', type: 'memo', label: 'dup', value: 'dup' },
			...Array.from({ length: 70 }, (_, i) => ({
				id: `f${i}`,
				type: 'memo',
				label: `메모 ${i}`,
				value: '비밀',
			})),
		];
		const backup = {
			format: VAULT_EXPORT_FORMAT,
			version: VAULT_EXPORT_VERSION,
			exportedAt: '2026-12-01T00:00:00.000Z',
			cartridges: [
				{
					id: 'imp1',
					name: '가져온 카트리지',
					createdAt: '2026-12-01T00:00:00.000Z',
					updatedAt: '2026-12-01T00:00:00.000Z',
					sourcePlatform: 'split',
					fields: { characterPrompt: '프롬프트' },
					customFields: raw,
				},
			],
		};
		const vault = new LocalVault(memoryStorage());
		await vault.importAll(JSON.stringify(backup));
		const item = await vault.get('imp1');
		const fields = item?.customFields ?? [];
		expect(fields).toHaveLength(MAX_CUSTOM_FIELDS);
		expect(fields[0]).toEqual({
			id: 'long',
			type: 'text',
			label: '가'.repeat(MAX_CUSTOM_FIELD_LABEL),
			value: '값',
		});
		expect(fields[1].value).toHaveLength(MAX_CUSTOM_LIST_ITEMS);
		expect(fields.map((field) => field.id)).not.toContain('bad-type');
		expect(fields.filter((field) => field.id === 'long')).toHaveLength(1);
		expect(sanitizeCustomFields([])).toBeUndefined();
		expect(sanitizeCustomFields('nope')).toBeUndefined();
	});
});

describe('LocalVault.updateCartridge', () => {
	it('writes a "카트리지 수정" revision, bumps updatedAt and leaves the sync hash alone', async () => {
		let t = Date.UTC(2026, 11, 1);
		let n = 0;
		const vault = new LocalVault(memoryStorage(), {
			now: () => new Date((t += 1_000)),
			newId: () => `id${++n}`,
		});
		const saved = await vault.saveCapture({
			sourcePlatform: 'split',
			fields: { name: '서윤', characterPrompt: '처음' },
		});
		const draft = {
			...draftFromCartridge(saved.cartridge),
			characterPrompt: '고친 프롬프트',
			name: '  새 이름  ',
		};
		const updated = await vault.updateCartridge(saved.cartridge.id, draft);
		expect(updated.name).toBe('새 이름');
		expect(updated.fields.characterPrompt).toBe('고친 프롬프트');
		expect(updated.updatedAt > saved.cartridge.updatedAt).toBe(true);
		expect(updated.revisions?.[0]?.summary).toBe('카트리지 수정');
		expect(updated.syncedHash).toBe(saved.cartridge.syncedHash);
		const listed = (await vault.list()).find((item) => item.id === saved.cartridge.id);
		expect(listed?.name).toBe('새 이름');
		await expect(
			vault.updateCartridge(saved.cartridge.id, {
				...draft,
				name: '   ',
			}),
		).rejects.toThrow('이름을 입력해 주세요.');
		await expect(vault.updateCartridge('missing', draft)).rejects.toThrow('카트리지를 찾지 못했어요.');
	});
});
