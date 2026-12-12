/** The local vault: lossless, field-separated storage with no account, soft limits that only produce hints, and backups. */
import { describe, expect, it } from 'vitest';
import {
	DEFAULT_EXTENSION_LIMITS,
	noteDevice,
	noteLocalFillSucceeded,
	resolveExtensionLimits,
	vaultUsageHint,
} from '../src/limits';
import { LocalVault, VaultError, localCartridgeToSpec } from '../src/localVault';
import { BUILTIN_PLATFORM_MAPS } from '../src/platformMaps';
import type { ExtensionCartridgeImportPayload, ExtensionLimits } from '../src/types';
import { memoryStorage, openSplit } from './fixtures';
import { createHarness, pick, seedMapsCache } from './helpers';

const UNLIMITED: ExtensionLimits = DEFAULT_EXTENSION_LIMITS;

function clock(start = Date.UTC(2026, 10, 28, 1, 0, 0)) {
	let t = start;
	return () => new Date((t += 1_000));
}

function ids(prefix = 'c') {
	let n = 0;
	return () => `${prefix}${++n}`;
}

function payload(fields: ExtensionCartridgeImportPayload['fields'], sourcePlatform: ExtensionCartridgeImportPayload['sourcePlatform'] = 'split'): ExtensionCartridgeImportPayload {
	return { sourcePlatform, fields };
}

/** Over 10,000 chars of text that breaks naive storage: astral emoji, combining marks, NUL-free control chars, CR. */
function hardText(length: number): string {
	const unit = '설정 🌙👩‍🚀 é́ "따옴표" \\역슬래시\\ {{user}}\t탭\r\n줄바꿈 <b>&amp;</b> ​';
	return unit.repeat(Math.ceil(length / unit.length)).slice(0, length);
}

describe('limits config', () => {
	it('defaults to unlimited and only accepts positive integers or null from an override', () => {
		expect(DEFAULT_EXTENSION_LIMITS).toEqual({
			maxLocalCartridges: null,
			maxLocalVaultBytes: null,
			nudgeAfterFirstFill: true,
			nudgeOnSecondDevice: true,
			hints: { enabled: true, maxPerAction: 1, cooldownMinutes: 30, reasonCooldownHours: 24, disabledReasons: [] },
		});
		expect(resolveExtensionLimits(undefined)).toEqual(DEFAULT_EXTENSION_LIMITS);
		expect(resolveExtensionLimits({ maxLocalCartridges: 5, maxLocalVaultBytes: null, nudgeAfterFirstFill: false })).toEqual({
			...DEFAULT_EXTENSION_LIMITS,
			maxLocalCartridges: 5,
			nudgeAfterFirstFill: false,
		});
		expect(resolveExtensionLimits({ maxLocalCartridges: -1, maxLocalVaultBytes: 1.5, nudgeOnSecondDevice: 'no', hints: 'x' })).toEqual(
			DEFAULT_EXTENSION_LIMITS,
		);
		expect(resolveExtensionLimits('garbage')).toEqual(DEFAULT_EXTENSION_LIMITS);
	});

	it('null limits never produce a backup hint however large the vault grows', async () => {
		const vault = new LocalVault(memoryStorage(), { now: clock(), newId: ids() });
		for (let i = 0; i < 60; i += 1) {
			const res = await vault.saveCapture(payload({ name: `캐릭터 ${i}`, characterPrompt: hardText(2_000) }));
			expect(vaultUsageHint(UNLIMITED, res.usage)).toBeNull();
		}
		expect(await vault.list()).toHaveLength(60);
		expect(vaultUsageHint(UNLIMITED, { count: 10_000, bytes: 10 ** 12 })).toBeNull();
	});

	it('a reached count limit only adds a hint and still saves everything', async () => {
		const limits = { ...UNLIMITED, maxLocalCartridges: 2 };
		const vault = new LocalVault(memoryStorage(), { now: clock(), newId: ids() });
		expect(vaultUsageHint(limits, (await vault.saveCapture(payload({ name: '하나' }))).usage)).toBeNull();
		const second = await vault.saveCapture(payload({ name: '둘' }));
		expect(vaultUsageHint(limits, second.usage)).toEqual({
			reason: 'backup',
			context: { trigger: 'vault_count', cartridges: 2, bytes: second.usage.bytes, limit: 2 },
		});
		const third = await vault.saveCapture(payload({ name: '셋', characterPrompt: hardText(12_000) }));
		expect(vaultUsageHint(limits, third.usage)).toMatchObject({ context: { trigger: 'vault_count', cartridges: 3 } });
		expect((await vault.list()).map((c) => c.name)).toEqual(['셋', '둘', '하나']);
		expect((await vault.get(third.cartridge.id))?.fields.characterPrompt).toBe(hardText(12_000));
	});

	it('a reached size limit only adds a hint and keeps the data', async () => {
		const limits = { ...UNLIMITED, maxLocalVaultBytes: 5_000 };
		const vault = new LocalVault(memoryStorage(), { now: clock(), newId: ids() });
		const res = await vault.saveCapture(payload({ name: '큰 카트리지', characterPrompt: hardText(8_000) }));
		expect(vaultUsageHint(limits, res.usage)).toMatchObject({ reason: 'backup', context: { trigger: 'vault_size', limit: 5_000 } });
		expect((await vault.get(res.cartridge.id))?.fields.characterPrompt).toBe(hardText(8_000));
	});

	it('takes the limits from the remote maps payload and hints through the popup handler', async () => {
		const h = createHarness({
			fetchImpl: async () =>
				new Response(
					JSON.stringify({
						success: true,
						data: {
							version: '2099-01-01.1',
							platforms: BUILTIN_PLATFORM_MAPS,
							limits: { maxLocalCartridges: 1, hints: { disabledReasons: ['edit_in_pluto'] } },
						},
					}),
					{ status: 200 },
				),
		});
		const page = h.open(openSplit());
		page.type(page.get('input[name="name"]'), '하린');
		const extraction = pick(await h.send({ type: 'EXTRACT_ACTIVE_TAB' }), 'extraction');
		const saved = await h.send({ type: 'SAVE_LOCAL_CARTRIDGE', payload: extraction.importPayload });
		expect(pick(saved, 'hints')).toEqual([
			{ reason: 'backup', context: { trigger: 'vault_count', cartridges: 1, bytes: pick(saved, 'localSaved').usage.bytes, limit: 1 } },
		]);
		expect(pick(await h.send({ type: 'LIST_LOCAL_CARTRIDGES' }), 'localCartridges')).toHaveLength(1);
		// One maps fetch, then the hour-long cache (limits included) serves every later request.
		expect(h.fetchSpy).toHaveBeenCalledTimes(1);
	});
});

describe('install moments', () => {
	it('the first successful local Fill is a backup moment, once', async () => {
		const storage = memoryStorage();
		const usage = { count: 3, bytes: 900 };
		expect(await noteLocalFillSucceeded(storage, UNLIMITED, usage)).toEqual({
			reason: 'backup',
			context: { trigger: 'first_fill', cartridges: 3, bytes: 900, limit: null },
		});
		expect(await noteLocalFillSucceeded(storage, UNLIMITED, usage)).toBeNull();
		expect(await noteLocalFillSucceeded(memoryStorage(), { ...UNLIMITED, nudgeAfterFirstFill: false }, usage)).toBeNull();
	});

	it('a second install sharing the Chrome profile is a sync moment, and the first is not', async () => {
		const sync = memoryStorage();
		const laptop = memoryStorage();
		const desktop = memoryStorage();
		expect(await noteDevice(laptop, sync, UNLIMITED, () => 'laptop')).toBeNull();
		expect(await noteDevice(laptop, sync, UNLIMITED, () => 'unused')).toBeNull();
		expect(await noteDevice(desktop, sync, UNLIMITED, () => 'desktop')).toEqual({ reason: 'sync_devices', context: { installs: 2 } });
		expect(await noteDevice(desktop, sync, { ...UNLIMITED, nudgeOnSecondDevice: false })).toBeNull();
	});

	it('counts only a Fill from the local vault toward the first-Fill moment', async () => {
		const h = createHarness();
		await seedMapsCache(h.storage);
		h.open(openSplit());
		const spec = { name: '하린', shortDescription: '', description: '', characterPrompt: '', firstMessage: '' };
		expect(pick(await h.send({ type: 'FILL_ACTIVE_TAB', spec, source: 'pluto' }), 'hints')).toEqual([]);
		h.open(openSplit());
		expect(pick(await h.send({ type: 'FILL_ACTIVE_TAB', spec, source: 'local' }), 'hints')).toMatchObject([
			{ reason: 'backup', context: { trigger: 'first_fill' } },
		]);
	});
});

describe('local vault', () => {
	it('stores prompt and lorebook entries over 10,000 chars byte-identically, field by field', async () => {
		const storage = memoryStorage();
		const vault = new LocalVault(storage, { now: clock(), newId: ids() });
		const prompt = hardText(25_000);
		const entry = hardText(14_000);
		const fields: ExtensionCartridgeImportPayload['fields'] = {
			name: '하린',
			characterPrompt: prompt,
			firstMessage: hardText(10_500),
			lorebooks: [{ title: '세계관', entries: [{ title: '천문대', keywords: ['천문대', '망원경'], content: entry }] }],
			extraFields: { start_detail: hardText(11_000), 'replySuggestions.0': '안녕' },
		};
		const { cartridge } = await vault.saveCapture(payload(fields, 'split'));
		const stored = await vault.get(cartridge.id);
		expect(stored?.fields).toEqual(fields);
		const encoder = new TextEncoder();
		expect(encoder.encode(stored?.fields.characterPrompt)).toEqual(encoder.encode(prompt));
		expect(encoder.encode(stored?.fields.lorebooks?.[0]?.entries[0]?.content)).toEqual(encoder.encode(entry));

		const spec = localCartridgeToSpec(stored ?? cartridge);
		expect(spec.characterPrompt).toBe(prompt);
		expect(spec.lorebooks?.[0]?.entries[0]?.content).toBe(entry);
		expect(spec.extraFields?.start_detail).toBe(fields.extraFields?.start_detail);

		const [summary] = await vault.list();
		expect(summary?.charCounts).toMatchObject({ characterPrompt: 25_000, lorebookEntryCount: 1 });
		expect(summary?.bytes).toBeGreaterThan(encoder.encode(prompt).length);
	});

	it('merges a capture into a chosen cartridge without dropping stored fields', async () => {
		const vault = new LocalVault(memoryStorage(), { now: clock(), newId: ids() });
		const { cartridge } = await vault.saveCapture(payload({ name: '별빛', description: '소개', extraFields: { creator_comment: 'A' } }, 'split'));
		const merged = await vault.saveCapture(
			payload({ characterPrompt: '설정', description: '', extraFields: { start_title: '밤' } }, 'split'),
			cartridge.id,
		);
		expect(merged.created).toBe(false);
		expect(merged.cartridge.fields).toEqual({
			name: '별빛',
			description: '소개',
			characterPrompt: '설정',
			extraFields: { creator_comment: 'A', start_title: '밤' },
		});
		await expect(vault.saveCapture(payload({ name: 'x' }), 'missing')).rejects.toBeInstanceOf(VaultError);
	});

	it('lists newest first, renames (kept across later merges) and deletes', async () => {
		const vault = new LocalVault(memoryStorage(), { now: clock(), newId: ids() });
		const a = (await vault.saveCapture(payload({ name: '하나' }))).cartridge;
		const b = (await vault.saveCapture(payload({ name: '둘' }))).cartridge;
		expect((await vault.list()).map((c) => c.id)).toEqual([b.id, a.id]);

		await vault.rename(a.id, '내가 붙인 이름');
		expect((await vault.list()).map((c) => c.name)).toEqual(['내가 붙인 이름', '둘']);
		await vault.saveCapture(payload({ name: '폼의 새 이름' }), a.id);
		expect((await vault.get(a.id))?.name).toBe('내가 붙인 이름');
		await vault.saveCapture(payload({ name: '둘 새 이름' }), b.id);
		expect((await vault.get(b.id))?.name).toBe('둘 새 이름');
		await expect(vault.rename(a.id, '   ')).rejects.toBeInstanceOf(VaultError);

		expect(await vault.remove(a.id)).toBe(true);
		expect(await vault.remove(a.id)).toBe(false);
		expect(await vault.get(a.id)).toBeNull();
		expect((await vault.list()).map((c) => c.id)).toEqual([b.id]);
	});

	it('exports to JSON and imports it back losslessly; re-import changes nothing, collisions get new ids', async () => {
		const source = new LocalVault(memoryStorage(), { now: clock(), newId: ids('s') });
		await source.saveCapture(payload({ name: '하린', characterPrompt: hardText(12_000), tags: ['힐링'] }));
		await source.saveCapture(
			payload({
				name: '세라',
				lorebooks: [{ title: '서점', entries: [{ title: '책', keywords: ['책'], content: hardText(10_100) }] }],
			}, 'unknown'),
		);
		const backup = JSON.stringify(await source.exportAll());

		const target = new LocalVault(memoryStorage(), { now: clock(), newId: ids('t') });
		expect(await target.importAll(backup)).toMatchObject({ imported: 2, renamed: 0, unchanged: 0, usage: { count: 2 } });
		const original = (await source.exportAll()).cartridges;
		const restored = (await target.exportAll()).cartridges;
		expect(restored).toEqual(original);

		expect(await target.importAll(backup)).toMatchObject({ imported: 0, unchanged: 2 });

		const [first] = original;
		if (!first) throw new Error('no cartridge');
		await target.rename(first.id, '로컬에서 고친 이름');
		const again = await target.importAll(backup);
		expect(again).toMatchObject({ imported: 1, renamed: 1, unchanged: 1 });
		expect(await target.list()).toHaveLength(3);
		expect((await target.get(first.id))?.name).toBe('로컬에서 고친 이름');
	});

	it('rejects files that are not a vault backup and drops unknown fields from one that is', async () => {
		const vault = new LocalVault(memoryStorage(), { now: clock(), newId: ids() });
		await expect(vault.importAll('not json')).rejects.toBeInstanceOf(VaultError);
		await expect(vault.importAll(JSON.stringify({ format: 'other', cartridges: [] }))).rejects.toBeInstanceOf(VaultError);
		await expect(
			vault.importAll(JSON.stringify({ format: 'pluto-cartridge-vault', version: 99, cartridges: [] })),
		).rejects.toThrow('더 새 버전');
		await expect(
			vault.importAll(JSON.stringify({ format: 'pluto-cartridge-vault', version: 1, cartridges: [{ id: 'x' }] })),
		).rejects.toBeInstanceOf(VaultError);

		const res = await vault.importAll(
			JSON.stringify({
				format: 'pluto-cartridge-vault',
				version: 1,
				cartridges: [
					{
						id: 'k1',
						name: '하린',
						createdAt: '2026-11-28T00:00:00.000Z',
						updatedAt: '2026-11-28T00:00:00.000Z',
						sourcePlatform: 'evil',
						fields: { name: '하린', characterPrompt: '설정', script: '<img onerror=alert(1)>', tags: 'x' },
					},
				],
			}),
		);
		expect(res.imported).toBe(1);
		expect(await vault.get('k1')).toEqual({
			id: 'k1',
			name: '하린',
			createdAt: '2026-11-28T00:00:00.000Z',
			updatedAt: '2026-11-28T00:00:00.000Z',
			sourcePlatform: 'unknown',
			fields: { name: '하린', characterPrompt: '설정' },
		});
	});

	it('runs list, rename, delete, export and import through the popup handler with no network', async () => {
		const h = createHarness();
		await seedMapsCache(h.storage);
		const first = pick(await h.send({ type: 'SAVE_LOCAL_CARTRIDGE', payload: payload({ name: '하린' }) }), 'localSaved');
		pick(await h.send({ type: 'SAVE_LOCAL_CARTRIDGE', payload: payload({ name: '세라' }) }), 'localSaved');

		const renamed = pick(await h.send({ type: 'RENAME_LOCAL_CARTRIDGE', id: first.cartridge.id, name: '하린 2' }), 'localRenamed');
		expect(renamed.map((c) => c.name)).toContain('하린 2');
		const json = pick(await h.send({ type: 'EXPORT_LOCAL_VAULT' }), 'vaultJson');
		expect(pick(await h.send({ type: 'DELETE_LOCAL_CARTRIDGE', id: first.cartridge.id }), 'localDeleted')).toBe(true);
		expect(pick(await h.send({ type: 'LIST_LOCAL_CARTRIDGES' }), 'localCartridges')).toHaveLength(1);
		expect(pick(await h.send({ type: 'IMPORT_LOCAL_VAULT', text: json }), 'vaultImported')).toMatchObject({
			imported: 1,
			unchanged: 1,
		});
		expect(pick(await h.send({ type: 'LIST_LOCAL_CARTRIDGES' }), 'localCartridges')).toHaveLength(2);
		const bad = await h.send({ type: 'IMPORT_LOCAL_VAULT', text: '{}' });
		expect(bad).toEqual({ ok: false, error: '플루토 카트리지 백업 파일이 아니에요.' });
		expect(h.fetchSpy).not.toHaveBeenCalled();
	});

	it('merges, exports, imports, and converts structured collections losslessly', async () => {
		const source = new LocalVault(memoryStorage(), { now: clock(), newId: ids('col') });
		const { cartridge } = await source.saveCapture(
			payload(
				{
					name: '스플릿 작',
					collections: {
						jsx_components: [{ code: 'function Status() {}', previewTag: '<Status />' }],
					},
				},
				'split',
			),
		);
		const merged = await source.saveCapture(
			payload(
				{
					collections: {
						commands: [{ name: '요약', prompt: '요약해줘' }],
					},
				},
				'split',
			),
			cartridge.id,
		);
		expect(merged.cartridge.fields.collections).toEqual({
			jsx_components: [{ code: 'function Status() {}', previewTag: '<Status />' }],
			commands: [{ name: '요약', prompt: '요약해줘' }],
		});

		const spec = localCartridgeToSpec(merged.cartridge);
		expect(spec.collections).toEqual(merged.cartridge.fields.collections);
		expect(spec.sourcePlatform).toBe('split');
		expect(spec.jsxComponentCount).toBe(1);

		const backup = JSON.stringify(await source.exportAll());
		const target = new LocalVault(memoryStorage(), { now: clock(), newId: ids('tcol') });
		expect(await target.importAll(backup)).toMatchObject({ imported: 1, unchanged: 0 });
		expect((await target.get(cartridge.id))?.fields.collections).toEqual(merged.cartridge.fields.collections);
	});

	it('manages custom vault folders, Persona/UserNote CRUD, moveToVault, Trash/Restore, and deleteFolder fallback', async () => {
		const vault = new LocalVault(memoryStorage(), { now: clock(), newId: ids('fv') });
		expect((await vault.listFolders()).map((f) => f.id)).toEqual(['personal']);

		const campaign = await vault.createFolder('판타지 캠페인', 'coral');
		expect((await vault.listFolders()).map((f) => f.name)).toEqual(['개인 보관함', '판타지 캠페인']);

		const personaWrite = await vault.saveManualItem({
			kind: 'persona',
			vaultId: campaign.id,
			persona: {
				personaName: '강태훈',
				appearance: '검은 코트, 흉터',
				personality: '과묵함',
				background: '변경 용병',
				tags: ['판타지'],
			},
		});
		const noteWrite = await vault.saveManualItem({
			kind: 'usernote',
			usernote: {
				title: '느와르 문체',
				content: '건조하고 짧게 묘사한다.',
				applyScope: 'keyword',
				keywords: ['추격', '빗속'],
			},
		});

		expect(personaWrite.cartridge.kind).toBe('persona');
		expect(personaWrite.cartridge.vaultId).toBe(campaign.id);
		expect(noteWrite.cartridge.kind).toBe('usernote');
		expect((await vault.list()).find((s) => s.id === noteWrite.cartridge.id)?.keywords).toEqual(['추격', '빗속']);

		const trashed = await vault.trash(noteWrite.cartridge.id);
		expect(trashed.trashedAt).toBeTruthy();
		const restored = await vault.restore(noteWrite.cartridge.id);
		expect(restored.trashedAt).toBeUndefined();

		await vault.deleteFolder(campaign.id);
		expect((await vault.listFolders()).map((f) => f.id)).toEqual(['personal']);
		expect((await vault.get(personaWrite.cartridge.id))?.vaultId).toBeUndefined();

		const backup = JSON.stringify(await vault.exportAll());
		const secondVault = new LocalVault(memoryStorage(), { now: clock(), newId: ids('imp') });
		expect(await secondVault.importAll(backup)).toMatchObject({ imported: 2 });
		expect((await secondVault.get(personaWrite.cartridge.id))?.persona?.personaName).toBe('강태훈');
		expect((await secondVault.get(noteWrite.cartridge.id))?.usernote?.keywords).toEqual(['추격', '빗속']);
	});

	it('tracks normalized websites and lastAutofillAt without changing updatedAt, and caps/restores revisions at 15', async () => {
		let tick = Date.parse('2026-12-09T00:00:00.000Z');
		const vault = new LocalVault(memoryStorage(), {
			now: () => {
				tick += 60_000;
				return new Date(tick);
			},
			newId: ids('rev'),
		});

		const { cartridge: initial } = await vault.saveManualItem({
			kind: 'persona',
			persona: { personaName: '에단', personality: '버전 0' },
		});
		const createdUpdatedAt = initial.updatedAt;

		const acted = await vault.recordActivity(initial.id, {
			website: 'https://thesplit.ai/bbs/login.php?token=secret#frag',
			autofill: true,
		});
		expect(acted?.websites).toEqual(['https://thesplit.ai/bbs/login.php']);
		expect(acted?.lastAutofillAt).toBeTruthy();
		expect(acted?.updatedAt).toBe(createdUpdatedAt);
		expect(acted?.revisions).toBeUndefined();

		for (let i = 1; i <= 17; i += 1) {
			await vault.saveManualItem({
				id: initial.id,
				kind: 'persona',
				persona: { personaName: '에단', personality: `버전 ${i}` },
			});
		}
		const edited = await vault.get(initial.id);
		expect(edited?.revisions).toHaveLength(15);
		expect(edited?.persona?.personality).toBe('버전 17');

		const olderRev = edited!.revisions![2]!;
		const restored = await vault.restoreRevision(initial.id, olderRev.id);
		expect(restored.persona?.personality).toBe(olderRev.snapshot.persona?.personality);
		expect(restored.revisions?.[0]?.summary).toBe('이전 버전으로 복원');
		expect(restored.revisions).toHaveLength(15);
	});
});
