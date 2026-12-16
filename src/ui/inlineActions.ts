/** The in-page field icon's settings screen: the global switch, auto-open and the sites where it is off. */
import type { ExtensionRequest } from '../messages';
import { pickResponse } from './bridge';
import type { ControllerContext } from './controller';
import type { InlineUiState } from './state';

export interface InlineActions {
	/** Reads the switches and the paused sites. */
	load(): Promise<void>;
	/** The global switch 「칸 옆 아이콘」. */
	setEnabled(enabled: boolean): Promise<void>;
	/** 다시 켜기 on a site turned off from the in-page menu. */
	resumePrompts(origin: string): Promise<void>;
	resume(origin: string): Promise<void>;
	setAutoOpen(autoOpen: boolean): Promise<void>;
	openSettings(): void;
}

export function createInlineActions(ctx: ControllerContext): InlineActions {
	const patch = (next: Partial<InlineUiState>) => ctx.set((s) => ({ inline: { ...s.inline, ...next } }));

	const send = async (request: ExtensionRequest, fallback: string) => {
		const res = pickResponse(await ctx.bridge.send(request), 'inline', fallback);
		if (res.ok) patch({ view: res.value, error: null });
		else patch({ error: res.error });
		return res.ok;
	};

	const run = async (call: () => Promise<void>) => {
		if (ctx.get().inline.busy) return;
		patch({ busy: true, error: null });
		try {
			await call();
		} finally {
			patch({ busy: false });
		}
	};

	const actions: InlineActions = {
		async load() {
			await send({ type: 'GET_INLINE_STATE' }, '');
		},

		async setEnabled(enabled) {
			await run(async () => {
				await send({ type: 'SET_INLINE_ENABLED', enabled }, '설정을 바꾸지 못했어요.');
			});
		},

		async resumePrompts(origin) {
			await run(async () => {
				await send({ type: 'RESUME_SAVE_PROMPTS', origin }, '저장 제안을 다시 켜지 못했어요.');
			});
		},

		async resume(origin) {
			await run(async () => {
				await send({ type: 'SET_INLINE_SITE_PAUSED', origin, paused: false }, '다시 켜지 못했어요.');
				await actions.load();
			});
		},

		async setAutoOpen(autoOpen) {
			await run(async () => {
				await send({ type: 'SET_INLINE_AUTO_OPEN', autoOpen }, '설정을 바꾸지 못했어요.');
				await actions.load();
			});
		},

		openSettings() {
			ctx.set((s) => ({ vaultUi: { ...s.vaultUi, openMenu: null, menuId: null } }));
			ctx.go('inline');
			void actions.load();
		},
	};
	return actions;
}
