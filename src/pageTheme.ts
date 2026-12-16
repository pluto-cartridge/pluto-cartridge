/**
 * Light or dark for the in-page toast, from what the page paints where the toast sits, never from the OS setting: a
 * dark-mode Mac on a white site gets a light toast. The popup and side panel are browser chrome and keep the OS theme.
 */
export type ToastTheme = 'light' | 'dark';

export interface ThemeElement {
	parentElement: ThemeElement | null;
}

/** The page surface the probe reads; a browser Window satisfies it. */
export interface ThemeWindow {
	innerWidth: number;
	innerHeight: number;
	document: {
		body: ThemeElement | null;
		documentElement: ThemeElement | null;
		elementFromPoint(x: number, y: number): ThemeElement | null;
	};
	getComputedStyle(element: ThemeElement): { backgroundColor: string };
}

type Rgba = [number, number, number, number];

/** A point inside the popover card (fixed 15 px from the top-right corner, 320 px wide). */
const PROBE_FROM_RIGHT = 175;
const PROBE_FROM_TOP = 55;
const OPAQUE_ALPHA = 0.5;
const WHITE: Rgba = [255, 255, 255, 1];

/** A computed `rgb()`/`rgba()` colour (comma or space syntax) or `transparent`; null for anything else. */
export function parseCssColor(value: string): Rgba | null {
	const text = value.trim().toLowerCase();
	if (text === 'transparent') return [0, 0, 0, 0];
	const match = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)\s*(?:[,/]\s*([\d.]+)(%?))?\s*\)$/.exec(text);
	if (!match) return null;
	const alpha = match[4] === undefined ? 1 : Number(match[4]) / (match[5] ? 100 : 1);
	return [Number(match[1]), Number(match[2]), Number(match[3]), alpha];
}

/** WCAG relative luminance, 0 (black) to 1 (white). */
export function relativeLuminance([r, g, b]: Rgba): number {
	const channel = (value: number) => {
		const c = value / 255;
		return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	};
	return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

function opaqueBackground(win: ThemeWindow, element: ThemeElement): Rgba | null {
	const color = parseCssColor(win.getComputedStyle(element).backgroundColor);
	return color && color[3] > OPAQUE_ALPHA ? color : null;
}

/** The first opaque background from `start` up through its ancestors. */
function backgroundUnder(win: ThemeWindow, start: ThemeElement | null): Rgba | null {
	for (let element = start; element; element = element.parentElement) {
		const color = opaqueBackground(win, element);
		if (color) return color;
	}
	return null;
}

/**
 * What the popover sits on: the element under its top-right corner and that element's ancestors, else the body, else
 * the root element, else white. A light background (luminance over 0.5) gets the light popover.
 */
export function pageTheme(win: ThemeWindow): ToastTheme {
	const doc = win.document;
	const corner = doc.elementFromPoint(win.innerWidth - PROBE_FROM_RIGHT, PROBE_FROM_TOP);
	const color =
		backgroundUnder(win, corner) ??
		(doc.body ? opaqueBackground(win, doc.body) : null) ??
		(doc.documentElement ? opaqueBackground(win, doc.documentElement) : null) ??
		WHITE;
	return relativeLuminance(color) > 0.5 ? 'light' : 'dark';
}

/** The theme of what an element sits on: its own background or its nearest opaque ancestor's, else the page's. */
export function elementTheme(win: ThemeWindow, element: ThemeElement): ToastTheme {
	const doc = win.document;
	const color =
		backgroundUnder(win, element) ??
		(doc.body ? opaqueBackground(win, doc.body) : null) ??
		(doc.documentElement ? opaqueBackground(win, doc.documentElement) : null) ??
		WHITE;
	return relativeLuminance(color) > 0.5 ? 'light' : 'dark';
}
