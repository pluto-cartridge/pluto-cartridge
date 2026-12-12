/**
 * The account path: an extension key exchanged for a short-lived Bearer token (never cookies), 401 re-exchange, scope
 * refusals, and vault sync/pull linking. A fake Pluto server stands in for the API.
 */
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_EXTENSION_HINT_LIMITS } from '../shared/extension/limits';
import { CONFIG_STORAGE_KEY, PlutoClient, type ExtensionConfig } from '../src/apiClient';
import { SYNC_DEVICES_KEY } from '../src/limits';
import type { ExtensionCharacterSpec } from '../src/types';
import { memoryStorage } from './fixtures';
import { createHarness, pick, seedMapsCache, type Harness } from './helpers';

const ORIGIN = 'https://thepluto.dev';
const KEY = 'extKey_0123456789abcdefghijklmnopqrstuv';
const API_KEY_ID = 'key-1';

interface Recorded {
	method: string;
	path: string;
	authorization: string | null;
	cookie: string | null;
	idempotencyKey: string | null;
	credentials: RequestCredentials | undefined;
	body: unknown;
}

interface FakePluto {
	requests: Recorded[];
	/** Character specs by app id; import writes here, so GET character-spec reads back what was sent. */
	apps: Map<string, ExtensionCharacterSpec>;
	tokensIssued: number;
	/** Answer the next N non-exchange calls with 401, as an expired token would. */
	expireNext(count: number): void;
	revokeKey(): void;
	/** Paths answered with 403, as the server's scope check does. */
	forbidden: Set<string>;
	fetchImpl(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

function json(status: number, body: unknown): Response {
	return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function ok(data: unknown): Response {
	return json(200, { success: true, data });
}

function fieldsToSpec(fields: Record<string, unknown>): ExtensionCharacterSpec {
	const text = (key: string) => (typeof fields[key] === 'string' ? (fields[key] as string) : '');
	return {
		name: text('name'),
		shortDescription: text('shortDescription'),
		description: text('description'),
		characterPrompt: text('characterPrompt'),
		firstMessage: text('firstMessage'),
		...(Array.isArray(fields.lorebooks) ? { lorebooks: fields.lorebooks as ExtensionCharacterSpec['lorebooks'] } : {}),
		...(typeof fields.exampleChats === 'string' ? { exampleChats: fields.exampleChats } : {}),
	};
}

function fakePluto(): FakePluto {
	let keyValid = true;
	let expire = 0;
	let appCounter = 0;
	const liveTokens = new Set<string>();
	const server: FakePluto = {
		requests: [],
		apps: new Map(),
		tokensIssued: 0,
		forbidden: new Set(),
		expireNext: (count) => {
			expire = count;
		},
		revokeKey: () => {
			keyValid = false;
			liveTokens.clear();
		},
		fetchImpl: async (input, init) => {
			const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
			const headers = new Headers(init?.headers);
			const method = init?.method ?? 'GET';
			const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : null;
			server.requests.push({
				method,
				path: url.pathname,
				authorization: headers.get('Authorization'),
				cookie: headers.get('Cookie'),
				idempotencyKey: headers.get('Idempotency-Key'),
				credentials: init?.credentials,
				body,
			});
			if (url.origin !== ORIGIN) throw new Error(`unexpected origin ${url.origin}`);
			const bearer = headers.get('Authorization')?.replace(/^Bearer /, '') ?? '';

			if (url.pathname === '/api/auth/exchange-api-key') {
				if (!keyValid || bearer !== KEY) return json(401, { success: false, error: { message: 'Invalid API key' } });
				server.tokensIssued += 1;
				const token = `token-${server.tokensIssued}`;
				liveTokens.add(token);
				return ok({ accessToken: token, expiresIn: 900, apiKeyId: API_KEY_ID });
			}
			if (url.pathname === '/api/extension/platform-maps') return json(404, {});
			if (expire > 0) {
				expire -= 1;
				liveTokens.delete(bearer);
				return json(401, { success: false, error: { message: 'Unauthorized' } });
			}
			if (!liveTokens.has(bearer)) return json(401, { success: false, error: { message: 'Unauthorized' } });
			if (server.forbidden.has(url.pathname)) {
				return json(403, { success: false, error: { message: 'This key cannot be used for this request' } });
			}

			if (method === 'GET' && url.pathname === '/api/extension/cartridges') {
				return ok({
					cartridges: [...server.apps.entries()].map(([id, spec]) => ({
						id,
						name: spec.name,
						shortDescription: spec.shortDescription,
						updatedAt: null,
						charCounts: { name: 0, shortDescription: 0, description: 0, characterPrompt: 0, firstMessage: 0, lorebookEntryCount: 0 },
					})),
				});
			}
			if (method === 'POST' && url.pathname === '/api/extension/cartridges/import') {
				const payload = body as { appId?: string; fields: Record<string, unknown> };
				if (payload.appId && !server.apps.has(payload.appId)) return json(404, { success: false, error: { message: '앱을 찾을 수 없어요.' } });
				const appId = payload.appId ?? `app-${++appCounter}`;
				const spec = fieldsToSpec(payload.fields);
				server.apps.set(appId, spec);
				return ok({ appId, spec, created: !payload.appId });
			}
			const specMatch = /^\/api\/apps\/([^/]+)\/character-spec$/.exec(url.pathname);
			if (method === 'GET' && specMatch) {
				const spec = server.apps.get(decodeURIComponent(specMatch[1] ?? ''));
				return spec ? ok({ spec }) : json(404, { success: false, error: { message: 'not found' } });
			}
			if (method === 'DELETE' && url.pathname === `/api/extension/keys/${API_KEY_ID}`) {
				server.revokeKey();
				return ok({ revoked: true });
			}
			return json(404, { success: false, error: { message: 'no route' } });
		},
	};
	return server;
}

async function connectedHarness(): Promise<{ h: Harness; pluto: FakePluto }> {
	const pluto = fakePluto();
	const h = createHarness({ fetchImpl: pluto.fetchImpl });
	await seedMapsCache(h.storage);
	pick(await h.send({ type: 'CONNECT_PLUTO', key: KEY }), 'config');
	return { h, pluto };
}

function longText(length: number): string {
	const unit = '설정 🌙👩‍🚀 é́ "따옴표" \\역슬래시\\ {{user}}\t탭\r\n줄바꿈 ';
	return unit.repeat(Math.ceil(length / unit.length)).slice(0, length);
}

describe('connecting Pluto', () => {
	it('checks the key with an exchange before storing it, and never shows the key back', async () => {
		const pluto = fakePluto();
		const h = createHarness({ fetchImpl: pluto.fetchImpl });
		await seedMapsCache(h.storage);

		const malformed = await h.send({ type: 'CONNECT_PLUTO', key: 'short' });
		expect(malformed.ok).toBe(false);
		expect(h.fetchSpy).not.toHaveBeenCalled();

		const wrong = await h.send({ type: 'CONNECT_PLUTO', key: `${KEY}x` });
		expect(wrong.ok).toBe(false);
		expect(h.storage.data.get(CONFIG_STORAGE_KEY)).toBeUndefined();

		const config = pick(await h.send({ type: 'CONNECT_PLUTO', key: KEY }), 'config');
		expect(config).toEqual({ apiOrigin: ORIGIN, connected: true, keyPreview: `${KEY.slice(0, 8)}...${KEY.slice(-4)}` });
		expect(h.storage.data.get(CONFIG_STORAGE_KEY)).toEqual({ apiOrigin: ORIGIN, extensionKey: KEY });
		expect(JSON.stringify(await h.send({ type: 'GET_CONFIG' }))).not.toContain(KEY);
	});

	it('sends the key only to the exchange and the short-lived token as Bearer elsewhere, never with cookies', async () => {
		const { h, pluto } = await connectedHarness();
		pick(await h.send({ type: 'LIST_CARTRIDGES' }), 'cartridgesResult');
		pick(await h.send({ type: 'LIST_CARTRIDGES' }), 'cartridgesResult');

		expect(pluto.tokensIssued).toBe(1);
		for (const request of pluto.requests) {
			expect(request.credentials).toBe('omit');
			expect(request.cookie).toBeNull();
			if (request.path === '/api/auth/exchange-api-key') expect(request.authorization).toBe(`Bearer ${KEY}`);
			else expect(request.authorization).toBe('Bearer token-1');
		}
	});

	it('re-exchanges once on a 401 and retries the call', async () => {
		const { h, pluto } = await connectedHarness();
		pluto.expireNext(1);
		const listed = pick(await h.send({ type: 'LIST_CARTRIDGES' }), 'cartridgesResult');
		expect(listed.ok).toBe(true);
		expect(pluto.tokensIssued).toBe(2);
		expect(pluto.requests.filter((r) => r.path === '/api/extension/cartridges').map((r) => r.authorization)).toEqual([
			'Bearer token-1',
			'Bearer token-2',
		]);
	});

	it('reports a key that stopped working as signed out, without looping', async () => {
		const { h, pluto } = await connectedHarness();
		pluto.revokeKey();
		const listed = pick(await h.send({ type: 'LIST_CARTRIDGES' }), 'cartridgesResult');
		expect(listed).toMatchObject({ ok: false, authenticated: false });
		expect(pluto.requests.filter((r) => r.path === '/api/extension/cartridges')).toHaveLength(1);
	});

	it('keeps a scope refusal (403) as a signed-in error and keeps the key', async () => {
		const { h, pluto } = await connectedHarness();
		pluto.forbidden.add('/api/extension/cartridges');
		const listed = pick(await h.send({ type: 'LIST_CARTRIDGES' }), 'cartridgesResult');
		expect(listed).toEqual({ ok: false, authenticated: true, status: 403, error: 'This key cannot be used for this request' });
		expect(pick(await h.send({ type: 'GET_CONFIG' }), 'config').connected).toBe(true);
		expect(pluto.tokensIssued).toBe(1);
	});

	it('disconnecting revokes the key on Pluto and leaves the vault and no working key behind', async () => {
		const { h, pluto } = await connectedHarness();
		pick(await h.send({ type: 'SAVE_LOCAL_CARTRIDGE', payload: { sourcePlatform: 'split', fields: { name: '남는 카드' } } }), 'localSaved');

		const res = await h.send({ type: 'DISCONNECT_PLUTO' });
		expect(res).toMatchObject({ ok: true, revoked: true, config: { connected: false, keyPreview: null } });
		expect(pluto.requests.some((r) => r.method === 'DELETE' && r.path === `/api/extension/keys/${API_KEY_ID}`)).toBe(true);
		expect(h.storage.data.get(CONFIG_STORAGE_KEY)).toEqual({ apiOrigin: ORIGIN });

		const before = pluto.requests.length;
		expect(pick(await h.send({ type: 'LIST_CARTRIDGES' }), 'cartridgesResult')).toMatchObject({ ok: false, authenticated: false });
		expect(pluto.requests.length).toBe(before);
		expect(pick(await h.send({ type: 'LIST_LOCAL_CARTRIDGES' }), 'localCartridges')).toHaveLength(1);
	});

	it('moving to another Pluto origin drops the key', async () => {
		const { h } = await connectedHarness();
		const config = pick(await h.send({ type: 'SET_API_ORIGIN', apiOrigin: 'http://localhost:5173' }), 'config');
		expect(config).toEqual({ apiOrigin: 'http://localhost:5173', connected: false, keyPreview: null });
		const same = pick(await h.send({ type: 'SET_API_ORIGIN', apiOrigin: 'http://localhost:5173/' }), 'config');
		expect(same.apiOrigin).toBe('http://localhost:5173');
	});
});

describe('PlutoClient token lifetime', () => {
	it('exchanges again a minute before the token expires', async () => {
		const pluto = fakePluto();
		let now = 0;
		const client = new PlutoClient(pluto.fetchImpl, () => now);
		const config: ExtensionConfig = { apiOrigin: ORIGIN, extensionKey: KEY };
		await client.request(config, '/api/extension/cartridges', { method: 'GET' });
		now = 839_000;
		await client.request(config, '/api/extension/cartridges', { method: 'GET' });
		expect(pluto.tokensIssued).toBe(1);
		now = 841_000;
		await client.request(config, '/api/extension/cartridges', { method: 'GET' });
		expect(pluto.tokensIssued).toBe(2);
	});
});

describe('vault sync', () => {
	it('sends local cartridges losslessly, links them, and merges into the same character on the next sync', async () => {
		const { h, pluto } = await connectedHarness();
		const prompt = longText(12_000);
		const saved = pick(
			await h.send({
				type: 'SAVE_LOCAL_CARTRIDGE',
				payload: {
					sourcePlatform: 'split',
					fields: {
						name: '긴 카드',
						characterPrompt: prompt,
						lorebooks: [{ title: '설정집', entries: [{ title: '세계', content: longText(10_500), keywords: ['세계'] }] }],
					},
				},
			}),
			'localSaved',
		);

		const first = pick(await h.send({ type: 'SYNC_LOCAL_CARTRIDGES' }), 'syncResult');
		expect(first).toEqual({ synced: [{ id: saved.cartridge.id, appId: 'app-1', created: true }], failed: [], authenticated: true });
		const imports = pluto.requests.filter((r) => r.path === '/api/extension/cartridges/import');
		expect(imports[0]?.body).toEqual({ sourcePlatform: 'split', fields: saved.cartridge.fields });
		expect(pluto.apps.get('app-1')?.characterPrompt).toBe(prompt);
		expect(pick(await h.send({ type: 'LIST_LOCAL_CARTRIDGES' }), 'localCartridges')[0]?.plutoAppId).toBe('app-1');

		const second = pick(await h.send({ type: 'SYNC_LOCAL_CARTRIDGES', ids: [saved.cartridge.id] }), 'syncResult');
		expect(second.synced).toEqual([{ id: saved.cartridge.id, appId: 'app-1', created: false }]);
		expect(pluto.requests.filter((r) => r.path === '/api/extension/cartridges/import')[1]?.body).toMatchObject({ appId: 'app-1' });
		expect(pluto.apps.size).toBe(1);
	});

	it('re-creates a linked character that is gone from Pluto and relinks', async () => {
		const { h, pluto } = await connectedHarness();
		const saved = pick(await h.send({ type: 'SAVE_LOCAL_CARTRIDGE', payload: { sourcePlatform: 'split', fields: { name: 'A' } } }), 'localSaved');
		pick(await h.send({ type: 'SYNC_LOCAL_CARTRIDGES' }), 'syncResult');
		pluto.apps.clear();

		const result = pick(await h.send({ type: 'SYNC_LOCAL_CARTRIDGES' }), 'syncResult');
		expect(result.synced).toEqual([{ id: saved.cartridge.id, appId: 'app-2', created: true }]);
		expect(pick(await h.send({ type: 'LIST_LOCAL_CARTRIDGES' }), 'localCartridges')[0]?.plutoAppId).toBe('app-2');
	});

	it('stops when the key stops working and keeps every local cartridge', async () => {
		const { h, pluto } = await connectedHarness();
		for (const name of ['A', 'B', 'C']) {
			pick(await h.send({ type: 'SAVE_LOCAL_CARTRIDGE', payload: { sourcePlatform: 'split', fields: { name } } }), 'localSaved');
		}
		pluto.revokeKey();
		const result = pick(await h.send({ type: 'SYNC_LOCAL_CARTRIDGES' }), 'syncResult');
		expect(result.authenticated).toBe(false);
		expect(result.synced).toEqual([]);
		expect(result.failed).toHaveLength(1);
		expect(pick(await h.send({ type: 'LIST_LOCAL_CARTRIDGES' }), 'localCartridges')).toHaveLength(3);
	});

	it('pulls a Pluto character into the vault once, then updates that same cartridge', async () => {
		const { h, pluto } = await connectedHarness();
		const prompt = longText(11_000);
		pluto.apps.set('app-9', {
			name: '플루토 캐릭터',
			shortDescription: '소개',
			description: '',
			characterPrompt: prompt,
			firstMessage: '안녕',
			exampleChats: [{ user: '누구야?', char: '나야.' }],
		});

		const pulled = pick(await h.send({ type: 'PULL_PLUTO_CARTRIDGE', appId: 'app-9' }), 'pullResult');
		if (!pulled.ok) throw new Error(pulled.error);
		expect(pulled.data.cartridge.plutoAppId).toBe('app-9');
		expect(pulled.data.cartridge.fields.characterPrompt).toBe(prompt);
		expect(pulled.data.cartridge.fields.exampleChats).toBe('{{user}}: 누구야?\n{{char}}: 나야.');

		pluto.apps.set('app-9', { ...pluto.apps.get('app-9')!, firstMessage: '다시 안녕' });
		const again = pick(await h.send({ type: 'PULL_PLUTO_CARTRIDGE', appId: 'app-9' }), 'pullResult');
		if (!again.ok) throw new Error(again.error);
		expect(again.data.created).toBe(false);
		expect(again.data.cartridge.id).toBe(pulled.data.cartridge.id);
		const local = pick(await h.send({ type: 'LIST_LOCAL_CARTRIDGES' }), 'localCartridges');
		expect(local).toHaveLength(1);
		const spec = pick(await h.send({ type: 'GET_LOCAL_CARTRIDGE', id: pulled.data.cartridge.id }), 'localSpec');
		expect(spec.firstMessage).toBe('다시 안녕');
	});

	it('without a key, sync and pull make no request at all', async () => {
		const pluto = fakePluto();
		const h = createHarness({ fetchImpl: pluto.fetchImpl });
		await seedMapsCache(h.storage);
		pick(await h.send({ type: 'SAVE_LOCAL_CARTRIDGE', payload: { sourcePlatform: 'split', fields: { name: 'A' } } }), 'localSaved');
		expect(pick(await h.send({ type: 'SYNC_LOCAL_CARTRIDGES' }), 'syncResult').authenticated).toBe(false);
		expect(pick(await h.send({ type: 'PULL_PLUTO_CARTRIDGE', appId: 'app-1' }), 'pullResult')).toMatchObject({ ok: false, authenticated: false });
		expect(h.fetchSpy).not.toHaveBeenCalled();
	});
});

describe('hints while connected', () => {
	it('Save to Pluto points at the Pluto character for the editor; backup and sync hints stay off', async () => {
		const pluto = fakePluto();
		const sync = memoryStorage();
		await sync.set({ [SYNC_DEVICES_KEY]: ['other-install'] });
		const h = createHarness({ fetchImpl: pluto.fetchImpl, sync });
		await seedMapsCache(h.storage, {
			limits: {
				maxLocalCartridges: 1,
				hints: { ...DEFAULT_EXTENSION_HINT_LIMITS, cooldownMinutes: 0, reasonCooldownHours: 0, disabledReasons: ['edit_in_pluto'] },
			},
		});
		pick(await h.send({ type: 'CONNECT_PLUTO', key: KEY }), 'config');

		const local = await h.send({ type: 'SAVE_LOCAL_CARTRIDGE', payload: { sourcePlatform: 'split', fields: { name: '하린' } } });
		expect(pick(local, 'hints')).toEqual([]);
		expect(pick(await h.send({ type: 'LIST_LOCAL_CARTRIDGES' }), 'hints')).toEqual([]);

		await seedMapsCache(h.storage, { limits: { hints: { ...DEFAULT_EXTENSION_HINT_LIMITS, cooldownMinutes: 0 } } });
		const imported = await h.send({ type: 'IMPORT_CARTRIDGE', payload: { sourcePlatform: 'split', fields: { name: '하린' } } });
		expect(pick(imported, 'importResult')).toMatchObject({ ok: true, data: { appId: 'app-1' } });
		expect(pick(imported, 'hints')).toEqual([{ reason: 'edit_in_pluto', context: { target: { kind: 'pluto_app', appId: 'app-1' } } }]);
	});
});

describe('bulk sync starvation, rate-limit backoff, and client Idempotency-Key (N-1 / P2-4)', () => {
	it('syncs 35 local cartridges across two calls under a 30/min limiter without starving 31st+ (N-1)', async () => {
		const base = fakePluto();
		let windowCalls = 0;
		const rateLimitedFetch: typeof fetch = async (input, init) => {
			const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
			if (url.pathname === '/api/extension/cartridges/import') {
				windowCalls += 1;
				if (windowCalls > 30) {
					return json(429, { success: false, error: { message: 'User rate limit exceeded' } });
				}
			}
			return base.fetchImpl(input, init);
		};
		const h = createHarness({ fetchImpl: rateLimitedFetch });
		await seedMapsCache(h.storage);
		pick(await h.send({ type: 'CONNECT_PLUTO', key: KEY }), 'config');

		for (let i = 1; i <= 35; i += 1) {
			pick(await h.send({ type: 'SAVE_LOCAL_CARTRIDGE', payload: { sourcePlatform: 'split', fields: { name: `카드${i}` } } }), 'localSaved');
		}

		const first = pick(await h.send({ type: 'SYNC_LOCAL_CARTRIDGES' }), 'syncResult');
		expect(first.synced).toHaveLength(30);
		expect(first.failed).toHaveLength(5);

		// Reset minute window; next sync must skip the 30 unchanged synced items and finish the remaining 5.
		windowCalls = 0;
		const second = pick(await h.send({ type: 'SYNC_LOCAL_CARTRIDGES' }), 'syncResult');
		expect(second.synced).toHaveLength(5);
		expect(second.failed).toEqual([]);
		expect(second.skipped).toBe(30);
		const local = pick(await h.send({ type: 'LIST_LOCAL_CARTRIDGES' }), 'localCartridges');
		expect(local).toHaveLength(35);
		expect(local.every((item) => Boolean(item.plutoAppId))).toBe(true);
	});

	it('sleeps and retries on transient 429 with retryAfterSeconds <= 90, but skips sleeping on daily 429 (N-1)', async () => {
		const base = fakePluto();
		let calls = 0;
		const sleep = vi.fn(async () => {
			calls = 0; // next window available after sleep
		});
		const h = createHarness({
			sleep,
			fetchImpl: async (input, init) => {
				const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
				if (url.pathname === '/api/extension/cartridges/import') {
					calls += 1;
					if (calls > 30) {
						return json(429, {
							success: false,
							error: { message: 'Slow down', details: { retryAfterSeconds: 60 } },
						});
					}
				}
				return base.fetchImpl(input, init);
			},
		});
		await seedMapsCache(h.storage);
		pick(await h.send({ type: 'CONNECT_PLUTO', key: KEY }), 'config');
		for (let i = 1; i <= 35; i += 1) {
			pick(await h.send({ type: 'SAVE_LOCAL_CARTRIDGE', payload: { sourcePlatform: 'split', fields: { name: `B${i}` } } }), 'localSaved');
		}
		const synced = pick(await h.send({ type: 'SYNC_LOCAL_CARTRIDGES' }), 'syncResult');
		expect(sleep).toHaveBeenCalledTimes(1);
		expect(sleep).toHaveBeenCalledWith(60_000);
		expect(synced.synced).toHaveLength(35);
		expect(synced.failed).toEqual([]);

		// Daily limit (retryAfterSeconds: 86400) must NOT sleep and must short-circuit remaining unlinked creates (R-3).
		const dailySleep = vi.fn(async () => undefined);
		const dailyImports: string[] = [];
		const h2 = createHarness({
			sleep: dailySleep,
			fetchImpl: async (input, init) => {
				const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
				if (url.pathname === '/api/extension/cartridges/import') {
					dailyImports.push(url.pathname);
					return json(429, { success: false, error: { message: 'Daily limit', details: { retryAfterSeconds: 86400 } } });
				}
				return base.fetchImpl(input, init);
			},
		});
		await seedMapsCache(h2.storage);
		pick(await h2.send({ type: 'CONNECT_PLUTO', key: KEY }), 'config');
		pick(await h2.send({ type: 'SAVE_LOCAL_CARTRIDGE', payload: { sourcePlatform: 'split', fields: { name: '일일1' } } }), 'localSaved');
		pick(await h2.send({ type: 'SAVE_LOCAL_CARTRIDGE', payload: { sourcePlatform: 'split', fields: { name: '일일2' } } }), 'localSaved');
		pick(await h2.send({ type: 'SAVE_LOCAL_CARTRIDGE', payload: { sourcePlatform: 'split', fields: { name: '일일3' } } }), 'localSaved');
		const dailyRes = pick(await h2.send({ type: 'SYNC_LOCAL_CARTRIDGES' }), 'syncResult');
		expect(dailySleep).not.toHaveBeenCalled();
		expect(dailyImports).toHaveLength(1);
		expect(dailyRes.failed).toHaveLength(3);
	});

	it('pushes updated local fields after an idempotency replay returns created:false instead of skipping future syncs (R-1)', async () => {
		const base = fakePluto();
		base.apps.set('app-1', {
			name: '리플레이',
			shortDescription: '',
			description: '옛내용',
			characterPrompt: '',
			firstMessage: '',
		});
		const byKey = new Map<string, string>();
		const recorded: Array<{ appId?: string; key: string | null; description?: string }> = [];
		const h = createHarness({
			fetchImpl: async (input, init) => {
				const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
				if (url.pathname === '/api/extension/cartridges/import') {
					const headers = new Headers(init?.headers);
					const key = headers.get('Idempotency-Key');
					const body = JSON.parse(String(init?.body)) as { appId?: string; fields: Record<string, unknown> };
					recorded.push({
						appId: body.appId,
						key,
						description: typeof body.fields.description === 'string' ? body.fields.description : undefined,
					});
					if (!body.appId && key && byKey.has(key)) {
						const appId = byKey.get(key)!;
						return ok({ appId, spec: base.apps.get(appId)!, created: false });
					}
					if (body.appId) {
						const nextSpec = fieldsToSpec(body.fields);
						base.apps.set(body.appId, nextSpec);
						return ok({ appId: body.appId, spec: nextSpec, created: false });
					}
				}
				return base.fetchImpl(input, init);
			},
		});
		await seedMapsCache(h.storage);
		pick(await h.send({ type: 'CONNECT_PLUTO', key: KEY }), 'config');
		const saved = pick(
			await h.send({ type: 'SAVE_LOCAL_CARTRIDGE', payload: { sourcePlatform: 'split', fields: { name: '리플레이', description: '새내용' } } }),
			'localSaved',
		);
		byKey.set(`vault:${saved.cartridge.id}`, 'app-1');

		const synced = pick(await h.send({ type: 'SYNC_LOCAL_CARTRIDGES' }), 'syncResult');
		expect(synced.synced).toEqual([{ id: saved.cartridge.id, appId: 'app-1', created: false }]);
		expect(base.apps.get('app-1')?.description).toBe('새내용');
		expect(recorded).toEqual([
			{ appId: undefined, key: `vault:${saved.cartridge.id}`, description: '새내용' },
			{ appId: 'app-1', key: null, description: '새내용' },
		]);

		const next = pick(await h.send({ type: 'SYNC_LOCAL_CARTRIDGES' }), 'syncResult');
		expect(next.skipped).toBe(1);
		expect(recorded).toHaveLength(2);
	});

	it('sends deterministic Idempotency-Key header on create and explicit-id 404 recreate (P2-4 / N-2)', async () => {
		const { h, pluto } = await connectedHarness();
		const saved = pick(
			await h.send({ type: 'SAVE_LOCAL_CARTRIDGE', payload: { sourcePlatform: 'split', fields: { name: '멱등동기화' } } }),
			'localSaved',
		);
		const first = pick(await h.send({ type: 'SYNC_LOCAL_CARTRIDGES' }), 'syncResult');
		expect(first.synced[0]?.appId).toBe('app-1');

		pluto.apps.clear();
		const recreated = pick(await h.send({ type: 'SYNC_LOCAL_CARTRIDGES', ids: [saved.cartridge.id] }), 'syncResult');
		expect(recreated.synced[0]?.appId).toBe('app-2');

		const imports = pluto.requests.filter((r) => r.path === '/api/extension/cartridges/import');
		expect(imports).toHaveLength(3);
		expect(imports[0]?.idempotencyKey).toBe(`vault:${saved.cartridge.id}`);
		expect(imports[1]?.idempotencyKey).toBeNull(); // initial 404 lookup used appId
		expect(imports[2]?.idempotencyKey).toBe(`vault:${saved.cartridge.id}`); // fallback recreate carried the key
		expect((imports[0]?.body as Record<string, unknown>).idempotencyKey).toBeUndefined();
	});
});
