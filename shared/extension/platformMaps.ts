/**
 * First-party form maps for the Pluto Cartridge extension.
 *
 * Selectors are ordered fallbacks. Limits here are fallback caps (`fallbackMaxLength`), used only when the live
 * `maxLength`/counter cannot be read; the extension always prefers what the page says at that moment. Pluto never
 * clips text to them. All other web forms resolve through the extension's universal auto-detection engine.
 */
import { SPLIT_LIMITS } from '../split-limits';
import type { ExtensionPlatformId, PlatformFormMap } from './types';

/** Bump when any selector or field rule changes; the extension re-fetches on the next hour. */
export const PLATFORM_MAPS_VERSION = '2026-12-13.1';

/**
 * Host or path glob: `*` matches any run of characters, everything else is literal. `*.example.com` does not match the
 * apex; maps list the apex separately when it serves the same form.
 */
export function globMatches(pattern: string, value: string): boolean {
	const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
	return new RegExp(`^${escaped}$`).test(value);
}

/** The map whose host and path both accept `url`, or null for a page the extension has no map for. */
export function findPlatformMapByUrl(
	url: string,
	maps: readonly PlatformFormMap[] = PLATFORM_FORM_MAPS,
): PlatformFormMap | null {
	let parsed: URL;
	try {
		parsed = new URL(url);
	} catch {
		return null;
	}
	const host = parsed.hostname.toLowerCase();
	const path = parsed.pathname;
	return (
		maps.find(
			(map) =>
				map.hostPatterns.some((pattern) => globMatches(pattern, host)) &&
				map.createUrlPatterns.some((pattern) => globMatches(pattern, path)),
		) ?? null
	);
}

export function findPlatformMapById(
	id: ExtensionPlatformId,
	maps: readonly PlatformFormMap[] = PLATFORM_FORM_MAPS,
): PlatformFormMap | null {
	return maps.find((map) => map.id === id) ?? null;
}

/**
 * Split AI Studio: a single character sheet, no tabs.
 *
 * Read from the live Studio on 2026-11-29: the inputs have no `name` attributes and their placeholders are Korean i18n
 * text, so the old name/placeholder guesses matched only the prompt box. Per field the order is the `data-pluto-field`
 * contract Split is adding, the id the 상세 tab already renders, the Korean placeholder prefix, then the old guesses
 * (still needed for the hand-written test page and any locale that keeps them). The placeholder prefixes are long on
 * purpose: the description rule must not land on the shortDescription input, nor the prompt rule on the description
 * textarea. Limits are Split's own (SPLIT_LIMITS): today's Studio shows the same 200,000-character prompt budget a
 * deploy accepts, not the 10,000 the old map guessed.
 */
const SPLIT_FORM_MAP: PlatformFormMap = {
	id: 'split',
	version: PLATFORM_MAPS_VERSION,
	displayName: '스플릿',
	hostPatterns: ['thesplit.ai', 'www.thesplit.ai', 'staging.thesplit.ai'],
	createUrlPatterns: ['/studio*', '/characters/new*', '/characters/*/edit*'],
	tabs: [
		{
			id: 'character',
			label: '캐릭터',
			fields: [
				{
					key: 'name',
					label: '이름',
					selectors: [
						'[data-pluto-field="name"]',
						'#char-name',
						'input[placeholder^="예: 현명한 엘드릭"]',
						'input[name="name"]',
						'input[name="characterName"]',
						'input[placeholder*="캐릭터 이름"]',
						'input[placeholder*="이름"]',
					],
					kind: 'text',
					fallbackMaxLength: SPLIT_LIMITS.name,
				},
				{
					key: 'shortDescription',
					label: '한 줄 소개',
					selectors: [
						'[data-pluto-field="shortDescription"]',
						'input[placeholder^="목록과 상세 상단에 보일"]',
						'input[name="shortDescription"]',
						'textarea[name="shortDescription"]',
						'input[name="tagline"]',
						'input[placeholder*="한 줄"]',
						'textarea[placeholder*="한 줄"]',
					],
					kind: 'text',
					fallbackMaxLength: SPLIT_LIMITS.shortDescription,
				},
				{
					key: 'characterPrompt',
					label: '캐릭터 프롬프트',
					selectors: [
						'[data-pluto-field="characterPrompt"]',
						'textarea[placeholder^="기존 플랫폼의 시스템 프롬프트를"]',
						'textarea[name="characterPrompt"]',
						'textarea[name="prompt"]',
						'textarea[placeholder*="프롬프트"]',
					],
					kind: 'textarea',
					fallbackMaxLength: SPLIT_LIMITS.characterPrompt,
				},
				{
					key: 'description',
					label: '소개',
					selectors: [
						'[data-pluto-field="description"]',
						'#char-desc',
						'textarea[placeholder^="캐릭터의 배경 스토리"]',
						'textarea[name="description"]',
						'textarea[name="characterDescription"]',
						'textarea[placeholder*="소개"]',
					],
					kind: 'textarea',
					fallbackMaxLength: SPLIT_LIMITS.description,
				},
				{
					key: 'firstMessage',
					label: '첫 메시지',
					selectors: [
						'[data-pluto-field="firstMessage"]',
						'textarea[placeholder^="채팅 시작 시 캐릭터가 건네는"]',
						'textarea[name="firstMessage"]',
						'textarea[name="greeting"]',
						'textarea[placeholder*="첫 메시지"]',
					],
					kind: 'textarea',
					fallbackMaxLength: SPLIT_LIMITS.firstMessage,
				},
				{
					key: 'tags',
					label: '태그',
					selectors: ['input[name="tags"]', 'input[placeholder*="태그"]', '[data-testid="tag-input"]'],
					kind: 'tags',
					fallbackMaxLength: SPLIT_LIMITS.tags * SPLIT_LIMITS.tagLength,
				},
				{
					key: 'isNsfw',
					label: '성인 작품',
					selectors: ['input[name="isNsfw"]', 'input[type="checkbox"][name="nsfw"]', 'input[name="nsfw"]'],
					kind: 'checkbox',
				},
				{
					key: 'lorebooks',
					label: '로어북',
					selectors: [
						'[data-testid="character-lorebook-entries"]',
						'[data-testid="lorebook"]',
						'section[aria-label*="로어북"]',
						'[class*="lorebook"]',
					],
					kind: 'lorebook',
					bridge: 'split-studio/1',
				},
			],
		},
	],
	neverClickSelectors: [
		'button[type="submit"]',
		'[data-testid="publish-button"]',
		'[data-testid="character-publish"]',
		'button[data-action="publish"]',
	],
};

/** Built-in first-party form maps shipped with the extension and `GET /api/extension/platform-maps`. */
export const PLATFORM_FORM_MAPS: PlatformFormMap[] = [SPLIT_FORM_MAP];
