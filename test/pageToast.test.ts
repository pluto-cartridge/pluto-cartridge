/** The in-page result toast: auto-dismiss, hover pause, undo, escaping, one toast at a time, and the page's theme. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pageTheme, parseCssColor, type ThemeElement, type ThemeWindow } from '../src/pageTheme';
import {
	createDismissTimer,
	EXIT_ANIM_MS,
	HOST_STYLE,
	MORPH_ANIM_MS,
	mountToast,
	renderToastInnerMarkup,
	renderToastMarkup,
	TOAST_DISMISS_MS,
	toastTokens,
	TOAST_TAG,
	type PageToastSpec,
	type TimerClock,
	type ToastDocument,
	type ToastEventTarget,
	type ToastHostElement,
	type ToastShadowRoot,
} from '../src/pageToast';

function manualClock(): TimerClock & { advance(ms: number): void } {
	let now = 0;
	let nextId = 1;
	const timers = new Map<number, { at: number; fn: () => void }>();
	return {
		now: () => now,
		setTimeout(fn, ms) {
			const id = nextId++;
			timers.set(id, { at: now + ms, fn });
			return id;
		},
		clearTimeout(handle) {
			timers.delete(handle as number);
		},
		advance(ms) {
			now += ms;
			for (const [id, timer] of [...timers]) {
				if (timer.at <= now) {
					timers.delete(id);
					timer.fn();
				}
			}
		},
	};
}

class FakeTarget implements ToastEventTarget {
	private readonly listeners = new Map<string, Array<() => void>>();
	addEventListener(type: string, listener: () => void): void {
		this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
	}
	fire(type: string): void {
		for (const listener of this.listeners.get(type) ?? []) listener();
	}
}

class FakeRoot implements ToastShadowRoot {
	private html = '';
	private targets = new Map<string, FakeTarget>();
	get innerHTML(): string {
		return this.html;
	}
	set innerHTML(value: string) {
		this.html = value;
		this.targets = new Map();
	}
	querySelector(selector: string): FakeTarget | null {
		const act = /data-act="(\w+)"/.exec(selector)?.[1];
		if (!act || !this.html.includes(`data-act="${act}"`)) return null;
		const target = this.targets.get(act) ?? new FakeTarget();
		this.targets.set(act, target);
		return target;
	}
	click(act: string): void {
		this.querySelector(`[data-act="${act}"]`)?.fire('click');
	}
}

class FakeHost extends FakeTarget implements ToastHostElement {
	root = new FakeRoot();
	mode: string | null = null;
	style = '';
	constructor(private readonly doc: FakeDoc) {
		super();
	}
	setAttribute(name: string, value: string): void {
		if (name === 'style') this.style = value;
	}
	attachShadow(init: { mode: 'closed' }): FakeRoot {
		this.mode = init.mode;
		return this.root;
	}
	remove(): void {
		this.doc.hosts = this.doc.hosts.filter((host) => host !== this);
	}
}

class FakeDoc implements ToastDocument {
	hosts: FakeHost[] = [];
	created: FakeHost[] = [];
	createElement(): FakeHost {
		const host = new FakeHost(this);
		this.created.push(host);
		return host;
	}
	querySelectorAll(selector: string): FakeHost[] {
		return selector === TOAST_TAG ? [...this.hosts] : [];
	}
	documentElement = { appendChild: (node: ToastHostElement) => this.hosts.push(node as FakeHost) };
}

const SPEC: PageToastSpec = {
	title: '7칸을 채웠어요',
	detail: '한서윤 · 2칸 건너뜀',
	art: ['#2b2d5c', '#c2577a', '#f2a76b'],
	undo: true,
	footer: '등록 버튼은 직접 눌러 주세요',
};

describe('createDismissTimer', () => {
	it('fires once after the delay and holds while paused', () => {
		const clock = manualClock();
		let fired = 0;
		const timer = createDismissTimer(6_000, () => fired++, clock);
		clock.advance(4_000);
		timer.pause();
		clock.advance(60_000);
		expect(fired).toBe(0);
		timer.resume();
		clock.advance(1_999);
		expect(fired).toBe(0);
		clock.advance(1);
		expect(fired).toBe(1);
		timer.resume();
		clock.advance(10_000);
		expect(fired).toBe(1);
	});

	it('gives at least 1.5 s back after a hover near the end', () => {
		const clock = manualClock();
		let fired = 0;
		const timer = createDismissTimer(6_000, () => fired++, clock);
		clock.advance(5_900);
		timer.pause();
		timer.resume();
		clock.advance(1_400);
		expect(fired).toBe(0);
		clock.advance(100);
		expect(fired).toBe(1);
	});
});

describe('mountToast', () => {
	it('sets top-right 15px host positioning', () => {
		const doc = new FakeDoc();
		mountToast(doc, SPEC, {}, manualClock());
		const style = doc.hosts[0]?.style ?? '';
		expect(style).toContain('top: 15px !important');
		expect(style).toContain('right: 15px !important');
		expect(style).toContain('max-width: calc(100vw - 30px)');
		expect(style).not.toContain('bottom:');
	});

	it('shows in a closed shadow root and dismisses itself', () => {
		const doc = new FakeDoc();
		const clock = manualClock();
		mountToast(doc, SPEC, {}, clock);
		expect(doc.hosts).toHaveLength(1);
		const host = doc.hosts[0];
		expect(host?.mode).toBe('closed');
		expect(host?.style).toBe(HOST_STYLE);
		expect(host?.root.innerHTML).toContain('7칸을 채웠어요');
		expect(host?.root.innerHTML).toContain('되돌리기');
		clock.advance(TOAST_DISMISS_MS);
		expect(doc.hosts).toHaveLength(0);
	});

	it('stays while hovered and leaves after the pointer does', () => {
		const doc = new FakeDoc();
		const clock = manualClock();
		mountToast(doc, SPEC, {}, clock);
		const host = doc.hosts[0] as FakeHost;
		clock.advance(3_000);
		host.fire('mouseenter');
		clock.advance(30_000);
		expect(doc.hosts).toHaveLength(1);
		host.fire('mouseleave');
		clock.advance(3_000);
		expect(doc.hosts).toHaveLength(0);
	});

	it('undoes through the page hook, says so, then leaves sooner', () => {
		const doc = new FakeDoc();
		const clock = manualClock();
		let undone = 0;
		mountToast(doc, SPEC, { onUndo: () => ({ fields: ++undone && 7, lorebook: 'none' }) }, clock);
		const host = doc.hosts[0] as FakeHost;
		host.root.click('undo');
		expect(undone).toBe(1);
		expect(host.root.innerHTML).toContain('되돌렸어요');
		expect(host.root.innerHTML).toContain('7칸을 채우기 전으로 돌려놨어요');
		expect(host.root.innerHTML).not.toContain('data-act="undo"');
		clock.advance(2_500);
		expect(doc.hosts).toHaveLength(0);
	});

	it('closes from the x and replaces an earlier toast', () => {
		const doc = new FakeDoc();
		const clock = manualClock();
		mountToast(doc, SPEC, {}, clock);
		mountToast(doc, { ...SPEC, title: '보관함에 담았어요', undo: false }, {}, clock);
		expect(doc.hosts).toHaveLength(1);
		const host = doc.hosts[0] as FakeHost;
		expect(host.root.innerHTML).toContain('보관함에 담았어요');
		expect(host.root.innerHTML).not.toContain('data-act="undo"');
		host.root.click('close');
		expect(doc.hosts).toHaveLength(0);
	});
});

describe('renderToastMarkup', () => {
	it('escapes every caller string', () => {
		const html = renderToastMarkup({ ...SPEC, title: '<img src=x onerror=alert(1)>', detail: '"a" & \'b\'', art: null });
		expect(html).not.toContain('<img');
		expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
		expect(html).toContain('&quot;a&quot; &amp; &#39;b&#39;');
	});
});

class FakeElement implements ThemeElement {
	constructor(
		readonly backgroundColor: string,
		readonly parentElement: FakeElement | null = null,
	) {}
}

/** A page: `<html>` > `<body>` > an element under the toast's corner (null when nothing is there). */
function fakePage(colors: { html: string; body: string; corner?: string | null }): ThemeWindow & { probed: Array<[number, number]> } {
	const html = new FakeElement(colors.html);
	const body = new FakeElement(colors.body, html);
	const corner = colors.corner === undefined || colors.corner === null ? null : new FakeElement(colors.corner, body);
	const probed: Array<[number, number]> = [];
	return {
		probed,
		innerWidth: 1200,
		innerHeight: 800,
		document: {
			body,
			documentElement: html,
			elementFromPoint(x, y) {
				probed.push([x, y]);
				return corner;
			},
		},
		getComputedStyle: (element) => ({ backgroundColor: (element as FakeElement).backgroundColor }),
	};
}

const CLEAR = 'rgba(0, 0, 0, 0)';

/** The OS says dark (or light); the toast must not care. */
function stubOsScheme(dark: boolean) {
	const matchMedia = vi.fn((query: string) => ({ matches: dark && query.includes('dark'), media: query }));
	vi.stubGlobal('matchMedia', matchMedia);
	return matchMedia;
}

function themeOf(doc: FakeDoc): string | undefined {
	return /class="card" data-theme="(\w+)"/.exec(doc.hosts[0]?.root.innerHTML ?? '')?.[1];
}

describe('page theme', () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it('gives a white page a light toast even when the OS is dark', () => {
		const matchMedia = stubOsScheme(true);
		const page = fakePage({ html: CLEAR, body: 'rgb(255, 255, 255)', corner: CLEAR });
		const doc = new FakeDoc();
		mountToast(doc, SPEC, { theme: () => pageTheme(page) }, manualClock());
		expect(themeOf(doc)).toBe('light');
		expect(page.probed).toEqual([[1025, 55]]);
		expect(matchMedia).not.toHaveBeenCalled();
	});

	it('gives a #111 page a dark toast even when the OS is light', () => {
		stubOsScheme(false);
		const doc = new FakeDoc();
		mountToast(doc, SPEC, { theme: () => pageTheme(fakePage({ html: CLEAR, body: 'rgb(17, 17, 17)' })) }, manualClock());
		expect(themeOf(doc)).toBe('dark');
	});

	it('reads the root element when the body is transparent', () => {
		expect(pageTheme(fakePage({ html: 'rgb(17, 17, 17)', body: CLEAR }))).toBe('dark');
		expect(pageTheme(fakePage({ html: 'rgb(17, 17, 17)', body: CLEAR, corner: CLEAR }))).toBe('dark');
	});

	it('prefers what sits under the corner, skips see-through layers, and defaults to white', () => {
		expect(pageTheme(fakePage({ html: CLEAR, body: 'rgb(255, 255, 255)', corner: 'rgb(30, 30, 30)' }))).toBe('dark');
		expect(pageTheme(fakePage({ html: CLEAR, body: 'rgb(255, 255, 255)', corner: 'rgba(0, 0, 0, 0.4)' }))).toBe('light');
		expect(pageTheme(fakePage({ html: CLEAR, body: CLEAR }))).toBe('light');
		expect(pageTheme(fakePage({ html: CLEAR, body: 'rgb(17 17 17 / 90%)' }))).toBe('dark');
	});

	it('keeps the theme on the undo result', () => {
		const doc = new FakeDoc();
		const theme = vi.fn(() => pageTheme(fakePage({ html: CLEAR, body: 'rgb(17, 17, 17)' })));
		mountToast(doc, SPEC, { onUndo: () => ({ fields: 3, lorebook: 'none' }), theme }, manualClock());
		(doc.hosts[0] as FakeHost).root.click('undo');
		expect(doc.hosts[0]?.root.innerHTML).toContain('되돌렸어요');
		expect(themeOf(doc)).toBe('dark');
		expect(theme).toHaveBeenCalledTimes(1);
	});

	// Vitest blanks CSS imports, so the token rewrite is checked on tokens.css's shape here and on the build output.
	it('styles from data-theme, never from the OS colour scheme', () => {
		const css = toastTokens(':root { --bg: #fff; }\n@media (prefers-color-scheme: dark) {\n\t:root {\n\t\t--bg: #151515;\n\t}\n}\n');
		expect(css).not.toContain('prefers-color-scheme');
		expect(css).toContain(".card[data-theme='dark'] {");
		const markup = renderToastMarkup(SPEC, 'dark');
		expect(markup).not.toContain('prefers-color-scheme');
		expect(markup).toContain(".card[data-theme='dark'] { color-scheme: dark; }");
		expect(markup).toContain('data-theme="dark"');
	});

	it('parses the colour forms getComputedStyle returns', () => {
		expect(parseCssColor('rgb(17, 17, 17)')).toEqual([17, 17, 17, 1]);
		expect(parseCssColor('rgba(0, 0, 0, 0)')).toEqual([0, 0, 0, 0]);
		expect(parseCssColor('rgb(17 17 17 / 0.9)')).toEqual([17, 17, 17, 0.9]);
		expect(parseCssColor('transparent')).toEqual([0, 0, 0, 0]);
		expect(parseCssColor('oklch(0.2 0 0)')).toBeNull();
	});

	it('renders the full-color Pluto logo data URL without img tags and includes ttl hover-pause & reduced-motion CSS', () => {
		const html = renderToastMarkup(SPEC, 'dark');
		expect(html).not.toContain('<img');
		expect(html).toContain('data:image/png;base64,');
		expect(html).toContain('.ttl-bar');
		expect(html).toContain('.card:hover .ttl-bar { animation-play-state: paused; }');
		expect(html).toContain('@media (prefers-reduced-motion: reduce)');
		const innerUndone = renderToastInnerMarkup({ ...SPEC, title: '되돌렸어요', detail: '복원 완료', undo: false }, { undone: true });
		expect(innerUndone).toContain('class="done-mark"');
		expect(innerUndone).not.toContain('<img');
	});
});

describe('top-right popover FLIP morph & slideout motion', () => {
	function fakeDomCardDoc() {
		const classes = new Set<string>();
		const cardListeners = new Map<string, Array<(ev?: unknown) => void>>();
		const styleProps = new Map<string, string>();
		let cardHtml = '';
		const cardEl = {
			classList: {
				add: (...tokens: string[]) => tokens.forEach((t) => classes.add(t)),
				remove: (...tokens: string[]) => tokens.forEach((t) => classes.delete(t)),
			},
			style: {
				height: '',
				setProperty: (name: string, val: string) => styleProps.set(name, val),
			},
			get innerHTML() {
				return cardHtml;
			},
			set innerHTML(v: string) {
				cardHtml = v;
				root.syncInner(v);
			},
			offsetHeight: 0,
			getBoundingClientRect: () => ({ height: classes.has('is-swapped') || cardHtml.includes('done-mark') ? 88 : 138 }),
			addEventListener: (type: string, fn: (ev?: unknown) => void) => {
				cardListeners.set(type, [...(cardListeners.get(type) ?? []), fn]);
			},
		};
		const targets = new Map<string, FakeTarget>();
		let fullHtml = '';
		const root: ToastShadowRoot & { syncInner(v: string): void; click(act: string): void } = {
			get innerHTML() {
				return fullHtml;
			},
			set innerHTML(v: string) {
				fullHtml = v;
				targets.clear();
			},
			syncInner(v: string) {
				fullHtml = v;
				targets.clear();
			},
			querySelector(selector: string): ToastEventTarget | null {
				if (selector === '.card') return cardEl;
				const act = /data-act="(\w+)"/.exec(selector)?.[1];
				if (!act || !fullHtml.includes(`data-act="${act}"`)) return null;
				const t = targets.get(act) ?? new FakeTarget();
				targets.set(act, t);
				return t;
			},
			click(act: string) {
				targets.get(act)?.fire('click');
			},
		};
		const hosts: ToastHostElement[] = [];
		const host: ToastHostElement = {
			addEventListener: () => {},
			setAttribute: () => {},
			attachShadow: () => root,
			remove: () => {
				const idx = hosts.indexOf(host);
				if (idx >= 0) hosts.splice(idx, 1);
			},
		};
		const doc: ToastDocument = {
			createElement: () => host,
			querySelectorAll: () => hosts,
			documentElement: { appendChild: (n) => hosts.push(n) },
		};
		return { doc, root, hosts, classes, styleProps, getCardHtml: () => cardHtml };
	}

	it('delays removal by EXIT_ANIM_MS while adding .is-leaving on close', () => {
		const env = fakeDomCardDoc();
		const clock = manualClock();
		mountToast(env.doc, SPEC, {}, clock);
		expect(env.hosts).toHaveLength(1);
		env.root.click('close');
		expect(env.classes.has('is-leaving')).toBe(true);
		expect(env.hosts).toHaveLength(1);
		clock.advance(EXIT_ANIM_MS - 1);
		expect(env.hosts).toHaveLength(1);
		clock.advance(1);
		expect(env.hosts).toHaveLength(0);
	});

	it('performs in-place FLIP morph with .is-flash and .done-mark on undo', () => {
		const env = fakeDomCardDoc();
		const clock = manualClock();
		mountToast(env.doc, SPEC, { onUndo: () => ({ fields: 5, lorebook: 'none' }) }, clock);
		env.root.click('undo');
		expect(env.classes.has('is-morphing')).toBe(true);
		expect(env.classes.has('is-swapped')).toBe(true);
		expect(env.styleProps.get('--ttl-ms')).toBe('2500ms');
		expect(env.getCardHtml()).toContain('class="done-mark"');
		expect(env.getCardHtml()).toContain('5칸을 채우기 전으로 돌려놨어요');
		clock.advance(MORPH_ANIM_MS + 40);
		expect(env.classes.has('is-morphing')).toBe(false);
		expect(env.classes.has('is-flash')).toBe(true);
		clock.advance(620);
		expect(env.classes.has('is-flash')).toBe(false);
		clock.advance(2_000);
		expect(env.classes.has('is-leaving')).toBe(true);
		clock.advance(EXIT_ANIM_MS);
		expect(env.hosts).toHaveLength(0);
	});
});

describe('top-layer popover anchoring & UA style reset', () => {
	it('resets UA [popover] margin/padding/border/background on HOST_STYLE and renders :host::backdrop rule', () => {
		expect(HOST_STYLE).toContain('inset: auto !important');
		expect(HOST_STYLE).toContain('margin: 0 !important');
		expect(HOST_STYLE).toContain('padding: 0 !important');
		expect(HOST_STYLE).toContain('border: 0 !important');
		expect(HOST_STYLE).toContain('background: transparent !important');
		expect(HOST_STYLE).not.toContain('bottom:');
		expect(renderToastMarkup(SPEC, 'light')).toContain(':host::backdrop { display: none; }');
	});

	it('promotes toast to manual Top-Layer inside open <dialog> when present and calls hidePopover before remove', () => {
		const events: string[] = [];
		const dialogHosts: ToastHostElement[] = [];
		const openDialog = {
			appendChild: (node: ToastHostElement) => dialogHosts.push(node),
		};
		let popOpen = false;
		const root = new FakeRoot();
		const host: ToastHostElement & {
			popover?: string;
			attrs: Map<string, string>;
			getAttribute(n: string): string | null;
			matches(s: string): boolean;
			showPopover(): void;
			hidePopover(): void;
		} = {
			popover: '',
			attrs: new Map<string, string>(),
			addEventListener: () => undefined,
			setAttribute: (name: string, val: string) => {
				host.attrs.set(name, val);
			},
			getAttribute: (name: string) => host.attrs.get(name) ?? null,
			attachShadow: () => root,
			matches: (sel: string) => (sel === ':popover-open' ? popOpen : false),
			showPopover: () => {
				popOpen = true;
				events.push('showPopover');
			},
			hidePopover: () => {
				popOpen = false;
				events.push('hidePopover');
			},
			remove: () => {
				events.push('remove');
			},
		};
		const docHosts: ToastHostElement[] = [];
		const doc: ToastDocument = {
			createElement: () => host,
			querySelectorAll: (sel: string) => (sel === 'dialog[open]' ? [openDialog] : docHosts) as never,
			documentElement: { appendChild: (n) => docHosts.push(n) },
		};
		const mounted = mountToast(doc, SPEC, {}, manualClock());
		expect(dialogHosts).toHaveLength(1);
		expect(docHosts).toHaveLength(0);
		expect(host.attrs.get('popover')).toBe('manual');
		expect(events).toEqual(['showPopover']);
		mounted.dismiss();
		expect(events).toEqual(['showPopover', 'hidePopover', 'remove']);
	});
});
