#!/usr/bin/env node
/**
 * Builds the Pluto Cartridge Chrome MV3 extension into extension/dist/
 * using the repository's existing esbuild dependency (no new packages required).
 *
 *   --store  the Chrome Web Store build: no localhost host permission and no localhost Pluto origin.
 *   --zip    with --store, also packs dist/ into extension/pluto-cartridge-<version>.zip (system `zip`).
 */

import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';
import { findPathLeaks, rawTextModulePath } from './buildPaths.mjs';
import { LOCALE_FILES, storeManifest } from './storeManifest.mjs';

const args = new Set(process.argv.slice(2));
const store = args.has('--store');
const zip = args.has('--zip');
if (zip && !store) {
	console.error('[pluto-extension] --zip packs the store build; run with --store --zip.');
	process.exit(1);
}

const extDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = extDir;
const distDir = resolve(extDir, 'dist');
const iconsOutDir = resolve(distDir, 'icons');
const fontsOutDir = resolve(distDir, 'fonts');

rmSync(distDir, { recursive: true, force: true });
mkdirSync(iconsOutDir, { recursive: true });
mkdirSync(fontsOutDir, { recursive: true });

/** `import text from './file.svg?raw'`, as Vite does in the tests. */
const rawTextPlugin = {
	name: 'raw-text',
	setup(build) {
		// The module path is repo-relative because esbuild prints it in the bundle's comments; the file rides in pluginData.
		build.onResolve({ filter: /\?raw$/ }, (args) => {
			const file = resolve(args.resolveDir, args.path.replace(/\?raw$/, ''));
			return { path: rawTextModulePath(file, repoRoot), namespace: 'raw-text', pluginData: { file } };
		});
		build.onLoad({ filter: /.*/, namespace: 'raw-text' }, (args) => ({
			contents: readFileSync(args.pluginData.file, 'utf8'),
			loader: 'text',
		}));
	},
};

/** `import dataUrl from './icon.png?inline'`, as Vite does in the tests. */
const inlineDataUrlPlugin = {
	name: 'inline-dataurl',
	setup(build) {
		build.onResolve({ filter: /\?inline$/ }, (args) => {
			const file = resolve(args.resolveDir, args.path.replace(/\?inline$/, ''));
			return { path: rawTextModulePath(file, repoRoot), namespace: 'inline-dataurl', pluginData: { file } };
		});
		build.onLoad({ filter: /.*/, namespace: 'inline-dataurl' }, (args) => ({
			contents: readFileSync(args.pluginData.file),
			loader: 'dataurl',
		}));
	},
};

const shared = {
	bundle: true,
	// Module comments name files relative to this directory, wherever the build is run from.
	absWorkingDir: repoRoot,
	platform: 'browser',
	target: ['chrome120'],
	sourcemap: false,
	minify: true,
	legalComments: 'none',
	jsx: 'automatic',
	plugins: [rawTextPlugin, inlineDataUrlPlugin],
	define: { 'process.env.NODE_ENV': '"production"', 'globalThis.__PLUTO_STORE__': String(store) },
};

await Promise.all([
	esbuild.build({
		...shared,
		entryPoints: [resolve(extDir, 'src/background.ts')],
		outfile: resolve(distDir, 'background.js'),
		format: 'esm',
	}),
	esbuild.build({
		...shared,
		entryPoints: [resolve(extDir, 'src/pageRunnerMain.ts')],
		outfile: resolve(distDir, 'pageRunner.js'),
		format: 'iife',
	}),
	// Declared for every web page in manifest.json; idle until a text box gets focus (src/inlineBoot.ts).
	esbuild.build({
		...shared,
		entryPoints: [resolve(extDir, 'src/inlineContent.ts')],
		outfile: resolve(distDir, 'inline.js'),
		format: 'iife',
	}),
	// The in-page list frame (web-accessible; framed by the inline content script next to the focused box).
	esbuild.build({
		...shared,
		entryPoints: [resolve(extDir, 'src/dropdown/main.ts')],
		outfile: resolve(distDir, 'inline-dropdown.js'),
		format: 'esm',
	}),
	// The save prompt frame (web-accessible; framed by the inline content script after a save on a creator form).
	esbuild.build({
		...shared,
		entryPoints: [resolve(extDir, 'src/savePrompt/main.ts')],
		outfile: resolve(distDir, 'inline-save.js'),
		format: 'esm',
	}),
	// Popup and side panel share one React/UI chunk via ESM code splitting; each entry also emits its CSS bundle.
	esbuild.build({
		...shared,
		entryPoints: {
			popup: resolve(extDir, 'src/popup/main.tsx'),
			sidepanel: resolve(extDir, 'src/sidepanel/main.tsx'),
		},
		outdir: distDir,
		format: 'esm',
		splitting: true,
		chunkNames: 'chunks/[name]-[hash]',
	}),
]);

const manifest = JSON.parse(readFileSync(resolve(extDir, 'manifest.json'), 'utf8'));
writeFileSync(resolve(distDir, 'manifest.json'), `${JSON.stringify(store ? storeManifest(manifest) : manifest, null, 2)}\n`);
cpSync(resolve(extDir, '_locales'), resolve(distDir, '_locales'), { recursive: true });
const missingLocales = LOCALE_FILES.filter((file) => !existsSync(resolve(distDir, file)));
if (missingLocales.length > 0) {
	console.error(`[pluto-extension] dist is missing ${missingLocales.join(', ')}`);
	process.exit(1);
}
cpSync(resolve(extDir, 'src/popup/popup.html'), resolve(distDir, 'popup.html'));
cpSync(resolve(extDir, 'src/sidepanel/sidepanel.html'), resolve(distDir, 'sidepanel.html'));
cpSync(resolve(extDir, 'src/dropdown/inline-dropdown.html'), resolve(distDir, 'inline-dropdown.html'));
cpSync(resolve(extDir, 'src/savePrompt/inline-save.html'), resolve(distDir, 'inline-save.html'));
cpSync(resolve(extDir, 'src/ui/fonts.css'), resolve(distDir, 'fonts.css'));

// Subset Pretendard (KS X 1001, 3 weights) + Latin-only Manrope wordmark, with licences.
const subsetFonts = [
	'Pretendard-Regular.subset.woff2',
	'Pretendard-SemiBold.subset.woff2',
	'Pretendard-Bold.subset.woff2',
];
const missingFonts = subsetFonts.filter((file) => !existsSync(resolve(extDir, 'fonts', file)));
if (missingFonts.length > 0) {
	console.error(`[pluto-extension] missing extension/fonts: ${missingFonts.join(', ')}`);
	process.exit(1);
}
for (const font of subsetFonts) {
	cpSync(resolve(extDir, 'fonts', font), resolve(fontsOutDir, font));
}
cpSync(resolve(extDir, 'fonts/Manrope-ExtraBold-latin.woff2'), resolve(fontsOutDir, 'Manrope-ExtraBold-latin.woff2'));
cpSync(resolve(extDir, 'fonts/Pretendard-LICENSE.txt'), resolve(fontsOutDir, 'Pretendard-LICENSE.txt'));
cpSync(resolve(extDir, 'fonts/Manrope-OFL.txt'), resolve(fontsOutDir, 'Manrope-OFL.txt'));

const noticesPath = resolve(extDir, 'THIRD_PARTY_NOTICES.txt');
if (!existsSync(noticesPath)) {
	console.error('[pluto-extension] missing extension/THIRD_PARTY_NOTICES.txt');
	process.exit(1);
}
cpSync(noticesPath, resolve(distDir, 'THIRD_PARTY_NOTICES.txt'));

const iconSizes = [16, 32, 48, 128];
const missingIcons = iconSizes.filter((size) => !existsSync(resolve(extDir, 'icons', `icon-${size}.png`)));
if (missingIcons.length > 0) {
	console.error(`[pluto-extension] missing extension/icons/icon-{${missingIcons.join(',')}}.png`);
	process.exit(1);
}
for (const size of iconSizes) {
	cpSync(resolve(extDir, 'icons', `icon-${size}.png`), resolve(iconsOutDir, `icon-${size}.png`));
}

const TEXT_OUTPUTS = new Set(['.js', '.css', '.html', '.json', '.txt']);
const leaks = readdirSync(distDir, { recursive: true, encoding: 'utf8' })
	.filter((file) => TEXT_OUTPUTS.has(extname(file)))
	.flatMap((file) => {
		const text = readFileSync(resolve(distDir, file), 'utf8');
		const found = findPathLeaks(text, { repoRoot, home: homedir() });
		return found.length > 0 ? [`${file} (${found.join(', ')})`] : [];
	});
if (leaks.length > 0) {
	console.error(`[pluto-extension] store/path leaks in the build: ${leaks.join('; ')}`);
	process.exit(1);
}

console.log(`[pluto-extension] Built MV3 ${store ? 'store ' : ''}extension into ${distDir}`);

if (zip) {
	const zipPath = resolve(extDir, `pluto-cartridge-${manifest.version}.zip`);
	rmSync(zipPath, { force: true });
	execFileSync('zip', ['-r', '-X', '-q', zipPath, '.'], { cwd: distDir, stdio: 'inherit' });
	const packed = new Set(execFileSync('unzip', ['-Z1', zipPath], { encoding: 'utf8' }).split('\n'));
	const unpacked = ['manifest.json', 'THIRD_PARTY_NOTICES.txt', ...LOCALE_FILES].filter((file) => !packed.has(file));
	if (unpacked.length > 0) {
		console.error(`[pluto-extension] ${zipPath} is missing ${unpacked.join(', ')}`);
		process.exit(1);
	}
	console.log(`[pluto-extension] Packed ${zipPath}`);
}
