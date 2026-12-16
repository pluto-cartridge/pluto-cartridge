/**
 * The list's frame in the page: an iframe of the extension's list page in the floating sheet's menu layer (inside
 * the closed shadow root), placed right-aligned under the field or above it when there is no room. The site sees an
 * element it cannot open; the rows are drawn inside the frame. The frame grows at once and shrinks after the list's
 * own 150 ms height change, so the card is never clipped.
 */
import type { FloatLayers } from './inlineDom';
import type { Rect } from './inlineGeometry';
import { LIST_FRAME_PAD, LIST_WIDTH, listPlacement, type ListSide } from './inlineList';
import { INLINE_LIST_PAGE, type InlineListSize } from './inlineProtocol';

const SHRINK_DELAY_MS = 150;
const EXIT_MS = 120;

export interface ListFrameHost {
	/** The extension URL of a packaged file. */
	url(path: string): string;
	/** The field's box on screen now. */
	box(): Rect | null;
	viewport(): { width: number; height: number };
}

export class InlineListFrame {
	private readonly iframe: HTMLIFrameElement;
	private height = 0;
	private shrinkTimer: ReturnType<typeof setTimeout> | null = null;
	private side: ListSide | null = null;
	private closed = false;

	constructor(
		layers: FloatLayers,
		nonce: string,
		private readonly host: ListFrameHost,
	) {
		const doc = layers.menu.ownerDocument;
		const iframe = doc.createElement('iframe');
		iframe.className = 'list-frame';
		iframe.title = 'Pluto Cartridge';
		iframe.setAttribute('allowtransparency', 'true');
		iframe.style.width = `${LIST_WIDTH + LIST_FRAME_PAD * 2}px`;
		iframe.style.height = '0px';
		iframe.src = `${host.url(INLINE_LIST_PAGE)}#${nonce}`;
		layers.menu.append(iframe);
		this.iframe = iframe;
	}

	/** Takes the frame's new size; returns where the list now opens when that changed. */
	resize(size: InlineListSize): ListSide | null {
		if (this.closed) return null;
		const next = size.height;
		if (this.shrinkTimer) clearTimeout(this.shrinkTimer);
		this.shrinkTimer = null;
		if (next >= this.height || this.height === 0) {
			this.height = next;
		} else {
			this.shrinkTimer = setTimeout(() => {
				this.shrinkTimer = null;
				this.height = next;
				this.place();
			}, SHRINK_DELAY_MS);
		}
		return this.place();
	}

	/** Re-reads the field's box (scroll, resize); returns where the list now opens when that changed. */
	place(): ListSide | null {
		if (this.closed || this.height === 0) return null;
		const box = this.host.box();
		if (!box) return null;
		const list = this.height - LIST_FRAME_PAD * 2;
		const placement = listPlacement({ box, viewport: this.host.viewport(), height: list });
		this.iframe.style.height = `${this.height}px`;
		this.iframe.style.left = `${placement.left - LIST_FRAME_PAD}px`;
		this.iframe.style.top = `${placement.top - LIST_FRAME_PAD}px`;
		this.iframe.classList.add('shown');
		this.iframe.classList.toggle('above', placement.above);
		if (this.side && placement.above === this.side.above && placement.room === this.side.room) return null;
		this.side = { above: placement.above, room: placement.room };
		return this.side;
	}

	owns(node: unknown): boolean {
		return node === this.iframe;
	}

	close(immediate = false): void {
		if (this.closed) return;
		this.closed = true;
		if (this.shrinkTimer) clearTimeout(this.shrinkTimer);
		const iframe = this.iframe;
		if (immediate) {
			iframe.remove();
			return;
		}
		iframe.classList.add('out');
		setTimeout(() => iframe.remove(), EXIT_MS);
	}
}
