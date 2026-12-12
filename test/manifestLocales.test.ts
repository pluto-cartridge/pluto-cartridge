/**
 * The package summary is localized: the manifest reads it from `_locales/<locale>/messages.json` (default English),
 * keeps the name as one plain string, and names no platform. build.mjs copies every locale listed here into dist and
 * the store zip, and fails the build if one is missing.
 */
import { describe, expect, it } from 'vitest';
import manifestJson from '../manifest.json';
import { LOCALE_FILES, LOCALES, storeManifest } from '../storeManifest.mjs';

/** Chrome Web Store limit for the package summary. */
const MAX_SUMMARY_CHARS = 132;
const PLATFORM_NAMES = ['스플릿', 'split'];

interface Messages {
	extDescription: { message: string; description?: string };
}

const raw = import.meta.glob<string>('../_locales/*/messages.json', { eager: true, query: '?raw', import: 'default' });
const messages = Object.fromEntries(
	Object.entries(raw).map(([path, text]) => [path.replace(/^\.\.\//, ''), JSON.parse(text) as Messages]),
);

describe('localized package summary', () => {
	it('ships exactly the locales the build copies and checks', () => {
		expect(Object.keys(messages).sort()).toEqual([...LOCALE_FILES].sort());
		expect(LOCALES).toEqual(['en', 'ko']);
	});

	it('has an extDescription of at most 132 characters in every locale', () => {
		expect(messages['_locales/en/messages.json']?.extDescription.message).toBe(
			'The most refined way to protect your characters.',
		);
		expect(messages['_locales/ko/messages.json']?.extDescription.message).toBe(
			'당신의 캐릭터를 지키는 가장 세련된 방법.',
		);
		for (const file of LOCALE_FILES) {
			expect([...(messages[file]?.extDescription.message ?? '')].length).toBeLessThanOrEqual(MAX_SUMMARY_CHARS);
		}
	});

	it('reads the summary from the default English locale and keeps the name plain, in dev and store manifests', () => {
		for (const manifest of [manifestJson, storeManifest(manifestJson)]) {
			expect(manifest.description).toBe('__MSG_extDescription__');
			expect(manifest.default_locale).toBe('en');
			expect(manifest.name).toBe('Pluto Cartridge');
		}
	});

	it('names no platform in the manifest strings or the summaries', () => {
		const strings = [manifestJson.name, manifestJson.short_name, manifestJson.action.default_title];
		for (const file of LOCALE_FILES) strings.push(messages[file]?.extDescription.message ?? '');
		for (const text of strings) {
			for (const name of PLATFORM_NAMES) expect(text.toLowerCase()).not.toContain(name);
		}
	});
});
