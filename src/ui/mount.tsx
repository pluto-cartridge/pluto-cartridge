/** Boots the UI in the popup or the side panel page. */
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { createChromeBridge, downloadText, type ChromeUiApi } from './bridge';
import { UiController } from './controller';
import type { Layout, ItemEditorDraft } from './state';

declare const chrome: ChromeUiApi;

export async function mountApp(layout: Layout, initialSelectedId?: string | null): Promise<void> {
	const host = document.getElementById('root');
	if (!host) return;
	document.documentElement.dataset.layout = layout;
	const current = await chrome.windows.getCurrent().catch(() => ({ id: undefined }));
	const bridge = createChromeBridge({
		chrome,
		windowId: current.id ?? null,
		closeWindow: () => {
			if (layout === 'popup') window.close();
		},
		download: downloadText,
	});
	const token = new URLSearchParams(location.search).get('draft');
	let draft: ItemEditorDraft | undefined;
	if (layout === 'window' && token && /^[a-f0-9-]{36}$/.test(token) && chrome.storage.session) {
		const key = 'manual:' + token;
		draft = (await chrome.storage.session.get(key))[key] as ItemEditorDraft | undefined;
		if (draft) {
			await chrome.storage.session.remove(key);
			history.replaceState(null, '', 'popup.html?view=window');
		}
	}
	const ctl = new UiController({ bridge, layout, initialSelectedId, draft });
	createRoot(host).render(<App ctl={ctl} />);
}
