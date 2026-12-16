/**
 * The toast at the bottom centre: the logo, a line (「<name> · N칸 채웠어요」 after a Fill, or the note that the icon
 * was turned off here), a coral line when boxes were cut, and 되돌리기. It stays 5 s with a shrinking bar (hover
 * holds it). Undo morphs it in place into its short done line, which stays 1.6 s. Its text never wraps; a long name
 * ends in an ellipsis. The name is set as text, never as markup.
 */
import type { FloatLayers } from './inlineDom';
import { createDismissTimer, type DismissTimer } from './pageToast';

export const TOAST_TTL_MS = 5_000;
export const UNDONE_HOLD_MS = 1_600;
const EXIT_MS = 180;
const MORPH_MS = 120;
export const UNDONE_TEXT = '되돌렸어요';
export const PAUSED_TEXT = '이 사이트에서 아이콘을 껐어요';
export const RESUMED_TEXT = '아이콘을 다시 켰어요';

export function filledText(count: number): string {
	return ` · ${count}칸 채웠어요`;
}

export function cutText(count: number): string {
	return `${count}칸은 글자 수 제한에서 잘렸어요`;
}

export interface InlineToastSpec {
	/** The bold start of the line (the chosen cartridge's name), cut with an ellipsis when long; null for none. */
	lead: string | null;
	text: string;
	/** The coral second line, or null. */
	warn: string | null;
	/** What the toast says after 되돌리기 worked. */
	undoneText: string;
	/** Runs the undo; true when something was put back. Null when there is nothing to undo: no 되돌리기. */
	undo: (() => Promise<boolean>) | null;
	/** The toast left (timed out, undone or replaced). */
	gone(): void;
}

interface Shown {
	el: HTMLElement;
	timer: DismissTimer;
	spec: InlineToastSpec;
	leaving: boolean;
}

export class InlineToast {
	private shown: Shown | null = null;

	show(layers: FloatLayers, spec: InlineToastSpec): void {
		this.dismiss(true);
		const doc = layers.toast.ownerDocument;
		const el = doc.createElement('div');
		el.className = 'toast';
		el.setAttribute('role', 'status');
		el.style.setProperty('--ttl', `${TOAST_TTL_MS}ms`);

		const logo = doc.createElement('span');
		logo.className = 'logo';
		logo.setAttribute('aria-hidden', 'true');

		const txt = doc.createElement('span');
		txt.className = 'txt';
		const before = doc.createElement('span');
		before.className = 'swap a';
		const line = doc.createElement('span');
		line.className = 'line';
		if (spec.lead !== null) {
			const name = doc.createElement('span');
			name.className = 'nm';
			name.textContent = spec.lead;
			line.append(name);
		}
		const rest = doc.createElement('span');
		rest.className = 'rest';
		rest.textContent = spec.text;
		line.append(rest);
		before.append(line);
		if (spec.warn !== null) {
			const warn = doc.createElement('span');
			warn.className = 'warn';
			warn.textContent = spec.warn;
			before.append(warn);
		}
		const after = doc.createElement('span');
		after.className = 'swap b';
		after.textContent = spec.undoneText;
		txt.append(before, after);

		const undo = doc.createElement('button');
		undo.type = 'button';
		undo.className = 'undo';
		undo.textContent = '되돌리기';

		const bar = doc.createElement('span');
		bar.className = 'bar';
		bar.setAttribute('aria-hidden', 'true');

		const undoRun = spec.undo;
		el.append(logo, txt, ...(undoRun ? [undo] : []), bar);
		layers.toast.append(el);

		const timer = createDismissTimer(TOAST_TTL_MS, () => this.dismiss());
		const shown: Shown = { el, timer, spec, leaving: false };
		this.shown = shown;
		// Pressing 되돌리기 leaves the caret where the creator was typing.
		undo.addEventListener('mousedown', (event) => {
			if (event.isTrusted) event.preventDefault();
		});
		el.addEventListener('pointerenter', () => timer.pause());
		el.addEventListener('pointerleave', () => timer.resume());
		undo.addEventListener('click', (event) => {
			if (!event.isTrusted || this.shown !== shown || undo.disabled || !undoRun) return;
			undo.disabled = true;
			timer.pause();
			void undoRun().then(
				(restored) => {
					if (this.shown !== shown) return;
					if (!restored) {
						this.dismiss();
						return;
					}
					this.morph(shown, txt, after);
				},
				() => this.dismiss(),
			);
		});
	}

	/** Takes the toast away: with its exit motion, or at once when another one replaces it. */
	dismiss(immediate = false): void {
		const shown = this.shown;
		if (!shown || shown.leaving) return;
		shown.leaving = true;
		this.shown = null;
		shown.timer.cancel();
		shown.spec.gone();
		if (immediate) {
			shown.el.remove();
			return;
		}
		shown.el.classList.add('out');
		setTimeout(() => shown.el.remove(), EXIT_MS);
	}

	private morph(shown: Shown, txt: HTMLElement, after: HTMLElement): void {
		// Hold the text box at its size, then let it ease to the short line while the button folds away.
		txt.style.width = `${txt.offsetWidth}px`;
		txt.style.height = `${txt.offsetHeight}px`;
		const width = after.scrollWidth;
		const height = after.offsetHeight;
		shown.el.classList.add('done');
		void txt.offsetWidth;
		txt.style.transition = `width ${MORPH_MS}ms cubic-bezier(0.61, 1, 0.88, 1), height ${MORPH_MS}ms cubic-bezier(0.61, 1, 0.88, 1)`;
		txt.style.width = `${width}px`;
		txt.style.height = `${height}px`;
		shown.timer.restart(UNDONE_HOLD_MS);
	}
}
