/**
 * What a Fill and an undo look like on the page's own boxes: amber flashes one box after another, coral on a box the
 * Fill cut (with its 「N자에서 잘림」 label), new tag chips popping in, and a neutral flash on what undo put back. The
 * flashes are Web Animations on the boxes, so nothing of the page's styling is left behind when they end.
 */
import type { FloatLayers } from './inlineDom';
import type { ToastTheme } from './pageTheme';

export const FILL_STAGGER_MS = 45;
export const FILL_FLASH_MS = 900;
export const CUT_FLASH_MS = 1200;
export const CUT_LABEL_DELAY_MS = 300;
export const CHIP_STAGGER_MS = 70;
const CHIP_POP_MS = 220;
const UNDO_FLASH_MS = 600;

const AMBER = '245 165 36';
const CORAL: Record<ToastTheme, string> = { dark: '232 156 126', light: '184 74 39' };
const NEUTRAL: Record<ToastTheme, string> = { dark: '200 196 190', light: '120 113 105' };

export function cutLabel(limit: number): string {
	return `${limit}자에서 잘림`;
}

export interface FlashTarget {
	el: Element;
	cutAt: number | null;
}

/** When each box's flash starts: in form order, 45 ms apart. */
export function flashDelays(count: number): number[] {
	return Array.from({ length: count }, (_, index) => index * FILL_STAGGER_MS);
}

/** When each chip pops: after the boxes, 70 ms apart. */
export function chipDelays(afterBoxes: number, count: number): number[] {
	const start = afterBoxes * FILL_STAGGER_MS;
	return Array.from({ length: count }, (_, index) => start + index * CHIP_STAGGER_MS);
}

function reducedMotion(win: Window): boolean {
	return win.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
}

function ring(el: Element, rgb: string, duration: number, delay: number): void {
	const win = el.ownerDocument.defaultView;
	if (!win || typeof (el as HTMLElement).animate !== 'function') return;
	const style = win.getComputedStyle(el);
	const shadow = style.boxShadow === 'none' ? '' : `, ${style.boxShadow}`;
	(el as HTMLElement).animate(
		[
			{ boxShadow: `0 0 0 2px rgb(${rgb} / 0.9), 0 0 0 6px rgb(${rgb} / 0.22)${shadow}`, backgroundColor: `rgb(${rgb} / 0.14)` },
			{ boxShadow: `0 0 0 2px rgb(${rgb} / 0), 0 0 0 6px rgb(${rgb} / 0)${shadow}`, backgroundColor: style.backgroundColor },
		],
		{ duration, delay, easing: 'cubic-bezier(0.61, 1, 0.88, 1)', fill: 'backwards' },
	);
}

export function flashFilled(targets: readonly FlashTarget[], chips: readonly Element[], theme: ToastTheme): void {
	const delays = flashDelays(targets.length);
	targets.forEach((target, index) => {
		if (target.cutAt === null) ring(target.el, AMBER, FILL_FLASH_MS, delays[index] ?? 0);
		else ring(target.el, CORAL[theme], CUT_FLASH_MS, delays[index] ?? 0);
	});
	const chipAt = chipDelays(targets.length, chips.length);
	chips.forEach((chip, index) => {
		const win = chip.ownerDocument.defaultView;
		if (!win || typeof (chip as HTMLElement).animate !== 'function') return;
		const frames = reducedMotion(win)
			? [{ opacity: 0 }, { opacity: 1 }]
			: [
					{ opacity: 0, transform: 'scale(0.6)' },
					{ opacity: 1, transform: 'scale(1.06)', offset: 0.6 },
					{ opacity: 1, transform: 'none' },
				];
		(chip as HTMLElement).animate(frames, { duration: CHIP_POP_MS, delay: chipAt[index] ?? 0, easing: 'ease-out', fill: 'backwards' });
	});
}

export function flashRestored(elements: readonly Element[], theme: ToastTheme): void {
	for (const el of elements) ring(el, NEUTRAL[theme], UNDO_FLASH_MS, 0);
}

/** The 「N자에서 잘림」 labels on cut boxes; they follow their box until cleared. */
export class CutLabels {
	private labels: Array<{ label: HTMLElement; el: Element }> = [];
	private frame = 0;

	constructor(private readonly win: Window) {}

	show(layers: FloatLayers, targets: readonly FlashTarget[]): void {
		this.clear();
		const delays = flashDelays(targets.length);
		targets.forEach((target, index) => {
			if (target.cutAt === null) return;
			const label = target.el.ownerDocument.createElement('div');
			label.className = 'cut';
			label.textContent = cutLabel(target.cutAt);
			label.style.animationDelay = `${(delays[index] ?? 0) + CUT_LABEL_DELAY_MS}ms`;
			layers.toast.append(label);
			this.labels.push({ label, el: target.el });
		});
		this.place();
	}

	/** Re-reads where the boxes are, next frame. */
	placeNextFrame(): void {
		if (this.frame || this.labels.length === 0) return;
		this.frame = this.win.requestAnimationFrame(() => {
			this.frame = 0;
			this.place();
		});
	}

	clear(): void {
		for (const { label } of this.labels) {
			label.classList.add('out');
			setTimeout(() => label.remove(), 180);
		}
		this.labels = [];
	}

	private place(): void {
		for (const { label, el } of this.labels) {
			const rect = el.getBoundingClientRect();
			const hidden = rect.width === 0 || rect.bottom < 0 || rect.top > this.win.innerHeight;
			label.style.visibility = hidden ? 'hidden' : 'visible';
			label.style.left = `${Math.round(rect.right - label.offsetWidth - 8)}px`;
			label.style.top = `${Math.round(rect.bottom - label.offsetHeight - 6)}px`;
		}
	}
}
