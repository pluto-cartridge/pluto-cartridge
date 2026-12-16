/**
 * Where the in-page icon sits on a field, as plain numbers so it is tested without a browser. Rects are viewport
 * coordinates (getBoundingClientRect).
 */

export interface Rect {
	left: number;
	top: number;
	width: number;
	height: number;
}

/** The icon's square box. */
export const ICON_SIZE = 28;
/** Gap between the icon and the box's right edge, and the top edge on a multi-line box. */
export const ICON_INSET = 12;
/** Room left between typed text and the icon. */
const TEXT_GAP = 4;
/** A wrapper wider than this many field widths is a layout box, not the field's visual frame. */
export const MAX_WRAPPER_RATIO = 1.25;

const right = (rect: Rect) => rect.left + rect.width;
const bottom = (rect: Rect) => rect.top + rect.height;

function contains(outer: Rect, inner: Rect): boolean {
	const slack = 0.5;
	return (
		outer.left <= inner.left + slack &&
		outer.top <= inner.top + slack &&
		right(outer) >= right(inner) - slack &&
		bottom(outer) >= bottom(inner) - slack
	);
}

/**
 * The box the icon is placed against: the field itself, or the outermost of its framed ancestors (nearest first) that
 * still contains it and is at most 1.25x its width. A frame taller than the field by more than a line is a section,
 * not a frame, and ends the walk.
 */
export function visualBox(field: Rect, framedAncestors: readonly Rect[]): Rect {
	let box = field;
	for (const candidate of framedAncestors) {
		if (!contains(candidate, field)) break;
		if (candidate.width > field.width * MAX_WRAPPER_RATIO) break;
		if (candidate.height > field.height + 48) break;
		box = candidate;
	}
	return box;
}

export interface IconPlacementInput {
	/** The field's own rect. */
	field: Rect;
	/** visualBox(): what the icon is aligned to. */
	box: Rect;
	multiline: boolean;
	/** Width of a classic (space-taking) vertical scrollbar inside the field; 0 for overlay scrollbars or none. */
	scrollbar: number;
	/** What the site draws inside the frame (a character counter, a clear button); the icon keeps clear of it. */
	obstacles?: readonly Rect[];
}

export interface IconPlacement {
	/** The icon's top-left corner, viewport coordinates. */
	left: number;
	top: number;
	/**
	 * The field's right padding that keeps typed text clear of the icon, or null when the icon sits outside the field's
	 * text area and the padding can stay.
	 */
	paddingRight: number | null;
}

function overlaps(a: Rect, b: Rect): boolean {
	return a.left < right(b) && right(a) > b.left && a.top < bottom(b) && bottom(a) > b.top;
}

/** Sub-pixel slack for a mark drawn flush with the box's edge. */
const EDGE_SLACK = 1;

/** A site mark is drawn inside the field's box; a counter in the label row or a wider wrapper is not one. */
function inside(inner: Rect, outer: Rect): boolean {
	return (
		inner.left >= outer.left - EDGE_SLACK &&
		inner.top >= outer.top - EDGE_SLACK &&
		right(inner) <= right(outer) + EDGE_SLACK &&
		bottom(inner) <= bottom(outer) + EDGE_SLACK
	);
}

/**
 * Steps the icon left past anything of the site's at its spot. It stays put rather than cross the frame's middle:
 * past that it would sit over what the creator types.
 */
function clearOf(left: number, top: number, box: Rect, obstacles: readonly Rect[]): number {
	const floor = box.left + box.width / 2;
	let at = left;
	for (let moved = true; moved; ) {
		moved = false;
		const icon = { left: at - TEXT_GAP, top, width: ICON_SIZE + TEXT_GAP * 2, height: ICON_SIZE };
		for (const obstacle of obstacles) {
			if (obstacle.width <= 0 || obstacle.height <= 0 || !inside(obstacle, box) || !overlaps(icon, obstacle)) continue;
			const next = obstacle.left - TEXT_GAP - ICON_SIZE;
			if (next < floor) return left;
			at = next;
			moved = true;
			break;
		}
	}
	return at;
}

export function iconPlacement({ field, box, multiline, scrollbar, obstacles = [] }: IconPlacementInput): IconPlacement {
	const top = multiline
		? box.top + ICON_INSET
		: box.top + Math.round((box.height - ICON_SIZE) / 2);
	const left = clearOf(right(box) - ICON_INSET - Math.max(0, scrollbar) - ICON_SIZE, top, box, obstacles);
	const overlap = right(field) - left;
	return {
		left,
		top,
		paddingRight: overlap > 0 ? Math.ceil(overlap - Math.max(0, scrollbar) + TEXT_GAP) : null,
	};
}

/** The padding to write: never less than what the page already gave the field. */
export interface ScrollbarInput {
	multiline: boolean;
	offsetWidth: number;
	clientWidth: number;
	borderLeft: number;
	borderRight: number;
	scrollHeight: number;
	clientHeight: number;
	/** The field's computed `overflow-y`. */
	overflowY: string;
}

/**
 * Width of the classic scrollbar inside a field. A single-line input has none: Chrome can leave an input's padding
 * out of its `clientWidth`, so the width difference would read the padding (and then our own padding) as a
 * scrollbar. A multi-line box has one while it scrolls, and always with `overflow-y: scroll`.
 */
export function scrollbarWidth(input: ScrollbarInput): number {
	if (!input.multiline) return 0;
	const scrolls =
		input.overflowY === 'scroll' || ((input.overflowY === 'auto' || input.overflowY === 'overlay') && input.scrollHeight > input.clientHeight);
	if (!scrolls) return 0;
	return Math.max(0, input.offsetWidth - input.clientWidth - input.borderLeft - input.borderRight);
}

export function paddingToApply(placement: IconPlacement, currentPaddingRight: number): number | null {
	if (placement.paddingRight === null) return null;
	return placement.paddingRight > currentPaddingRight ? placement.paddingRight : null;
}

/** A field this narrow or short keeps no icon: it would cover what the creator types. */
export function fieldFitsIcon(field: Rect): boolean {
	return field.width >= ICON_SIZE * 3 && field.height >= 20;
}
