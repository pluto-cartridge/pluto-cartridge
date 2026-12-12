/**
 * DOM harness for the extension's engine tests. workerd has no jsdom, so htmlparser2 builds a small element tree
 * that implements the engine's ElementLike/DocumentLike surface plus three behaviours a real create page has:
 *
 * - React-style controlled inputs. Each input/textarea carries an instance-level value tracker (as React's
 *   inputValueTracking does). An `input` event only commits to component state when the prototype value differs from
 *   the tracker; otherwise the next render restores the old state. A plain `el.value = x` assignment updates the
 *   tracker and is therefore lost, while the native prototype setter the engine uses is kept.
 * - Mounted tabs only. Fixture files hold every tab as `<section data-fixture-panel="id">`; `panel` keeps only the
 *   open one, as SPA create pages do.
 * - Click spies on every button, `[type=submit]`, `[role=button]`, link and form (click() calls, click events, form
 *   submit events and requestSubmit()).
 */
import { parseDocument } from 'htmlparser2';
import type { ChildNode, Element as HtmlElement } from 'domhandler';
import type { DocumentLike, ElementLike, WindowLike } from '../src/domEngine';

export class MockElement implements ElementLike {
	tagName: string;
	attrs: Map<string, string>;
	children: MockElement[] = [];
	parentElement: MockElement | null = null;
	private ownText = '';
	private rawValue = '';
	private rawChecked = false;
	private listeners = new Map<string, Array<(ev: Event) => void>>();

	constructor(tagName: string, attrs: Record<string, string> = {}) {
		this.tagName = tagName.toUpperCase();
		this.attrs = new Map(Object.entries(attrs).map(([k, v]) => [k.toLowerCase(), v]));
		this.rawValue = this.attrs.get('value') ?? '';
		this.rawChecked = this.attrs.has('checked');
	}

	get type(): string {
		return this.attrs.get('type') ?? '';
	}

	get maxLength(): number {
		const raw = this.attrs.get('maxlength');
		const n = raw ? Number(raw) : Number.NaN;
		return Number.isFinite(n) ? n : -1;
	}

	get value(): string {
		return this.rawValue;
	}

	set value(next: string) {
		this.rawValue = String(next);
	}

	get checked(): boolean {
		return this.rawChecked;
	}

	set checked(next: boolean) {
		this.rawChecked = Boolean(next);
	}

	get textContent(): string {
		return this.ownText + this.children.map((c) => c.textContent).join('');
	}

	set textContent(next: string) {
		this.ownText = next;
		this.children = [];
	}

	appendText(text: string): void {
		this.ownText += text;
		if (this.tagName === 'TEXTAREA') this.rawValue += text;
	}

	appendChild(child: MockElement): void {
		child.parentElement = this;
		this.children.push(child);
	}

	getAttribute(name: string): string | null {
		return this.attrs.get(name.toLowerCase()) ?? null;
	}

	setAttribute(name: string, value: string): void {
		this.attrs.set(name.toLowerCase(), value);
	}

	removeAttribute(name: string): void {
		this.attrs.delete(name.toLowerCase());
	}

	addEventListener(type: string, listener: (ev: Event) => void): void {
		const list = this.listeners.get(type) ?? [];
		list.push(listener);
		this.listeners.set(type, list);
	}

	dispatchEvent(event: Event): boolean {
		for (const fn of this.listeners.get(event.type) ?? []) fn(event);
		if (event.bubbles && this.parentElement) this.parentElement.dispatchEvent(event);
		return true;
	}

	click(): void {
		this.dispatchEvent(new Event('click', { bubbles: true }));
	}

	matches(selector: string): boolean {
		return splitSelectorList(selector).some((single) => matchSimpleSelector(this, single));
	}

	querySelector(selector: string): MockElement | null {
		return this.querySelectorAll(selector)[0] ?? null;
	}

	querySelectorAll(selector: string): MockElement[] {
		const out: MockElement[] = [];
		const walk = (node: MockElement) => {
			for (const child of node.children) {
				if (child.matches(selector)) out.push(child);
				walk(child);
			}
		};
		walk(this);
		return out;
	}
}

function splitSelectorList(selector: string): string[] {
	const parts: string[] = [];
	let start = 0;
	let quote: string | null = null;
	let bracketDepth = 0;
	for (let i = 0; i < selector.length; i += 1) {
		const ch = selector[i];
		if (quote) {
			if (ch === quote && selector[i - 1] !== '\\') quote = null;
			continue;
		}
		if (ch === '"' || ch === "'") {
			quote = ch;
		} else if (ch === '[') {
			bracketDepth += 1;
		} else if (ch === ']') {
			if (bracketDepth > 0) bracketDepth -= 1;
		} else if (ch === ',' && bracketDepth === 0) {
			const piece = selector.slice(start, i).trim();
			if (piece) parts.push(piece);
			start = i + 1;
		}
	}
	const tail = selector.slice(start).trim();
	if (tail) parts.push(tail);
	return parts;
}

/** Tag, #id, .class and [attr], [attr="v"], [attr*="v"], [attr^="v"] compounds: the selector forms the platform maps use. */
function matchSimpleSelector(el: MockElement, selector: string): boolean {
	let rest = selector.trim();
	const tagMatch = /^[a-zA-Z0-9_-]+/.exec(rest);
	if (tagMatch) {
		if (el.tagName !== tagMatch[0].toUpperCase()) return false;
		rest = rest.slice(tagMatch[0].length);
	}
	while (rest.length > 0) {
		if (rest.startsWith('#')) {
			const m = /^#([a-zA-Z0-9_-]+)/.exec(rest);
			if (!m || el.getAttribute('id') !== m[1]) return false;
			rest = rest.slice(m[0].length);
		} else if (rest.startsWith('.')) {
			const m = /^\.([a-zA-Z0-9_-]+)/.exec(rest);
			if (!m) return false;
			const classes = (el.getAttribute('class') ?? '').split(/\s+/).filter(Boolean);
			if (!classes.includes(m[1])) return false;
			rest = rest.slice(m[0].length);
		} else if (rest.startsWith('[')) {
			const m = /^\[([a-zA-Z0-9_.-]+)(?:([*^]?=)"([^"]*)")?\]/.exec(rest);
			if (!m) return false;
			const [, attrName, op, expected] = m;
			const actual = el.getAttribute(attrName);
			if (actual === null) return false;
			if (op === '=' && actual !== expected) return false;
			if (op === '*=' && !actual.includes(expected)) return false;
			if (op === '^=' && !actual.startsWith(expected)) return false;
			rest = rest.slice(m[0].length);
		} else {
			return false;
		}
	}
	return true;
}

const baseValue = Object.getOwnPropertyDescriptor(MockElement.prototype, 'value') as PropertyDescriptor & {
	get(this: MockElement): string;
	set(this: MockElement, v: string): void;
};
const baseChecked = Object.getOwnPropertyDescriptor(MockElement.prototype, 'checked') as PropertyDescriptor & {
	get(this: MockElement): boolean;
	set(this: MockElement, v: boolean): void;
};

export interface ClickRecord {
	kind: 'click()' | 'click-event' | 'submit-event' | 'requestSubmit()';
	tagName: string;
	label: string;
}

export interface MockDom {
	doc: DocumentLike;
	root: MockElement;
	/** Every click or submit that reached a button, link or form. Safe engine runs leave it empty. */
	clicks: ClickRecord[];
	/** Number of interactive controls under the click spy, so a test can assert the spy actually covered them. */
	spiedControls: number;
	/** Committed component state per field (what a React form would submit), keyed by the field element. */
	committed(el: MockElement): string | boolean;
	/** Simulates a person typing: native setter + input event, the way a browser does it. */
	type(el: MockElement, value: string): void;
	/** Simulates a person ticking a checkbox (state change + change event; React's checkbox onChange). */
	check(el: MockElement, checked: boolean): void;
	/** The element for a selector, failing loudly when the fixture lacks it. */
	get(selector: string): MockElement;
}

function isSpiedControl(el: MockElement): boolean {
	const type = el.type.toLowerCase();
	return (
		el.tagName === 'BUTTON' ||
		el.tagName === 'A' ||
		el.getAttribute('role') === 'button' ||
		(el.tagName === 'INPUT' && (type === 'submit' || type === 'button'))
	);
}

function labelOf(el: MockElement): string {
	return el.getAttribute('aria-label') ?? el.getAttribute('data-testid') ?? el.textContent.trim();
}

function convert(nodes: ChildNode[], parent: MockElement, panel: string | undefined): void {
	for (const node of nodes) {
		if (node.type === 'text' && 'data' in node) {
			parent.appendText(node.data);
		} else if (node.type === 'tag') {
			const tagNode = node as HtmlElement;
			const panelId = tagNode.attribs['data-fixture-panel'];
			if (panel !== undefined && panelId !== undefined && panelId !== panel) continue;
			const el = new MockElement(tagNode.name, tagNode.attribs);
			parent.appendChild(el);
			convert(tagNode.children, el, panel);
		}
	}
}

function hasCssClass(el: MockElement, className: string): boolean {
	const cls = el.getAttribute('class');
	return Boolean(cls && cls.split(/\s+/).includes(className));
}

function readMockEditable(el: MockElement): string {
	if (hasCssClass(el, 'cm-content')) {
		const lines = el.children.filter((child) => hasCssClass(child, 'cm-line'));
		if (lines.length > 0) return lines.map((line) => line.textContent).join('\n');
	}
	return el.textContent;
}

function writeMockCmLines(el: MockElement, value: string): void {
	if (!hasCssClass(el, 'cm-content')) {
		el.textContent = value;
		return;
	}
	el.textContent = '';
	for (const part of value.split('\n')) {
		const div = new MockElement('div', { class: 'cm-line' });
		if (part.length > 0) div.appendText(part);
		else div.appendChild(new MockElement('br'));
		el.appendChild(div);
	}
}

export function createMockDom(html: string, options: { panel?: string } = {}): MockDom {
	const root = new MockElement('body');
	convert(parseDocument(html).children, root, options.panel);
	if (options.panel !== undefined && root.querySelectorAll(`[data-fixture-panel="${options.panel}"]`).length === 0) {
		throw new Error(`fixture has no panel "${options.panel}"`);
	}

	const state = new Map<MockElement, string | boolean>();
	const all: MockElement[] = [];
	const collect = (node: MockElement) => {
		for (const child of node.children) {
			all.push(child);
			collect(child);
		}
	};
	collect(root);
	for (const el of all.filter((e) => e.tagName === 'INPUT' || e.tagName === 'TEXTAREA')) {
		const isCheck = el.type === 'checkbox' || el.type === 'radio';
		if (isCheck) {
			let tracker = baseChecked.get.call(el);
			state.set(el, tracker);
			Object.defineProperty(el, 'checked', {
				configurable: true,
				get: () => baseChecked.get.call(el),
				set: (v: boolean) => {
					tracker = Boolean(v);
					baseChecked.set.call(el, v);
				},
			});
			el.addEventListener('change', () => {
				const current = baseChecked.get.call(el);
				if (current !== tracker) {
					tracker = current;
					state.set(el, current);
				} else {
					baseChecked.set.call(el, state.get(el) === true);
				}
			});
			continue;
		}
		let tracker = baseValue.get.call(el);
		state.set(el, tracker);
		Object.defineProperty(el, 'value', {
			configurable: true,
			get: () => baseValue.get.call(el),
			set: (v: string) => {
				tracker = String(v);
				baseValue.set.call(el, v);
			},
		});
		el.addEventListener('input', () => {
			const current = baseValue.get.call(el);
			if (current !== tracker) {
				tracker = current;
				state.set(el, current);
			} else {
				// No change seen: React re-renders the controlled value from state.
				baseValue.set.call(el, String(state.get(el) ?? ''));
				tracker = String(state.get(el) ?? '');
			}
		});
	}

	for (const el of all.filter((e) => (e.getAttribute('contenteditable') ?? '').toLowerCase() === 'true')) {
		const initialPlaceholder = hasCssClass(el, 'cm-content') ? el.getAttribute('data-placeholder') : null;
		const syncPlaceholder = (raw: string) => {
			if (initialPlaceholder === null) return;
			if (raw.length > 0) el.removeAttribute('data-placeholder');
			else el.setAttribute('data-placeholder', initialPlaceholder);
		};
		const initialRaw = readMockEditable(el);
		syncPlaceholder(initialRaw);
		state.set(el, initialRaw);
		el.addEventListener('input', () => {
			const raw = readMockEditable(el);
			if (hasCssClass(el, 'cm-content') && el.children.length === 0) {
				writeMockCmLines(el, raw);
			}
			syncPlaceholder(raw);
			state.set(el, raw);
		});
	}

	const clicks: ClickRecord[] = [];
	const spied = all.filter(isSpiedControl);
	for (const el of spied) {
		const original = el.click.bind(el);
		el.click = () => {
			clicks.push({ kind: 'click()', tagName: el.tagName, label: labelOf(el) });
			original();
		};
		el.addEventListener('click', () => clicks.push({ kind: 'click-event', tagName: el.tagName, label: labelOf(el) }));
	}
	for (const form of all.filter((e) => e.tagName === 'FORM')) {
		form.addEventListener('submit', () => clicks.push({ kind: 'submit-event', tagName: 'FORM', label: labelOf(form) }));
		Object.assign(form, {
			requestSubmit: () => clicks.push({ kind: 'requestSubmit()', tagName: 'FORM', label: labelOf(form) }),
			submit: () => clicks.push({ kind: 'requestSubmit()', tagName: 'FORM', label: labelOf(form) }),
		});
	}
	// Any click event that bubbles to the root (from any element, spied or not) is recorded too.
	root.addEventListener('click', () => clicks.push({ kind: 'click-event', tagName: 'BODY', label: 'bubbled' }));

	class NativeInput {}
	Object.defineProperty(NativeInput.prototype, 'value', { configurable: true, get: baseValue.get, set: baseValue.set });
	Object.defineProperty(NativeInput.prototype, 'checked', { configurable: true, get: baseChecked.get, set: baseChecked.set });
	class NativeTextArea {}
	Object.defineProperty(NativeTextArea.prototype, 'value', { configurable: true, get: baseValue.get, set: baseValue.set });

	const defaultView: WindowLike = { HTMLInputElement: NativeInput, HTMLTextAreaElement: NativeTextArea, Event };
	const doc: DocumentLike = {
		defaultView,
		querySelector: (selector) => root.querySelector(selector),
		querySelectorAll: (selector) => root.querySelectorAll(selector),
	};

	return {
		doc,
		root,
		clicks,
		spiedControls: spied.length,
		committed: (el) => {
			const value = state.get(el);
			if (value === undefined) throw new Error(`${el.tagName} is not a tracked field`);
			return value;
		},
		type: (el, value) => {
			if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
				baseValue.set.call(el, value);
			} else {
				writeMockCmLines(el, value);
			}
			el.dispatchEvent(new Event('input', { bubbles: true }));
			el.dispatchEvent(new Event('change', { bubbles: true }));
		},
		check: (el, checked) => {
			baseChecked.set.call(el, checked);
			el.dispatchEvent(new Event('change', { bubbles: true }));
		},
		get: (selector) => {
			const el = root.querySelector(selector);
			if (!el) throw new Error(`fixture has no element for ${selector}`);
			return el;
		},
	};
}
