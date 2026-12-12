/**
 * Normalizes roleplay variable macros (`{{char}}`, `{{user}}`) and image call tokens (`{{img::01}}`) into
 * Pluto / Split standard syntax without importing third-party platform converter tables into the extension bundle.
 */

export interface MacroNormalizeResult {
	text: string;
	converted: string[];
}

export interface ImageTokenNormalizeResult {
	text: string;
	converted: string[];
	needsManualAssetMapping: boolean;
}

/** Normalizes variant character/user macro syntaxes into standard `{{char}}` and `{{user}}`. */
export function normalizeCharacterUserMacrosToPluto(input: string): MacroNormalizeResult {
	if (!input) return { text: '', converted: [] };

	const converted = new Set<string>();
	let text = input;

	if (/<<캐릭터이름>>/.test(text)) {
		text = text.replace(/<<캐릭터이름>>/g, '{{char}}');
		converted.add('<<캐릭터이름>> → {{char}}');
	}
	if (/(?<!\{)\{\s*char\s*\}(?!\})/i.test(text)) {
		text = text.replace(/(?<!\{)\{\s*char\s*\}(?!\})/gi, '{{char}}');
		converted.add('{char} → {{char}}');
	}
	if (/(?<!\{)\{\s*user\s*\}(?!\})/i.test(text)) {
		text = text.replace(/(?<!\{)\{\s*user\s*\}(?!\})/gi, '{{user}}');
		converted.add('{user} → {{user}}');
	}
	text = text.replace(/\{\{\s*char\s*\}\}/gi, '{{char}}');
	text = text.replace(/\{\{\s*user\s*\}\}/gi, '{{user}}');

	return { text, converted: [...converted] };
}

const IMAGE_TOKEN_RE = new RegExp(
	[
		// 1: Markdown image ![](url-or-{{iurl}}file)
		String.raw`!\[[^\]]*\]\(([^)\s]+)\)`,
		// 2: Bare {{iurl}}filename.ext
		String.raw`\{\{\s*iurl\s*\}\}([A-Za-z0-9_./-]+\.(?:png|webp|jpg|jpeg|gif))`,
		// 3: {{img::code}} or {{img:code}}
		String.raw`\{\{\s*img\s*::?\s*([^}]+)\}\}`,
		// 4: <<이미지>> or <<이미지:code>>
		String.raw`<<이미지(?::([^>]+))?>>`,
		// 5: img:[slug]
		String.raw`(?<![A-Za-z0-9_])img:\[([^\]]+)\]`,
		// 6: Five-digit numeric brace token {{00001}}
		String.raw`(?<!\{)\{\{\s*(\d{5})\s*\}\}(?!\})`,
		// 7: Single-brace {img:code}
		String.raw`(?<!\{)\{\s*img\s*:\s*([^}\s]+)\s*\}(?!\})`,
		// 8: Single-brace {imgN}
		String.raw`(?<!\{)\{\s*img(\d{1,4})\s*\}(?!\})`,
	].join('|'),
	'gi',
);

function normalizeImageCodeParts(rawCode: string): {
	padded: string;
	strippedPluto: boolean;
} {
	const trimmed = rawCode.trim();
	const strippedPluto = /^pluto_/i.test(trimmed);
	const clean = trimmed.replace(/^pluto_/i, '').trim();
	if (/^\d+$/.test(clean)) {
		const num = Number(clean);
		const padded = Number.isSafeInteger(num) && num >= 0 ? String(num).padStart(2, '0') : clean;
		return { padded, strippedPluto };
	}
	return { padded: clean, strippedPluto };
}

function parseAssetStemCode(assetPath: string): string {
	const cleanPath = assetPath.split(/[?#]/)[0] ?? assetPath;
	const base = cleanPath.split('/').filter(Boolean).pop() ?? cleanPath;
	const stem = base.replace(/\.(?:png|webp|jpg|jpeg|gif)$/i, '').replace(/^img_(\d+)$/i, '$1');
	return stem || '01';
}

/** Normalizes variant image call tokens to standard `{{img::NN}}` syntax for Split / universal forms. */
export function normalizeImageCallTokensToPluto(input: string): ImageTokenNormalizeResult {
	if (!input) {
		return { text: '', converted: [], needsManualAssetMapping: false };
	}

	const converted = new Set<string>();
	let needsManualAssetMapping = false;

	const emitTarget = (
		rawCode: string,
		sourceKind: 'double_brace' | 'tag' | 'bracket_slug' | 'five_digit' | 'single_brace' | 'asset_iurl',
		fullMatch: string,
	): string => {
		const parts = normalizeImageCodeParts(rawCode);
		if (sourceKind === 'double_brace' && !parts.strippedPluto && !/^:\s*$/.test(fullMatch)) {
			const expected = `{{img::${parts.padded}}}`;
			if (fullMatch === expected) return fullMatch;
		}
		if (sourceKind === 'bracket_slug' || sourceKind === 'five_digit' || sourceKind === 'asset_iurl') {
			needsManualAssetMapping = true;
		}
		converted.add('이미지 호출 → {{img::코드}}');
		return `{{img::${parts.padded}}}`;
	};

	const text = input.replace(
		IMAGE_TOKEN_RE,
		(
			fullMatch,
			mdHref?: string,
			bareIurlPath?: string,
			doubleBraceCode?: string,
			tagCode?: string,
			bracketSlug?: string,
			fiveDigits?: string,
			singleColonCode?: string,
			singleShortDigits?: string,
		) => {
			if (mdHref !== undefined) {
				if (/^\{\{\s*iurl\s*\}\}/i.test(mdHref)) {
					const assetPath = mdHref.replace(/^\{\{\s*iurl\s*\}\}/i, '').trim();
					return emitTarget(parseAssetStemCode(assetPath), 'asset_iurl', fullMatch);
				}
				return fullMatch;
			}
			if (bareIurlPath !== undefined) {
				return emitTarget(parseAssetStemCode(bareIurlPath), 'asset_iurl', fullMatch);
			}
			if (doubleBraceCode !== undefined) {
				return emitTarget(doubleBraceCode, 'double_brace', fullMatch);
			}
			if (fullMatch.startsWith('<<이미지')) {
				return emitTarget(tagCode?.trim() || '01', 'tag', fullMatch);
			}
			if (bracketSlug !== undefined) {
				return emitTarget(bracketSlug, 'bracket_slug', fullMatch);
			}
			if (fiveDigits !== undefined) {
				return emitTarget(fiveDigits, 'five_digit', fullMatch);
			}
			if (singleColonCode !== undefined) {
				return emitTarget(singleColonCode, 'single_brace', fullMatch);
			}
			if (singleShortDigits !== undefined) {
				return emitTarget(singleShortDigits, 'single_brace', fullMatch);
			}
			return fullMatch;
		},
	);

	return {
		text,
		converted: [...converted],
		needsManualAssetMapping,
	};
}
