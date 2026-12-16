/**
 * The save prompt's styles: the list frame's tokens keyed to the page's theme, a transparent canvas so only the card
 * shows, and the prompt's own motion (the slide in and out is the frame's, in the page's float layer). Amber is the
 * primary action, as in the list.
 */
import { SAVE_FRAME_PAD, SAVE_PROMPT_WIDTH } from '../inlineSaveProtocol';
import { toastTokens } from '../pageToast';
import { PLUTO_LOGO_BG } from '../ui/cartridgeArt';
import tokensCss from '../ui/tokens.css?raw';

const SCOPE = '.pl';

export const SAVE_CSS = `${toastTokens(tokensCss, SCOPE)}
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
	--card-shadow: 0 4px 8px -1px rgb(16 16 16 / 0.16), 0 1px 3px rgb(16 16 16 / 0.08);
	position: absolute;
	left: ${SAVE_FRAME_PAD}px;
	top: ${SAVE_FRAME_PAD}px;
	width: min(${SAVE_PROMPT_WIDTH}px, calc(100vw - ${SAVE_FRAME_PAD * 2}px));
	font-family: var(--font);
	-webkit-font-smoothing: antialiased;
	color: var(--text);
}
${SCOPE}[data-theme='dark'] {
	--amber-ink: var(--amber);
	--card-shadow: 0 4px 8px -1px rgb(0 0 0 / 0.55), 0 0 0 1px rgb(255 255 255 / 0.08);
}
.card {
	position: relative;
	box-sizing: border-box;
	width: 100%;
	border-radius: 14px;
	background: var(--surface-pop);
	border: 1px solid var(--line);
	box-shadow: var(--card-shadow);
}
.main, .done { transition: opacity 120ms var(--ease-fade); }
.card.saved .main { opacity: 0; pointer-events: none; position: absolute; inset: 0; visibility: hidden; }
.done { display: none; }
.card.saved .done { display: flex; animation: sp-fade-in 120ms var(--ease-fade); }

.head { display: flex; align-items: flex-start; gap: 8px; padding: 12px 6px 0 14px; }
.logo { flex: none; width: 20px; height: 20px; margin-top: 1px; background: ${PLUTO_LOGO_BG} center / contain no-repeat; }
.title { flex: 1; min-width: 0; font-size: 13px; font-weight: 700; line-height: 20px; overflow-wrap: anywhere; }
.more {
	all: unset;
	box-sizing: border-box;
	flex: none;
	width: 28px;
	height: 28px;
	margin-top: -4px;
	border-radius: 8px;
	display: grid;
	place-items: center;
	color: var(--text-2);
	cursor: pointer;
	transition: background-color 150ms var(--ease-hover);
}
.more:hover, .more[aria-expanded='true'] { background: var(--tint); }
.more:focus-visible, .btn:focus-visible, .menu button:focus-visible { outline: 2px solid var(--amber); outline-offset: 1px; }
.more svg { width: 16px; height: 16px; }

.body { padding: 10px 14px 0; display: flex; flex-direction: column; gap: 6px; }
.name {
	box-sizing: border-box;
	width: 100%;
	height: 34px;
	padding: 0 10px;
	border-radius: 8px;
	border: 1px solid var(--line);
	background: var(--surface-2);
	color: var(--text);
	font: 600 13px/18px var(--font);
	outline: none;
	transition: border-color 150ms var(--ease-hover);
}
.name:focus { border-color: var(--amber); }
.sum { font-size: 12px; line-height: 16px; color: var(--text-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.changed { color: var(--amber-ink); font-weight: 600; }
.err { font-size: 12px; line-height: 16px; color: var(--badge-coral-fg); }
.err[hidden] { display: none; }

.acts { display: flex; justify-content: flex-end; gap: 6px; padding: 12px 10px 10px; }
.btn {
	all: unset;
	box-sizing: border-box;
	height: 30px;
	padding: 0 12px;
	border-radius: 8px;
	display: inline-grid;
	place-items: center;
	font-size: 12px;
	font-weight: 700;
	line-height: 16px;
	white-space: nowrap;
	color: var(--text);
	background: var(--surface-2);
	cursor: pointer;
	transition: background-color 150ms var(--ease-hover), transform 120ms var(--ease-out);
}
.btn:hover { background: var(--tint); }
.btn:active { transform: scale(0.97); }
.btn.primary { color: #1f1300; background: var(--amber); }
.btn.primary:hover { background: color-mix(in oklab, var(--amber) 88%, #fff); }
.btn[disabled] { opacity: 0.55; cursor: default; }
.btn[disabled]:active { transform: none; }

.menu {
	position: absolute;
	top: 38px;
	right: 6px;
	z-index: 2;
	min-width: 200px;
	padding: 4px;
	border-radius: 10px;
	background: var(--surface-pop);
	border: 1px solid var(--line);
	box-shadow: var(--card-shadow);
	transform-origin: top right;
	transform: scale(0.75);
	opacity: 0;
	pointer-events: none;
	transition: transform 150ms var(--ease-menu), opacity 150ms var(--ease-menu);
}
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
}
.menu button:hover { background: var(--tint); }

/* 저장했어요 · 열기: message only, symmetric sides, never wrapped. */
.done { align-items: center; gap: 8px; height: 48px; padding: 0 16px; white-space: nowrap; font-size: 13px; font-weight: 600; }
.done .logo { margin-top: 0; }
.done .sep { color: var(--text-3); }
.open {
	all: unset;
	cursor: pointer;
	color: var(--amber-ink);
	font-weight: 700;
	border-radius: 4px;
}
.open:hover { text-decoration: underline; }
.open:focus-visible { outline: 2px solid var(--amber); outline-offset: 2px; }

@keyframes sp-fade-in { from { opacity: 0; } }
@media (prefers-reduced-motion: reduce) {
	*, *::before, *::after {
		animation-duration: 1ms !important;
		animation-delay: 0ms !important;
		transition-duration: 1ms !important;
		transition-delay: 0ms !important;
	}
}
`;
