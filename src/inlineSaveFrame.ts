/**
 * The page side of the save prompt: staging after the site's save press, telling the background when to ask, and the
 * prompt's frame at the viewport's top right. The frame is an extension page in the float layer's closed shadow root;
 * the page's DOM holds only an iframe whose address is a one-time pass. Nothing here learns a cartridge.
 */
import type { ElementLike } from './domEngine';
import type { FloatLayers } from './inlineDom';
import { COMMIT_DELAY_MS, COMMIT_POLL_MS, stageFromEvent, type StageEvent } from './inlineSave';
import { INLINE_SAVE_PAGE, saveFrameHash, type SaveFromPage } from './inlineSaveProtocol';
import type { ToastTheme } from './pageTheme';
import type { ExtensionCartridgeImportPayload } from './types';

/** How long the frame's slide out takes before it is removed. */
const EXIT_MS = 160;

/** Where the stager listens: the page's document (capture phase). */
export interface StagerTarget {
	addEventListener(type: 'click' | 'keydown', listener: (event: Event) => void, options: AddEventListenerOptions): void;
}

export interface StagerDeps {
	doc: StagerTarget;
	/** The recognised form's boxes now (empty: no creator form on the page). */
	boxes(): Array<{ isConnected: boolean }>;
	/** A box whose Enter adds a tag chip. */
	isChipBox(el: ElementLike): boolean;
	/** Reads the form (snapshotPage); null when there is nothing to keep, or it is what a Fill just wrote. */
	snapshot(): ExtensionCartridgeImportPayload | null;
	post(message: SaveFromPage): void;
	signal: AbortSignal;
	now?(): number;
}

/**
 * Listens (capture phase, passively: it never prevents or stops anything) for the site's save press on a recognised
 * form, stages what the form holds, and asks once the form goes away or `COMMIT_DELAY_MS` passed. A full navigation
 * ends this page first; the background then asks on the next page.
 */
export class SaveStager {
	private poll: ReturnType<typeof setInterval> | null = null;

	constructor(private readonly deps: StagerDeps) {
		const listen = (type: 'click' | 'keydown') =>
			deps.doc.addEventListener(type, (event) => this.onEvent(event), { capture: true, passive: true, signal: deps.signal });
		listen('click');
		listen('keydown');
		deps.signal.addEventListener('abort', () => this.clear());
	}

	private now(): number {
		return this.deps.now?.() ?? performance.now();
	}

	private onEvent(event: Event): void {
		const staged = stageFromEvent(event as unknown as StageEvent, {
			recognised: () => this.deps.boxes().length > 0,
			isChipBox: (el) => this.deps.isChipBox(el),
			snapshot: () => this.deps.snapshot(),
			stage: (payload) => this.deps.post({ type: 'save-stage', payload }),
		});
		if (staged) this.arm();
	}

	private arm(): void {
		this.clear();
		const anchors = this.deps.boxes();
		const started = this.now();
		this.poll = setInterval(() => {
			const detached = anchors.length > 0 && anchors.every((box) => !box.isConnected);
			if (detached || this.now() - started >= COMMIT_DELAY_MS) {
				this.clear();
				this.deps.post({ type: 'save-commit' });
			}
		}, COMMIT_POLL_MS);
	}

	private clear(): void {
		if (this.poll) clearInterval(this.poll);
		this.poll = null;
	}
}

export interface SaveFrameHost {
	url(path: string): string;
}

/** The prompt's frame: shown once it reports its height, slid away on close. */
export class SavePromptFrame {
	private readonly iframe: HTMLIFrameElement;
	private closed = false;

	constructor(
		layers: FloatLayers,
		readonly id: number,
		nonce: string,
		theme: ToastTheme,
		host: SaveFrameHost,
	) {
		const iframe = layers.toast.ownerDocument.createElement('iframe');
		iframe.className = 'save-frame';
		iframe.title = 'Pluto Cartridge';
		iframe.setAttribute('allowtransparency', 'true');
		iframe.src = `${host.url(INLINE_SAVE_PAGE)}${saveFrameHash(nonce, theme)}`;
		layers.toast.append(iframe);
		this.iframe = iframe;
	}

	resize(height: number): void {
		if (this.closed) return;
		this.iframe.style.height = `${height}px`;
		this.iframe.classList.add('shown');
	}

	owns(node: unknown): boolean {
		return node === this.iframe;
	}

	close(immediate = false): void {
		if (this.closed) return;
		this.closed = true;
		const iframe = this.iframe;
		if (immediate) {
			iframe.remove();
			return;
		}
		iframe.classList.add('out');
		setTimeout(() => iframe.remove(), EXIT_MS);
	}
}
