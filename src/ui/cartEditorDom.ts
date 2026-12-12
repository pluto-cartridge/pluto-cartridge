/** DOM side of the cartridge editor: focus requests, document shortcuts, the discard dialog's focus and outside clicks. */
import { useEffect } from 'react';
import type { UiController } from './controller';
import type { CartEditorState } from './state';

function focusTarget(name: string, select: boolean): void {
	const el = document.querySelector(`[data-ce-focus="${CSS.escape(name)}"]`);
	if (!(el instanceof HTMLElement)) return;
	el.focus();
	if (select && (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement)) el.select();
}

/** Grows a textarea with its text up to its CSS max-height, for browsers without `field-sizing: content`. */
function fitTextarea(el: HTMLTextAreaElement): void {
	el.style.height = 'auto';
	el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
}

/** True when a pointerdown lands outside the "필드 추가" menu and its trigger. */
export function isOutsideAddMenu(target: Element | null): boolean {
	return !target?.closest('[data-ce-add-menu="root"]');
}

export function useCartEditorDom(ctl: UiController, ed: CartEditorState | null): void {
	const open = ed !== null;
	const focusSeq = ed?.focus?.seq ?? 0;
	const confirming = ed?.confirmDiscard ?? false;
	const menuOpen = ed?.addMenuOpen ?? false;

	useEffect(() => {
		if (!open) return;
		const onKeyDown = (event: KeyboardEvent) => ctl.cartEdit.handleKey(event);
		document.addEventListener('keydown', onKeyDown);
		return () => document.removeEventListener('keydown', onKeyDown);
	}, [ctl, open]);

	useEffect(() => {
		if (!open || CSS.supports('field-sizing', 'content')) return;
		const fitAll = () => document.querySelectorAll<HTMLTextAreaElement>('.ce-panel textarea').forEach(fitTextarea);
		const onInput = (event: Event) => {
			if (event.target instanceof HTMLTextAreaElement && event.target.closest('.ce-panel')) fitTextarea(event.target);
		};
		fitAll();
		document.addEventListener('input', onInput, true);
		return () => document.removeEventListener('input', onInput, true);
	}, [open, focusSeq]);

	useEffect(() => {
		const focus = ctl.getState().vaultUi.cartEditor?.focus;
		if (focus && focus.seq === focusSeq) focusTarget(focus.target, focus.select);
	}, [ctl, focusSeq]);

	useEffect(() => {
		if (!confirming) return;
		const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
		focusTarget('dialog-keep', false);
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== 'Tab') return;
			const buttons = Array.from(document.querySelectorAll<HTMLElement>('.ce-dialog button'));
			if (buttons.length === 0) return;
			const index = buttons.indexOf(document.activeElement as HTMLElement);
			const next = event.shiftKey ? (index <= 0 ? buttons.length - 1 : index - 1) : (index + 1) % buttons.length;
			event.preventDefault();
			buttons[next]?.focus();
		};
		document.addEventListener('keydown', onKeyDown);
		return () => {
			document.removeEventListener('keydown', onKeyDown);
			if (previous?.isConnected) previous.focus();
		};
	}, [confirming]);

	useEffect(() => {
		if (!menuOpen) return;
		const onPointerDown = (event: PointerEvent) => {
			if (isOutsideAddMenu(event.target instanceof Element ? event.target : null)) ctl.cartEdit.closeAddFieldMenu();
		};
		document.addEventListener('pointerdown', onPointerDown, true);
		return () => document.removeEventListener('pointerdown', onPointerDown, true);
	}, [ctl, menuOpen]);
}
