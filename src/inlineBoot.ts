/**
 * The first thing the inline content script does on every web page, and on most pages the only thing: it listens for
 * one event, a focus on a text box. Until then it reads nothing, connects to nothing and builds nothing. On that focus
 * it asks the background over a port; the background lets it in only when the icon is on and the site is not paused,
 * and sends the config. Only then does the icon's runtime start (inlineContent.ts `startInline`).
 *
 * When the background says no (the switch is off, the site is paused) the page goes quiet: no listener at all, until
 * the background sends a wake signal (the switch back on, the site resumed). A stop signal puts a running copy back to
 * that quiet state. A prompt signal (a save on the previous page waits to be offered here) connects a watching page
 * without a focus.
 */
import { isInlineToPage, type InlineConfig, type InlineFromPage, type InlineToPage } from './inlineProtocol';
import { INLINE_PROMPT_MESSAGE, INLINE_STOP_MESSAGE, isExcludedOrigin, isInlineSignalMessage, signalFor } from './inlineSites';

/** Messages held for a new port after the worker slept; more than this and the oldest moments are not worth keeping. */
const QUEUE_MAX = 50;
/** Input types a person types into; the icon's own check (`takesIcon`) is stricter. */
const TEXT_INPUT_TYPES = new Set(['', 'text', 'search', 'url', 'email', 'tel']);

export interface BootPort {
	postMessage(message: InlineFromPage): void;
	disconnect(): void;
	onMessage: { addListener(listener: (message: unknown) => void): void };
	onDisconnect: { addListener(listener: () => void): void };
}

/** The running icon's side of the port. */
export interface PagePost {
	postMessage(message: InlineFromPage): void;
}

/** What the running icon gives back to the boot. */
export interface InlineRun {
	receive(message: InlineToPage): void;
	stop(): void;
	/** True while the pause toast is up: its 되돌리기 may still bring the icon back, so a stop signal waits. */
	holdsStop(): boolean;
	disconnected?(): void;
}

export interface BootEventTarget {
	addEventListener(type: 'focusin', listener: (event: BootFocusEvent) => void, capture: boolean): void;
	removeEventListener(type: 'focusin', listener: (event: BootFocusEvent) => void, capture: boolean): void;
}

export interface BootFocusEvent {
	composedPath(): unknown[];
}

export interface BootDocument extends BootEventTarget {
	readonly activeElement: unknown;
	readonly contentType?: string;
}

export type BootSignalListener = (message: unknown, sender: { id?: string; tab?: unknown }) => void;

export interface InlineBootDeps {
	doc: BootDocument;
	/** The page's origin (location.origin). */
	origin: string;
	/** This extension's id now; empty once the extension was reloaded and this copy is left behind. */
	runtimeId(): string | undefined;
	connect(): BootPort;
	/** chrome.runtime.onMessage.addListener; returns the remover. */
	listen(listener: BootSignalListener): () => void;
	/**
	 * Starts the icon's runtime once the background sent the config; `done` when it stops by itself. Its messages go
	 * through `port`, which outlives the real port: when the worker sleeps, the next message opens a new one.
	 */
	start(port: PagePost, config: InlineConfig, done: () => void): InlineRun;
}

export type BootState = 'watching' | 'connecting' | 'running' | 'quiet' | 'gone';

export interface InlineBoot {
	state(): BootState;
	/** Takes the copy away for good (a newer copy replaced it). */
	stop(): void;
	/** Whether this copy still belongs to a live extension. */
	alive(): boolean;
}

function typeOf(el: Record<string, unknown>): string {
	const raw = el.type;
	return typeof raw === 'string' ? raw.toLowerCase() : '';
}

/** Whether a focused node is a box someone types into: a text input, a textarea or a rich-text box. */
export function isTextBox(node: unknown): boolean {
	if (typeof node !== 'object' || node === null) return false;
	const el = node as Record<string, unknown>;
	const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
	if (tag === 'TEXTAREA') return true;
	if (tag === 'INPUT') return TEXT_INPUT_TYPES.has(typeOf(el));
	return el.isContentEditable === true;
}

/** The focused element, through open shadow roots. */
export function deepActiveElement(doc: { readonly activeElement: unknown }): unknown {
	let active = doc.activeElement as { shadowRoot?: { activeElement?: unknown } | null } | null;
	while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement as typeof active;
	return active;
}

/** Pages the icon never runs on, whatever the settings: Pluto's own site and documents that are not web pages. */
export function bootSkips(origin: string, contentType: string | undefined): boolean {
	if (isExcludedOrigin(origin)) return true;
	return contentType !== undefined && contentType !== '' && !/^(text\/html|application\/xhtml\+xml)/i.test(contentType);
}

export function bootInline(deps: InlineBootDeps): InlineBoot | null {
	if (bootSkips(deps.origin, deps.doc.contentType)) return null;
	let state: BootState = 'quiet';
	let port: BootPort | null = null;
	let run: InlineRun | null = null;
	/** Non-null while the running icon has no port (the worker slept) or waits for the new port's config. */
	let queue: InlineFromPage[] | null = null;

	const onFocus = (event: BootFocusEvent) => {
		if (isTextBox(event.composedPath()[0])) connect();
	};

	const watch = () => {
		if (state !== 'quiet') return;
		state = 'watching';
		deps.doc.addEventListener('focusin', onFocus, true);
		// A box that had focus before the script ran (autofocus) counts as the first focus.
		if (isTextBox(deepActiveElement(deps.doc))) connect();
	};

	const unwatch = () => {
		deps.doc.removeEventListener('focusin', onFocus, true);
	};

	const quiet = () => {
		const current = port;
		const running = run;
		port = null;
		run = null;
		queue = null;
		if (state === 'gone') return;
		state = 'quiet';
		running?.stop();
		try {
			current?.disconnect();
		} catch {
			// Already gone with the extension context.
		}
	};

	/** Opens the port and says hello; false when the extension is gone (this copy was left behind by a reload). */
	const open = (): boolean => {
		let opened: BootPort;
		try {
			opened = deps.connect();
		} catch {
			quiet();
			state = 'gone';
			return false;
		}
		port = opened;
		opened.onMessage.addListener((message) => {
			if (port !== opened || !isInlineToPage(message)) return;
			if (run && queue === null) {
				run.receive(message);
				return;
			}
			if (message.type !== 'config') return;
			if (run) {
				// Back after the worker slept: the fresh config first, then what the icon said meanwhile.
				const held = queue ?? [];
				queue = null;
				run.receive(message);
				for (const item of held) opened.postMessage(item);
				return;
			}
			if (state !== 'connecting') return;
			state = 'running';
			run = deps.start({ postMessage: send }, message.config, quiet);
		});
		opened.onDisconnect.addListener(() => {
			if (port !== opened) return;
			// The worker went to sleep under a running icon (an open port does not keep it awake): keep the icon and
			// open a new port with its next message. Refused (the switch off, the site paused) or the extension gone: quiet.
			if (run && queue === null && deps.runtimeId()) {
				port = null;
				queue = [];
				run.disconnected?.();
				return;
			}
			quiet();
		});
		opened.postMessage({ type: 'hello' });
		return true;
	};

	/** The running icon's way out: straight down the port, or held while a new port is opened. */
	const send = (message: InlineFromPage) => {
		// Not `run`: the icon speaks while it starts (the first focus opens the list) before `run` is set.
		if (state !== 'running') return;
		if (queue === null && port) {
			port.postMessage(message);
			return;
		}
		if (queue && queue.length < QUEUE_MAX) queue.push(message);
		if (!port) open();
	};

	const connect = () => {
		if (state !== 'watching') return;
		unwatch();
		state = 'connecting';
		open();
	};

	const removeListener = deps.listen((message, sender) => {
		// Only the background speaks without a tab; pages and other scripts cannot reach this listener.
		if (sender.id !== deps.runtimeId() || sender.tab !== undefined) return;
		if (!isInlineSignalMessage(message) || !signalFor(message, deps.origin)) return;
		// The page loaded right after a save on the site: a save prompt waits for this page, focus or not.
		if (message.type === INLINE_PROMPT_MESSAGE) {
			connect();
			return;
		}
		if (message.type === INLINE_STOP_MESSAGE) {
			if (state === 'watching') {
				unwatch();
				state = 'quiet';
				return;
			}
			// Turned off from this page's own list: the pause toast is up and its 되돌리기 may still bring it back.
			if (run?.holdsStop()) return;
			quiet();
			return;
		}
		watch();
	});

	watch();

	return {
		state: () => state,
		alive: () => Boolean(deps.runtimeId()),
		stop() {
			quiet();
			unwatch();
			removeListener();
			state = 'gone';
		},
	};
}
