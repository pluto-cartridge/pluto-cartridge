/**
 * The inline content script, declared for every web page in manifest.json. It boots idle (inlineBoot.ts): nothing here
 * runs until a text box gets focus and the background lets the page in (the icon is on and the site is not paused).
 * One copy runs per page; a second injection into the same isolated world (a tab open at install) finds the first and
 * stops, unless the first belongs to an extension that was reloaded.
 *
 * It puts the icon on the focused recognised box, opens the extension's list frame next to it (by itself on an empty
 * box, or from the icon), passes trusted keys and the typed filter to that frame, and runs the Fill the background
 * sends after a choice there. It never learns a cartridge's name or values before a Fill, and it can neither choose a
 * cartridge nor start a Fill: only the frame and the extension's own pages can.
 *
 * On a lorebook editor's boxes the list opens in lorebook mode (inlineLorebook.ts): the page sends the entries it holds
 * so the frame can mark 추가됨, and a choice comes back as a `lore-fill` that never presses the site's buttons.
 */
import type { DocumentLike } from './domEngine';
import { FloatLayer, isOwnHost } from './inlineDom';
import { locateInlineForm, runInlineFill, undoInlineFill, type InlineForm } from './inlineFill';
import { InlineListFrame } from './inlineFrame';
import { CutLabels, flashFilled, flashRestored } from './inlineFx';
import { bootInline, type BootPort, type InlineBoot, type InlineRun, type PagePost } from './inlineBoot';
import { InlineIcon, isMultiline, takesIcon } from './inlineIcon';
import { autoOpens, isListKey } from './inlineList';
import { isLoreNavKey, type LoreLevel, type LoreNavKey } from './inlineLoreList';
import {
	locateLoreEditor,
	loreFocusBox,
	loreToastText,
	readBridgeSignatures,
	runLoreFill,
	type LoreEditor,
	type LoreRole,
} from './inlineLorebook';
import {
	INLINE_PAGE_PORT,
	type InlineConfig,
	type InlineFromPage,
	type InlineLoreLayout,
	type InlineLoreSignature,
	type InlineToPage,
} from './inlineProtocol';
import { CONNECTION_ERROR, isSaveFromPage } from './inlineSaveProtocol';
import { snapshotKey, snapshotPage } from './inlineSave';
import { SavePromptFrame, SaveStager } from './inlineSaveFrame';
import { LazyScan } from './inlineScan';
import { cutText, filledText, InlineToast, PAUSED_TEXT, RESUMED_TEXT, UNDONE_TEXT } from './inlineToast';
import { domLorebookBridge, type LorebookBridge } from './lorebookBridge';
import { elementTheme } from './pageTheme';
import type { PageSession } from './pageRunner';

declare global {
	interface Window {
		__plutoInline?: InlineBoot;
	}
}

type RuntimeListener = (message: unknown, sender: { id?: string; tab?: unknown }) => void;

declare const chrome: {
	runtime: {
		id?: string;
		connect(info: { name: string }): BootPort;
		getURL(path: string): string;
		onMessage: {
			addListener(listener: RuntimeListener): void;
			removeListener(listener: RuntimeListener): void;
		};
	};
};

const RELOCATE_DEBOUNCE_MS = 150;
/** Scrolls right after opening come from the focus itself (the browser bringing the box into view). */
const SCROLL_GRACE_MS = 300;

interface OpenList {
	id: number;
	field: HTMLElement;
	frame: InlineListFrame | null;
	rows: number;
	menu?: boolean;
	keyboardSelected?: boolean;
	openedAt: number;
	/** Lorebook mode: the editor's layout and the box's part of an entry. */
	lore: { layout: InlineLoreLayout; role: LoreRole } | null;
	/** The lorebook level on screen, as the frame last reported it. */
	level: LoreLevel;
}

interface Located {
	form: InlineForm;
	boxes: HTMLElement[];
	lore: LoreEditor | null;
	/** The lorebook editor's boxes that are not also boxes of the Fill. */
	loreBoxes: Map<HTMLElement, LoreRole>;
}

interface Pause {
	resolve: ((ok: boolean) => void) | null;
	resumed: boolean;
}

function textOf(field: HTMLElement): string {
	if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) return field.value;
	return field.textContent ?? '';
}

/** Whether ← → or Backspace belongs to the lorebook list: → into a cartridge at the text's end, ← and Backspace back. */
function loreKeyTaken(field: HTMLElement, key: LoreNavKey, level: LoreLevel, rows: number): boolean {
	if (key === 'Backspace') return level === 2 && textOf(field) === '';
	if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) return false;
	const { selectionStart, selectionEnd } = field;
	if (selectionStart === null || selectionStart !== selectionEnd) return false;
	if (key === 'ArrowRight') return level === 1 && rows > 0 && selectionStart === field.value.length;
	return level === 2 && selectionStart === 0;
}

/**
 * Starts the icon on a page the background let in, with the first config it sent. `done` tells the boot when the icon
 * stopped by itself (the pause toast went without 되돌리기).
 */
export function startInline(win: Window, port: PagePost, firstConfig: InlineConfig, done: () => void): InlineRun {
	const doc = win.document;
	const session: PageSession = (win.__plutoCartridgeSession ??= {});
	const float = new FloatLayer(doc);
	const theme = (el: Element) => elementTheme(win, el);
	const icon = new InlineIcon(win, {
		activate: (field) => {
			if (list?.field === field) closeList(true, true);
			else openList(field);
		},
		theme,
		float: (anchor, current) => float.layers(anchor, current),
		moved: (field) => {
			if (list?.field === field) placeList();
		},
	});
	const toast = new InlineToast();
	const cuts = new CutLabels(win);
	const listeners = new AbortController();
	let config: InlineConfig | null = firstConfig;
	let list: OpenList | null = null;
	let listSeq = 0;
	let pause: Pause | null = null;
	let ownFocus = false;
	let relocateTimer: ReturnType<typeof setTimeout> | null = null;
	/** The save prompt's frame while it is up. */
	let save: SavePromptFrame | null = null;
	let promptTimeout: ReturnType<typeof setTimeout> | undefined;
	/** What the form held right after the last Fill here, until it is undone. */
	let filledSnapshot: string | null = null;
	/** Boxes whose text is a Pluto Fill's until the creator edits them; the list does not open by itself there. */
	const filledByUs = new WeakSet<Element>();
	/** Boxes where the creator closed the list since focusing them. */
	const dismissed = new WeakSet<Element>();

	const locate = (): Located => {
		if (!config) return { form: { fields: [], source: null }, boxes: [], lore: null, loreBoxes: new Map() };
		const page = doc as unknown as DocumentLike;
		const found = locateInlineForm(page, win.location.href, config);
		const boxes = found.fields.map((field) => field.el as unknown as Element).filter(takesIcon);
		const lore = locateLoreEditor(page, win.location.href, config.maps);
		const loreBoxes = new Map<HTMLElement, LoreRole>();
		for (const box of lore?.boxes ?? []) {
			const el = box.el as unknown as Element;
			// A box the Fill writes keeps the Fill's list.
			if (takesIcon(el) && !boxes.includes(el)) loreBoxes.set(el, box.role);
		}
		return { form: found, boxes, lore: loreBoxes.size > 0 ? lore : null, loreBoxes };
	};
	// Re-renders replace boxes: forget what was located and put the icon back on the focused box once things settle.
	// Watched only on a page where a form was found; anywhere else the page is looked at again on a later focus.
	const mutations = new MutationObserver((records) => {
		const pageChanged = records.some((record) =>
			[...record.addedNodes, ...record.removedNodes].some((node) => !isOwnHost(node)),
		);
		if (!pageChanged) return;
		if (relocateTimer) clearTimeout(relocateTimer);
		relocateTimer = setTimeout(() => {
			relocateTimer = null;
			scan.invalidate();
			const field = icon.field;
			if (field && field.isConnected) return;
			follow(focusedElement());
		}, RELOCATE_DEBOUNCE_MS);
	});
	const scan = new LazyScan<Located>({
		locate,
		found: (value) => value.boxes.length > 0 || value.loreBoxes.size > 0,
		watch: () => mutations.observe(doc.documentElement, { childList: true, subtree: true }),
		unwatch: () => mutations.disconnect(),
		now: () => performance.now(),
	});
	const form = (): Located => scan.current();
	const readForm = () => (config ? snapshotPage(doc as unknown as DocumentLike, win.location.href, config) : null);

	const bridge = (): LorebookBridge =>
		(session.bridge ??= domLorebookBridge(doc, { createEvent: (type, detail) => new CustomEvent(type, { detail }) }));

	const focusedElement = (): Element | null => {
		let active = doc.activeElement;
		while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
		return active;
	};

	/** Focus back on the box without it counting as a new visit (no reopening, no reset of a dismissal). */
	const refocus = (field: HTMLElement) => {
		if (!field.isConnected) return;
		ownFocus = true;
		try {
			field.focus({ preventScroll: true });
		} finally {
			ownFocus = false;
		}
	};

	const openLore = (field: HTMLElement, role: LoreRole, editor: LoreEditor) => {
		closeList(true);
		const id = ++listSeq;
		const layout = editor.layout;
		list = { id, field, frame: null, rows: 0, openedAt: performance.now(), lore: { layout, role }, level: 1 };
		icon.setOpen(true);
		const query = role === 'title' && layout !== 'bridge' ? textOf(field) : '';
		const look = theme(field);
		const send = (onPage: InlineLoreSignature[]) => {
			if (list?.id === id) port.postMessage({ type: 'lore-open', id, layout, onPage, query, theme: look });
		};
		if (layout === 'bridge') {
			void readBridgeSignatures(bridge()).then(send, () => send([]));
		} else {
			send(editor.onPage);
		}
	};

	const openList = (field: HTMLElement, unfiltered = false) => {
		const { form: current, lore, loreBoxes } = form();
		const info = current.fields.find((item) => (item.el as unknown as Element) === field);
		if (!config || pause) return;
		const role = loreBoxes.get(field);
		if (!info && role && lore) {
			openLore(field, role, lore);
			return;
		}
		if (!info || !current.source) return;
		closeList(true);
		const id = ++listSeq;
		list = { id, field, frame: null, rows: 0, openedAt: performance.now(), lore: null, level: 1 };
		icon.setOpen(true);
		port.postMessage({
			type: 'list-open',
			id,
			field: { key: info.key, label: info.label },
			source: current.source,
			boxes: current.fields.map(({ key, el }) => ({ key, occupied: Boolean(textOf(el as unknown as HTMLElement).trim()) })),
			fields: current.fields.length,
			query: unfiltered || isMultiline(field) ? '' : textOf(field),
			theme: theme(field),
		});
	};

	/** Closes the list; `tell` when the background did not close it, `dismiss` when the creator did. */
	/** Puts the open list back against its field; the frame hears when its side or room changed. */
	function placeList() {
		if (!list?.frame) return;
		const side = list.frame.place();
		if (side) port.postMessage({ type: 'list-placed', id: list.id, ...side });
	}

	function closeList(tell: boolean, dismiss = false) {
		const current = list;
		if (!current) return;
		list = null;
		if (tell) port.postMessage({ type: 'list-close', id: current.id });
		icon.setOpen(false);
		if (dismiss) dismissed.add(current.field);
		// A click in the list may have put focus in its frame: hand it back to the box before the frame goes.
		if (float.owns(focusedElement())) refocus(current.field);
		current.frame?.close();
	}

	const maybeAutoOpen = (field: HTMLElement) => {
		if (!config || list) return;
		const empty = textOf(field).trim() === '';
		// The site emptied a box Pluto filled (a 새 항목 form after its add button): it is the creator's again.
		if (empty) filledByUs.delete(field);
		const opens = autoOpens({
			autoOpen: config.autoOpen,
			cartridges: config.cartridges,
			fieldEmpty: empty,
			filledByUs: filledByUs.has(field),
			dismissed: dismissed.has(field),
		});
		if (opens) openList(field);
	};

	/** The icon goes on the focused box when it is one the Fill writes; anywhere else it leaves. */
	const follow = (target: Element | null): boolean => {
		// Only a box someone types into can be one of the form's; anything else needs no look at the page.
		const found = !pause && target && takesIcon(target) ? form() : null;
		if (found && (found.boxes.includes(target as HTMLElement) || found.loreBoxes.has(target as HTMLElement))) {
			if (list && list.field !== target) closeList(true);
			icon.attach(target as HTMLElement);
			return true;
		}
		closeList(true);
		icon.detach();
		return false;
	};

	const on = <K extends keyof DocumentEventMap>(type: K, listener: (event: DocumentEventMap[K]) => void) =>
		doc.addEventListener(type, listener, { capture: true, signal: listeners.signal });

	on('focusin', (event) => {
		const target = event.composedPath()[0];
		if (icon.owns(target) || float.owns(target) || !(target instanceof HTMLElement)) return;
		const revisit = ownFocus || icon.field === target;
		if (!revisit && takesIcon(target)) scan.focused();
		if (!follow(target) || revisit) return;
		dismissed.delete(target);
		maybeAutoOpen(target);
	});
	on('focusout', (event) => {
		if (icon.owns(event.relatedTarget) || float.owns(event.relatedTarget)) return;
		setTimeout(() => {
			const now = focusedElement();
			if (float.owns(now)) return;
			if (now !== icon.field) follow(now);
		}, 0);
	});
	on('keydown', (event) => {
		if (!event.isTrusted) return;
		// Esc puts the save prompt away when no list is open (the list takes Esc first).
		if (event.key === 'Escape' && save && !list) {
			closeSave(true);
			return;
		}
		const field = icon.field;
		if (!field || event.composedPath()[0] !== field) {
			if (event.key === 'Escape' && list) closeList(true, true);
			return;
		}
		const composing = event.isComposing || event.keyCode === 229;
		if (composing || event.altKey || event.ctrlKey || event.metaKey) return;
		if (!list) {
			// ↓ on a one-line box opens the list, as in the browser's own suggestions.
			if (event.key === 'ArrowDown' && !isMultiline(field) && config && config.cartridges > 0) {
				event.preventDefault();
				dismissed.delete(field);
				openList(field);
			}
			return;
		}
		if (event.key === 'Tab') {
			closeList(true);
			return;
		}
		// A preselected suggestion is not consent to replace the author's text.
		if (event.key === 'Enter' && !list.menu && !list.keyboardSelected) {
			closeList(true, true);
			return;
		}
		if (!list.menu && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) list.keyboardSelected = true;
		const loreNav = list.lore !== null && isLoreNavKey(event.key) && loreKeyTaken(field, event.key, list.level, list.rows);
		if (!loreNav && (!isListKey(event.key) || (event.key === 'Enter' && !list.menu && list.rows === 0))) return;
		const key = event.key;
		if (!isListKey(key) && !isLoreNavKey(key)) return;
		event.preventDefault();
		event.stopPropagation();
		if (event.key === 'Escape' && list.frame === null) {
			closeList(true, true);
			return;
		}
		port.postMessage({ type: 'list-key', id: list.id, key, composing: false });
	});
	on('input', (event) => {
		if (!event.isTrusted) return;
		const target = event.composedPath()[0];
		if (!(target instanceof HTMLElement)) return;
		filledByUs.delete(target);
		if (!list || list.field !== target) return;
		list.keyboardSelected = false;
		if (list.lore) {
			// Only a lorebook's title box filters; typing an entry's keywords or text puts the list away.
			if (list.lore.role === 'title' && list.lore.layout !== 'bridge') {
				port.postMessage({ type: 'list-query', id: list.id, query: textOf(target) });
			} else {
				closeList(true, true);
			}
			return;
		}
		if (isMultiline(target)) {
			closeList(true, true);
			return;
		}
		port.postMessage({ type: 'list-query', id: list.id, query: textOf(target) });
	});
	on('mousedown', (event) => {
		if (!event.isTrusted || !list) return;
		const target = event.composedPath()[0];
		if (target === list.field || icon.owns(target) || float.owns(target)) return;
		closeList(true, true);
	});

	const reflow = (event: Event) => {
		icon.placeNextFrame();
		cuts.placeNextFrame();
		if (!list || event.type !== 'scroll' || event.target === list.field) return;
		if (performance.now() - list.openedAt < SCROLL_GRACE_MS) {
			placeList();
			return;
		}
		closeList(true);
	};
	win.addEventListener('scroll', reflow, { capture: true, passive: true, signal: listeners.signal });
	win.addEventListener(
		'resize',
		(event) => {
			reflow(event);
			closeList(true);
		},
		{ passive: true, signal: listeners.signal },
	);
	win.addEventListener(
		'blur',
		() => {
			setTimeout(() => {
				if (!doc.hasFocus()) closeList(true);
			}, 0);
		},
		{ signal: listeners.signal },
	);
	for (const type of ['pagehide', 'popstate', 'hashchange'] as const) {
		win.addEventListener(type, () => closeList(true), { signal: listeners.signal });
	}

	const fill = async (message: Extract<InlineToPage, { type: 'fill' }>): Promise<InlineFromPage> => {
		if (!config) return { type: 'fill-result', id: message.id, ok: false, error: '페이지가 아직 준비되지 않았어요.' };
		const origin = list?.field ?? icon.field;
		closeList(false);
		const outcome = await runInlineFill(
			doc as unknown as DocumentLike,
			win.location.href,
			session,
			{ spec: message.spec, scope: message.scope, fieldKey: message.fieldKey },
			config,
		);
		scan.invalidate();
		if (!outcome.ok) return { type: 'fill-result', id: message.id, ok: false, error: outcome.error };
		const targets = outcome.fields.map((field) => ({ el: field.el as unknown as Element, cutAt: field.cutAt }));
		for (const target of targets) filledByUs.add(target.el);
		if (outcome.report.filled > 0) filledSnapshot = snapshotKey(readForm());
		const anchor = origin ?? targets[0]?.el ?? doc.body;
		const look = theme(anchor);
		flashFilled(targets, outcome.chips as unknown as Element[], look);
		const record = outcome.record;
		if (record && outcome.report.filled > 0) {
			const layers = float.layers(anchor, look);
			cuts.show(layers, targets);
			const cut = outcome.report.truncated.length;
			toast.show(layers, {
				lead: message.name,
				text: filledText(outcome.report.filled),
				warn: cut > 0 ? cutText(cut) : null,
				undoneText: UNDONE_TEXT,
				undo: async () => {
					const undone = await undoInlineFill(doc as unknown as DocumentLike, session, record);
					filledSnapshot = null;
					cuts.clear();
					for (const target of targets) filledByUs.delete(target.el);
					flashRestored(undone.restored as unknown as Element[], look);
					return undone.outcome.fields > 0;
				},
				gone: () => cuts.clear(),
			});
		}
		// Back to where the creator was; the engine's writes may have moved focus through rich-text boxes.
		if (origin) refocus(origin);
		return { type: 'fill-result', id: message.id, ok: true, report: outcome.report };
	};

	const loreFill = async (message: Extract<InlineToPage, { type: 'lore-fill' }>): Promise<InlineFromPage> => {
		const editor = form().lore;
		const failed = (error: string): InlineFromPage => ({ type: 'fill-result', id: message.id, ok: false, error });
		if (!editor) return failed('이 화면에서 로어북 칸을 찾지 못했어요.');
		const origin = list?.field ?? icon.field;
		closeList(false);
		const outcome = await runLoreFill(
			doc as unknown as DocumentLike,
			win.location.href,
			editor,
			{ entries: message.entries, target: message.target },
			origin as unknown as Element | null,
			editor.layout === 'bridge' ? bridge() : undefined,
		);
		scan.invalidate();
		if (!outcome.ok) return failed(outcome.error);
		const targets = outcome.boxes.map((box) => ({ el: box.el as unknown as Element, cutAt: box.cutAt }));
		for (const target of targets) filledByUs.add(target.el);
		const anchor = origin && origin.isConnected ? origin : (targets[0]?.el ?? doc.body);
		const look = theme(anchor);
		flashFilled(targets, [], look);
		const layers = float.layers(anchor, look);
		cuts.show(layers, targets);
		const cut = targets.filter((target) => target.cutAt !== null);
		const said = loreToastText(editor.layout, message.target, message.name, message.entries[0]?.title ?? '', outcome, cut.length);
		const undo = outcome.undo;
		toast.show(layers, {
			...said,
			undoneText: UNDONE_TEXT,
			undo: undo
				? async () => {
						const restored = await undo();
						cuts.clear();
						for (const target of targets) filledByUs.delete(target.el);
						scan.invalidate();
						flashRestored(
							targets.map((target) => target.el),
							look,
						);
						return restored;
					}
				: null,
			gone: () => cuts.clear(),
		});
		if (origin) refocus(origin);
		return {
			type: 'fill-result',
			id: message.id,
			ok: true,
			report: { filled: outcome.written, truncated: cut.map((target) => ({ key: 'lorebook', limit: target.cutAt ?? 0 })) },
		};
	};

	/** The panel's lorebook helper, handed over: focus the editor's first box and open the list on it. */
	const loreFocus = (id: number) => {
		const editor = pause ? null : form().lore;
		const box = editor ? (loreFocusBox(editor) as unknown as HTMLElement | null) : null;
		if (!editor || !box || !box.isConnected) {
			port.postMessage({ type: 'lore-focus-result', id, ok: false });
			return;
		}
		box.scrollIntoView({ block: 'center' });
		box.focus({ preventScroll: true });
		if (icon.field !== box) follow(box);
		dismissed.delete(box);
		if (list?.field !== box) openList(box);
		port.postMessage({ type: 'lore-focus-result', id, ok: list?.field === box });
	};

	/** The site was turned off from the list's menu: say so with 되돌리기, and go once the toast is gone. */
	const paused = () => {
		closeList(false);
		const anchor = icon.field ?? focusedElement() ?? doc.body;
		icon.detach();
		const current: Pause = { resolve: null, resumed: false };
		pause = current;
		toast.show(float.layers(anchor, theme(anchor)), {
			lead: null,
			text: PAUSED_TEXT,
			warn: null,
			undoneText: RESUMED_TEXT,
			undo: () =>
				new Promise<boolean>((resolve) => {
					current.resolve = resolve;
					port.postMessage({ type: 'resume' });
				}),
			gone: () => {
				if (pause === current && !current.resumed) done();
			},
		});
	};

	const resumed = (ok: boolean) => {
		const current = pause;
		if (!current?.resolve) return;
		current.resumed = ok;
		current.resolve(ok);
		current.resolve = null;
		if (!ok) return;
		pause = null;
		follow(focusedElement());
	};

	/** Takes the save prompt away; `tell` when the background did not close it. */
	function closeSave(tell: boolean) {
		const current = save;
		if (!current) return;
		save = null;
		clearTimeout(promptTimeout);
		if (float.owns(focusedElement()) && icon.field && !list) refocus(icon.field);
		if (tell) port.postMessage({ type: 'save-close', id: current.id });
		current.close();
	}

	// The site's own save press on a recognised form stages the form for the save prompt; it never presses anything.
	// A form that still holds exactly what a Fill wrote (the page's own limits and macros applied) is not staged.
	new SaveStager({
		doc,
		boxes: () => form().boxes,
		isChipBox: (el) => form().form.fields.some((field) => field.el === el && field.key === 'tags'),
		snapshot: () => {
			const read = readForm();
			return read && filledSnapshot !== null && snapshotKey(read) === filledSnapshot ? null : read;
		},
		post: (message) => port.postMessage(message),
		signal: listeners.signal,
	});

	function notice(text: string) {
		const anchor = icon.field ?? focusedElement() ?? doc.body;
		toast.show(float.layers(anchor, theme(anchor)), {
			lead: null, text, warn: null, undo: null, undoneText: '', gone: () => undefined,
		});
	}

	const onPortMessage = (message: InlineToPage) => {
		switch (message.type) {
			case 'save-read': {
				if (list?.id !== message.id) return;
				try {
					const reply = { type: 'save-direct', id: list.id, payload: readForm() } as const;
					if (isSaveFromPage(reply)) {
						port.postMessage(reply);
						return;
					}
				} catch {
					// A dynamic form can disappear during extraction.
				}
				closeList(true, true);
				notice('화면을 읽지 못했어요. 입력 내용과 길이를 확인해 주세요.');
				return;
			}
			case 'save-notice':
				notice(message.text);
				return;
			case 'save-refresh':
				if (config) config.cartridges = Math.max(1, config.cartridges);
				if (save?.id === message.id && !list && icon.field?.isConnected) {
					refocus(icon.field);
					openList(icon.field, true);
				}
				return;
			case 'save-session': {
				save?.close(true);
				clearTimeout(promptTimeout);
				promptTimeout = setTimeout(() => {
					if (save?.id !== message.id) return;
					closeSave(true);
					notice('저장 창을 열지 못했어요. 페이지를 새로고침해 주세요.');
				}, 5000);
				const anchor = icon.field ?? focusedElement() ?? doc.body;
				const look = theme(anchor);
				save = new SavePromptFrame(float.layers(anchor, look), message.id, message.nonce, look, {
					url: (path) => chrome.runtime.getURL(path),
				});
				return;
			}
			case 'save-size':
				if (save?.id === message.id) {
					clearTimeout(promptTimeout);
					save.resize(message.height);
				}
				return;
			case 'save-closed':
				if (save?.id === message.id) closeSave(false);
				return;
			case 'config':
				config = message.config;
				scan.invalidate();
				if (!float.owns(focusedElement())) follow(focusedElement());
				return;
			case 'list-session':
				if (list?.id === message.id && !list.frame) {
					const field = list.field;
					list.frame = new InlineListFrame(float.layers(field, theme(field)), message.nonce, {
						url: (path) => chrome.runtime.getURL(path),
						box: () => (field.isConnected ? icon.visualRect() : null),
						viewport: () => ({ width: doc.documentElement.clientWidth || win.innerWidth, height: win.innerHeight }),
					});
				}
				return;
			case 'list-size':
				if (list?.id === message.id && list.frame) {
					if (message.size.menu) list.keyboardSelected = false;
					list.rows = message.size.rows;
					list.menu = message.size.menu;
					list.level = message.size.level ?? 1;
					const side = list.frame.resize(message.size);
					if (side) port.postMessage({ type: 'list-placed', id: list.id, ...side });
				}
				return;
			case 'list-closed':
				if (list?.id === message.id) closeList(false, true);
				return;
			case 'pause-failed':
				pause?.resolve?.(false);
				pause = null;
				follow(focusedElement());
				notice('아이콘을 끄지 못했어요. 다시 시도해 주세요.');
				return;
			case 'paused':
				paused();
				return;
			case 'resumed':
				resumed(message.ok);
				return;
			case 'fill':
				void fill(message).then(
					(result) => port.postMessage(result),
					() => port.postMessage({ type: 'fill-result', id: message.id, ok: false, error: '페이지에 채우지 못했어요.' }),
				);
				return;
			case 'lore-fill':
				void loreFill(message).then(
					(result) => port.postMessage(result),
					() => port.postMessage({ type: 'fill-result', id: message.id, ok: false, error: '페이지에 넣지 못했어요.' }),
				);
				return;
			case 'lore-focus':
				loreFocus(message.id);
				return;
		}
	};

	let stopped = false;
	const runtime: InlineRun = {
		receive: onPortMessage,
		disconnected() {
			if (!list && !save) return;
			closeList(false, true);
			closeSave(false);
			notice(CONNECTION_ERROR);
		},
		holdsStop: () => pause !== null,
		stop() {
			if (stopped) return;
			stopped = true;
			listeners.abort();
			clearTimeout(promptTimeout);
			scan.stop();
			if (relocateTimer) clearTimeout(relocateTimer);
			const current = list;
			list = null;
			current?.frame?.close(true);
			save?.close(true);
			save = null;
			icon.detach(true);
			toast.dismiss(true);
			cuts.clear();
			float.remove();
		},
	};

	// The page let in with a box already focused: the first config counts as that box's first visit.
	const focused = focusedElement();
	if (focused instanceof HTMLElement && follow(focused)) maybeAutoOpen(focused);
	return runtime;
}

/** Wires the boot to this page and the extension; the icon itself starts only from there. */
function bootPage(win: Window): void {
	// A copy from before an update may lack `alive` (and its extension is gone): replace it.
	const existing = win.__plutoInline as Partial<InlineBoot> | undefined;
	if (typeof existing?.alive === 'function' && existing.alive()) return;
	if (typeof existing?.stop === 'function') existing.stop();
	const booted = bootInline({
		doc: win.document,
		origin: win.location.origin,
		runtimeId: () => {
			try {
				return chrome.runtime?.id;
			} catch {
				return undefined;
			}
		},
		connect: () => chrome.runtime.connect({ name: INLINE_PAGE_PORT }),
		listen: (listener) => {
			chrome.runtime.onMessage.addListener(listener);
			return () => chrome.runtime.onMessage.removeListener(listener);
		},
		start: (port, config, done) => startInline(win, port, config, done),
	});
	if (booted) win.__plutoInline = booted;
}

if (typeof window !== 'undefined' && typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
	bootPage(window);
}
