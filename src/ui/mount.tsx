/** Boots the UI in the popup or the side panel page. */
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { createChromeBridge, downloadText, type ChromeUiApi } from './bridge';
import { UiController } from './controller';
import type { Layout } from './state';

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
	const ctl = new UiController({ bridge, layout, initialSelectedId });
	createRoot(host).render(<App ctl={ctl} />);
}
