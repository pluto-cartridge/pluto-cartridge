/** Conversions between a Pluto character spec and the field set the local vault and the import endpoint carry. */
import { isExtensionCanonicalFieldKey } from '../shared/extension/types';
import type { ExtensionCartridgeImportFields, ExtensionCharacterSpec, ExtensionImportAlternativeGreeting } from './types';

/** Example chats as the one text block a form takes; the server reads this format back (`parseLegacyExampleChats`). */
export function exampleChatsText(exampleChats: ExtensionCharacterSpec['exampleChats']): string {
	if (typeof exampleChats === 'string') return exampleChats;
	return (exampleChats ?? []).map((turn) => `{{user}}: ${turn.user}\n{{char}}: ${turn.char}`).join('\n\n');
}

/** A Pluto spec as vault fields, for pulling a character into this browser. */
export function specToCartridgeFields(spec: ExtensionCharacterSpec): ExtensionCartridgeImportFields {
	const greetings: ExtensionImportAlternativeGreeting[] = [];
	for (const greeting of spec.alternativeGreetings ?? []) {
		const title = greeting.title?.trim();
		const content = greeting.content ?? '';
		const suggestedReplies = greeting.suggestedReplies?.map((reply) => reply.trim()).filter(Boolean);
		if (!title && !content.trim()) continue;
		if (title || (suggestedReplies && suggestedReplies.length > 0)) {
			greetings.push({
				...(title ? { title } : {}),
				content,
				...(suggestedReplies && suggestedReplies.length > 0 ? { suggestedReplies } : {}),
			});
		} else {
			greetings.push(content);
		}
	}
	const exampleChats = exampleChatsText(spec.exampleChats);
	const rawExtraFields = spec.extraFields ?? spec.extensionFields;
	const collections = spec.collections ?? spec.extensionCollections;
	const hasCanonicalReplies =
		(spec.alternativeGreetings?.[0]?.suggestedReplies?.some((reply) => reply.trim().length > 0) ?? false) ||
		(collections?.suggested_replies?.length ?? 0) > 0;
	let extraFields: Record<string, string | string[]> | undefined;
	if (rawExtraFields) {
		const filtered: Record<string, string | string[]> = {};
		for (const [key, value] of Object.entries(rawExtraFields)) {
			if (isExtensionCanonicalFieldKey(key)) continue;
			if (
				hasCanonicalReplies &&
				(key === 'replySuggestions.0' || key === 'replySuggestions.1' || key === 'replySuggestions.2')
			) {
				continue;
			}
			filtered[key] = Array.isArray(value) ? [...value] : value;
		}
		if (Object.keys(filtered).length > 0) extraFields = filtered;
	}
	return {
		name: spec.name,
		shortDescription: spec.shortDescription,
		description: spec.description,
		characterPrompt: spec.characterPrompt,
		firstMessage: spec.firstMessage,
		...(greetings.length > 0 ? { alternativeGreetings: greetings } : {}),
		...(spec.tags?.length ? { tags: [...spec.tags] } : {}),
		...(spec.isNsfw !== undefined ? { isNsfw: spec.isNsfw } : {}),
		...(spec.userAlias ? { userAlias: spec.userAlias } : {}),
		...(exampleChats ? { exampleChats } : {}),
		...(spec.lorebooks?.length
			? {
					lorebooks: spec.lorebooks.map((book) => ({
						title: book.title,
						entries: book.entries.map((entry) => ({
							title: entry.title,
							content: entry.content,
							keywords: [...entry.keywords],
							...(entry.isAlwaysOn !== undefined ? { isAlwaysOn: entry.isAlwaysOn } : {}),
							...(entry.isEnabled !== undefined ? { isEnabled: entry.isEnabled } : {}),
						})),
					})),
				}
			: {}),
		...(extraFields ? { extraFields } : {}),
		...(collections && Object.keys(collections).length > 0 ? { collections: { ...collections } } : {}),
	};
}
