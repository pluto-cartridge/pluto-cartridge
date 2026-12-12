/**
 * Click-to-copy detail rows: a click or Enter anywhere on the row copies its text, unless the click landed on a control
 * inside it (copy badge, 전체 보기/접기, links, chips) or ended a text selection made inside the row.
 */
import type { HTMLAttributes } from 'react';

/** Descendants that own the click; the row itself also matches `[role="button"]` and is told apart by identity. */
const ROW_COPY_SKIP = 'a, button, input, textarea, select, summary, [role="button"], .tag-chip';

interface SelectionLike {
	isCollapsed: boolean;
	anchorNode: unknown;
	focusNode: unknown;
	toString(): string;
}

interface RowLike {
	contains(node: unknown): boolean;
	ownerDocument?: { getSelection?(): SelectionLike | null } | null;
}

export interface RowClickEvent {
	target: unknown;
	currentTarget: RowLike;
}

export interface RowKeyEvent {
	key: string;
	repeat?: boolean;
	target: unknown;
	currentTarget: unknown;
	preventDefault(): void;
}

function canClosest(value: unknown): value is { closest(selector: string): unknown } {
	return typeof value === 'object' && value !== null && typeof (value as { closest?: unknown }).closest === 'function';
}

function selectionInside(row: RowLike): boolean {
	const selection = row.ownerDocument?.getSelection?.() ?? null;
	if (!selection || selection.isCollapsed || selection.toString().length === 0) return false;
	return row.contains(selection.anchorNode) || row.contains(selection.focusNode);
}

/** Whether a click on the row should copy: not from a control inside it, and not the end of a selection in it. */
export function rowClickCopies(event: RowClickEvent): boolean {
	const owner = canClosest(event.target) ? event.target.closest(ROW_COPY_SKIP) : null;
	if (owner && owner !== event.currentTarget && event.currentTarget.contains(owner)) return false;
	return !selectionInside(event.currentTarget);
}

/** Whether a key press on the focused row (not a control inside it) should copy. */
export function rowKeyCopies(event: RowKeyEvent): boolean {
	if (event.target !== event.currentTarget || event.repeat) return false;
	return event.key === 'Enter' || event.key === ' ';
}

export type CopyRowProps = Pick<HTMLAttributes<HTMLElement>, 'role' | 'tabIndex' | 'aria-label' | 'onClick' | 'onKeyDown'> & {
	'data-copy-row': '';
};

/** Props that make a detail row copy `copy()` on click or Enter; `label` names the row for assistive tech. */
export function copyRowProps(label: string, copy: () => void): CopyRowProps {
	return {
		role: 'button',
		tabIndex: 0,
		'aria-label': `${label} 복사`,
		'data-copy-row': '',
		onClick: (event) => {
			if (rowClickCopies(event)) copy();
		},
		onKeyDown: (event) => {
			if (!rowKeyCopies(event)) return;
			event.preventDefault();
			copy();
		},
	};
}
