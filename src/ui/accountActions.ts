/** Account screen actions: connect with an extension key, sync the vault, pull Pluto characters, disconnect. */
import type { ExtensionResponse } from '../messages';
import { EMPTY_PLUTO, withConfig, type AccountState } from './account';
import { pickResponse } from './bridge';
import { extensionKeyPageUrl } from './plutoLinks';
import type { ControllerContext } from './controller';
import { PREF_LAST_SYNC } from './state';

export interface AccountActions {
	load(): Promise<void>;
	/** "Pluto 계정 연결": show the key step. */
	startConnect(): void;
	/** "키 만들기 ›": Pluto's extension page in a new tab, where the key is made. */
	openKeyPage(): void;
	setKeyDraft(key: string): void;
	setOriginDraft(origin: string): void;
	connect(): Promise<void>;
	saveOrigin(): Promise<void>;
	disconnect(): Promise<void>;
	syncNow(): Promise<void>;
	loadPlutoCharacters(): Promise<void>;
	pull(appId: string): Promise<void>;
	/** "계정 없이 계속 쓰기". */
	continueWithout(): void;
}

export function createAccountActions(ctx: ControllerContext): AccountActions {
	const patch = (next: Partial<AccountState>) => ctx.set((s) => ({ account: { ...s.account, ...next } }));
	const configFrom = (res: ExtensionResponse, fallback: string) => pickResponse(res, 'config', fallback);

	/** One account call at a time; `message` is what the screen says afterwards. */
	const run = async (call: () => Promise<void>) => {
		if (ctx.get().account.busy) return;
		patch({ busy: true, message: null });
		try {
			await call();
		} finally {
			patch({ busy: false });
		}
	};

	const actions: AccountActions = {
		async load() {
			const [res, syncedAt] = await Promise.all([ctx.bridge.send({ type: 'GET_CONFIG' }), ctx.bridge.readPref<number>(PREF_LAST_SYNC)]);
			const config = configFrom(res, '');
			if (config.ok) ctx.set((s) => ({ account: { ...withConfig(s.account, config.value), syncedAt: syncedAt ?? null } }));
		},

		startConnect() {
			patch({ step: 'key', message: null });
		},

		openKeyPage() {
			ctx.bridge.openTab(extensionKeyPageUrl(ctx.get().account.apiOrigin));
		},

		setKeyDraft(keyDraft) {
			patch({ keyDraft });
		},

		setOriginDraft(originDraft) {
			patch({ originDraft });
		},

		connect: () =>
			run(async () => {
				const key = ctx.get().account.keyDraft.trim();
				if (!key) return;
				const config = configFrom(await ctx.bridge.send({ type: 'CONNECT_PLUTO', key }), '연결하지 못했어요.');
				if (!config.ok) {
					patch({ message: config.error });
					return;
				}
				ctx.set((s) => ({ account: { ...withConfig(s.account, config.value), keyDraft: '', step: 'intro', message: '플루토에 연결했어요.' }, nudge: null }));
				void actions.loadPlutoCharacters();
			}),

		saveOrigin: () =>
			run(async () => {
				const wasConnected = ctx.get().account.connected;
				const res = await ctx.bridge.send({ type: 'SET_API_ORIGIN', apiOrigin: ctx.get().account.originDraft.trim() });
				const config = configFrom(res, '주소를 저장하지 못했어요.');
				if (!config.ok) {
					patch({ message: config.error });
					return;
				}
				const message =
					wasConnected && !config.value.connected ? '주소를 바꿔 연결이 풀렸어요. 이 주소의 확장 키로 다시 연결해 주세요.' : '주소를 저장했어요.';
				ctx.set((s) => ({ account: { ...withConfig(s.account, config.value), message } }));
			}),

		disconnect: () =>
			run(async () => {
				const res = await ctx.bridge.send({ type: 'DISCONNECT_PLUTO' });
				const config = configFrom(res, '연결을 끊지 못했어요.');
				if (!config.ok) {
					patch({ message: config.error });
					return;
				}
				const revoked = res.ok && 'revoked' in res && res.revoked;
				const message = revoked
					? '연결을 끊고 확장 키를 폐기했어요. 보관함은 이 브라우저에 그대로 있어요.'
					: '이 브라우저의 연결을 끊었어요. 키 폐기는 확인하지 못했으니 플루토에서 확인해 주세요.';
				ctx.set((s) => ({ account: { ...withConfig(s.account, config.value), step: 'intro', message } }));
			}),

		syncNow: () =>
			run(async () => {
				if (!ctx.get().account.connected) return;
				const synced = pickResponse(await ctx.bridge.send({ type: 'SYNC_LOCAL_CARTRIDGES' }), 'syncResult', '동기화하지 못했어요.');
				if (!synced.ok) {
					patch({ message: synced.error });
					return;
				}
				const { synced: sent, failed, skipped = 0, authenticated } = synced.value;
				if (failed.length === 0 && authenticated) {
					const at = ctx.now();
					await ctx.bridge.writePref(PREF_LAST_SYNC, at);
					const message =
						sent.length === 0 && skipped > 0
							? '모든 카트리지가 이미 최신 상태예요.'
							: skipped > 0
								? `${sent.length}개를 플루토와 동기화했어요 (변경 없는 ${skipped}개 건너뜀).`
								: `${sent.length}개를 플루토와 동기화했어요.`;
					patch({ syncedAt: at, message });
				} else {
					patch({ message: `${sent.length}개를 보냈고 ${failed.length}개는 보내지 못했어요: ${failed[0]?.error ?? ''}` });
				}
				if (!authenticated) await actions.load();
				await ctx.reloadVault();
				await actions.loadPlutoCharacters();
			}),

		async loadPlutoCharacters() {
			if (!ctx.get().account.connected) return;
			patch({ pluto: { ...ctx.get().account.pluto, status: 'loading', error: null } });
			const listed = pickResponse(await ctx.bridge.send({ type: 'LIST_CARTRIDGES' }), 'cartridgesResult', '목록을 불러오지 못했어요.');
			if (!listed.ok) {
				patch({ pluto: { ...EMPTY_PLUTO, status: 'error', error: listed.error } });
			} else if (!listed.value.ok) {
				patch({ pluto: { ...EMPTY_PLUTO, status: 'error', error: listed.value.error } });
			} else {
				patch({ pluto: { status: 'ready', items: listed.value.data, error: null } });
			}
		},

		pull: (appId) =>
			run(async () => {
				if (!ctx.get().account.connected) return;
				const pulled = pickResponse(await ctx.bridge.send({ type: 'PULL_PLUTO_CARTRIDGE', appId }), 'pullResult', '이 브라우저에 담지 못했어요.');
				if (!pulled.ok) patch({ message: pulled.error });
				else if (!pulled.value.ok) patch({ message: pulled.value.error });
				else patch({ message: `「${pulled.value.data.cartridge.name}」을 보관함에 담았어요.` });
				await ctx.reloadVault();
			}),

		continueWithout() {
			patch({ message: null, step: 'intro', keyDraft: '' });
			ctx.back();
		},
	};
	return actions;
}
