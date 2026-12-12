/**
 * Vault organisation that is not an edit of the item's content: 복제 (a local copy under a new id) and 맨 위에 고정
 * (pinned items list first). LocalVault wraps these in its write lock; the sync fingerprint never reads either.
 */
import { cloneCustomField } from './cartridgeEdit';
import type { LocalCartridge, LocalCartridgeSummary } from './localVault';

export const DUPLICATE_NAME_SUFFIX = ' 사본';
export const DUPLICATE_REVISION_SUMMARY = '복제';

/** The copy's display name: `<name> 사본`. */
export function duplicateName(name: string): string {
	return `${name}${DUPLICATE_NAME_SUFFIX}`;
}

/**
 * A copy of `source` under `id`: same kind, fields, custom fields, persona/note and vault, stamped now. The Pluto link,
 * pending collection deletions, activity (websites, last autofill), trash state, pin and history stay with the
 * original; the caller gives the copy its single 복제 revision.
 */
export function duplicateCartridge(source: LocalCartridge, id: string, stamp: string): LocalCartridge {
	const fields = structuredClone(source.fields);
	return {
		id,
		name: duplicateName(source.name),
		...(source.kind ? { kind: source.kind } : {}),
		...(source.vaultId ? { vaultId: source.vaultId } : {}),
		createdAt: stamp,
		updatedAt: stamp,
		sourcePlatform: source.sourcePlatform,
		...(source.sourceUrl ? { sourceUrl: source.sourceUrl } : {}),
		fields,
		...(source.customFields?.length ? { customFields: source.customFields.map(cloneCustomField) } : {}),
		...(source.persona ? { persona: structuredClone(source.persona) } : {}),
		...(source.usernote ? { usernote: structuredClone(source.usernote) } : {}),
	};
}

/** `cartridge` with the pin set or cleared; `updatedAt` and revisions are left alone (pinning is not an edit). */
export function withPinned(cartridge: LocalCartridge, pinned: boolean): LocalCartridge {
	const { pinned: _previous, ...rest } = cartridge;
	return pinned ? { ...rest, pinned: true } : rest;
}

/** Stable sort that keeps `compare`'s order inside the pinned group and inside the rest. */
export function sortPinnedFirst<T extends Pick<LocalCartridgeSummary, 'pinned'>>(
	items: readonly T[],
	compare: (a: T, b: T) => number,
): T[] {
	return [...items].sort((a, b) => Number(b.pinned === true) - Number(a.pinned === true) || compare(a, b));
}
