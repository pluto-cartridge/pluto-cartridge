/**
 * The list frame's styles: tokens.css keyed to the page's theme (like the in-page toast), a transparent canvas so only
 * the card shows over the site, and the list's motion. Amber marks the active row's ↵, the filter's match and focus.
 */
import { toastTokens } from '../pageToast';
import { LIST_FRAME_PAD, LIST_WIDTH, ROW_HEIGHT } from '../inlineList';
import tokensCss from '../ui/tokens.css?raw';

const SCOPE = '.pl';

export const LIST_HEAD_HEIGHT = 44;
export const LIST_FOOT_HEIGHT = 44;
/** Space above the first row and below the last. */
export const ROWS_PAD = 4;

export const LIST_CSS = `${toastTokens(tokensCss, SCOPE)}
html, body {
	margin: 0;
	padding: 0;
	background: transparent;
	overflow: hidden;
	color-scheme: normal;
}
${SCOPE} {
	--amber: #f5a524;
	--amber-ink: #b86e00;
	--ease-hover: cubic-bezier(0.22, 1, 0.36, 1);
	--ease-menu: cubic-bezier(0.33, 1, 0.68, 1);
	/* Held inside the frame's ${LIST_FRAME_PAD}px margin: a wider shadow would be cut square at the frame's edge. */
	--list-shadow: 0 4px 8px -1px rgb(16 16 16 / 0.16), 0 1px 3px rgb(16 16 16 / 0.08);
	position: absolute;
	left: ${LIST_FRAME_PAD}px;
	top: ${LIST_FRAME_PAD}px;
	width: ${LIST_WIDTH}px;
	font-family: var(--font);
	-webkit-font-smoothing: antialiased;
	color: var(--text);
	user-select: none;
}
${SCOPE}[data-theme='dark'] {
	--amber-ink: var(--amber);
	--list-shadow: 0 4px 8px -1px rgb(0 0 0 / 0.55), 0 0 0 1px rgb(255 255 255 / 0.08);
}
.card {
	position: relative;
	box-sizing: border-box;
	width: ${LIST_WIDTH}px;
	border-radius: 14px;
	background: var(--surface-pop);
	border: 1px solid var(--line);
	box-shadow: var(--list-shadow);
	/* The unfold reveals from the field's side; the clip reaches into the frame's margin so the shadow shows. */
	clip-path: inset(-${LIST_FRAME_PAD}px -${LIST_FRAME_PAD}px 100% -${LIST_FRAME_PAD}px round 14px);
	opacity: 0;
}
.card.above { clip-path: inset(100% -${LIST_FRAME_PAD}px -${LIST_FRAME_PAD}px -${LIST_FRAME_PAD}px round 14px); }
.card.in {
	clip-path: inset(-${LIST_FRAME_PAD}px round 14px);
	opacity: 1;
	transition: clip-path 250ms var(--ease-out) 50ms, opacity 120ms var(--ease-fade) 50ms;
}
.card.in.menu-open { clip-path: none; }
.card:not(.in) .row { animation: none; }

.head {
	display: flex;
	align-items: center;
	gap: 6px;
	height: ${LIST_HEAD_HEIGHT}px;
	padding: 0 6px 0 14px;
	box-sizing: border-box;
	border-bottom: 1px solid var(--line);
}
.title { font-size: 13px; font-weight: 700; line-height: 18px; white-space: nowrap; }
.count { flex: 1; font-size: 12px; line-height: 16px; color: var(--text-3); white-space: nowrap; }
.more {
	all: unset;
	box-sizing: border-box;
	width: 30px;
	height: 30px;
	border-radius: 8px;
	display: grid;
	place-items: center;
	color: var(--text-2);
	cursor: pointer;
	transition: background-color 150ms var(--ease-hover);
}
.more:hover, .more[aria-expanded='true'] { background: var(--tint); }
.more svg { width: 16px; height: 16px; }

.rows {
	position: relative;
	box-sizing: border-box;
	padding: ${ROWS_PAD}px 6px;
	/* The level slide moves the rows sideways; it must not grow scrollbars. */
	overflow-x: hidden;
	overflow-y: auto;
	overscroll-behavior: contain;
	scrollbar-width: thin;
	transition: height 150ms var(--ease-out);
}
.rows.fade-top { mask-image: linear-gradient(to bottom, transparent 0, #000 18px); }
.rows.fade-bottom { mask-image: linear-gradient(to top, transparent 0, #000 18px); }
.rows.fade-top.fade-bottom { mask-image: linear-gradient(to bottom, transparent 0, #000 18px, #000 calc(100% - 18px), transparent 100%); }
.row {
	display: flex;
	align-items: center;
	gap: 10px;
	height: ${ROW_HEIGHT}px;
	padding: 0 8px;
	box-sizing: border-box;
	border-radius: 10px;
	cursor: pointer;
	transition: background-color 150ms var(--ease-hover), transform 150ms var(--ease-hover);
	animation: pl-row-in 200ms var(--ease-out) backwards;
	animation-delay: calc(50ms + var(--i, 0) * 28ms);
}
.row[aria-selected='true'] { background: var(--tint); }
.row[aria-disabled='true'] { cursor: default; }
.row[aria-disabled='true'] .art, .row[aria-disabled='true'] .txt { opacity: 0.45; }
.row[aria-disabled='true']:active { transform: none; }
.row[aria-disabled='true']:hover .art { transform: none; }
.row:active { transform: scale(0.985); }
.art {
	flex: none;
	position: relative;
	width: 34px;
	height: 34px;
	border-radius: 8px;
	overflow: hidden;
	box-shadow: inset 0 0 0 1px var(--cart-edge);
	transition: transform 150ms var(--ease-hover);
}
.art svg { position: absolute; inset: 0; width: 100%; height: 100%; }
.art.empty { display: grid; place-items: center; background: var(--paper); color: var(--ink); }
.art.empty .mark { width: 18px; height: 18px; background: currentColor; }
.row:hover .art, .row[aria-selected='true'] .art { transform: scale(1.06); }
.txt { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.nm, .sub { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.nm { font-size: 13px; font-weight: 600; line-height: 18px; }
.nm mark { background: none; color: var(--amber-ink); font-weight: 700; }
.sub { font-size: 12px; line-height: 16px; color: var(--text-3); }
.enter {
	flex: none;
	width: 22px;
	height: 22px;
	border-radius: 6px;
	display: grid;
	place-items: center;
	font-size: 12px;
	color: var(--amber-ink);
	background: color-mix(in oklab, var(--amber) 16%, transparent);
	opacity: 0;
	transform: scale(0.8);
	transition: opacity 120ms var(--ease-fade), transform 120ms var(--ease-fade);
}
.row[aria-selected='true'] .enter { opacity: 1; transform: none; }

.card [hidden] { display: none; }
.filter {
	box-sizing: border-box;
	width: calc(100% - 20px);
	margin: 8px 10px 2px;
	padding: 6px 9px;
	font: inherit;
	font-size: 12px;
	color: var(--text);
	background: var(--surface-2);
	border: 1px solid var(--line);
	border-radius: 7px;
}
.choices { display: flex; align-items: baseline; gap: 8px; }
.cancel { all: unset; cursor: pointer; font-size: 12px; padding: 7px 10px; border-radius: 8px; background: var(--surface-2); }
.cancel:hover { background: var(--tint); }
.choices button:focus-visible { outline: 2px solid var(--brand); }
.empty-title, .empty-body { overflow-wrap: anywhere; }
.empty-state {
	padding: 18px 16px 16px;
	display: flex;
	flex-direction: column;
	gap: 6px;
	animation: pl-row-in 200ms var(--ease-out) 50ms backwards;
}
.empty-title { font-size: 13px; font-weight: 700; line-height: 18px; }
.empty-body { font-size: 12px; line-height: 18px; color: var(--text-2); }
.save {
	all: unset;
	box-sizing: border-box;
	align-self: flex-start;
	margin-top: 6px;
	padding: 7px 12px;
	border-radius: 8px;
	font-size: 12px;
	font-weight: 700;
	line-height: 16px;
	color: #fff;
	background: var(--brand);
	cursor: pointer;
	transition: background-color 150ms var(--ease-hover), transform 80ms var(--ease-hover);
}
.save:hover { background: var(--brand-hover); }
.save:active { transform: scale(0.97); }
.no-hit { padding: 18px 16px; font-size: 12px; line-height: 18px; color: var(--text-2); overflow-wrap: anywhere; }

.foot {
	display: flex;
	align-items: center;
	gap: 8px;
	height: ${LIST_FOOT_HEIGHT}px;
	padding: 0 8px 0 14px;
	box-sizing: border-box;
	border-top: 1px solid var(--line);
}
.foot[hidden] { display: none; }
.ftxt { position: relative; flex: 1; min-width: 0; height: 16px; font-size: 12px; line-height: 16px; color: var(--text-2); }
.ftxt span { position: absolute; inset: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; transition: opacity 120ms var(--ease-fade); }
.ftxt span[hidden] { display: block; opacity: 0; }
.seg { flex: none; display: flex; padding: 2px; border-radius: 8px; background: var(--surface-2); }
.seg button {
	all: unset;
	box-sizing: border-box;
	padding: 4px 8px;
	border-radius: 6px;
	font-size: 11px;
	font-weight: 600;
	line-height: 14px;
	color: var(--text-2);
	cursor: pointer;
	white-space: nowrap;
	transition: background-color 120ms var(--ease-fade), color 120ms var(--ease-fade);
}
.seg button:hover { color: var(--text); }
.seg button[aria-checked='true'] { background: var(--surface-pop); color: var(--text); box-shadow: 0 1px 2px rgb(16 16 16 / 0.12); }

.menu {
	position: absolute;
	top: ${LIST_HEAD_HEIGHT - 4}px;
	right: 6px;
	z-index: 2;
	min-width: 220px;
	padding: 4px;
	border-radius: 10px;
	background: var(--surface-pop);
	border: 1px solid var(--line);
	box-shadow: var(--list-shadow);
	transform-origin: top right;
	transform: scale(0.75);
	opacity: 0;
	pointer-events: none;
	transition: transform 150ms var(--ease-menu), opacity 150ms var(--ease-menu);
}
.menu:not(.open) { visibility: hidden; }
.menu.open { transform: none; opacity: 1; pointer-events: auto; }
.menu button {
	all: unset;
	box-sizing: border-box;
	display: block;
	width: 100%;
	padding: 8px 10px;
	border-radius: 6px;
	font-size: 12px;
	font-weight: 600;
	line-height: 16px;
	white-space: nowrap;
	color: var(--text);
	cursor: pointer;
	transition: background-color 150ms var(--ease-hover);
}
.menu button.active, .menu button:hover { background: var(--tint); }

/* Lorebook mode: ‹ back to the cartridges, 모두 넣기 on a cartridge, 추가됨 on an entry the page holds. */
.back {
	all: unset;
	flex: none;
	box-sizing: border-box;
	width: 26px;
	height: 26px;
	margin-left: -8px;
	border-radius: 8px;
	display: grid;
	place-items: center;
	color: var(--text-2);
	cursor: pointer;
	transition: background-color 150ms var(--ease-hover);
}
.back:hover { background: var(--tint); }
.back[hidden] { display: none; }
.back svg { width: 16px; height: 16px; }
.lore .title { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.lore .count { flex: 1 0 auto; }
.view.slide-fwd { animation: pl-slide-fwd 180ms cubic-bezier(0.22, 1, 0.36, 1); }
.view.slide-back { animation: pl-slide-back 180ms cubic-bezier(0.22, 1, 0.36, 1); }
.view.slide-fwd .row, .view.slide-back .row { animation: none; }
.row.entry { padding-left: 12px; }
.all {
	all: unset;
	flex: none;
	box-sizing: border-box;
	padding: 4px 8px;
	border-radius: 6px;
	font-size: 11px;
	font-weight: 600;
	line-height: 14px;
	white-space: nowrap;
	color: var(--text-2);
	background: var(--surface-2);
	cursor: pointer;
	opacity: 0;
	transition: opacity 120ms var(--ease-fade), background-color 150ms var(--ease-hover), color 150ms var(--ease-hover);
}
.row:hover .all, .row[aria-selected='true'] .all, .all:focus-visible { opacity: 1; }
.all:hover { color: var(--text); background: var(--tint); }
.all:active { transform: scale(0.97); }
.go { flex: none; width: 14px; font-size: 16px; line-height: 16px; text-align: center; color: var(--text-3); }
.added {
	flex: none;
	padding: 2px 6px;
	border-radius: 6px;
	font-size: 11px;
	font-weight: 600;
	line-height: 14px;
	color: var(--text-3);
	background: var(--surface-2);
}

button:focus-visible, .row:focus-visible { outline: 2px solid var(--amber); outline-offset: 1px; }

@keyframes pl-row-in {
	from { opacity: 0; transform: translateY(4px); }
}
@keyframes pl-slide-fwd {
	from { opacity: 0; transform: translateX(16px); }
}
@keyframes pl-slide-back {
	from { opacity: 0; transform: translateX(-16px); }
}
@media (prefers-reduced-motion: reduce) {
	*, *::before, *::after {
		animation-duration: 1ms !important;
		animation-delay: 0ms !important;
		transition-duration: 1ms !important;
		transition-delay: 0ms !important;
	}
}
`;
