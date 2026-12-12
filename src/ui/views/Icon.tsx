/** Line icons (24-unit grid, stroke = currentColor), shared by every screen. */
import type { ReactElement } from 'react';

const PATHS = {
	check: <polyline points="20 6 9 17 4 12" />,
	search: (
		<>
			<circle cx="11" cy="11" r="7" />
			<line x1="20" y1="20" x2="16.6" y2="16.6" />
		</>
	),
	save: (
		<>
			<path d="M12 3v12" />
			<path d="M7 10l5 5 5-5" />
			<path d="M5 21h14" />
		</>
	),
	export: (
		<>
			<path d="M12 15V3" />
			<path d="M7 8l5-5 5 5" />
			<path d="M5 21h14" />
		</>
	),
	fill: (
		<>
			<path d="M4 8V5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-3" />
			<path d="M2 12h11" />
			<path d="M10 9l3 3-3 3" />
		</>
	),
	box: (
		<>
			<rect x="3" y="4" width="18" height="5" rx="1.5" />
			<path d="M5 9v9a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9" />
			<path d="M10 13h4" />
		</>
	),
	user: (
		<>
			<circle cx="12" cy="8" r="4" />
			<path d="M4 21a8 8 0 0 1 16 0" />
		</>
	),
	cloud: <path d="M7 18a5 5 0 0 1-.6-9.96A6 6 0 0 1 18 9a4.5 4.5 0 0 1-.5 9z" />,
	devices: (
		<>
			<rect x="2" y="4" width="14" height="10" rx="1.5" />
			<path d="M6 18h6" />
			<rect x="17" y="8" width="5" height="12" rx="1" />
		</>
	),
	lock: (
		<>
			<rect x="5" y="11" width="14" height="10" rx="2" />
			<path d="M8 11V8a4 4 0 0 1 8 0v3" />
		</>
	),
	text: (
		<>
			<line x1="4" y1="6" x2="20" y2="6" />
			<line x1="4" y1="12" x2="20" y2="12" />
			<line x1="4" y1="18" x2="13" y2="18" />
		</>
	),
	chevR: <polyline points="9 6 15 12 9 18" />,
	chevL: <polyline points="15 6 9 12 15 18" />,
	chevD: <polyline points="6 9 12 15 18 9" />,
	x: (
		<>
			<line x1="6" y1="6" x2="18" y2="18" />
			<line x1="18" y1="6" x2="6" y2="18" />
		</>
	),
	shield: <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />,
	refresh: (
		<>
			<path d="M21 12a9 9 0 1 1-2.64-6.36" />
			<polyline points="21 3 21 9 15 9" />
		</>
	),
	pencil: <path d="M4 20h4L19 9l-4-4L4 16z" />,
	more: (
		<>
			<circle cx="5" cy="12" r="1" />
			<circle cx="12" cy="12" r="1" />
			<circle cx="19" cy="12" r="1" />
		</>
	),
	panel: (
		<>
			<rect x="3" y="4" width="18" height="16" rx="2" />
			<line x1="15" y1="4" x2="15" y2="20" />
		</>
	),
	ban: (
		<>
			<circle cx="12" cy="12" r="9" />
			<line x1="5.6" y1="5.6" x2="18.4" y2="18.4" />
		</>
	),
	menu: (
		<>
			<line x1="4" y1="7" x2="20" y2="7" />
			<line x1="4" y1="12" x2="20" y2="12" />
			<line x1="4" y1="17" x2="20" y2="17" />
		</>
	),
	plus: (
		<>
			<line x1="12" y1="5" x2="12" y2="19" />
			<line x1="5" y1="12" x2="19" y2="12" />
		</>
	),
	filter: <polygon points="3 5 21 5 14 13 14 19 10 21 10 13 3 5" />,
	sort: (
		<>
			<line x1="4" y1="7" x2="14" y2="7" />
			<line x1="4" y1="12" x2="11" y2="12" />
			<line x1="4" y1="17" x2="8" y2="17" />
			<polyline points="17 15 19.5 18 22 15" />
			<line x1="19.5" y1="6" x2="19.5" y2="18" />
		</>
	),
	bulk: (
		<>
			<rect x="3.5" y="4" width="7" height="7" rx="1.5" />
			<polyline points="5.5 7.5 6.8 8.8 8.8 6.5" />
			<line x1="14" y1="7.5" x2="20.5" y2="7.5" />
			<rect x="3.5" y="13.5" width="7" height="7" rx="1.5" />
			<line x1="14" y1="17" x2="20.5" y2="17" />
		</>
	),
	copy: (
		<>
			<rect x="9" y="9" width="11" height="11" rx="2" />
			<path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
		</>
	),
	trash: (
		<>
			<polyline points="3 6 5 6 21 6" />
			<path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
			<path d="M10 11v6" />
			<path d="M14 11v6" />
			<path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2" />
		</>
	),
	info: (
		<>
			<circle cx="12" cy="12" r="9" />
			<line x1="12" y1="16" x2="12" y2="12" />
			<circle cx="12" cy="8.5" r="0.6" />
		</>
	),
	globe: (
		<>
			<circle cx="12" cy="12" r="9" />
			<ellipse cx="12" cy="12" rx="4" ry="9" />
			<line x1="3" y1="12" x2="21" y2="12" />
		</>
	),
	sliders: (
		<>
			<line x1="4" y1="7" x2="20" y2="7" />
			<circle cx="9" cy="7" r="2" />
			<line x1="4" y1="17" x2="20" y2="17" />
			<circle cx="15" cy="17" r="2" />
		</>
	),
	moreV: (
		<>
			<circle cx="12" cy="5.5" r="1.2" />
			<circle cx="12" cy="12" r="1.2" />
			<circle cx="12" cy="18.5" r="1.2" />
		</>
	),
	chevDD: (
		<>
			<polyline points="7 8 12 13 17 8" />
			<polyline points="7 13 12 18 17 13" />
		</>
	),
	home: (
		<>
			<path d="M4 10.5 12 4l8 6.5V19a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 19z" />
			<path d="M9.5 20.5v-6h5v6" />
		</>
	),
	external: (
		<>
			<path d="M15 3h6v6" />
			<path d="M10 14 21 3" />
			<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
		</>
	),
	fileIn: (
		<>
			<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
			<polyline points="14 2 14 8 20 8" />
			<path d="M12 18v-6" />
			<polyline points="9 15 12 12 15 15" />
		</>
	),
	note: (
		<>
			<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
			<polyline points="14 3 14 8 19 8" />
			<line x1="9" y1="13" x2="15" y2="13" />
			<line x1="9" y1="17" x2="13" y2="17" />
		</>
	),
	folder: (
		<>
			<path d="M3 6a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
		</>
	),
	grid: (
		<>
			<rect x="4" y="4" width="7" height="7" rx="1.5" />
			<rect x="13" y="4" width="7" height="7" rx="1.5" />
			<rect x="4" y="13" width="7" height="7" rx="1.5" />
			<rect x="13" y="13" width="7" height="7" rx="1.5" />
		</>
	),
	vaultAll: (
		<>
			<rect x="4" y="4" width="7" height="7" rx="1.5" />
			<rect x="13" y="4" width="7" height="7" rx="1.5" />
			<rect x="4" y="13" width="7" height="7" rx="1.5" />
			<rect x="13" y="13" width="7" height="7" rx="1.5" />
		</>
	),
	restore: (
		<>
			<path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
			<polyline points="3 3 3 8 8 8" />
		</>
	),
	tag: (
		<>
			<path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L3 13V4h9l8.59 8.59a2 2 0 0 1 0 2.82z" />
			<circle cx="7.5" cy="8.5" r="1" />
		</>
	),
	wand: (
		<>
			<path d="M15 4V2" />
			<path d="M15 16v-2" />
			<path d="M8 9h2" />
			<path d="M20 9h2" />
			<path d="M17.8 11.8 19 13" />
			<path d="M10.6 6.2 11.8 7.4" />
			<path d="M3 21 15 9" />
		</>
	),
	bolt: (
		<>
			<polygon points="13 2 4 14 11 14 10 22 20 10 13 10 13 2" />
		</>
	),
	duplicate: (
		<>
			<rect x="8" y="8" width="12" height="12" rx="2" />
			<path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
			<path d="M14 11v6" />
			<path d="M11 14h6" />
		</>
	),
	pin: (
		<>
			<path d="M9 3h6l-1 6.5 3 3.5H7l3-3.5z" />
			<path d="M12 13v8" />
		</>
	),
	clock: (
		<>
			<circle cx="12" cy="12" r="9" />
			<polyline points="12 7 12 12 15.5 14" />
		</>
	),
	alert: (
		<>
			<circle cx="12" cy="12" r="9" />
			<line x1="12" y1="7.5" x2="12" y2="12.5" />
			<line x1="12" y1="16" x2="12.01" y2="16" />
		</>
	),
} satisfies Record<string, ReactElement>;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 16 }: { name: IconName; size?: 12 | 14 | 15 | 16 | 18 }) {
	return (
		<svg className={`i s${size}`} viewBox="0 0 24 24" aria-hidden="true">
			{PATHS[name]}
		</svg>
	);
}
