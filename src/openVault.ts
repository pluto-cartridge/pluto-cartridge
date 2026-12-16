interface PanelApi {
	sidePanel?: { open(options: { windowId: number }): Promise<void> };
}

/** Call synchronously from the gesture. Some browsers omit the API or throw before returning a promise. */
export async function tryPanel(api: PanelApi, windowId: number | null): Promise<boolean> {
	if (windowId === null) return false;
	try {
		if (!api.sidePanel?.open) return false;
		await api.sidePanel.open({ windowId });
		return true;
	} catch {
		return false;
	}
}

interface VaultApi extends PanelApi {
	tabs: { create(options: { url: string }): Promise<unknown> };
	runtime: { getURL?(path: string): string };
}

export async function openVaultTab(api: VaultApi, selectedId?: string | null, draftToken?: string): Promise<void> {
	const path = 'popup.html?view=window' + (selectedId ? '&id=' + encodeURIComponent(selectedId) : '') +
		(draftToken ? '&draft=' + encodeURIComponent(draftToken) : '');
	await api.tabs.create({ url: api.runtime.getURL?.(path) ?? path });
}

export async function openPanelOrTab(api: VaultApi, windowId: number | null, selectedId?: string): Promise<void> {
	if (!(await tryPanel(api, windowId))) await openVaultTab(api, selectedId);
}
