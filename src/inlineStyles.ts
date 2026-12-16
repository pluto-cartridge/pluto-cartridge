/**
 * Styles of the in-page icon's shadow roots: the icon itself, and the floating layer (tooltip, truncation labels,
 * toast). The palette is tokens.css keyed to the page's theme; amber marks what Pluto just wrote, coral what it cut.
 */
import { SAVE_FRAME_PAD, SAVE_PROMPT_INSET, SAVE_PROMPT_WIDTH } from './inlineSaveProtocol';
import { toastTokens } from './pageToast';
import { PLUTO_LOGO_BG } from './ui/cartridgeArt';
import tokensCss from './ui/tokens.css?raw';

const SCOPE = '.pl';

const BASE = `${toastTokens(tokensCss, SCOPE)}
:host { all: initial; }
:host::backdrop { display: none; }
${SCOPE} {
	--amber: #f5a524;
	--amber-ink: #b86e00;
	--coral: var(--badge-coral-fg);
	--ease-hover: cubic-bezier(0.22, 1, 0.36, 1);
	--ease-pop: cubic-bezier(0.34, 1.56, 0.64, 1);
	font-family: var(--font);
	-webkit-font-smoothing: antialiased;
}
${SCOPE}[data-theme='light'] { color-scheme: light; }
${SCOPE}[data-theme='dark'] { color-scheme: dark; --amber-ink: var(--amber); }
.logo {
	display: block;
	/* 20px logo in the 28px icon box (4px margin): founder pick 12/13 from a 16-21px live comparison */
	width: 20px;
	height: 20px;
	background: ${PLUTO_LOGO_BG} center / contain no-repeat;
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

/** The host the icon lives on: placed against the field, in the field's own stacking context. */
export const ICON_HOST_STYLE =
	'all: initial !important; position: absolute !important; display: block !important; width: 28px !important; height: 28px !important; margin: 0 !important; padding: 0 !important; border: 0 !important; background: transparent !important; pointer-events: auto !important;';

export const ICON_CSS = `${BASE}
${SCOPE} { position: absolute; inset: 0; }
.ic {
	all: unset;
	box-sizing: border-box;
	position: absolute;
	top: 0;
	right: 0;
	width: 28px;
	height: 28px;
	border-radius: 8px;
	display: grid;
	place-items: center;
	overflow: hidden;
	cursor: pointer;
	opacity: 0.9;
	background: rgb(255 255 255 / 0.07);
	box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.1);
	animation: pl-ic-in 125ms ease-in-out backwards;
	transition: opacity 150ms var(--ease-hover), transform 150ms var(--ease-hover), background-color 150ms var(--ease-hover), box-shadow 150ms var(--ease-hover);
}
${SCOPE}[data-theme='light'] .ic {
	background: rgb(16 16 16 / 0.05);
	box-shadow: inset 0 0 0 1px rgb(16 16 16 / 0.1);
}
.ic .logo {
	animation: pl-logo-in 180ms var(--ease-out) 40ms backwards;
	transition: transform 150ms var(--ease-hover);
}
.ic:hover { opacity: 1; }
.ic:hover .logo { transform: scale(1.08); }
.ic:active { transform: scale(0.92); }
.ic[aria-expanded='true'] {
	opacity: 1;
	background: color-mix(in oklab, var(--amber) 18%, transparent);
	box-shadow: inset 0 0 0 1px color-mix(in oklab, var(--amber) 55%, transparent);
}
.ic.out { animation: pl-ic-out 100ms ease-in forwards; pointer-events: none; }
@keyframes pl-ic-in {
	from { opacity: 0; width: 0; }
	to { opacity: 0.9; width: 28px; }
}
@keyframes pl-logo-in {
	from { opacity: 0; transform: scale(0.7) rotate(-12deg); }
	to { opacity: 1; transform: none; }
}
@keyframes pl-ic-out {
	from { width: 28px; }
	to { opacity: 0; width: 0; }
}
`;

/** The floating layer: one fixed, click-through sheet over the viewport, in the top layer where the browser has one. */
export const FLOAT_HOST_STYLE =
	'all: initial !important; position: fixed !important; inset: 0 !important; width: 100vw !important; height: 100vh !important; max-width: none !important; max-height: none !important; margin: 0 !important; padding: 0 !important; border: 0 !important; background: transparent !important; overflow: visible !important; pointer-events: none !important; z-index: 2147483647 !important; display: block !important;';

export const FLOAT_CSS = `${BASE}
${SCOPE} { position: fixed; inset: 0; pointer-events: none; }
.toast-layer { position: absolute; inset: 0; z-index: 1; }
.menu-layer { position: absolute; inset: 0; z-index: 2; }
.tip-layer { position: absolute; inset: 0; z-index: 3; }

.tip {
	position: absolute;
	padding: 6px 9px;
	border-radius: 8px;
	background: var(--surface-pop);
	color: var(--text);
	box-shadow: var(--popover-shadow);
	font-size: 12px;
	font-weight: 600;
	line-height: 16px;
	white-space: nowrap;
	animation: pl-fade-in 120ms var(--ease-fade) backwards;
}

.cut {
	position: absolute;
	padding: 2px 7px;
	border-radius: 6px;
	background: var(--surface-pop);
	color: var(--coral);
	box-shadow: var(--popover-shadow);
	font-size: 11px;
	font-weight: 700;
	line-height: 16px;
	white-space: nowrap;
	animation: pl-fade-in 150ms var(--ease-fade) 300ms backwards;
	transition: opacity 180ms var(--ease-fade);
}
.cut.out { opacity: 0; }

.toast {
	position: absolute;
	left: 50%;
	bottom: 24px;
	max-width: min(440px, calc(100vw - 32px));
	transform: translateX(-50%);
	box-sizing: border-box;
	display: flex;
	align-items: center;
	gap: 10px;
	padding: 8px 8px 8px 14px;
	border-radius: 12px;
	background: var(--surface-pop);
	color: var(--text);
	border: 1px solid var(--line);
	box-shadow: var(--popover-shadow);
	overflow: hidden;
	pointer-events: auto;
	white-space: nowrap;
	animation: pl-toast-in 320ms var(--ease-pop) backwards;
	transition: padding 120ms var(--ease-fade);
}
.toast.out { animation: pl-toast-out 180ms ease-in forwards; }
.toast.done { padding: 8px 16px; }
.toast .logo { flex: none; width: 18px; height: 18px; }
.toast .txt { position: relative; display: block; flex: 0 1 auto; min-width: 0; overflow: hidden; }
.toast .swap { display: flex; flex-direction: column; min-width: 0; transition: opacity 120ms var(--ease-fade); }
.toast .swap.b { position: absolute; left: 0; top: 0; opacity: 0; font-size: 13px; font-weight: 600; line-height: 18px; }
.toast.done .swap.a { position: absolute; left: 0; top: 0; opacity: 0; }
.toast.done .swap.b { position: static; opacity: 1; }
.toast .line { display: flex; min-width: 0; font-size: 13px; font-weight: 600; line-height: 18px; }
.toast .nm { overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.toast .rest { flex: none; white-space: pre; }
.toast .rest:only-child { flex: 1; white-space: normal; word-break: keep-all; overflow-wrap: anywhere; }
.toast .warn { font-size: 12px; line-height: 16px; color: var(--coral); overflow: hidden; text-overflow: ellipsis; }
.toast .undo {
	all: unset;
	flex: none;
	box-sizing: border-box;
	max-width: 96px;
	padding: 6px 10px;
	border-radius: 8px;
	font-size: 13px;
	font-weight: 700;
	line-height: 16px;
	color: var(--text);
	cursor: pointer;
	overflow: hidden;
	transition: background-color 150ms var(--ease-hover), max-width 120ms var(--ease-fade), padding 120ms var(--ease-fade), opacity 120ms var(--ease-fade), margin 120ms var(--ease-fade);
}
.toast .undo:hover { background: var(--tint); }
.toast .undo:focus-visible { outline: 2px solid var(--amber); outline-offset: 1px; }
.toast.done .undo { max-width: 0; padding: 6px 0; margin-left: -10px; opacity: 0; pointer-events: none; }
.toast .bar {
	position: absolute;
	left: 0;
	right: 0;
	bottom: 0;
	height: 2px;
	background: color-mix(in oklab, var(--amber) 70%, transparent);
	transform-origin: left center;
	animation: pl-bar var(--ttl, 5000ms) linear forwards;
}
.toast:hover .bar { animation-play-state: paused; }
.toast.done .bar { display: none; }
.list-frame {
	position: absolute;
	display: block;
	border: 0;
	margin: 0;
	padding: 0;
	background: transparent;
	color-scheme: normal;
	pointer-events: auto;
	visibility: hidden;
	transition: opacity 120ms ease-in, transform 120ms ease-in;
}
.list-frame.shown { visibility: visible; }
/* The save prompt: top right of the viewport, slides 24px in from the right with a fade; out faster. */
.save-frame {
	position: absolute;
	top: ${SAVE_PROMPT_INSET - SAVE_FRAME_PAD}px;
	right: ${SAVE_PROMPT_INSET - SAVE_FRAME_PAD}px;
	width: ${SAVE_PROMPT_WIDTH + SAVE_FRAME_PAD * 2}px;
	max-width: calc(100vw - ${2 * (SAVE_PROMPT_INSET - SAVE_FRAME_PAD)}px);
	height: 0;
	display: block;
	border: 0;
	margin: 0;
	padding: 0;
	background: transparent;
	color-scheme: normal;
	pointer-events: auto;
	visibility: hidden;
	opacity: 0;
	transform: translateX(24px);
	transition: opacity 260ms var(--ease-hover), transform 260ms var(--ease-hover);
}
.save-frame.shown { visibility: visible; opacity: 1; transform: none; }
.save-frame.out {
	opacity: 0;
	transform: translateX(24px);
	pointer-events: none;
	transition: opacity 160ms var(--ease-out), transform 160ms var(--ease-out);
}
.list-frame.out { opacity: 0; transform: translateY(-4px); pointer-events: none; }
.list-frame.out.above { transform: translateY(4px); }
@keyframes pl-fade-in { from { opacity: 0; } }
@keyframes pl-toast-in {
	from { opacity: 0; transform: translate(-50%, 16px) scale(0.96); }
	to { opacity: 1; transform: translateX(-50%); }
}
@keyframes pl-toast-out {
	from { opacity: 1; transform: translateX(-50%); }
	to { opacity: 0; transform: translate(-50%, 8px); }
}
@keyframes pl-bar { from { transform: scaleX(1); } to { transform: scaleX(0); } }
`;
