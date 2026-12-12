/**
 * The Pluto account as the UI sees it: the extension key connection (apiClient.ts) and vault sync, through the
 * background. Nothing here runs until the creator opens the account screen; with no key nothing asks for Pluto data.
 */
import type { ExtensionConfigView } from '../apiClient';
import type { ExtensionCartridgeSummary } from '../types';

export interface PlutoCharactersState {
	status: 'idle' | 'loading' | 'ready' | 'error';
	items: ExtensionCartridgeSummary[];
	error: string | null;
}

export interface AccountState {
	connected: boolean;
	apiOrigin: string;
	/** First 8 and last 4 characters of the key, never the key. */
	keyPreview: string | null;
	/** When this browser last sent its vault to Pluto. */
	syncedAt: number | null;
	/** The disconnected screen first explains, then asks for the key. */
	step: 'intro' | 'key';
	keyDraft: string;
	originDraft: string;
	busy: boolean;
	message: string | null;
	pluto: PlutoCharactersState;
}

export const EMPTY_PLUTO: PlutoCharactersState = { status: 'idle', items: [], error: null };

export const INITIAL_ACCOUNT: AccountState = {
	connected: false,
	apiOrigin: '',
	keyPreview: null,
	syncedAt: null,
	step: 'intro',
	keyDraft: '',
	originDraft: '',
	busy: false,
	message: null,
	pluto: EMPTY_PLUTO,
};

export function withConfig(account: AccountState, config: ExtensionConfigView): AccountState {
	return {
		...account,
		connected: config.connected,
		apiOrigin: config.apiOrigin,
		originDraft: config.apiOrigin,
		keyPreview: config.keyPreview,
		pluto: config.connected ? account.pluto : EMPTY_PLUTO,
	};
}
