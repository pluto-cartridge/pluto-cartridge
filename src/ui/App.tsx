/** The extension UI: one tree for the popup and the side panel. Screens are hookless; this file subscribes. */
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useCartEditorDom } from './cartEditorDom';
import type { UiController } from './controller';
import type { HeaderMenu, UiState } from './state';
import { Account } from './views/Account';
import { FillCard } from './views/FillCard';
import { FirstUseAck } from './views/FirstUseAck';
import { Home } from './views/Home';
import { InlineSettings } from './views/InlineSettings';
import { Intro } from './views/Intro';
import { Picker } from './views/Picker';
import { SaveDone } from './views/SaveDone';
import { SavePreview } from './views/SavePreview';
import { Vault } from './views/Vault';

/**
 * Returns true when a pointerdown target lies outside the open header/filter popover and outside
 * the same trigger button that opened it (so the trigger keeps toggle-off semantics on click
 * while outside targets dismiss immediately and receive their click/focus in one interaction).
 */
export function shouldClosePopoverOnPointerDown(target: Element | null, openMenu: HeaderMenu): boolean {
	if (!openMenu) return false;
	if (!target) return true;
	if (target.closest('.popover')) return false;
	if (target.closest<HTMLElement>('[data-popover-trigger]')?.dataset.popoverTrigger === openMenu) {
		return false;
	}
	return true;
}

/**
 * Returns true when a click target lies outside an inline `.r-acts` row action menu and outside
 * its row trigger button. Uses click-phase dismissal rather than pointerdown because `.r-acts`
 * renders inline inside `.vitem`; collapsing it on pointerdown shifts lower rows upward before
 * click fires.
 */
export function shouldCloseRowMenuOnClick(target: Element | null, menuId: string | null): boolean {
	if (!menuId) return false;
	if (!target) return true;
	if (target.closest('.r-acts')) return false;
	if (target.closest<HTMLElement>('[data-row-menu-trigger]')?.dataset.rowMenuTrigger === menuId) {
		return false;
	}
	return true;
}

/** Syncs top/bottom overflow edge attributes used by CSS scroll-fade masks on scrollable panes. */
export function syncScrollFadeAttributes(el: HTMLElement): void {
	const top = el.scrollTop > 2;
	const bottom = el.scrollTop + el.clientHeight < el.scrollHeight - 2;
	if (top) el.setAttribute('data-scroll-top', 'true');
	else el.removeAttribute('data-scroll-top');
	if (bottom) el.setAttribute('data-scroll-bottom', 'true');
	else el.removeAttribute('data-scroll-bottom');
}

const SCROLL_FADE_SELECTOR = '.list-scroll, .d-scroll, .win-list-scroll';

export function ScreenView({ state, ctl }: { state: UiState; ctl: UiController }) {
	if (!state.ready) return <div key="boot" className="ext" data-layout={state.layout} aria-busy="true" />;
	const props = { state, ctl };
	const screens = {
		intro: Intro,
		ack: FirstUseAck,
		home: Home,
		save: SavePreview,
		saved: SaveDone,
		picker: Picker,
		fill: FillCard,
		vault: Vault,
		account: Account,
		inline: InlineSettings,
	} as const;
	const Current = screens[state.screen];
	const panelDetail =
		state.layout === 'panel' &&
		(state.vaultUi.panelDetailOpen ||
			state.vaultUi.editor !== null ||
			state.vaultUi.cartEditor !== null ||
			state.vaultUi.historyOpen);
	return (
		<div
			key="ready"
			className="ext ext-enter"
			data-layout={state.layout}
			data-screen={state.screen}
			data-panel-detail={panelDetail ? 'true' : 'false'}
		>
			<Current {...props} />
		</div>
	);
}

export function App({ ctl }: { ctl: UiController }) {
	const state = useSyncExternalStore(ctl.subscribe, ctl.getState);
	const { openMenu, menuId } = state.vaultUi;
	useCartEditorDom(ctl, state.vaultUi.cartEditor);
	const panelOpen = state.layout === 'panel' && state.screen === 'vault' &&
		Boolean(state.vaultUi.panelDetailOpen || state.vaultUi.editor || state.vaultUi.cartEditor || state.vaultUi.historyOpen);
	const previousPanel = useRef(false);
	useEffect(() => {
		if (panelOpen && !previousPanel.current) {
			document.querySelector<HTMLElement>('.pane-detail button:not(:disabled)')?.focus({ preventScroll: true });
		} else if (!panelOpen && previousPanel.current && state.screen === 'vault') {
			document.querySelector<HTMLElement>('.pane-list .sel .vrow-hit')?.focus({ preventScroll: true });
		}
		previousPanel.current = panelOpen;
	}, [panelOpen, state.screen]);

	useEffect(() => {
		void ctl.init();
		const stopVault = ctl.watchVault();
		if (ctl.getState().layout !== 'panel') return stopVault;
		const stopTab = ctl.watchActiveTab();
		const stopOpenItem = ctl.watchOpenItem();
		return () => {
			stopVault();
			stopTab();
			stopOpenItem();
		};
	}, [ctl]);

	useEffect(() => {
		if (!openMenu && !menuId) return;
		const onPointerDown = (event: PointerEvent) => {
			const target = event.target instanceof Element ? event.target : null;
			if (shouldClosePopoverOnPointerDown(target, openMenu)) {
				ctl.vault.closeMenus();
			}
		};
		const onClick = (event: MouseEvent) => {
			const target = event.target instanceof Element ? event.target : null;
			if (shouldCloseRowMenuOnClick(target, menuId)) {
				ctl.vault.closeMenus();
			}
		};
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key === 'Escape') ctl.vault.closeMenus();
		};
		if (openMenu) document.addEventListener('pointerdown', onPointerDown, true);
		if (menuId) document.addEventListener('click', onClick, true);
		document.addEventListener('keydown', onKeyDown);
		return () => {
			if (openMenu) document.removeEventListener('pointerdown', onPointerDown, true);
			if (menuId) document.removeEventListener('click', onClick, true);
			document.removeEventListener('keydown', onKeyDown);
		};
	}, [ctl, openMenu, menuId]);

	const {
		selectedId,
		query,
		vaultFilter,
		typeFilter,
		panelDetailOpen,
		lorebookPreviewOpen,
		expandedField,
		historyOpen,
		editor,
	} = state.vaultUi;

	useEffect(() => {
		if (typeof document === 'undefined') return;
		const refreshAll = () => {
			const nodes = document.querySelectorAll(SCROLL_FADE_SELECTOR);
			for (let i = 0; i < nodes.length; i += 1) {
				const node = nodes[i];
				if (node instanceof HTMLElement) syncScrollFadeAttributes(node);
			}
		};
		refreshAll();
		const onScroll = (event: Event) => {
			const target = event.target;
			if (
				target instanceof HTMLElement &&
				(target.classList.contains('list-scroll') ||
					target.classList.contains('d-scroll') ||
					target.classList.contains('win-list-scroll'))
			) {
				syncScrollFadeAttributes(target);
			}
		};
		document.addEventListener('scroll', onScroll, true);
		const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(refreshAll) : null;
		if (ro) {
			const nodes = document.querySelectorAll(SCROLL_FADE_SELECTOR);
			for (let i = 0; i < nodes.length; i += 1) ro.observe(nodes[i]);
		}
		if (typeof window !== 'undefined') window.addEventListener('resize', refreshAll);
		return () => {
			document.removeEventListener('scroll', onScroll, true);
			if (typeof window !== 'undefined') window.removeEventListener('resize', refreshAll);
			ro?.disconnect();
		};
	}, [
		state.ready,
		state.screen,
		state.layout,
		state.vault.length,
		selectedId,
		query,
		vaultFilter,
		typeFilter,
		panelDetailOpen,
		lorebookPreviewOpen,
		expandedField,
		historyOpen,
		editor,
		state.fill.fitOpen,
	]);

	return <ScreenView state={state} ctl={ctl} />;
}
