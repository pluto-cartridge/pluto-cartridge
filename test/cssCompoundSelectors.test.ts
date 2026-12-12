import { describe, expect, it } from 'vitest';

/**
 * Guards one bug family: a stylesheet rule written as a descendant selector (`.a .b`) for two classes that the JSX
 * puts on the same element (`className="a b"`). The rule then never matches and the element silently loses its
 * layout (the vault rename row rendered its icon on its own line because `.vitem .rename-row` missed `<div
 * className="vitem rename-row">`). The compound form `.a.b` is what such a rule means.
 */

const STYLESHEETS = import.meta.glob<string>('../src/**/*.css', { eager: true, query: '?raw', import: 'default' });
const VIEWS = import.meta.glob<string>('../src/**/*.tsx', { eager: true, query: '?raw', import: 'default' });

/** Every selector in the stylesheets, comments removed and whitespace collapsed. */
function cssSelectors(): string[] {
	return Object.values(STYLESHEETS).flatMap((text) => {
		const css = text.replace(/\/\*[\s\S]*?\*\//g, '');
		return [...css.matchAll(/([^{}]+)\{/g)].flatMap((match) =>
			match[1].split(',').map((selector) => selector.trim().replace(/\s+/g, ' ')),
		);
	});
}

/** The static class tokens of each JSX element that carries two or more classes. */
function elementClassSets(): Array<{ file: string; classes: Set<string> }> {
	return Object.entries(VIEWS).flatMap(([file, text]) => {
		return [...text.matchAll(/className=(?:"([^"]+)"|\{`([^`]+)`\})/g)]
			.map((match) => (match[1] ?? match[2].replace(/\$\{[^}]*\}/g, ' ')).split(/\s+/).filter(Boolean))
			.filter((tokens) => tokens.length > 1)
			.map((tokens) => ({ file: file.replace('../src/', ''), classes: new Set(tokens) }));
	});
}

describe('stylesheet selectors match the elements they target', () => {
	it('never uses a descendant selector for two classes set on the same element', () => {
		const elements = elementClassSets();
		const misses: string[] = [];
		for (const selector of cssSelectors()) {
			for (const match of selector.matchAll(/\.([\w-]+) (?:[\w-]*)\.([\w-]+)/g)) {
				const [, outer, inner] = match;
				const hit = elements.find(({ classes }) => classes.has(outer) && classes.has(inner));
				if (hit) misses.push(`"${selector}" — ${hit.file} sets "${outer} ${inner}" on one element; write .${outer}.${inner}`);
			}
		}
		expect(misses).toEqual([]);
	});
});
