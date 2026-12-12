/**
 * Re-reading on in-page changes: the page runner's form watcher notes when the visible fields change (a wizard step
 * or an in-app section, same URL), the side panel accepts the note only from the active tab, and reads the page again
 * even from the vault screen of a page it did not recognise.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isPageFormChangedMessage, PAGE_FORM_CHANGED } from '../src/messages';
import { FORM_WATCH_DEBOUNCE_MS, formStructureSignature, watchFormStructure, type FormWatchWindow } from '../src/pageFormWatch';
import { createChromeBridge, isActiveTabFormChange, type ChromeUiApi, type RuntimeMessageSender } from '../src/ui/bridge';
import { FIRST_USE_ACK_VERSION, PREF_FIRST_USE_ACK, PREF_ONBOARDED } from '../src/ui/state';
import { createHarness, seedMapsCache, type ActivePage } from './helpers';
import { createMockDom, MockElement, type MockDom } from './mockDom';
import { PLATFORM_FORM_MAPS as TEST_PLATFORM_MAPS } from '../shared/extension/platformMaps';
import { uiController } from './uiHarness';

const WIZARD_URL = 'https://example.kr/create/wizard';

function wizardHtml(step: 0 | 1 | 2 | 3): string {
	const steps: Record<typeof step, string> = {
		0: `<section><h2>새 캐릭터 만들기</h2><p>시작하려면 다음을 눌러 주세요.</p><button type="button">다음</button></section>`,
		1: `<section>
				<h2>1단계 · 기본 정보</h2>
				<label for="nm">캐릭터 이름</label><input id="nm" type="text" maxlength="20" />
				<label for="intro">캐릭터 소개</label><textarea id="intro" maxlength="500"></textarea>
				<button type="button">다음</button>
			</section>`,
		2: `<section>
				<h2>2단계 · 설정</h2>
				<label for="prompt">캐릭터 프롬프트</label><textarea id="prompt" maxlength="5000"></textarea>
				<button type="button">다음</button>
			</section>`,
		3: `<section>
				<h2>3단계 · 첫 메시지</h2>
				<label for="greet">첫 메시지</label><textarea id="greet" maxlength="1000"></textarea>
			</section>`,
	};
	return `<!DOCTYPE html><html><head><title>만들기</title></head><body><main id="wizard">${steps[step]}</main></body></html>`;
}

function wizardPage(step: 0 | 1 | 2 | 3): ActivePage & MockDom {
	return Object.assign(createMockDom(wizardHtml(step)), { url: WIZARD_URL });
}

class FakeMutationObserver {
	static instances: FakeMutationObserver[] = [];
	observed: unknown[] = [];
	disconnected = false;
	constructor(readonly callback: () => void) {
		FakeMutationObserver.instances.push(this);
	}
	observe(target: unknown): void {
		this.observed.push(target);
	}
	disconnect(): void {
		this.disconnected = true;
	}
}

function watchWindow(): FormWatchWindow {
	return {
		MutationObserver: FakeMutationObserver,
		setTimeout: (fn, ms) => setTimeout(fn, ms),
		clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
	};
}

function withRoot(dom: MockDom) {
	return Object.assign(dom.doc, { documentElement: dom.root });
}

afterEach(() => {
	FakeMutationObserver.instances = [];
	vi.useRealTimers();
});

describe('page form watcher', () => {
	it('notes added, hidden and shown fields once per quiet period, never value edits', async () => {
		vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
		const dom = createMockDom(wizardHtml(1));
		const onChange = vi.fn();
		const stop = watchFormStructure(withRoot(dom), watchWindow(), onChange);
		const [observer] = FakeMutationObserver.instances;
		expect(observer!.observed).toEqual([dom.root]);

		dom.type(dom.get('#nm'), '세린');
		observer!.callback();
		await vi.advanceTimersByTimeAsync(FORM_WATCH_DEBOUNCE_MS);
		expect(onChange).not.toHaveBeenCalled();

		const added = new MockElement('textarea', { id: 'extra', maxlength: '300' });
		dom.get('section').appendChild(added);
		observer!.callback();
		await vi.advanceTimersByTimeAsync(FORM_WATCH_DEBOUNCE_MS - 100);
		observer!.callback();
		await vi.advanceTimersByTimeAsync(FORM_WATCH_DEBOUNCE_MS - 100);
		expect(onChange).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(100);
		expect(onChange).toHaveBeenCalledTimes(1);

		added.setAttribute('style', 'display: none');
		observer!.callback();
		await vi.advanceTimersByTimeAsync(FORM_WATCH_DEBOUNCE_MS);
		expect(onChange).toHaveBeenCalledTimes(2);

		added.setAttribute('style', '');
		observer!.callback();
		await vi.advanceTimersByTimeAsync(FORM_WATCH_DEBOUNCE_MS);
		expect(onChange).toHaveBeenCalledTimes(3);

		stop();
		expect(observer!.disconnected).toBe(true);
		added.setAttribute('style', 'display: none');
		observer!.callback();
		await vi.advanceTimersByTimeAsync(FORM_WATCH_DEBOUNCE_MS);
		expect(onChange).toHaveBeenCalledTimes(3);
	});

	it('tells wizard steps apart and does nothing without a MutationObserver', () => {
		const signatures = ([0, 1, 2, 3] as const).map((step) => formStructureSignature(createMockDom(wizardHtml(step)).doc));
		expect(signatures[0]).toBe('');
		expect(new Set(signatures).size).toBe(4);
		const dom = createMockDom(wizardHtml(1));
		const stop = watchFormStructure(withRoot(dom), { setTimeout: vi.fn(), clearTimeout: vi.fn() }, vi.fn());
		expect(FakeMutationObserver.instances).toHaveLength(0);
		stop();
	});
});

describe('side panel accepts the note from the active tab only', () => {
	const note = { type: PAGE_FORM_CHANGED };
	const own = (tab: RuntimeMessageSender['tab']): RuntimeMessageSender => ({ id: 'ext-id', tab });

	it('checks the sender, the tab and the window', () => {
		expect(isPageFormChangedMessage(note)).toBe(true);
		expect(isPageFormChangedMessage({ type: 'INSPECT_ACTIVE_TAB' })).toBe(false);
		expect(isActiveTabFormChange(note, own({ id: 3, active: true, windowId: 7 }), 'ext-id', 7)).toBe(true);
		expect(isActiveTabFormChange(note, own({ id: 3, active: false, windowId: 7 }), 'ext-id', 7)).toBe(false);
		expect(isActiveTabFormChange(note, own({ id: 3, active: true, windowId: 8 }), 'ext-id', 7)).toBe(false);
		expect(isActiveTabFormChange(note, own(undefined), 'ext-id', 7)).toBe(false);
		expect(isActiveTabFormChange(note, { id: 'other', tab: { active: true, windowId: 7 } }, 'ext-id', 7)).toBe(false);
		expect(isActiveTabFormChange({ type: 'OTHER' }, own({ active: true, windowId: 7 }), 'ext-id', 7)).toBe(false);
	});

	it('subscribes through chrome.runtime.onMessage and unsubscribes', () => {
		const listeners = new Set<(message: unknown, sender: RuntimeMessageSender) => void>();
		const tabEvent = { addListener: vi.fn(), removeListener: vi.fn() };
		const chrome: ChromeUiApi = {
			runtime: {
				id: 'ext-id',
				sendMessage: vi.fn(),
				onMessage: {
					addListener: (fn) => listeners.add(fn),
					removeListener: (fn) => listeners.delete(fn),
				},
			},
			storage: { local: { get: vi.fn(), set: vi.fn(), remove: vi.fn() } },
			windows: { getCurrent: async () => ({ id: 7 }) },
			tabs: { create: vi.fn(), onActivated: tabEvent, onUpdated: tabEvent },
		};
		const bridge = createChromeBridge({ chrome, windowId: 7, closeWindow: vi.fn(), download: vi.fn() });
		const heard = vi.fn();
		const stop = bridge.onPageFormChange(heard);
		for (const fn of listeners) {
			const answered = fn(note, own({ id: 3, active: true, windowId: 7 }));
			expect(answered).toBeUndefined();
			fn(note, own({ id: 4, active: false, windowId: 7 }));
		}
		expect(heard).toHaveBeenCalledTimes(1);
		stop();
		expect(listeners.size).toBe(0);
	});
});

describe('the side panel follows a wizard without 다시 읽기', () => {
	it('reads every step after the page notes a change, starting from an unrecognised page', async () => {
		const h = createHarness({ maps: TEST_PLATFORM_MAPS });
		await seedMapsCache(h.storage);
		await h.storage.set({
			[PREF_ONBOARDED]: true,
			[PREF_FIRST_USE_ACK]: { version: FIRST_USE_ACK_VERSION, at: '2026-12-01T00:00:00.000Z' },
		});
		h.open(wizardPage(0));
		let afterInspect: (() => void) | null = null;
		const { ctl, bridge } = uiController(h, {
			layout: 'panel',
			replies: {
				INSPECT_ACTIVE_TAB: async (request) => {
					const response = await h.send(request);
					const hook = afterInspect;
					afterInspect = null;
					hook?.();
					return response;
				},
			},
		});
		await ctl.init();
		const stop = ctl.watchActiveTab();
		try {
			expect(ctl.getState().page.status).toBe('unsupported');
			expect(ctl.getState().screen).toBe('vault');
			expect(bridge.formChangeListeners.size).toBe(1);

			const expected: Record<1 | 2 | 3, string[]> = {
				1: ['name', 'description'],
				2: ['characterPrompt'],
				3: ['firstMessage'],
			};
			for (const step of [1, 2, 3] as const) {
				h.open(wizardPage(step));
				for (const listener of bridge.formChangeListeners) listener();
				await vi.waitFor(() =>
					expect((ctl.getState().page.inspection?.fields ?? []).map((field) => field.key)).toEqual(expected[step]),
				);
				expect(ctl.getState().page.status).toBe('ready');
				expect(ctl.getState().screen).toBe('home');
			}

			// The page moves on after a read took its snapshot but before the panel applied it: that note is read again.
			h.open(wizardPage(1));
			afterInspect = () => {
				h.open(wizardPage(2));
				for (const listener of bridge.formChangeListeners) listener();
			};
			for (const listener of bridge.formChangeListeners) listener();
			await vi.waitFor(() =>
				expect((ctl.getState().page.inspection?.fields ?? []).map((field) => field.key)).toEqual(expected[2]),
			);
		} finally {
			stop();
		}
		expect(bridge.formChangeListeners.size).toBe(0);
	});
});
