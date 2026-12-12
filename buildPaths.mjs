/**
 * Keeps machine paths out of the built extension: the store zip is public, so no module comment or string may name the
 * checkout. Shared by build.mjs and the tests.
 */

const toPosix = (path) => path.replaceAll('\\', '/');

/** The module path a raw-text import shows in the bundle's comments: relative to the repo root, never absolute. */
export function rawTextModulePath(file, repoRoot) {
	const root = toPosix(repoRoot).replace(/\/+$/, '');
	const path = toPosix(file);
	if (!path.startsWith(`${root}/`)) throw new Error(`raw-text import outside the repository: ${file}`);
	return path.slice(root.length + 1);
}

/** Which machine-path markers `text` contains: the repo root, the home directory, `/home/` or `/Users/`. */
export function findPathLeaks(text, { repoRoot, home }) {
	const markers = [repoRoot, toPosix(repoRoot), home, home && toPosix(home), '/home/', '/Users/'].filter(Boolean);
	return [...new Set(markers)].filter((marker) => text.includes(marker));
}
