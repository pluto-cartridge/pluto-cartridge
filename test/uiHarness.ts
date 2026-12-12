/**
 * Drives the extension UI without a DOM: the controller runs against the background handler (createHarness), and the
 * hookless views are expanded into plain React elements whose handlers the tests call directly.
 */
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import type { ExtensionRequest, ExtensionResponse } from '../src/messages';
import type { ExtensionBridge } from '../src/ui/bridge';
import { UiController } from '../src/ui/controller';
import type { Layout } from '../src/ui/state';
import type { Harness } from './helpers';

export interface UiBridge extends ExtensionBridge {
	sent: ExtensionRequest[];
	closed: number;
	sidePanelOpened: number;
	largerWindowOpened: Array<string | null>;
	downloads: Array<{ filename: string; text: string }>;
	openedTabs: string[];
	/** Panel listeners for the page runner's form-change note; tests call them to stand in for the page. */
	formChangeListeners: Set<() => void>;
}

/** Canned answers for single message types, e.g. the Pluto server side of the account screen. */
export type Replies = Partial<Record<ExtensionRequest['type'], (request: ExtensionRequest) => ExtensionResponse | Promise<ExtensionResponse>>>;

export function uiBridge(h: Harness, replies: Replies = {}): UiBridge {
	const bridge: UiBridge = {
		sent: [],
		closed: 0,
		sidePanelOpened: 0,
		largerWindowOpened: [],
		downloads: [],
		openedTabs: [],
		formChangeListeners: new Set(),
		send(request) {
			bridge.sent.push(request);
			const reply = replies[request.type];
			return reply ? Promise.resolve(reply(request)) : h.send(request);
		},
		async readPref<T>(key: string) {
			const stored = await h.storage.get(key);
			return stored[key] as T | undefined;
		},
		writePref: (key, value) => h.storage.set({ [key]: value }),
		removePref: (key) => h.storage.remove(key),
		openSidePanel() {
			bridge.sidePanelOpened += 1;
		},
		openLargerWindow(selectedId = null) {
			bridge.largerWindowOpened.push(selectedId);
		},
		close() {
			bridge.closed += 1;
		},
		download(filename, text) {
			bridge.downloads.push({ filename, text });
		},
		openTab(url) {
			bridge.openedTabs.push(url);
		},
		onActiveTabChange: () => () => undefined,
		onPageFormChange(listener) {
			bridge.formChangeListeners.add(listener);
			return () => bridge.formChangeListeners.delete(listener);
		},
	};
	return bridge;
}

export function uiController(
	h: Harness,
	options: { layout?: Layout; replies?: Replies; initialSelectedId?: string | null } = {},
): { ctl: UiController; bridge: UiBridge } {
	const bridge = uiBridge(h, options.replies);
	const ctl = new UiController({
		bridge,
		layout: options.layout ?? 'popup',
		initialSelectedId: options.initialSelectedId,
	});
	return { ctl, bridge };
}

type Props = Record<string, unknown> & { children?: ReactNode };
type Host = ReactElement<Props, string>;

function expand(node: ReactNode, out: Host[]): void {
	if (Array.isArray(node)) {
		for (const child of node) expand(child, out);
		return;
	}
	if (!isValidElement<Props>(node)) return;
	if (typeof node.type === 'function') {
		expand((node.type as (props: Props) => ReactNode)(node.props), out);
		return;
	}
	if (typeof node.type === 'string') out.push(node as Host);
	expand(node.props.children, out);
}

/** Every host element (div, button, input…) the tree renders, components expanded. */
export function hosts(node: ReactNode): Host[] {
	const out: Host[] = [];
	expand(node, out);
	return out;
}

export function textOf(node: ReactNode): string {
	if (typeof node === 'string' || typeof node === 'number') return String(node);
	if (Array.isArray(node)) return node.map(textOf).join('');
	if (!isValidElement<Props>(node)) return '';
	if (typeof node.type === 'function') return textOf((node.type as (props: Props) => ReactNode)(node.props));
	return textOf(node.props.children);
}

/** The button whose text or aria-label contains `label`. */
export function button(tree: ReactNode, label: string): Host {
	const found = hosts(tree).find(
		(el) => el.type === 'button' && (textOf(el).includes(label) || String(el.props['aria-label'] ?? '').includes(label)),
	);
	if (!found) throw new Error(`no button "${label}" in: ${textOf(tree)}`);
	return found;
}

export function click(el: Host): void {
	(el.props.onClick as (() => void) | undefined)?.();
}

export function hasButton(tree: ReactNode, label: string): boolean {
	try {
		button(tree, label);
		return true;
	} catch {
		return false;
	}
}
