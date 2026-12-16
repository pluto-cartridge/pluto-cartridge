import { describe, expect, it, vi } from 'vitest';
import { openPanelOrTab } from '../src/openVault';

describe('panel and full vault fallback', () => {
	for (const windowId of [null, 7]) {
		for (const mode of ['missing', 'throw', 'reject', 'success']) {
			it(`window ${windowId}, panel ${mode}: opens once or reports a failure`, async () => {
				const open = vi.fn(() => {
					if (mode === 'throw') throw new Error();
					return mode === 'success' ? Promise.resolve() : Promise.reject(new Error());
				});
				const create = vi.fn(async () => ({}));
				const api = { sidePanel: mode === 'missing' ? undefined : { open }, tabs: { create }, runtime: {} };
				await openPanelOrTab(api, windowId, 'a &b');
				if (mode === 'success' && windowId !== null) {
					expect(open).toHaveBeenCalledOnce();
					expect(create).not.toHaveBeenCalled();
				} else {
					expect(create).toHaveBeenCalledWith({ url: 'popup.html?view=window&id=a%20%26b' });
					create.mockRejectedValueOnce(new Error('no tab'));
					await expect(openPanelOrTab(api, windowId)).rejects.toThrow('no tab');
				}
			});
		}
	}
});
