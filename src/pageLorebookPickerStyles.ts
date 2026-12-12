/**
 * Closed Shadow DOM styles and token rewriter for the inline lorebook dropdown (`pageLorebookPicker.ts`).
 */
import { PLUTO_MARK_MASK } from './ui/cartridgeArt';
import tokensCss from './ui/tokens.css?raw';

const OS_DARK_BLOCK = /@media\s*\(prefers-color-scheme:\s*dark\)\s*\{\s*:root\s*\{([^}]*)\}\s*\}/;

/** Rewrites tokens.css `:root` and dark media block to `.pluto-picker-root` inside a closed shadow root. */
export function pickerTokens(css: string): string {
	return css
		.replace(OS_DARK_BLOCK, (_block, dark: string) => `.pluto-picker-root[data-theme='dark'] {${dark}}`)
		.replace(/:root/g, '.pluto-picker-root');
}

export const PICKER_HOST_STYLE =
	'all: initial !important; position: fixed !important; inset: auto !important; top: 0 !important; left: 0 !important; width: 0 !important; height: 0 !important; margin: 0 !important; padding: 0 !important; border: 0 !important; background: transparent !important; overflow: visible !important; z-index: 2147483646 !important; display: block !important;';

export const PICKER_CSS = `${pickerTokens(tokensCss)}
:host { all: initial; }
:host::backdrop { display: none; }
.pluto-picker-root[data-theme='light'] { color-scheme: light; }
.pluto-picker-root[data-theme='dark'] { color-scheme: dark; }
.pluto-picker-root {
	font: 13px/1.45 var(--font);
	color: var(--text);
	letter-spacing: -0.005em;
	font-variant-numeric: tabular-nums;
	word-break: keep-all;
	-webkit-font-smoothing: antialiased;
}
.pluto-picker-root *, .pluto-picker-root *::before, .pluto-picker-root *::after { box-sizing: border-box; }
.pluto-picker-root button, .pluto-picker-root input { font: inherit; }
.mk {
	display: inline-block; flex: none; width: 13px; height: 13px; background-color: var(--brand);
	-webkit-mask: ${PLUTO_MARK_MASK} center / contain no-repeat; mask: ${PLUTO_MARK_MASK} center / contain no-repeat;
}
@keyframes pluto-icon-in {
	from { opacity: 0; }
	to { opacity: 0.9; }
}
@keyframes pluto-counter-in {
	from { opacity: 0; transform: scale(0.92); }
	to { opacity: 1; transform: scale(1); }
}
.badge-btn {
	position: fixed; height: 26px; padding: 0 7px 0 6px; border-radius: 8px;
	display: inline-flex; align-items: center; gap: 5px;
	background: var(--surface-2); color: var(--text);
	border: 1px solid var(--brand-border);
	box-shadow: 0 1px 2px rgb(16 16 16 / 0.08);
	font-size: 11.5px; font-weight: 700; cursor: pointer;
	opacity: 0; transform: none;
	transition: opacity 120ms ease, background-color 120ms ease, border-color 120ms ease;
}
.badge-btn.visible {
	opacity: 0.9; transform: none;
	animation: pluto-icon-in 125ms var(--ease-fade, ease-out) both;
}
.badge-btn.visible [data-role='badge-text'] {
	display: inline-block;
	animation: pluto-counter-in 125ms var(--ease-out, cubic-bezier(0.23, 1, 0.32, 1)) 50ms both;
}
.badge-btn:hover, .badge-btn[aria-expanded='true'] {
	opacity: 1; transform: none; background: var(--selected); border-color: var(--brand);
}
.badge-btn[data-complete='true'] {
	background: var(--badge-sage-bg); color: var(--badge-sage-fg); border-color: transparent;
}
.badge-btn.hidden { display: none !important; }
.picked-chip {
	position: fixed; max-width: 320px; padding: 5px 10px; border-radius: 9px;
	background: var(--surface-pop); color: var(--text); border: 1px solid var(--line-strong);
	box-shadow: var(--popover-shadow); font-size: 11.5px; font-weight: 600;
	display: flex; align-items: center; gap: 6px; pointer-events: none;
}
.picked-chip[data-warn='true'] { background: var(--warn-tint); color: var(--danger-text); border-color: var(--brand-border); }
.picked-chip.hidden { display: none !important; }
@keyframes pluto-dd-in {
	from { opacity: 0; transform: translateY(-4px) scale(0.985); clip-path: inset(0 0 18% 0 round 12px); }
	to { opacity: 1; transform: translateY(0) scale(1); clip-path: inset(0 0 0 0 round 12px); }
}
@keyframes pluto-dd-up {
	from { opacity: 0; transform: translateY(4px) scale(0.985); clip-path: inset(18% 0 0 0 round 12px); }
	to { opacity: 1; transform: translateY(0) scale(1); clip-path: inset(0 0 0 0 round 12px); }
}
.panel {
	position: fixed; border-radius: 12px; overflow: hidden;
	background: var(--surface-pop); color: var(--text);
	border: 1px solid var(--line); box-shadow: var(--popover-shadow);
	display: flex; flex-direction: column;
	transform-origin: top right;
	animation: pluto-dd-in 220ms var(--ease-out, cubic-bezier(0.23, 1, 0.32, 1)) both;
}
.panel[data-place='above'] {
	transform-origin: bottom right;
	animation-name: pluto-dd-up;
}
.panel.hidden { display: none !important; }
.hd {
	display: flex; align-items: center; gap: 7px; padding: 10px 10px 6px 14px;
	background: var(--surface-pop); position: relative;
}
.hd-title { font-size: 13px; font-weight: 600; min-width: 0; flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.hd-count { font-size: 12px; color: var(--text-3); font-weight: 600; white-space: nowrap; }
.hd-count[data-complete='true'] { color: var(--ok-text); }
.more-btn {
	width: 26px; height: 26px; border-radius: 999px; border: 0;
	background: var(--surface-2); color: var(--text-2);
	display: inline-flex; align-items: center; justify-content: center;
	cursor: pointer; flex: none;
	transition: background-color 110ms ease, color 110ms ease;
}
.more-btn:hover, .more-btn[aria-expanded='true'] { background: var(--tint); color: var(--text); }
.more-menu {
	position: absolute; top: 38px; right: 10px; z-index: 4; min-width: 176px;
	padding: 4px; border-radius: 10px;
	background: var(--surface-2); border: 1px solid var(--line-strong); box-shadow: var(--popover-shadow);
	display: flex; flex-direction: column; gap: 2px;
}
.more-menu.hidden { display: none !important; }
.more-item {
	width: 100%; border: 0; background: transparent; color: var(--text); text-align: left;
	padding: 7px 10px; border-radius: 7px; font-size: 12px; font-weight: 500; cursor: pointer;
	display: flex; align-items: center; justify-content: space-between; gap: 8px;
}
.more-item:hover { background: var(--tint); }
.more-item.hidden { display: none !important; }
.more-item[data-danger='true']:hover { background: var(--warn-tint); color: var(--danger-text); }
.more-sub {
	font-size: 11px; color: var(--text-3); max-width: 82px;
	overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.search-wrap { padding: 2px 12px 6px; background: var(--surface-pop); }
.search-box { position: relative; display: flex; align-items: center; }
.search-ic { position: absolute; left: 9px; width: 13px; height: 13px; color: var(--text-3); pointer-events: none; flex: none; }
.search-inp {
	width: 100%; height: 30px; padding: 0 10px 0 28px; border-radius: 8px;
	border: 1px solid var(--line); background: var(--surface-2); color: var(--text);
	font-size: 12px; outline: none;
	transition: border-color 110ms ease, background-color 110ms ease;
}
.search-inp:focus { border-color: var(--brand-border); background: var(--surface); }
.list {
	max-height: 240px; overflow-y: auto; padding: 4px 6px 6px;
	display: flex; flex-direction: column; gap: 2px; scrollbar-width: thin;
	transition: height 155ms var(--ease-out, cubic-bezier(0.23, 1, 0.32, 1));
}
.sec-lbl {
	padding: 6px 8px 3px; font-size: 11px; font-weight: 600; color: var(--text-3);
	display: flex; align-items: center; justify-content: space-between;
}
.row-btn {
	width: 100%; border: 0; background: transparent; color: var(--text); text-align: left;
	border-radius: 9px; padding: 8px 9px; cursor: pointer;
	display: flex; align-items: flex-start; gap: 8px;
	transition: background-color 110ms ease;
}
.row-btn:hover, .row-btn[data-active='true'] { background: var(--tint); }
.row-btn[data-added='true'] { opacity: 0.68; }
.row-btn[data-added='true']:hover { opacity: 1; }
.idx {
	min-width: 24px; padding-top: 1px; font-size: 11px; font-weight: 700; color: var(--text-3);
	display: inline-flex; align-items: center; justify-content: flex-start; gap: 2px; flex: none;
}
.row-btn[data-added='true'] .idx { color: var(--ok-text); }
.row-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
.row-top { display: flex; align-items: center; gap: 6px; min-width: 0; }
.row-title { font-size: 12.5px; font-weight: 600; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; min-width: 0; }
.row-chars { font-size: 11px; color: var(--text-3); white-space: nowrap; flex: none; }
.row-chars[data-over='true'] { color: var(--danger-text); font-weight: 600; }
.row-sub {
	font-size: 11.5px; color: var(--text-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}
.row-badges { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; margin-top: 2px; }
.pill {
	display: inline-flex; align-items: center; padding: 1px 6px; border-radius: 999px;
	font-size: 10.5px; font-weight: 600; background: var(--surface-2); color: var(--text-2);
}
.pill.always { background: var(--badge-slate-bg); color: var(--badge-slate-fg); }
.pill.just { background: var(--badge-sage-bg); color: var(--badge-sage-fg); }
.pill.over { background: var(--warn-tint); color: var(--danger-text); }
.empty { padding: 20px 14px; text-align: center; font-size: 12px; color: var(--text-3); }
.foot {
	padding: 7px 14px 8px; border-top: 1px solid var(--line); background: var(--surface-pop);
	font-size: 11px; color: var(--text-3); display: flex; flex-direction: column; gap: 2px;
}
.foot-row { display: flex; align-items: center; gap: 6px; }
.foot-sub { padding-left: 19px; color: var(--text-3); }
@media (prefers-reduced-motion: reduce) {
	.badge-btn.visible,
	.badge-btn.visible [data-role='badge-text'],
	.panel,
	.panel[data-place='above'] { animation: none !important; }
	.badge-btn.visible { opacity: 0.9; }
	.badge-btn, .list, .row-btn, .more-btn, .search-inp { transition-duration: 0ms !important; }
}
`;
