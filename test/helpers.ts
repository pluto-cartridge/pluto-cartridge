/** Drives the background message handler against fixture pages, the way the popup does, with no Pluto account. */
import { vi } from 'vitest';
import { createMessageHandler } from '../src/background';
import { DEFAULT_EXTENSION_LIMITS } from '../src/limits';
import type { ExtensionRequest, ExtensionResponse } from '../src/messages';
import { runPageCommand, type PageSession } from '../src/pageRunner';
import { DEFAULT_PLUTO_API_ORIGIN } from '../src/apiClient';
import {
	BUILTIN_PLATFORM_MAPS,
	BUILTIN_PLATFORM_MAPS_VERSION,
	loadPlatformMaps,
	mergePlatformMapsWithSafety,
	PLATFORM_MAPS_STORAGE_KEY,
} from '../src/platformMaps';
import type { DocumentLike } from '../src/domEngine';
import type { ExtensionLimits, PlatformFormMap } from '../src/types';
import { memoryStorage, type MemoryStorage } from './fixtures';

/** What the "active tab" needs: its document and address (a fixture page, or an interactive fake). */
export interface ActivePage {
	doc: DocumentLike;
	url: string;
}

type OkResponse = Extract<ExtensionResponse, { ok: true }>;
type ResponseKey = Exclude<OkResponse extends infer R ? (R extends unknown ? keyof R : never) : never, 'ok'>;
type ResponseValue<K extends ResponseKey> = Extract<OkResponse, Record<K, unknown>>[K];

/** The payload of a successful response, failing the test with the handler's own error otherwise. */
export function pick<K extends ResponseKey>(res: ExtensionResponse, key: K): ResponseValue<K> {
	if (!res.ok) throw new Error(`handler error: ${res.error}`);
	if (!(key in res)) throw new Error(`response has no ${key}: ${JSON.stringify(res)}`);
	return (res as Record<K, unknown>)[key] as ResponseValue<K>;
}

/** Writes a fresh platform-maps cache, as an earlier popup open would have. */
export async function seedMapsCache(
	storage: MemoryStorage,
	options: { apiOrigin?: string; platforms?: readonly PlatformFormMap[]; limits?: Partial<ExtensionLimits> } = {},
): Promise<void> {
	await storage.set({
		[PLATFORM_MAPS_STORAGE_KEY]: {
			apiOrigin: options.apiOrigin ?? DEFAULT_PLUTO_API_ORIGIN,
			version: BUILTIN_PLATFORM_MAPS_VERSION,
			fetchedAt: Date.now(),
			platforms: options.platforms ?? BUILTIN_PLATFORM_MAPS,
			limits: { ...DEFAULT_EXTENSION_LIMITS, ...options.limits },
		},
	});
}

export interface Harness {
	storage: MemoryStorage;
	sync: MemoryStorage;
	fetchSpy: ReturnType<typeof vi.fn>;
	send(request: ExtensionRequest): Promise<ExtensionResponse>;
	/** Points the "active tab" at a page and returns it. */
	open<P extends ActivePage>(page: P): P;
}

/**
 * A fresh install with no Pluto account. By default every network call fails the request, so a test that also asserts
 * `fetchSpy` was never called proves the flow ran fully offline.
 */
export function createHarness(
	options: {
		fetchImpl?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
		sync?: MemoryStorage;
		/** The page's session (e.g. a lorebook bridge), kept across commands as the injected runner keeps it. */
		session?: PageSession;
		sleep?: (ms: number) => Promise<void>;
		/** Explicit map fixture override (e.g. TEST_PLATFORM_MAPS) for fixture-DOM tests without polluting runtime builtins. */
		maps?: readonly PlatformFormMap[];
	} = {},
): Harness {
	const storage = memoryStorage();
	const sync = options.sync ?? memoryStorage();
	const fetchSpy = vi.fn(
		options.fetchImpl ??
			(async () => {
				throw new Error('network is not available in this test');
			}),
	);
	let page: ActivePage | null = null;
	const send = createMessageHandler({
		storage,
		syncStorage: sync,
		fetchImpl: fetchSpy as unknown as typeof fetch,
		...(options.maps
			? {
					loadMaps: async (loadOpts) => {
						const loaded = await loadPlatformMaps(loadOpts);
						return {
							...loaded,
							platforms: mergePlatformMapsWithSafety([...options.maps!], [...options.maps!]),
						};
					},
				}
			: {}),
		sleep: options.sleep,
		runInActiveTab: async (command) => {
			if (!page) throw new Error('no active tab');
			return runPageCommand(page.doc, page.url, command, options.session ?? { rowTiming: { timeoutMs: 25, pollMs: 5 } });
		},
	});
	return {
		storage,
		sync,
		fetchSpy,
		send,
		open: (next) => {
			page = next;
			return next;
		},
	};
}
