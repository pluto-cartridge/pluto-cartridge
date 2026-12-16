/**
 * The Chrome Web Store build (`build.mjs --store`): the same extension with inline HTTP(S) access, with no
 * localhost host permission and no localhost Pluto origin in settings. The dev build keeps both. The zip is public, so
 * no build may carry a machine path: raw-text modules are named relative to the repo root, and build.mjs scans every
 * js/css/html/json file it writes and fails on the repo root, the home directory, `/home/` or `/Users/`.
 */
import { inflateSync } from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import noticesText from '../THIRD_PARTY_NOTICES.txt?raw';
import manifestJson from '../manifest.json';
import { CONFIG_STORAGE_KEY, normalizeAllowedApiOrigin } from '../src/apiClient';
import { findPathLeaks, rawTextModulePath } from '../buildPaths.mjs';
import { DEV_HOST_PERMISSIONS, STORE_EXTENSION_PAGES_CSP, storeManifest } from '../storeManifest.mjs';
import { createHarness, pick } from './helpers';

const STORE_PLUTO_HOSTS = ['https://*/*', 'http://*/*', 'https://thepluto.dev/*'];
const LOCAL = 'http://localhost:5173';

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('store manifest', () => {
	it('has inline HTTP(S) access, tightened store CSP, and the same permissions as the dev manifest', () => {
		const store = storeManifest(manifestJson);
		expect(store.host_permissions).toEqual(STORE_PLUTO_HOSTS);
		expect(store.content_scripts).toEqual([{
			matches: ['https://*/*', 'http://*/*'],
			exclude_matches: ['https://thepluto.dev/*', 'https://*.thepluto.dev/*'],
			js: ['inline.js'], run_at: 'document_idle', all_frames: false,
		}]);
		expect(store.permissions).toEqual(manifestJson.permissions);
		expect(store.content_security_policy.extension_pages).toBe(STORE_EXTENSION_PAGES_CSP);
		expect({
			...store,
			host_permissions: manifestJson.host_permissions,
			content_security_policy: manifestJson.content_security_policy,
		}).toEqual(manifestJson);
	});

	it('leaves the dev manifest with its localhost and subdomain permissions', () => {
		expect(manifestJson.host_permissions).toEqual([...STORE_PLUTO_HOSTS, ...DEV_HOST_PERMISSIONS]);
	});

	it('has no optional_host_permissions for third-party hosts', () => {
		expect(manifestJson).not.toHaveProperty('optional_host_permissions');
		const store = storeManifest(manifestJson);
		expect(store).not.toHaveProperty('optional_host_permissions');
	});
});

describe('Pluto origin in settings', () => {
	it('is refused for localhost and subdomains in the store build', async () => {
		vi.stubGlobal('__PLUTO_STORE__', true);
		expect(normalizeAllowedApiOrigin(LOCAL)).toBeNull();
		expect(normalizeAllowedApiOrigin('http://127.0.0.1:8787')).toBeNull();
		expect(normalizeAllowedApiOrigin('https://staging.thepluto.dev')).toBeNull();
		expect(normalizeAllowedApiOrigin('https://thepluto.dev')).toBe('https://thepluto.dev');

		const h = createHarness();
		const res = await h.send({ type: 'SET_API_ORIGIN', apiOrigin: LOCAL });
		expect(res).toEqual({ ok: false, error: '허용된 플루토 주소(thepluto.dev)만 설정할 수 있어요.' });
		expect(h.storage.data.has(CONFIG_STORAGE_KEY)).toBe(false);
		expect(pick(await h.send({ type: 'GET_CONFIG' }), 'config').apiOrigin).toBe('https://thepluto.dev');
	});

	it('is accepted for localhost in the dev build', async () => {
		expect(normalizeAllowedApiOrigin(LOCAL)).toBe(LOCAL);
		const h = createHarness();
		expect(pick(await h.send({ type: 'SET_API_ORIGIN', apiOrigin: LOCAL }), 'config').apiOrigin).toBe(LOCAL);
	});
});

describe('machine paths in the build', () => {
	const repoRoot = '/home/split/work/tasks/pluto-ext-front';
	const home = '/home/split';

	it('names raw-text modules relative to the repo root', () => {
		expect(rawTextModulePath(`${repoRoot}/src/ui/tokens.css`, repoRoot)).toBe('src/ui/tokens.css');
		expect(rawTextModulePath(`${repoRoot}/assets/brand/pluto-silhouette.svg`, `${repoRoot}/`)).toBe('assets/brand/pluto-silhouette.svg');
		expect(rawTextModulePath('C:\\work\\pluto-cartridge\\src\\ui\\tokens.css', 'C:\\work\\pluto-cartridge')).toBe('src/ui/tokens.css');
		expect(() => rawTextModulePath('/tmp/elsewhere.svg', repoRoot)).toThrow('outside the repository');
	});

	it('finds the repo root, the home directory, /home/ and /Users/ in an output file', () => {
		const leaked = `  // raw-text:${repoRoot}/extension/src/ui/tokens.css\n  var tokens_default = ":root {}";`;
		expect(findPathLeaks(leaked, { repoRoot, home })).toEqual([repoRoot, home, '/home/']);
		expect(findPathLeaks('// raw-text:/Users/someone/pluto/public/a.svg', { repoRoot, home })).toEqual(['/Users/']);
		expect(findPathLeaks('C:\\work\\pluto\\extension', { repoRoot: 'C:\\work\\pluto', home: '' })).toEqual(['C:\\work\\pluto']);
	});

	it('passes the comments the build now writes', () => {
		const built = '  // raw-text:src/ui/tokens.css\n  // raw-text:assets/brand/pluto-silhouette.svg\n  // src/pageRunner.ts';
		expect(findPathLeaks(built, { repoRoot, home })).toEqual([]);
	});

	it('ships a clean THIRD_PARTY_NOTICES.txt covering React (MIT) and bundled fonts (SIL OFL 1.1)', () => {
		expect(noticesText).toContain('MIT License');
		expect(noticesText).toContain('Meta Platforms, Inc. and affiliates.');
		expect(noticesText).toContain('fonts/Pretendard-LICENSE.txt');
		expect(noticesText).toContain('fonts/Manrope-OFL.txt');
		expect(findPathLeaks(noticesText, { repoRoot, home })).toEqual([]);
	});
});

function readPngAlphaBounds(dataUrl: string) {
	const prefix = 'data:image/png;base64,';
	expect(dataUrl.startsWith(prefix)).toBe(true);
	const buf = Buffer.from(dataUrl.slice(prefix.length), 'base64');
	const width = buf.readUInt32BE(16);
	const height = buf.readUInt32BE(20);
	const colorType = buf[25];
	expect(colorType).toBe(6);

	let offset = 8;
	const idat: Buffer[] = [];
	while (offset < buf.length) {
		const length = buf.readUInt32BE(offset);
		const type = buf.toString('ascii', offset + 4, offset + 8);
		if (type === 'IDAT') idat.push(buf.subarray(offset + 8, offset + 8 + length));
		offset += 12 + length;
	}
	const raw = inflateSync(Buffer.concat(idat));
	const bpp = 4;
	const stride = width * bpp;
	const recon = Buffer.alloc(height * stride);
	const paeth = (a: number, b: number, c: number) => {
		const p = a + b - c;
		const pa = Math.abs(p - a);
		const pb = Math.abs(p - b);
		const pc = Math.abs(p - c);
		return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
	};
	for (let y = 0; y < height; y++) {
		const filter = raw[y * (stride + 1)];
		for (let x = 0; x < stride; x++) {
			const val = raw[y * (stride + 1) + 1 + x];
			const a = x >= bpp ? recon[y * stride + x - bpp] : 0;
			const b = y > 0 ? recon[(y - 1) * stride + x] : 0;
			const c = x >= bpp && y > 0 ? recon[(y - 1) * stride + x - bpp] : 0;
			recon[y * stride + x] =
				filter === 1 ? (val + a) & 255 : filter === 2 ? (val + b) & 255 : filter === 3 ? (val + ((a + b) >> 1)) & 255 : filter === 4 ? (val + paeth(a, b, c)) & 255 : val;
		}
	}
	let minX = width;
	let minY = height;
	let maxX = -1;
	let maxY = -1;
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			if (recon[y * stride + x * 4 + 3] > 16) {
				if (x < minX) minX = x;
				if (y < minY) minY = y;
				if (x > maxX) maxX = x;
				if (y > maxY) maxY = y;
			}
		}
	}
	return { width, height, minX, minY, maxX, maxY };
}

const iconAssets = import.meta.glob<string>('../icons/*.png', { eager: true, query: '?inline', import: 'default' });

describe('extension icons', () => {
	it.each([
		{ size: 16, minWidthRatio: 0.94 },
		{ size: 32, minWidthRatio: 0.94 },
		{ size: 48, minWidthRatio: 0.94 },
		{ size: 128, minWidthRatio: 0.92 },
	])('icon $size px fills the frame and is optically centered', ({ size, minWidthRatio }) => {
		const dataUrl = iconAssets[`../icons/icon-${size}.png`];
		expect(dataUrl).toBeDefined();
		const bounds = readPngAlphaBounds(dataUrl!);
		expect(bounds.width).toBe(size);
		expect(bounds.height).toBe(size);
		const contentWidth = bounds.maxX - bounds.minX + 1;
		expect(contentWidth / size).toBeGreaterThanOrEqual(minWidthRatio);
		const topMargin = bounds.minY;
		const bottomMargin = size - 1 - bounds.maxY;
		expect(Math.abs(topMargin - bottomMargin)).toBeLessThanOrEqual(Math.max(2, Math.ceil(size * 0.04)));
	});
});
