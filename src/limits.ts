/**
 * Vault usage and the install-level moments behind the `backup` and `sync_devices` hints. The extension never needs a
 * Pluto account and reaching a limit never blocks a Save or a Fill or drops data; these only produce hint candidates,
 * which HintGate (hints.ts) rate limits. Limits come from shared/extension/limits.ts and the platform-maps payload.
 */

import type { PlutoHint } from './hints';
import type { StorageLike } from './platformMaps';
import type { ExtensionLimits } from './types';

export { DEFAULT_EXTENSION_LIMITS, resolveExtensionLimits } from '../shared/extension/limits';

export interface VaultUsage {
	count: number;
	bytes: number;
}

/** A backup hint once the vault reached a configured soft limit; null limits are unlimited. */
export function vaultUsageHint(limits: ExtensionLimits, usage: VaultUsage): PlutoHint | null {
	if (limits.maxLocalCartridges !== null && usage.count >= limits.maxLocalCartridges) {
		return {
			reason: 'backup',
			context: { trigger: 'vault_count', cartridges: usage.count, bytes: usage.bytes, limit: limits.maxLocalCartridges },
		};
	}
	if (limits.maxLocalVaultBytes !== null && usage.bytes >= limits.maxLocalVaultBytes) {
		return {
			reason: 'backup',
			context: { trigger: 'vault_size', cartridges: usage.count, bytes: usage.bytes, limit: limits.maxLocalVaultBytes },
		};
	}
	return null;
}

export const INSTALL_META_KEY = 'pluto_install_meta_v1';
export const DEVICE_ID_KEY = 'pluto_device_id_v1';
/** Kept in chrome.storage.sync: Chrome copies it to every device signed into the same profile, no account needed. */
export const SYNC_DEVICES_KEY = 'pluto_devices_v1';
const MAX_TRACKED_DEVICES = 20;

interface InstallMeta {
	firstFillAt?: string;
}

async function readMeta(storage: StorageLike): Promise<InstallMeta> {
	const raw = (await storage.get(INSTALL_META_KEY))[INSTALL_META_KEY];
	return raw && typeof raw === 'object' ? (raw as InstallMeta) : {};
}

/** Records a successful local Fill; the first one ever (once per install) is a backup moment. */
export async function noteLocalFillSucceeded(
	storage: StorageLike,
	limits: ExtensionLimits,
	usage: VaultUsage,
	now: () => Date = () => new Date(),
): Promise<PlutoHint | null> {
	const meta = await readMeta(storage);
	if (meta.firstFillAt) return null;
	await storage.set({ [INSTALL_META_KEY]: { ...meta, firstFillAt: now().toISOString() } });
	if (!limits.nudgeAfterFirstFill) return null;
	return { reason: 'backup', context: { trigger: 'first_fill', cartridges: usage.count, bytes: usage.bytes, limit: null } };
}

/**
 * Registers this install in the profile's synced device list; once a second install appears, the local vault does not
 * follow the user there and an account would.
 */
export async function noteDevice(
	local: StorageLike,
	sync: StorageLike,
	limits: ExtensionLimits,
	newId: () => string = () => crypto.randomUUID(),
): Promise<PlutoHint | null> {
	const storedId = (await local.get(DEVICE_ID_KEY))[DEVICE_ID_KEY];
	const deviceId = typeof storedId === 'string' && storedId ? storedId : newId();
	if (deviceId !== storedId) await local.set({ [DEVICE_ID_KEY]: deviceId });

	const rawDevices = (await sync.get(SYNC_DEVICES_KEY))[SYNC_DEVICES_KEY];
	const devices = Array.isArray(rawDevices) ? rawDevices.filter((id): id is string => typeof id === 'string') : [];
	if (!devices.includes(deviceId)) {
		await sync.set({ [SYNC_DEVICES_KEY]: [...devices, deviceId].slice(-MAX_TRACKED_DEVICES) });
		devices.push(deviceId);
	}
	if (devices.length < 2 || !limits.nudgeOnSecondDevice) return null;
	return { reason: 'sync_devices', context: { installs: devices.length } };
}
