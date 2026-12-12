/**
 * Which lorebook entries a page already holds. A Fill that appends runs again whenever the creator fills one more
 * section, so an entry counts as present when its normalized title and a hash of its normalized content match one on
 * the page. Matching is one-to-one: a cartridge that repeats an entry still gets every copy written once.
 */

interface LoreEntryText {
	title?: string | null;
	content?: string | null;
}

/** Whitespace-insensitive text: line endings, runs of spaces and the ends do not make two entries different. */
export function normalizeLoreText(text: string): string {
	return text.normalize('NFC').replace(/\s+/g, ' ').trim();
}

/** cyrb53: a fast 53-bit string hash, enough to tell lorebook bodies apart without keeping them in the key. */
function contentHash(text: string): string {
	let h1 = 0xdeadbeef;
	let h2 = 0x41c6ce57;
	for (let i = 0; i < text.length; i += 1) {
		const ch = text.charCodeAt(i);
		h1 = Math.imul(h1 ^ ch, 2654435761);
		h2 = Math.imul(h2 ^ ch, 1597334677);
	}
	h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
	h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
	return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

export function lorebookEntryIdentity(entry: LoreEntryText): string {
	const content = normalizeLoreText(entry.content ?? '');
	return `${normalizeLoreText(entry.title ?? '').toLowerCase()}\u0000${content.length}:${contentHash(content)}`;
}

/** Splits `entries` into the ones the page does not hold yet (in order) and how many it already does. */
export function entriesMissingFromPage<T extends LoreEntryText>(
	entries: readonly T[],
	onPage: readonly LoreEntryText[],
): { missing: T[]; present: number } {
	const available = new Map<string, number>();
	for (const entry of onPage) {
		const key = lorebookEntryIdentity(entry);
		available.set(key, (available.get(key) ?? 0) + 1);
	}
	const missing: T[] = [];
	let present = 0;
	for (const entry of entries) {
		const key = lorebookEntryIdentity(entry);
		const left = available.get(key) ?? 0;
		if (left > 0) {
			available.set(key, left - 1);
			present += 1;
		} else {
			missing.push(entry);
		}
	}
	return { missing, present };
}
