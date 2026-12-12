/**
 * Pluto API client for the Chrome MV3 extension background service worker. Connecting Pluto is optional: Save, Fill
 * and the local vault never call it.
 *
 * Auth is the extension key (`POST /api/extension/keys`, scoped to the extension API): the key is kept in
 * chrome.storage.local, exchanged at `POST /api/auth/exchange-api-key` for a short-lived access token held only in
 * memory, and sent as `Authorization: Bearer`. Cookies are never sent. A 401 re-exchanges once.
 * Requests go only to the allowed Pluto origins, never to a third-party host.
 */

import type { StorageLike } from './platformMaps';
import { DEFAULT_PLUTO_API_ORIGIN, isPlutoHost, PLUTO_HOST } from './plutoOrigin';
import type {
	ExtensionCartridgeImportPayload,
	ExtensionCartridgeImportResult,
	ExtensionCartridgeSummary,
	ExtensionCharacterSpec,
} from './types';

export { DEFAULT_PLUTO_API_ORIGIN, PLUTO_HOST } from './plutoOrigin';
export const CONFIG_STORAGE_KEY = 'pluto_extension_config_v1';
export const SESSION_TOKEN_STORAGE_KEY = 'pluto_extension_session_token_v1';
/** The shape generateApiKey() issues (base64url). */
const EXTENSION_KEY_PATTERN = /^[A-Za-z0-9_-]{20,256}$/;
/** Exchange again this long before the token's own expiry. */
const TOKEN_REFRESH_MARGIN_MS = 60_000;

export interface ExtensionConfig {
	apiOrigin: string;
	extensionKey?: string;
}

/** What the popup sees: never the key itself. */
export interface ExtensionConfigView {
	apiOrigin: string;
	connected: boolean;
	keyPreview: string | null;
}

/**
 * Validates that an API origin matches the manifest host_permissions allowlist: https://thepluto.dev and
 * https://*.thepluto.dev, plus http://localhost:<port> outside the store build.
 */
export function normalizeAllowedApiOrigin(raw: string): string | null {
	let parsed: URL;
	try {
		parsed = new URL(raw.trim());
	} catch {
		return null;
	}
	const host = parsed.hostname.toLowerCase();
	if (parsed.protocol === 'https:') {
		if (globalThis.__PLUTO_STORE__ ? host === PLUTO_HOST : isPlutoHost(host)) {
			return parsed.origin;
		}
	}
	if (!globalThis.__PLUTO_STORE__ && parsed.protocol === 'http:' && host === 'localhost') {
		return parsed.origin;
	}
	return null;
}

export function isValidExtensionKey(key: string): boolean {
	return EXTENSION_KEY_PATTERN.test(key);
}

/** Whether a Pluto account is connected; without one the extension runs fully on the local vault. */
export function isConnected(config: ExtensionConfig): boolean {
	return Boolean(config.extensionKey);
}

export function configView(config: ExtensionConfig): ExtensionConfigView {
	const key = config.extensionKey;
	return {
		apiOrigin: config.apiOrigin,
		connected: Boolean(key),
		keyPreview: key ? `${key.slice(0, 8)}...${key.slice(-4)}` : null,
	};
}

export async function loadExtensionConfig(storage?: StorageLike): Promise<ExtensionConfig> {
	if (!storage) {
		return { apiOrigin: DEFAULT_PLUTO_API_ORIGIN };
	}
	try {
		const stored = await storage.get(CONFIG_STORAGE_KEY);
		const raw = stored[CONFIG_STORAGE_KEY] as Partial<ExtensionConfig> | undefined;
		const validOrigin = typeof raw?.apiOrigin === 'string' ? normalizeAllowedApiOrigin(raw.apiOrigin) : null;
		const key = typeof raw?.extensionKey === 'string' ? raw.extensionKey.trim() : '';
		return {
			apiOrigin: validOrigin ?? DEFAULT_PLUTO_API_ORIGIN,
			...(isValidExtensionKey(key) ? { extensionKey: key } : {}),
		};
	} catch {
		return { apiOrigin: DEFAULT_PLUTO_API_ORIGIN };
	}
}

/**
 * Saves the origin and key. A key belongs to one Pluto server, so moving to another origin drops it. `extensionKey:
 * null` disconnects.
 */
export async function saveExtensionConfig(
	storage: StorageLike,
	patch: { apiOrigin?: string; extensionKey?: string | null },
): Promise<ExtensionConfig> {
	const current = await loadExtensionConfig(storage);
	const nextOrigin = patch.apiOrigin !== undefined ? normalizeAllowedApiOrigin(patch.apiOrigin) : current.apiOrigin;
	if (!nextOrigin) {
		const allowed = globalThis.__PLUTO_STORE__ ? PLUTO_HOST : `${PLUTO_HOST} 또는 localhost`;
		throw new Error(`허용된 플루토 주소(${allowed})만 설정할 수 있어요.`);
	}
	let key = nextOrigin === current.apiOrigin ? current.extensionKey : undefined;
	if (patch.extensionKey === null) key = undefined;
	if (typeof patch.extensionKey === 'string') {
		const trimmed = patch.extensionKey.trim();
		if (!isValidExtensionKey(trimmed)) throw new Error('확장 키 형식이 아니에요. 플루토에서 받은 키를 그대로 붙여 넣어 주세요.');
		key = trimmed;
	}
	const next: ExtensionConfig = { apiOrigin: nextOrigin, ...(key ? { extensionKey: key } : {}) };
	await storage.set({ [CONFIG_STORAGE_KEY]: next });
	return next;
}

export type ApiCallResult<T> =
	| { ok: true; data: T }
	| { ok: false; authenticated: false; error: string }
	| { ok: false; authenticated: true; status: number; error: string; retryAfterSeconds?: number };

const NOT_CONNECTED = '플루토에 연결하지 않았어요. 설정에서 확장 키로 연결해 주세요.';
const KEY_REJECTED = '확장 키가 더 이상 유효하지 않아요. 플루토에서 새 키를 받아 다시 연결해 주세요.';
const OFFLINE = '플루토 서버에 연결하지 못했어요. 잠시 뒤 다시 시도해 주세요.';

function unwrapEnvelope<T>(body: unknown): T {
	if (body && typeof body === 'object') {
		const record = body as Record<string, unknown>;
		if (record.success === true && 'data' in record) {
			return record.data as T;
		}
	}
	return body as T;
}

function extractErrorMessage(body: unknown, fallback: string): string {
	if (body && typeof body === 'object') {
		const record = body as Record<string, unknown>;
		if (typeof record.message === 'string' && record.message.trim()) return record.message;
		if (record.error && typeof record.error === 'object') {
			const errObj = record.error as Record<string, unknown>;
			if (typeof errObj.message === 'string' && errObj.message.trim()) return errObj.message;
		}
		if (typeof record.error === 'string' && record.error.trim()) return record.error;
	}
	return fallback;
}

function extractRetryAfterSeconds(response: Response, body: unknown): number | undefined {
	const header = response.headers.get('Retry-After')?.trim();
	if (header && /^\d+$/.test(header)) {
		const seconds = Number(header);
		if (Number.isFinite(seconds) && seconds >= 0) return seconds;
	}
	if (body && typeof body === 'object') {
		const record = body as Record<string, unknown>;
		const nested =
			(record.error && typeof record.error === 'object' ? (record.error as Record<string, unknown>).details : undefined) ??
			record.details ??
			record;
		if (nested && typeof nested === 'object') {
			const val = (nested as Record<string, unknown>).retryAfterSeconds;
			if (typeof val === 'number' && Number.isFinite(val) && val >= 0) return val;
		}
	}
	return undefined;
}

interface CachedToken {
	origin: string;
	keyDigest: string;
	token: string;
	refreshAt: number;
	apiKeyId: string | null;
}

async function keyFingerprint(key: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
	return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

type ExchangeResult = { ok: true; token: CachedToken } | { ok: false; result: ApiCallResult<never> };

interface ExchangeResponse {
	accessToken?: unknown;
	expiresIn?: unknown;
	apiKeyId?: unknown;
}

export interface SessionTokenStorage extends StorageLike {
	remove?(keys: string | string[]): Promise<void>;
}

/**
 * One connection to Pluto: the exchanged short-lived token stays in memory and optionally in chrome.storage.session
 * (RAM-only across MV3 service-worker sleep, wiped when the browser closes).
 */
export class PlutoClient {
	private cached: CachedToken | null = null;
	private inflight: { cacheKey: string; gen: number; promise: Promise<ExchangeResult> } | null = null;
	private generation = 0;

	constructor(
		private readonly fetchImpl: typeof fetch = (input, init) => globalThis.fetch(input, init),
		private readonly now: () => number = () => Date.now(),
		private readonly sessionStorage?: SessionTokenStorage,
	) {}

	/** Drops the in-memory and session-cached token (disconnect, origin change, or a key that stopped working). */
	async forget(): Promise<void> {
		this.generation += 1;
		this.cached = null;
		this.inflight = null;
		if (!this.sessionStorage) return;
		try {
			if (this.sessionStorage.remove) {
				await this.sessionStorage.remove(SESSION_TOKEN_STORAGE_KEY);
			} else {
				await this.sessionStorage.set({ [SESSION_TOKEN_STORAGE_KEY]: null });
			}
		} catch {
			// Ignore transient session storage clear failures.
		}
	}

	/** The server key identifier behind the current extension key, known after the first exchange. */
	async apiKeyId(config: ExtensionConfig): Promise<string | null> {
		const token = await this.token(config, false);
		return token.ok ? token.token.apiKeyId : null;
	}

	/** Exchanges the key now; a connect checks the key this way before it is stored. */
	async verify(config: ExtensionConfig): Promise<ApiCallResult<{ apiKeyId: string | null }>> {
		const token = await this.token(config, true);
		return token.ok ? { ok: true, data: { apiKeyId: token.token.apiKeyId } } : token.result;
	}

	async request<T>(
		config: ExtensionConfig,
		path: string,
		init: { method: 'GET' | 'POST' | 'DELETE'; body?: unknown; headers?: Record<string, string> },
	): Promise<ApiCallResult<T>> {
		let token = await this.token(config, false);
		if (!token.ok) return token.result;
		let response = await this.send(config, path, init, token.token.token);
		if (response?.status === 401) {
			token = await this.token(config, true);
			if (!token.ok) return token.result;
			response = await this.send(config, path, init, token.token.token);
		}
		if (!response) return { ok: false, authenticated: true, status: 0, error: OFFLINE };

		const json: unknown = await response.json().catch(() => null);
		if (response.status === 401) {
			await this.forget();
			return { ok: false, authenticated: false, error: KEY_REJECTED };
		}
		if (!response.ok) {
			const fallback =
				response.status === 403 ? '확장 키로는 할 수 없는 요청이에요.' : `요청을 처리하지 못했어요 (HTTP ${response.status}).`;
			const retryAfterSeconds = extractRetryAfterSeconds(response, json);
			return {
				ok: false,
				authenticated: true,
				status: response.status,
				error: extractErrorMessage(json, fallback),
				...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
			};
		}
		return { ok: true, data: unwrapEnvelope<T>(json) };
	}

	private async send(
		config: ExtensionConfig,
		path: string,
		init: { method: 'GET' | 'POST' | 'DELETE'; body?: unknown; headers?: Record<string, string> },
		token: string,
	): Promise<Response | null> {
		const headers: Record<string, string> = {
			...(init.headers ?? {}),
			Accept: 'application/json',
			Authorization: `Bearer ${token}`,
		};
		if (init.body !== undefined) headers['Content-Type'] = 'application/json';
		try {
			return await this.fetchImpl(`${config.apiOrigin.replace(/\/+$/, '')}${path}`, {
				method: init.method,
				credentials: 'omit',
				headers,
				...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
			});
		} catch {
			return null;
		}
	}

	private async token(config: ExtensionConfig, fresh: boolean): Promise<ExchangeResult> {
		const key = config.extensionKey;
		if (!key) return { ok: false, result: { ok: false, authenticated: false, error: NOT_CONNECTED } };
		const gen = this.generation;
		const keyDigest = await keyFingerprint(key);
		if (this.generation !== gen) {
			return { ok: false, result: { ok: false, authenticated: false, error: NOT_CONNECTED } };
		}
		const cached = this.cached;
		if (!fresh && cached && cached.keyDigest === keyDigest && cached.origin === config.apiOrigin && cached.refreshAt > this.now()) {
			return { ok: true, token: cached };
		}
		if (!fresh && !cached && this.sessionStorage) {
			try {
				const stored = await this.sessionStorage.get(SESSION_TOKEN_STORAGE_KEY);
				if (this.generation !== gen) {
					return { ok: false, result: { ok: false, authenticated: false, error: NOT_CONNECTED } };
				}
				const raw = stored[SESSION_TOKEN_STORAGE_KEY] as Partial<CachedToken> | null | undefined;
				if (
					raw &&
					typeof raw.token === 'string' &&
					raw.token &&
					raw.keyDigest === keyDigest &&
					raw.origin === config.apiOrigin &&
					typeof raw.refreshAt === 'number' &&
					raw.refreshAt > this.now()
				) {
					this.cached = {
						origin: raw.origin,
						keyDigest: raw.keyDigest,
						token: raw.token,
						refreshAt: raw.refreshAt,
						apiKeyId: typeof raw.apiKeyId === 'string' ? raw.apiKeyId : null,
					};
					return { ok: true, token: this.cached };
				}
			} catch {
				// Ignore transient session storage read failures and exchange a fresh token.
			}
		}
		this.cached = null;

		const cacheKey = `${config.apiOrigin}\n${keyDigest}`;
		if (!fresh && this.inflight?.cacheKey === cacheKey && this.inflight.gen === gen) {
			return this.inflight.promise;
		}
		const exchangePromise = this.exchangeToken(config.apiOrigin, key, keyDigest, gen).finally(() => {
			if (this.inflight?.promise === exchangePromise) {
				this.inflight = null;
			}
		});
		this.inflight = { cacheKey, gen, promise: exchangePromise };
		return exchangePromise;
	}

	private async exchangeToken(apiOrigin: string, key: string, keyDigest: string, gen: number): Promise<ExchangeResult> {
		let response: Response;
		try {
			response = await this.fetchImpl(`${apiOrigin.replace(/\/+$/, '')}/api/auth/exchange-api-key`, {
				method: 'POST',
				credentials: 'omit',
				headers: { Accept: 'application/json', Authorization: `Bearer ${key}` },
			});
		} catch {
			return { ok: false, result: { ok: false, authenticated: true, status: 0, error: OFFLINE } };
		}
		const json: unknown = await response.json().catch(() => null);
		if (response.status === 401 || response.status === 403) {
			return { ok: false, result: { ok: false, authenticated: false, error: KEY_REJECTED } };
		}
		const data = response.ok ? unwrapEnvelope<ExchangeResponse>(json) : null;
		if (!data || typeof data.accessToken !== 'string' || !data.accessToken) {
			const retryAfterSeconds = extractRetryAfterSeconds(response, json);
			return {
				ok: false,
				result: {
					ok: false,
					authenticated: true,
					status: response.status,
					error: extractErrorMessage(json, `플루토 연결을 확인하지 못했어요 (HTTP ${response.status}).`),
					...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
				},
			};
		}
		const lifetimeMs = typeof data.expiresIn === 'number' && data.expiresIn > 0 ? data.expiresIn * 1000 : 0;
		const nextCached: CachedToken = {
			origin: apiOrigin,
			keyDigest,
			token: data.accessToken,
			refreshAt: this.now() + Math.max(0, lifetimeMs - TOKEN_REFRESH_MARGIN_MS),
			apiKeyId: typeof data.apiKeyId === 'string' ? data.apiKeyId : null,
		};
		if (this.generation !== gen) {
			return { ok: false, result: { ok: false, authenticated: false, error: NOT_CONNECTED } };
		}
		this.cached = nextCached;
		if (this.sessionStorage && nextCached.refreshAt > this.now()) {
			try {
				await this.sessionStorage.set({ [SESSION_TOKEN_STORAGE_KEY]: nextCached });
			} catch {
				// Ignore transient session storage write failures.
			}
		}
		return { ok: true, token: nextCached };
	}
}

export async function fetchCartridges(
	client: PlutoClient,
	config: ExtensionConfig,
): Promise<ApiCallResult<ExtensionCartridgeSummary[]>> {
	const result = await client.request<{ cartridges?: ExtensionCartridgeSummary[] }>(config, '/api/extension/cartridges', {
		method: 'GET',
	});
	if (!result.ok) return result;
	return { ok: true, data: Array.isArray(result.data?.cartridges) ? result.data.cartridges : [] };
}

export async function fetchCartridgeSpec(
	client: PlutoClient,
	config: ExtensionConfig,
	appId: string,
): Promise<ApiCallResult<ExtensionCharacterSpec>> {
	const result = await client.request<{ spec?: ExtensionCharacterSpec }>(
		config,
		`/api/apps/${encodeURIComponent(appId)}/character-spec`,
		{ method: 'GET' },
	);
	if (!result.ok) return result;
	if (!result.data?.spec) return { ok: false, authenticated: true, status: 200, error: '카트리지 내용을 읽지 못했어요.' };
	return { ok: true, data: result.data.spec };
}

export async function importCartridgeToPluto(
	client: PlutoClient,
	config: ExtensionConfig,
	payload: ExtensionCartridgeImportPayload,
	options?: { idempotencyKey?: string },
): Promise<ApiCallResult<ExtensionCartridgeImportResult>> {
	const { idempotencyKey: payloadKey, ...rest } = payload;
	const idempotencyKey = options?.idempotencyKey ?? payloadKey;
	return client.request<ExtensionCartridgeImportResult>(config, '/api/extension/cartridges/import', {
		method: 'POST',
		body: rest,
		...(idempotencyKey ? { headers: { 'Idempotency-Key': idempotencyKey } } : {}),
	});
}

/** Revokes the connected key on Pluto, so a disconnected browser leaves no working key behind. */
export async function revokeExtensionKey(client: PlutoClient, config: ExtensionConfig): Promise<ApiCallResult<{ revoked: boolean }>> {
	const apiKeyId = await client.apiKeyId(config);
	if (!apiKeyId) return { ok: false, authenticated: false, error: KEY_REJECTED };
	return client.request<{ revoked: boolean }>(config, `/api/extension/keys/${encodeURIComponent(apiKeyId)}`, { method: 'DELETE' });
}
