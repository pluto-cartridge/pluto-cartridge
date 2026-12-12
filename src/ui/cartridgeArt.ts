/**
 * Picture labels for cartridges: abstract colour fields with a generic bust, picked from the cartridge id so a
 * cartridge keeps its colours everywhere (popup, side panel, page toast). An unnamed draft gets the cream label with
 * the Pluto mark. No generated or third-party art.
 */
import markSvg from '../../assets/brand/pluto-silhouette.svg?raw';
import plutoLogoDataUrl from '../../icons/icon-128.png?inline';

/** [deep, mid, light] stops of one label. */
export type ArtPalette = readonly [string, string, string];

export const ART_PALETTES: readonly ArtPalette[] = [
	['#2b2d5c', '#c2577a', '#f2a76b'],
	['#3a2a12', '#b07a2a', '#f3d9a4'],
	['#0f3b4c', '#2c8c99', '#b8e1dd'],
	['#1d1d1f', '#5b5b60', '#c9c9cc'],
	['#1f3324', '#557a46', '#d8c99b'],
	['#3b1f2b', '#a8436b', '#f6c1c9'],
	['#1c1838', '#5b4bb0', '#d9cff7'],
];

/** The cartridge silhouette (features/disc CART_BODY) in a 300×400 box. */
export const CART_BODY_PATH = 'M22 0 H252 Q257 0 261 4 L296 39 Q300 43 300 48 V378 Q300 400 278 400 H22 Q0 400 0 378 V22 Q0 0 22 0 Z';

/** CSS mask of the Pluto mark; paint it with `background-color: currentColor`. */
export const PLUTO_MARK_MASK = `url("data:image/svg+xml,${encodeURIComponent(markSvg)}")`;

/** Full-color Pluto planet mark as an inline PNG data URL for closed shadow-root backgrounds. */
export const PLUTO_LOGO_BG = `url("${plutoLogoDataUrl}")`;

const UNNAMED = new Set(['', '이름 없는 카트리지']);

function hash(text: string): number {
	let h = 2166136261;
	for (let i = 0; i < text.length; i += 1) {
		h ^= text.charCodeAt(i);
		h = Math.imul(h, 16777619);
	}
	return h >>> 0;
}

/** The label palette for a cartridge, or null for an unnamed draft. */
export function cartridgePalette(id: string, name: string): ArtPalette | null {
	if (UNNAMED.has(name.trim())) return null;
	return ART_PALETTES[hash(id) % ART_PALETTES.length] ?? null;
}

export function artBackground(palette: ArtPalette): string {
	const [deep, mid, light] = palette;
	return `linear-gradient(165deg, ${light} 0%, ${mid} 55%, ${deep} 100%)`;
}

/** The bust drawn over a label, in a 100×100 box anchored to the bottom edge. */
export function bustSvg(palette: ArtPalette): string {
	const deep = palette[0];
	return `<svg viewBox="0 0 100 100" preserveAspectRatio="xMidYMax slice" aria-hidden="true"><circle cx="50" cy="44" r="15" fill="${deep}" opacity=".55"/><path d="M20 100c2-22 14-34 30-34s28 12 30 34z" fill="${deep}" opacity=".55"/></svg>`;
}
