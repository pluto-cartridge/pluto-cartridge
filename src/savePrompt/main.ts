/**
 * The save prompt: an extension page the inline content script frames at the viewport's top right after a save on a
 * creator form. The cartridge name, the summary and an update's target exist only here, out of the site's reach. The
 * frame lets itself in with the one-time pass in its URL, and only a real click (or Enter in its own name box) answers.
 */
import {
	changedText,
	LATER_LABEL,
	NO_ASK_LABEL,
	OPEN_LABEL,
	PausableTimer,
	PROMPT_DISMISS_MS,
	PROMPT_TITLE,
	SAVE_LABEL_TEXT,
	SAVE_NEW_LABEL,
	SAVED_HOLD_MS,
	SAVED_TEXT,
	UPDATE_LABEL,
	updateTitle,
} from '../inlineSave';
import {
	INLINE_SAVE_PORT,
	isSaveToFrame,
	parseSaveFrameHash,
	SAVE_FRAME_PAD,
	type SaveFromFrame,
	type SaveMode,
	type SaveToFrame,
} from '../inlineSaveProtocol';
import { tryPanel } from '../openVault';
import { el, moreButton } from '../dropdown/shell';
import { SAVE_CSS } from './styles';

interface SavePort {
	postMessage(message: SaveFromFrame): void;
	onMessage: { addListener(listener: (message: unknown) => void): void };
	onDisconnect: { addListener(listener: () => void): void };
}

declare const chrome: {
	runtime: { connect(info: { name: string }): SavePort };
	sidePanel?: { open(options: { windowId: number }): Promise<void> };
};

type Init = Extract<SaveToFrame, { type: 'save-init' }>;

class SavePrompt {
	private readonly card: HTMLDivElement;
	private readonly name: HTMLInputElement;
	private readonly err: HTMLDivElement;
	private readonly more: HTMLButtonElement;
	private readonly menu: HTMLDivElement;
	private readonly buttons: HTMLButtonElement[] = [];
	private timer: PausableTimer;
	private busy = false;
	private saved = false;
	private closed = false;

	constructor(
		private readonly doc: Document,
		private readonly port: SavePort,
		private readonly init: Init,
		theme: string,
	) {
		const style = doc.createElement('style');
		style.textContent = SAVE_CSS;
		doc.head.append(style);
		const root = el(doc, 'div', 'pl');
		root.dataset.theme = theme;
		this.card = el(doc, 'div', 'card');
		this.card.setAttribute('role', 'dialog');
		this.card.setAttribute('aria-label', init.update ? updateTitle(init.update.name) : PROMPT_TITLE);

		const main = el(doc, 'div', 'main');
		const head = el(doc, 'div', 'head');
		this.more = moreButton(doc);
		head.append(el(doc, 'span', 'logo'), el(doc, 'span', 'title', init.update ? updateTitle(init.update.name) : PROMPT_TITLE), this.more);

		const body = el(doc, 'div', 'body');
		this.name = el(doc, 'input', 'name');
		this.name.type = 'text';
		this.name.value = init.name;
		this.name.maxLength = 200;
		this.name.setAttribute('aria-label', '이름');
		const sum = el(doc, 'div', 'sum', init.summary);
		if (init.update) sum.append(' · ', el(doc, 'span', 'changed', changedText(init.update.changed)));
		this.err = el(doc, 'div', 'err');
		this.err.setAttribute('role', 'alert');
		this.err.hidden = true;
		body.append(this.name, sum, this.err);

		const acts = el(doc, 'div', 'acts');
		if (init.update) {
			acts.append(this.button(LATER_LABEL, '', () => this.answer({ type: 'later' })));
			acts.append(this.button(SAVE_NEW_LABEL, '', () => this.save('new')));
			acts.append(this.button(UPDATE_LABEL, 'primary', () => this.save('update')));
		} else {
			acts.append(this.button(LATER_LABEL, '', () => this.answer({ type: 'later' })));
			acts.append(this.button(SAVE_LABEL_TEXT, 'primary', () => this.save('new')));
		}
		main.append(head, body, acts);

		this.menu = el(doc, 'div', 'menu');
		this.menu.setAttribute('role', 'menu');
		const never = el(doc, 'button', '', NO_ASK_LABEL);
		never.type = 'button';
		never.setAttribute('role', 'menuitem');
		never.addEventListener('click', (event) => {
			if (event.isTrusted) this.answer({ type: 'never' });
		});
		this.menu.append(never);
		this.more.addEventListener('click', (event) => {
			if (event.isTrusted) this.toggleMenu();
		});

		const done = el(doc, 'div', 'done');
		done.setAttribute('role', 'status');
		const open = el(doc, 'button', 'open', OPEN_LABEL);
		open.type = 'button';
		open.addEventListener('click', (event) => {
			if (event.isTrusted) this.open();
		});
		done.append(el(doc, 'span', 'logo'), el(doc, 'span', '', SAVED_TEXT), el(doc, 'span', 'sep', '·'), open);

		this.card.append(main, this.menu, done);
		root.append(this.card);
		doc.body.append(root);

		this.name.addEventListener('keydown', (event) => {
			if (!event.isTrusted || event.key !== 'Enter' || event.isComposing || event.keyCode === 229) return;
			event.preventDefault();
			this.save(init.update ? 'update' : 'new');
		});
		doc.addEventListener('keydown', (event) => {
			if (!event.isTrusted || event.key !== 'Escape') return;
			if (this.menu.classList.contains('open')) this.toggleMenu(false);
			else this.answer({ type: 'close' });
		});
		doc.addEventListener('mousedown', (event) => {
			if (!event.isTrusted || !this.menu.classList.contains('open')) return;
			const target = event.target as Node;
			if (!this.menu.contains(target) && !this.more.contains(target)) this.toggleMenu(false);
		});

		this.timer = new PausableTimer(PROMPT_DISMISS_MS, () => this.answer({ type: 'close' }));
		this.card.addEventListener('pointerenter', () => this.timer.hold('hover'));
		this.card.addEventListener('pointerleave', () => this.timer.release('hover'));
		doc.addEventListener('focusin', () => this.timer.hold('focus'));
		doc.addEventListener('focusout', (event) => {
			if (!event.relatedTarget) this.timer.release('focus');
		});
		new ResizeObserver(() => this.reportSize()).observe(this.card);
		// Not only the observer: Chrome may hold frames back in a hidden cross-origin iframe, and the frame stays hidden
		// (0 high) until its first size arrives.
		setTimeout(() => this.reportSize(), 0);
	}

	saveResult(message: Extract<SaveToFrame, { type: 'saved' }>): void {
		this.timer.release('saving');
		this.busy = false;
		this.renderBusy();
		if (!message.ok) {
			this.err.textContent = message.error;
			this.err.hidden = false;
			return;
		}
		this.saved = true;
		this.timer.cancel();
		this.toggleMenu(false);
		this.card.classList.add('saved');
		this.card.setAttribute('aria-label', SAVED_TEXT);
		// Stays put while the pointer is on it, so 열기 can be reached.
		this.timer = new PausableTimer(SAVED_HOLD_MS, () => this.answer({ type: 'close' }));
		if (this.card.matches(':hover')) this.timer.hold('hover');
	}

	gone(): void {
		this.closed = true;
		this.timer.cancel();
	}

	private button(label: string, kind: string, onClick: () => void): HTMLButtonElement {
		const button = el(this.doc, 'button', `btn${kind ? ` ${kind}` : ''}`, label);
		button.type = 'button';
		button.addEventListener('click', (event) => {
			if (event.isTrusted) onClick();
		});
		this.buttons.push(button);
		return button;
	}

	private save(mode: SaveMode): void {
		if (this.busy || this.saved || this.closed) return;
		if (!this.name.value.trim() || this.name.value.length > 200) {
			this.err.textContent = '이름을 1~200자로 입력해 주세요.';
			this.err.hidden = false;
			this.name.focus();
			return;
		}
		this.busy = true;
		this.timer.hold('saving');
		this.err.hidden = true;
		this.renderBusy();
		this.port.postMessage({ type: 'save', name: this.name.value, mode });
	}

	private open(): void {
		if (this.closed) return;
		this.timer.cancel();
		void tryPanel(chrome, this.init.windowId).then((opened) => this.answer({ type: 'open', opened }));
	}

	private answer(message: SaveFromFrame): void {
		if (this.closed || (this.busy && message.type !== 'close')) return;
		this.closed = true;
		this.timer.cancel();
		this.port.postMessage(message);
	}

	private toggleMenu(open = !this.menu.classList.contains('open')): void {
		this.menu.classList.toggle('open', open);
		this.more.setAttribute('aria-expanded', String(open));
		this.reportSize();
	}

	private renderBusy(): void {
		for (const button of this.buttons) button.disabled = this.busy;
	}

	private reportSize(): void {
		if (this.closed) return;
		const menu = this.menu.classList.contains('open') ? this.menu.offsetTop + this.menu.offsetHeight + 8 : 0;
		const height = Math.ceil(Math.max(this.card.offsetHeight, menu)) + SAVE_FRAME_PAD * 2;
		this.port.postMessage({ type: 'size', height });
	}
}

function start(): void {
	const pass = parseSaveFrameHash(location.hash);
	if (!pass) return;
	const port = chrome.runtime.connect({ name: INLINE_SAVE_PORT });
	let prompt: SavePrompt | null = null;
	port.onMessage.addListener((message) => {
		if (!isSaveToFrame(message)) return;
		if (message.type === 'save-init') {
			prompt ??= new SavePrompt(document, port, message, pass.theme);
			return;
		}
		prompt?.saveResult(message);
	});
	port.onDisconnect.addListener(() => {
		prompt?.gone();
		document.body.replaceChildren();
	});
	port.postMessage({ type: 'hello', nonce: pass.nonce });
	// The pass is spent; keep it out of the frame's history.
	history.replaceState(null, '', location.pathname);
}

start();
