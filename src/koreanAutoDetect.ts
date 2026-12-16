/**
 * Platform-agnostic Korean local DOM scorer for AI character authoring forms.
 *
 * Three-stage local detector pipeline:
 * 1) Prepass filters non-editable, hidden, chrome/nav, search/auth/chat, and sub-item inputs.
 * 2) Feature extraction gathers structural, attribute, label, and live counter cues per DOM candidate.
 * 3) Weighted linear ruleset scores each candidate across canonical Korean authoring slots and solves 1:1 matching,
 *    while honoring optional per-domain user overrides saved locally in chrome.storage.local.
 *
 * Strictly generic: never hardcodes target site hostnames, brand names, or full platform CSS selectors.
 */

import type { DocumentLike, ElementLike } from './domEngine';
import type { LimitSource } from './types';
import { parseCounterText, type CounterReading } from './fieldCounter';

export const AUTO_DETECT_SLOTS = [
	'name',
	'shortDescription',
	'description',
	'characterPrompt',
	'firstMessage',
	'playGuide',
	'tags',
	'exampleChats',
	'example_input',
	'example_output',
	'start_title',
	'start_detail',
	'creator_comment',
	'character_profile',
	'response_rules',
] as const;

export type AutoDetectSlot = (typeof AUTO_DETECT_SLOTS)[number];
export type AutoDetectSlotChoice = AutoDetectSlot | 'skip';
export type ConfidenceLevel = 'high' | 'medium' | 'low';

export const AUTO_DETECT_SLOT_LABELS: Record<AutoDetectSlot, string> = {
	name: '이름',
	shortDescription: '한 줄 소개',
	description: '소개',
	characterPrompt: '캐릭터 프롬프트',
	firstMessage: '첫 메시지',
	playGuide: '플레이 가이드',
	tags: '태그',
	exampleChats: '예시 대화',
	example_input: '예시 대화 · 유저',
	example_output: '예시 대화 · 캐릭터',
	start_title: '시작 상황 이름',
	start_detail: '시작 상황',
	creator_comment: '작가 코멘트',
	character_profile: '인물 설정',
	response_rules: '응답 규칙',
};

export interface CandidateFeatures {
	candidateIndex: number;
	candidateCount: number;
	fingerprint: string;
	kind: 'text' | 'textarea';
	isContentEditable: boolean;
	isMarkdownEditor: boolean;
	placeholder: string;
	attrText: string;
	labelText: string;
	rawLabel: string;
	combinedLabelAndPlaceholder: string;
	sanitizedTagCombined: string;
	sanitizedTagPlaceholder: string;
	sanitizedPromptPlaceholder: string;
	liveLimit: number | null;
	limitSource: LimitSource;
	/** Entries a chip/tag box takes ("0/5", "0/5개"), when its counter counts items rather than characters. */
	itemLimit: number | null;
	itemCount: number | null;
	/** A single-line tag box that turns each typed entry into a chip on Enter. */
	chipInput: boolean;
	currentLength: number;
	hasTokenHint: boolean;
	rowsHint: number | null;
	inStartSubPanel: boolean;
	/** Unlabelled fields can be resolved only with corroborating adjacent controls. */
	groupSlot?: AutoDetectSlot;
	isGenericStartTitle: boolean;
	/** Which side of an example-chat pair (a user line and a character line under one 예시 대화 heading) this box is. */
	exampleRole: 'user' | 'char' | null;
}

export interface DetectedSlotMatch {
	element: ElementLike;
	fingerprint: string;
	candidateIndex: number;
	slot: AutoDetectSlot;
	suggestedSlot: AutoDetectSlot | null;
	privateScene?: boolean;
	score: number;
	runnerUpSlot: AutoDetectSlot | null;
	runnerUpScore: number;
	margin: number;
	confidence: ConfidenceLevel;
	ambiguousPromptDescription: boolean;
	defaultChecked: boolean;
	remembered: boolean;
	liveLimit: number | null;
	limitSource: LimitSource;
	itemLimit: number | null;
	itemCount: number | null;
	chipInput: boolean;
	currentLength: number;
	kind: 'text' | 'textarea';
	isContentEditable: boolean;
	placeholder: string;
	labelText: string;
	rawLabel: string;
	reasons: string[];
}

export interface UnmatchedCandidate {
	element: ElementLike;
	fingerprint: string;
	candidateIndex: number;
	kind: 'text' | 'textarea';
	placeholder: string;
	labelText: string;
	rawLabel: string;
	liveLimit: number | null;
	limitSource: LimitSource;
	currentLength: number;
	bestSlot: AutoDetectSlot | null;
	bestScore: number;
	skippedByUser: boolean;
}

export interface AutoDetectedCandidateInfo {
	element: ElementLike;
	fingerprint: string;
	candidateIndex: number;
	kind: 'text' | 'textarea';
	isContentEditable: boolean;
	rawLabel: string;
	placeholder: string;
	labelText: string;
	liveLimit: number | null;
	limitSource: LimitSource;
	currentLength: number;
	assignedSlot: AutoDetectSlot | null;
	suggestedSlot: AutoDetectSlot | null;
	confidence: ConfidenceLevel;
	ambiguousPromptDescription: boolean;
	defaultChecked: boolean;
	remembered: boolean;
}

export interface KoreanAutoDetectResult {
	isLikelyAuthoringPage: boolean;
	pageScore: number;
	candidateCount: number;
	matches: DetectedSlotMatch[];
	unmatched: UnmatchedCandidate[];
	allCandidates: AutoDetectedCandidateInfo[];
}

interface SignalRule {
	weight: number;
	reason: string;
	source:
		| 'label'
		| 'placeholder'
		| 'attr'
		| 'combined'
		| 'tagCleanCombined'
		| 'tagCleanPlaceholder'
		| 'promptCleanPlaceholder'
		| 'structure';
	pattern?: RegExp;
	test?: (f: CandidateFeatures) => boolean;
}

const MIN_SLOT_SCORE = 3.5;
const PROMPT_DESC_AMBIGUITY_MARGIN = 2.5;
const MAX_WRAPPER_ANCESTORS = 12;
const MAX_REASONABLE_LIMIT = 500_000;
/** Labels and placeholders of tag or keyword boxes, whose bare "0/5" counter counts entries. */
const TAG_FIELD_CONTEXT_RE = /(?:해시\s*태그|해쉬\s*태그|태그|hashtag|\btags?\b)/i;
const CHIP_ENTER_HINT_RE = /(?:엔터|enter|↵)/i;
const INLINE_HIDDEN_STYLE = /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:!important)?\s*(?:;|$)/i;
const MARKUP_TAG_MENTION_RE = /(?:html|xml|bbcode|마크다운|markdown)\s*태그(?:가|를|은|는|도)?/gi;
const AUTO_DRAFT_HELPER_RE = /자동\s*생성\s*기능을\s*활용하면\s*ai가\s*프롬프트를\s*참고[^.!?]*/gi;
const EPHEMERAL_ID_RE = /^(?::r[0-9a-z]+:|radix-|headlessui-|mui-|\d+$|[0-9a-f]{8}-[0-9a-f]{4}-)/i;

const ALLOWED_TEXT_INPUT_TYPES = new Set(['', 'text']);
const CHROME_ANCESTOR_TAGS = new Set(['NAV', 'HEADER', 'FOOTER', 'ASIDE']);
const CONTAINER_BOUNDARY_TAGS = new Set(['FORM', 'MAIN', 'SECTION', 'BODY', 'HTML']);
const HEADING_OR_LABEL_TAGS = new Set(['LABEL', 'P', 'SPAN', 'H1', 'H2', 'H3', 'H4', 'STRONG', 'DT']);
const LEAF_LABEL_DISALLOWED_DESCENDANTS = new Set([
	'INPUT',
	'TEXTAREA',
	'SELECT',
	'BUTTON',
	'DIV',
	'P',
	'UL',
	'OL',
	'LI',
	'TABLE',
	'SECTION',
	'FORM',
	'ASIDE',
]);
const HELPER_LABEL_NOISE_RE =
	/(?:외부\s*이미지|넓게\s*편집|\(\+\s*[\d,]+자\)|마크다운\s*도움말|html\s*도움말|이미지\s*업로드|이미지\s*추가|모델별\s*프롬프트|답변\s*추가|^(?:유저|장식|기본순|이름\s*역순)$)/i;

const EXCLUDE_SEARCH_AUTH_CHAT_RE =
	/(?:검색|search|필터|filter|찾기|비밀번호|password|패스워드|이메일|e-mail|email|로그인|login|sign[\s-]?in|sign[\s-]?up|회원가입|아이디|user[\s_-]?id|인증번호|otp|댓글|comment|메시지\s*입력|채팅\s*입력|에이전트와\s*함께|수령인|배송지|우편번호|상세\s*주소|전화번호|휴대폰|결제|카드\s*번호|쿠폰)/i;

const EXCLUDE_AUXILIARY_SUBITEM_RE =
	/(?:추천\s*답변|reply\s*suggestion|선택지|커맨드|단축어|슬래시|jsx\s*코드|컴포넌트\s*코드|프리뷰\s*태그|상황,\s*등장인물\s*등|나레이션|상세\s*정보\s*\(\s*ai에\s*영향을\s*주지|인트로(?:의)?\s*제목|인트로(?:에만|에서만)\s*적용|\b(?:opening|intro)\s*(?:title|name)\b|히든\s*프롬프트|추가\s*프롬프트|보조\s*프롬프트|서브\s*프롬프트|모델별\s*프롬프트|시작\s*(?:설정|상황)에만\s*적용|(?:이\s*)?(?:설정집|로어북|키워드북)(?:이|의|을|에|\s*안내|\s*프롬프트)|해당\s*인물에\s*대한|이\s*인물과\s*관련된|별명|키워드(?:를)?\s*쉼표|등장인물\s*(?:이름|추가)|스탯\s*이름|엔딩\s*이름|로어북\s*이름|프리셋\s*이름|스킬\s*(?:이름|설명))/i;

const EXCLUDE_SHORT_EXAMPLE_BOX_RE = /(?:입력\s*예시|출력\s*예시|예시\s*데이터)/i;

const SUB_ENTITY_QUALIFIER_RE =
	/(?:시작\s*(?:상황|설정)|인트로|스킬|로어북|키워드북|설정집|커맨드|엔딩|스탯|프리셋|페르소나|등장인물|작가)/i;

const REPEATER_COUNT_HEADER_RE = /(?:캐릭터|등장인물|설정집|로어북)\s*\d+\s*\/\s*\d+/;
const REPEATER_ADD_BUTTON_RE = /^(?:\+\s*)?(?:캐릭터|등장인물|설정집|로어북)\s*추가$/;
const START_SUBPANEL_ADD_BUTTON_RE = /^(?:\+\s*)?시작\s*상황\s*추가$/;
const START_SUBPANEL_CONTROL_RE =
	/(?:시작\s*상황\s*(?:제목|검색|에\s*대한\s*간단한\s*설명)|대표\s*시작\s*상황|해당\s*시작\s*상황으로\s*대화를\s*시작)/i;
const MAIN_CHARACTER_SHEET_CONTROL_RE =
	/(?:캐릭터\s*이름|캐릭터명|작품\s*제목|작품명|한\s*줄\s*소개|한줄\s*소개)/i;

const PAGE_NEGATIVE_OVERALL_RE =
	/(?:비밀번호|password|회원가입|배송지|우편번호|결제|주문|검색어|로그인)/i;

const EXAMPLE_CHAT_RE = /(?:예시\s*대화|대화\s*예시|example\s*(?:chats?|dialog(?:ue)?s?|conversations?))/i;
const EXAMPLE_USER_ROLE_RE = /(?:\{\{\s*user\s*\}\}|유저|사용자|\buser\b)/i;
const EXAMPLE_CHAR_ROLE_RE = /(?:\{\{\s*char\s*\}\}|캐릭터|\bchar(?:acter)?\b|\bai\b|\bbot\b|봇)/i;
const EXAMPLE_ROLE_DISQUALIFIER_RE = /(?:이름|제목|소개|설명|프롬프트|설정)/;
const EXAMPLE_GROUP_HEADING_TAGS = new Set(['LEGEND', 'H2', 'H3', 'H4', 'H5', 'P', 'STRONG', 'SPAN', 'LABEL', 'DIV']);
const EXAMPLE_GROUP_MAX_CONTROLS = 8;
const CREATOR_COMMENT_RE =
	/(?:(?:작가|제작자|창작자|크리에이터)\s*(?:의\s*)?(?:코멘트|한\s*마디|메모|노트|말)|creator'?s?\s*(?:comment|note)|author'?s?\s*(?:comment|note))/i;
const START_TITLE_RE = /(?:(?:시작|첫)\s*(?:상황|설정)\s*(?:이름|제목)|시작상황\s*(?:이름|제목))/i;
const START_DETAIL_LABEL_RE = /(?:^|\s)(?:첫|시작)\s*상황(?:\s*(?:설명|내용))?(?:\s|$|\*)/i;
const START_DETAIL_PLACEHOLDER_RE = /(?:첫|시작)\s*상황(?:을|에\s*대해)?\s*(?:입력|작성|적어|써)/i;

/** A large penalty that keeps one side of an example-chat pair out of the character's own text slots. */
const EXAMPLE_PAIR_PENALTY: SignalRule = {
	weight: -10.0,
	source: 'structure',
	test: (f) => f.exampleRole !== null,
	reason: 'penalty:example-pair',
};

/** Start-situation boxes inside a repeater of situations belong to that list, not to the character's own start. */
const START_SUBPANEL_PENALTY: SignalRule = {
	weight: -20.0,
	source: 'structure',
	test: (f) => f.inStartSubPanel,
	reason: 'penalty:start-subpanel',
};

const STRONG_SINGLE_SLOTS = new Set<AutoDetectSlot>([
	'characterPrompt',
	'firstMessage',
	'shortDescription',
	'playGuide',
	'description',
	'creator_comment',
	'character_profile',
	'response_rules',
]);

/**
 * Fathom-style additive weight definitions for each canonical Korean authoring slot.
 */
export const AUTO_DETECT_RULES: Record<AutoDetectSlot, readonly SignalRule[]> = {
	name: [
		{
			weight: 6.0,
			source: 'label',
			pattern: /(?:^|\s)(?:캐릭터\s*이름|캐릭터명|작품\s*제목|작품명|스토리\s*이름|스토리명|이름|제목)(?:\s|$|\*)/i,
			reason: 'label:name',
		},
		{
			weight: 5.0,
			source: 'placeholder',
			pattern: /(?:캐릭터(?:의|를\s*대표하는)?\s*이름|작품\s*제목|작품명|스토리(?:의)?\s*이름|캐릭터명|이름을?\s*입력)/i,
			reason: 'placeholder:name',
		},
		{
			weight: 2.5,
			source: 'placeholder',
			pattern: /(?:예\s*:|예시\s*:)/i,
			reason: 'placeholder:example-name',
		},
		{
			weight: 3.5,
			source: 'attr',
			pattern: /\b(?:char\s*name|character\s*name|work\s*title|story\s*name|title|name)\b/i,
			reason: 'attr:name',
		},
		{
			weight: -15.0,
			source: 'structure',
			test: (f) => f.isGenericStartTitle,
			reason: 'penalty:generic-start-title',
		},
		{
			weight: 1.5,
			source: 'structure',
			test: (f) => f.kind === 'text' && !f.isContentEditable && (f.liveLimit === null || f.liveLimit <= 100),
			reason: 'struct:short-input',
		},
		{
			weight: 0.6,
			source: 'structure',
			test: (f) => f.candidateIndex === 0,
			reason: 'struct:first-field',
		},
		{
			weight: -6.5,
			source: 'combined',
			pattern: SUB_ENTITY_QUALIFIER_RE,
			reason: 'penalty:sub-entity',
		},
		{
			weight: -6.0,
			source: 'structure',
			test: (f) => f.kind === 'textarea' || f.isContentEditable,
			reason: 'penalty:multiline',
		},
		{
			weight: -5.0,
			source: 'structure',
			test: (f) => f.liveLimit !== null && f.liveLimit > 150,
			reason: 'penalty:large-limit',
		},
		{
			weight: -5.0,
			source: 'tagCleanCombined',
			pattern: /(?:한\s*줄|한줄|간단(?:한|히)?|부제목|요약|태그|해시태그|검색)/i,
			reason: 'penalty:other-slot-keyword',
		},
		{
			weight: -6.0,
			source: 'tagCleanCombined',
			pattern: START_TITLE_RE,
			reason: 'penalty:start-title',
		},
		EXAMPLE_PAIR_PENALTY,
	],

	shortDescription: [
		{
			weight: 7.0,
			source: 'label',
			pattern: /(?:한\s*줄\s*(?:소개|설명)|한줄\s*(?:소개|설명)|간단\s*(?:소개|설명)|요약\s*소개|부제목|서브\s*타이틀)/i,
			reason: 'label:short-desc',
		},
		{
			weight: 5.5,
			source: 'placeholder',
			pattern: /(?:한\s*줄\s*소개|한줄\s*소개|한\s*문장으로\s*(?:소개|설명)|한\s*눈에\s*알\s*수\s*있는|간단(?:히|한)\s*(?:소개|설명)|부제목|100자\s*이내\s*소개)/i,
			reason: 'placeholder:short-desc',
		},
		{
			weight: 3.5,
			source: 'placeholder',
			pattern: /(?:목록과\s*상세\s*상단|짧은\s*소개|한\s*줄|한줄|summary)/i,
			reason: 'placeholder:short-summary',
		},
		{
			weight: 4.0,
			source: 'attr',
			pattern: /\b(?:short\s*description|short\s*intro|char\s*summary|summary|subtitle|tagline|one\s*liner)\b/i,
			reason: 'attr:short-desc',
		},
		{
			weight: 1.5,
			source: 'structure',
			test: (f) =>
				f.liveLimit !== null &&
				f.liveLimit <= 250 &&
				(f.labelText.length > 0 || f.placeholder.length > 0 || f.attrText.length > 0),
			reason: 'struct:short-limit',
		},
		{
			weight: 1.2,
			source: 'structure',
			test: (f) => f.kind === 'text' && f.candidateIndex === 1 && !SUB_ENTITY_QUALIFIER_RE.test(f.combinedLabelAndPlaceholder),
			reason: 'struct:second-text-input',
		},
		{
			weight: -5.0,
			source: 'tagCleanCombined',
			pattern: /(?:상세\s*(?:소개|설명|설정|프롬프트)|캐릭터\s*프롬프트|시스템\s*프롬프트|세계관\s*(?:설정|정보)|첫\s*(?:인사|메시지|대사)|플레이\s*가이드|태그|해시태그)/i,
			reason: 'penalty:other-slot-keyword',
		},
		{
			weight: -4.0,
			source: 'combined',
			pattern: SUB_ENTITY_QUALIFIER_RE,
			reason: 'penalty:sub-entity',
		},
		EXAMPLE_PAIR_PENALTY,
	],

	description: [
		{
			weight: 6.5,
			source: 'label',
			pattern: /(?:상세\s*(?:작품\s*)?(?:소개|설명)|작품\s*소개|캐릭터\s*소개|캐릭터\s*설명|배경\s*스토리|공개\s*소개|^(?:소개|설명)(?:\s|$|\*))/i,
			reason: 'label:description',
		},
		{
			weight: 5.5,
			source: 'placeholder',
			pattern: /(?:상세한\s*(?:설명|내용)|배경\s*스토리|소개\s*페이지에서\s*볼\s*수\s*있는|성격이나\s*서사,\s*과거\s*사건|작품의\s*배경,\s*스토리|(?:컨텐츠|작품|캐릭터)(?:에\s*대한|에\s*대해)\s*(?:설명|소개))/i,
			reason: 'placeholder:description',
		},
		{
			weight: 4.0,
			source: 'combined',
			pattern: /(?:ai(?:에게|에)?\s*(?:반영|전달|영향)(?:되지|을\s*주지)\s*않|(?:유저|사용자)\s*대상\s*소개)/i,
			reason: 'combined:user-facing-desc',
		},
		{
			weight: 3.5,
			source: 'placeholder',
			pattern: /(?:캐릭터\s*소개를\s*입력|알아두면\s*좋은\s*점|등을\s*소개해\s*주세요)/i,
			reason: 'placeholder:desc-phrase',
		},
		{
			weight: 3.5,
			source: 'attr',
			pattern: /\b(?:char\s*description|description|bio|intro\s*desc)\b/i,
			reason: 'attr:description',
		},
		{
			weight: 1.2,
			source: 'structure',
			test: (f) => f.kind === 'textarea' && f.liveLimit !== null && f.liveLimit >= 400 && f.liveLimit <= 120_000,
			reason: 'struct:multiline-desc',
		},
		{
			weight: -5.5,
			source: 'tagCleanCombined',
			pattern: /(?:한\s*줄\s*(?:소개|설명)|한줄\s*(?:소개|설명)|간단(?:히|한)\s*(?:소개|설명)|캐릭터\s*프롬프트|시스템\s*프롬프트|상세\s*설정|상세\s*프롬프트|세계관\s*(?:설정|정보)|ai가\s*(?:더\s*)?잘\s*이해|항목별로|행동\s*원칙|scenario\s*settings?|첫\s*(?:메시지|대사|인사)|인사말|예시\s*대화|(?:첫|시작)\s*상황|프롤로그|플레이\s*가이드|태그|해시태그)/i,
			reason: 'penalty:prompt-or-other',
		},
		{
			weight: -4.0,
			source: 'structure',
			test: (f) => f.isMarkdownEditor && !/(?:상세|설명|소개)/.test(f.combinedLabelAndPlaceholder),
			reason: 'penalty:plain-markdown-prompt',
		},
		{
			weight: -4.5,
			source: 'structure',
			test: (f) => f.hasTokenHint,
			reason: 'penalty:token-budget-is-prompt',
		},
		{
			weight: -4.0,
			source: 'structure',
			test: (f) => f.kind === 'text' && !f.isContentEditable,
			reason: 'penalty:single-line-input',
		},
		EXAMPLE_PAIR_PENALTY,
	],

	characterPrompt: [
		{
			weight: 4,
			source: 'structure',
			test: f => f.kind === 'textarea' && /\bscenario\s*settings\b/i.test(f.attrText) && /세계관/.test(f.placeholder),
			reason: 'struct:scenario-world',
		},
		{
			weight: 7.0,
			source: 'label',
			pattern: /(?:캐릭터\s*프롬프트|시스템\s*프롬프트|상세\s*(?:프롬프트|설정)|스토리\s*설정|시나리오\s*설정|세계관\s*(?:설정|정보)|인물\s*설정|기본\s*프롬프트|위키\s*본문|프롬프트)/i,
			reason: 'label:prompt',
		},
		{
			weight: 5.5,
			source: 'promptCleanPlaceholder',
			pattern: /(?:시스템\s*프롬프트|프롬프트\/설정\/지시문|캐릭터\s*상세\s*설정|세계관\s*정보|지켜야\s*할\s*규칙|행동\s*원칙|프롬프트를\s*참고|외모,\s*성격|ai가\s*(?:더\s*)?잘\s*이해|항목별로|이능력자를|작품\s*개요)/i,
			reason: 'placeholder:prompt',
		},
		{
			weight: 4.0,
			source: 'promptCleanPlaceholder',
			pattern: /(?:\{\{char\}\}|\{char\}|\{\{user\}\}|\{user\}|프롬프트|지시문|규칙|성격|세계관\s*(?:설정|정보))/i,
			reason: 'placeholder:prompt-cue',
		},
		{
			weight: 4.5,
			source: 'attr',
			pattern: /\b(?:character\s*prompt|system\s*prompt|character\s*details|scenario\s*settings|char\s*world|char\s*profile|char\s*logic|wiki\s*content|prompt)\b/i,
			reason: 'attr:prompt',
		},
		{
			weight: 2.5,
			source: 'structure',
			test: (f) => f.hasTokenHint,
			reason: 'struct:token-budget',
		},
		{
			weight: 2.2,
			source: 'structure',
			test: (f) => f.isMarkdownEditor,
			reason: 'struct:markdown-editor',
		},
		{
			weight: 2.0,
			source: 'structure',
			test: (f) => f.liveLimit !== null && f.liveLimit >= 2_000,
			reason: 'struct:large-prompt-limit',
		},
		{
			weight: 1.5,
			source: 'structure',
			test: (f) =>
				f.candidateCount === 1 &&
				f.kind === 'textarea' &&
				f.isContentEditable &&
				f.liveLimit !== null &&
				f.liveLimit >= 10_000,
			reason: 'struct:lone-long-markdown',
		},
		{
			weight: -5.5,
			source: 'tagCleanCombined',
			pattern: /(?:상세\s*(?:작품\s*)?(?:소개|설명)|(?:성격이나\s*)?서사,\s*과거\s*사건|소개\s*페이지|ai(?:에게|에)?\s*(?:반영|전달|영향)(?:되지|을\s*주지)\s*않|첫\s*(?:메시지|대사|인사)|인사말|예시\s*대화|(?:첫|시작)\s*상황|입장\s*대사|처음\s*(?:등장할|채팅|대화|보게)|플레이\s*가이드|사용자를\s*위한\s*가이드|모험\s*가이드|태그|해시태그|한\s*줄\s*(?:소개|설명))/i,
			reason: 'penalty:desc-or-greeting',
		},
		{
			weight: -3.5,
			source: 'combined',
			pattern: /(?:\bchar\s*description\b|\bdescription\b)/i,
			reason: 'penalty:explicit-desc',
		},
		{
			weight: -5.0,
			source: 'structure',
			test: (f) => f.kind === 'text' && !f.isContentEditable,
			reason: 'penalty:single-line-input',
		},
		{
			weight: -20.0,
			source: 'structure',
			test: (f) => f.inStartSubPanel,
			reason: 'penalty:start-subpanel',
		},
		EXAMPLE_PAIR_PENALTY,
	],

	firstMessage: [
		{
			weight: 7.0,
			source: 'label',
			pattern: /(?:첫\s*(?:메시지|인사|대사|대화)|인사말|입장\s*대사|프롤로그|오프닝|인트로\s*내용|first\s*message|greeting|prologue)/i,
			reason: 'label:first-message',
		},
		{
			weight: 6.0,
			source: 'placeholder',
			pattern: /(?:첫\s*(?:인사|메시지|대사|상황)|처음\s*(?:시작\s*시\s*보게\s*될\s*메시지|등장할\s*때|대화\s*시작|채팅을\s*시작|보게\s*될\s*메시지)|캐릭터가\s*건네는\s*첫\s*인사|캐릭터의\s*대사)/i,
			reason: 'placeholder:first-message',
		},
		{
			weight: 4.5,
			source: 'attr',
			pattern: /\b(?:first\s*message|initial\s*message|initial\s*action|char\s*greeting\d*|greeting|prologue|opening)\b/i,
			reason: 'attr:first-message',
		},
		{
			weight: 1.0,
			source: 'structure',
			test: (f) => f.kind === 'textarea' && f.liveLimit !== null && f.liveLimit >= 300 && f.liveLimit <= 6_000,
			reason: 'struct:greeting-length',
		},
		{
			weight: -5.5,
			source: 'tagCleanCombined',
			pattern: /(?:플레이\s*가이드|사용자를\s*위한\s*가이드|진행\s*방법|추가\s*설정|프롬프트|세계관|배경\s*스토리|상세\s*(?:소개|설명)|예시\s*대화|태그|해시태그)/i,
			reason: 'penalty:other-slot-keyword',
		},
		{
			weight: -4.0,
			source: 'structure',
			test: (f) => f.kind === 'text' && !f.isContentEditable,
			reason: 'penalty:single-line-input',
		},
		EXAMPLE_PAIR_PENALTY,
	],

	playGuide: [
		{
			weight: 7.5,
			source: 'label',
			pattern: /(?:플레이\s*가이드|이용\s*가이드|사용자\s*가이드|유저\s*가이드|모험\s*가이드|사용\s*가이드|작품\s*가이드|플레이\s*안내|이용\s*방법|play\s*guide)/i,
			reason: 'label:play-guide',
		},
		{
			weight: 6.5,
			source: 'placeholder',
			pattern: /(?:플레이\s*가이드|사용자를\s*위한\s*가이드|플레이에\s*필요한\s*안내|진행\s*방법\s*등|기능의\s*사용법|이용\s*방법|플레이\s*안내|모험가(?:를|가)\s*(?:위한|대화\s*중에))/i,
			reason: 'placeholder:play-guide',
		},
		{
			weight: 5.0,
			source: 'attr',
			pattern: /\b(?:play\s*guide|user\s*guide|usage\s*guide|guide)\b/i,
			reason: 'attr:play-guide',
		},
		{
			weight: -4.0,
			source: 'structure',
			test: (f) => f.kind === 'text' && !f.isContentEditable,
			reason: 'penalty:single-line-input',
		},
	],

	tags: [
		{
			weight: 7.0,
			source: 'label',
			pattern: /(?:해시\s*태그|해쉬\s*태그|hashtag|태그|키워드\s*태그|장르\s*태그|\btags?\b)/i,
			reason: 'label:tags',
		},
		{
			weight: 6.0,
			source: 'tagCleanPlaceholder',
			pattern: /(?:해시\s*태그|해쉬\s*태그|태그(?:를)?\s*(?:입력|쉼표|엔터)|단어\s*입력\s*후\s*엔터|태그\s*추가|\btags?\b)/i,
			reason: 'placeholder:tags',
		},
		{
			weight: 4.5,
			source: 'tagCleanPlaceholder',
			pattern: /(?:입력\s*후\s*엔터|엔터.*최대\s*\d+\s*글자)/i,
			reason: 'placeholder:enter-chip-tag',
		},
		{
			weight: 5.0,
			source: 'attr',
			pattern: /\b(?:hashtag|hashtags|custom\s*tag|tag\s*input|tags)\b/i,
			reason: 'attr:tags',
		},
		{
			weight: 1.5,
			source: 'structure',
			test: (f) => f.kind === 'text' && !f.isContentEditable && f.liveLimit !== null && f.liveLimit <= 25,
			reason: 'struct:short-tag-input',
		},
		{
			weight: 2.0,
			source: 'structure',
			test: (f) => f.chipInput,
			reason: 'struct:chip-input',
		},
		{
			weight: -6.0,
			source: 'tagCleanCombined',
			pattern: /(?:^|\s)(?:검색|search|이름|제목|한\s*줄|상세한\s*설명|로어북|키워드북)(?:\s|$)/i,
			reason: 'penalty:search-or-title',
		},
	],

	exampleChats: [
		{
			weight: 7.0,
			source: 'label',
			pattern: EXAMPLE_CHAT_RE,
			reason: 'label:example-chats',
		},
		{
			weight: 5.5,
			source: 'placeholder',
			pattern: /(?:예시\s*대화|대화\s*예시|\{\{\s*user\s*\}\}\s*:)/i,
			reason: 'placeholder:example-chats',
		},
		{
			weight: 4.5,
			source: 'attr',
			pattern: /\b(?:example\s*(?:chats?|dialog(?:ue)?s?|conversations?|messages?)|mes\s*example)\b/i,
			reason: 'attr:example-chats',
		},
		{
			weight: -4.0,
			source: 'structure',
			test: (f) => f.kind === 'text' && !f.isContentEditable,
			reason: 'penalty:single-line-input',
		},
		EXAMPLE_PAIR_PENALTY,
	],

	example_input: [
		{
			weight: 8.0,
			source: 'structure',
			test: (f) => f.exampleRole === 'user',
			reason: 'struct:example-user-line',
		},
	],

	example_output: [
		{
			weight: 8.0,
			source: 'structure',
			test: (f) => f.exampleRole === 'char',
			reason: 'struct:example-char-line',
		},
	],

	start_title: [
		{
			weight: 7.5,
			source: 'label',
			pattern: START_TITLE_RE,
			reason: 'label:start-title',
		},
		{
			weight: 6.0,
			source: 'placeholder',
			pattern: START_TITLE_RE,
			reason: 'placeholder:start-title',
		},
		{
			weight: 4.5,
			source: 'attr',
			pattern: /\b(?:start\s*(?:title|name)|situation\s*(?:title|name)|initial\s*title)\b/i,
			reason: 'attr:start-title',
		},
		{
			weight: -6.0,
			source: 'structure',
			test: (f) => f.kind === 'textarea' || f.isContentEditable,
			reason: 'penalty:multiline',
		},
		EXAMPLE_PAIR_PENALTY,
		START_SUBPANEL_PENALTY,
	],

	start_detail: [
		{
			weight: 7.0,
			source: 'label',
			pattern: START_DETAIL_LABEL_RE,
			reason: 'label:start-situation',
		},
		{
			weight: 5.0,
			source: 'placeholder',
			pattern: START_DETAIL_PLACEHOLDER_RE,
			reason: 'placeholder:start-situation',
		},
		{
			weight: 4.5,
			source: 'attr',
			pattern: /\b(?:start\s*(?:situation|detail|scene)|situation\s*detail|opening\s*scene)\b/i,
			reason: 'attr:start-situation',
		},
		{
			weight: -6.0,
			source: 'tagCleanCombined',
			pattern: START_TITLE_RE,
			reason: 'penalty:start-title',
		},
		{
			weight: -4.0,
			source: 'structure',
			test: (f) => f.kind === 'text' && !f.isContentEditable,
			reason: 'penalty:single-line-input',
		},
		EXAMPLE_PAIR_PENALTY,
		START_SUBPANEL_PENALTY,
	],
	character_profile: [
		{
			weight: 20,
			source: 'structure',
			test: f => f.kind === 'textarea' && /\bchar(?:acter)?\s*profile\d*\b/i.test(f.attrText) &&
				/외모.*성격/.test(f.placeholder),
			reason: 'struct:separate-character-profile',
		},
	],
	response_rules: [
		{
			weight: 20,
			source: 'structure',
			test: f => f.kind === 'textarea' && /\bchar(?:acter)?\s*logic\d*\b/i.test(f.attrText) &&
				/응답.*규칙/.test(f.placeholder),
			reason: 'struct:separate-response-rules',
		},
	],
	creator_comment: [
		{
			weight: 8.0,
			source: 'label',
			pattern: CREATOR_COMMENT_RE,
			reason: 'label:creator-comment',
		},
		{
			weight: 6.5,
			source: 'placeholder',
			pattern: CREATOR_COMMENT_RE,
			reason: 'placeholder:creator-comment',
		},
		{
			weight: 5.0,
			source: 'attr',
			pattern: /\b(?:creator\s*comment|author\s*(?:comment|note))\b/i,
			reason: 'attr:creator-comment',
		},
		EXAMPLE_PAIR_PENALTY,
		START_SUBPANEL_PENALTY,
	],
};

function parsePositiveInt(raw: string | null | undefined): number | null {
	if (!raw) return null;
	const cleaned = raw.replace(/,/g, '').trim();
	if (!/^\d+$/.test(cleaned)) return null;
	const parsed = Number(cleaned);
	if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed >= MAX_REASONABLE_LIMIT) return null;
	return parsed;
}

function normalizeText(value: string | null | undefined): string {
	return (value ?? '').replace(/\s+/g, ' ').trim();
}

function stripMarkupTagMentions(text: string): string {
	return normalizeText(text.replace(MARKUP_TAG_MENTION_RE, ' '));
}

function stripAutoDraftHelperMentions(text: string): string {
	return normalizeText(text.replace(AUTO_DRAFT_HELPER_RE, ' '));
}

function tokenizeAttr(raw: string | null | undefined): string {
	if (!raw) return '';
	return raw
		.replace(/([a-z])([A-Z])/g, '$1 $2')
		.replace(/[_\-.:/[\]]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
}

function hasCssClass(el: ElementLike, className: string): boolean {
	const cls = el.getAttribute('class');
	return Boolean(cls && cls.split(/\s+/).includes(className));
}

function isMarkdownEditorElement(el: ElementLike): boolean {
	if ((el.getAttribute('data-language') ?? '').toLowerCase() === 'markdown') return true;
	const cls = (el.getAttribute('class') ?? '').toLowerCase();
	return cls.includes('cm-content') || cls.includes('prosemirror') || cls.includes('tiptap');
}

function isContentEditableElement(el: ElementLike): boolean {
	const raw = el.getAttribute('contenteditable');
	return raw !== null && raw.toLowerCase() !== 'false';
}

function readCandidateCharLength(el: ElementLike, isEditable: boolean): number {
	if (isEditable) {
		const children = Array.from(el.children ?? []);
		const cmLines = children.filter((c) => hasCssClass(c, 'cm-line'));
		if (cmLines.length > 0) {
			return cmLines.map((line) => line.textContent ?? '').join('\n').length;
		}
		return (el.textContent ?? '').length;
	}
	return typeof el.value === 'string' ? el.value.length : (el.textContent ?? '').length;
}

function isHiddenClassOnly(el: ElementLike): boolean {
	const cls = el.getAttribute('class');
	if (!cls) return false;
	const tokens = cls.split(/\s+/).filter(Boolean);
	if (tokens.includes('sr-only') || tokens.includes('invisible')) return true;
	if (tokens.includes('hidden') && !tokens.some((t) => t.endsWith(':block') || t.endsWith(':flex'))) {
		return true;
	}
	return false;
}

function hasHiddenOrChromeAncestor(doc: DocumentLike, el: ElementLike): boolean {
	const view = doc.defaultView;
	if (view?.getComputedStyle) {
		try {
			const cs = view.getComputedStyle(el);
			if (cs.display === 'none' || cs.visibility === 'hidden') return true;
		} catch {
			// Ignore computedStyle errors in partial test DOMs.
		}
	}

	let cur: ElementLike | null = el;
	while (cur) {
		if (cur !== el && CHROME_ANCESTOR_TAGS.has(cur.tagName.toUpperCase())) return true;
		if (cur.getAttribute('aria-hidden') === 'true') return true;
		if (cur.getAttribute('hidden') !== null || cur.getAttribute('inert') !== null) return true;
		if (isHiddenClassOnly(cur)) return true;
		const style = cur.getAttribute('style');
		if (style && INLINE_HIDDEN_STYLE.test(style)) return true;
		cur = cur.parentElement;
	}
	return false;
}

function isInsideEditableAncestor(el: ElementLike): boolean {
	let cur = el.parentElement;
	while (cur) {
		if (isContentEditableElement(cur)) return true;
		cur = cur.parentElement;
	}
	return false;
}

function containsButtonText(container: ElementLike, predicate: (text: string) => boolean): boolean {
	try {
		for (const btn of Array.from(container.querySelectorAll?.('button') ?? [])) {
			const txt = normalizeText(btn.textContent);
			if (txt && predicate(txt)) return true;
		}
	} catch {
		// Ignore query errors on partial DOMs.
	}
	return false;
}

function hasRepeaterCountHeader(container: ElementLike): boolean {
	const queue: ElementLike[] = Array.from(container.children ?? []);
	let visited = 0;
	while (queue.length > 0 && visited < 40) {
		const cur = queue.shift();
		if (!cur) continue;
		visited += 1;
		const tag = cur.tagName.toUpperCase();
		if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON' || tag === 'ASIDE') continue;
		const raw = normalizeText(cur.textContent);
		if (raw.length > 0 && raw.length <= 40 && REPEATER_COUNT_HEADER_RE.test(raw)) {
			let hasNestedBlockOrControl = false;
			for (const child of Array.from(cur.children ?? [])) {
				const cTag = child.tagName.toUpperCase();
				if (cTag === 'INPUT' || cTag === 'TEXTAREA' || cTag === 'BUTTON' || cTag === 'DIV') {
					hasNestedBlockOrControl = true;
					break;
				}
			}
			if (!hasNestedBlockOrControl) return true;
		}
		for (const child of Array.from(cur.children ?? [])) queue.push(child);
	}
	return false;
}

function isInsideSubEntityRepeater(el: ElementLike): boolean {
	let cur = el.parentElement;
	let depth = 0;
	while (cur && depth < 10) {
		const tag = cur.tagName.toUpperCase();
		if (tag === 'BODY' || tag === 'HTML') break;
		const hasAddButton = containsButtonText(cur, (txt) => REPEATER_ADD_BUTTON_RE.test(txt));
		if (hasAddButton) {
			const hasCollapseAll = containsButtonText(cur, (txt) => txt === '모두 접기');
			if (hasCollapseAll || hasRepeaterCountHeader(cur)) return true;
		}
		cur = cur.parentElement;
		depth += 1;
	}
	return false;
}

const EXPLICIT_MAIN_NAME_RE =
	/(?:캐릭터\s*이름|캐릭터명|작품\s*제목|작품명|스토리\s*(?:이름|제목)|\b(?:char\s*name|character\s*name|work\s*title|story\s*name)\b)/i;
const START_PANEL_CUE_RE = /(?:첫\s*(?:상황|대사|인사|메시지)|프롤로그|플레이\s*가이드|추천\s*답변)/i;
const MAIN_BIO_OR_SYSTEM_CUE_RE =
	/(?:캐릭터\s*소개|작품\s*소개|한\s*줄\s*소개|한줄\s*소개|시스템\s*프롬프트|상세\s*프롬프트|배경\s*스토리|상세\s*설명)/i;

function matchesAncestorPanelWithExclusions(
	doc: DocumentLike,
	el: ElementLike,
	opts: {
		positiveButtonRe?: RegExp;
		positiveNodeRe: RegExp;
		disqualifyingNodeRe: RegExp;
		skipSelfNode?: boolean;
		maxLabelLen: number;
	},
): boolean {
	let cur = el.parentElement;
	let depth = 0;
	while (cur && depth < 12) {
		const tag = cur.tagName.toUpperCase();
		if (tag === 'BODY' || tag === 'HTML') break;

		let hasPositive = false;
		let hasDisqualifier = false;
		try {
			if (opts.positiveButtonRe) {
				for (const btn of Array.from(cur.querySelectorAll?.('button') ?? [])) {
					if (hasHiddenOrChromeAncestor(doc, btn)) continue;
					const txt = normalizeText(btn.textContent);
					if (txt && opts.positiveButtonRe.test(txt)) {
						hasPositive = true;
						break;
					}
				}
			}

			const nodes = Array.from(cur.querySelectorAll?.('input, textarea, label') ?? []);
			for (const node of nodes) {
				if ((opts.skipSelfNode && node === el) || hasHiddenOrChromeAncestor(doc, node)) continue;
				const parts: string[] = [];
				const placeholder = normalizeText(node.getAttribute('placeholder') ?? node.getAttribute('data-placeholder'));
				const aria = normalizeText(node.getAttribute('aria-label'));
				if (placeholder) parts.push(placeholder);
				if (aria) parts.push(aria);
				if (node.tagName.toUpperCase() === 'LABEL') {
					const lblTxt = normalizeText(node.textContent);
					if (lblTxt && lblTxt.length <= opts.maxLabelLen) parts.push(lblTxt);
				}
				const combined = parts.join(' ');
				if (!combined) continue;
				if (opts.positiveNodeRe.test(combined)) hasPositive = true;
				if (opts.disqualifyingNodeRe.test(combined)) {
					hasDisqualifier = true;
					break;
				}
			}
		} catch {
			// Ignore query errors on partial DOMs.
		}

		if (hasPositive && !hasDisqualifier) return true;
		if (tag === 'SECTION' || tag === 'FORM') break;
		cur = cur.parentElement;
		depth += 1;
	}
	return false;
}

function isInsideStartSituationSubPanel(doc: DocumentLike, el: ElementLike): boolean {
	return matchesAncestorPanelWithExclusions(doc, el, {
		positiveButtonRe: START_SUBPANEL_ADD_BUTTON_RE,
		positiveNodeRe: START_SUBPANEL_CONTROL_RE,
		disqualifyingNodeRe: MAIN_CHARACTER_SHEET_CONTROL_RE,
		skipSelfNode: false,
		maxLabelLen: 50,
	});
}

function isStartTabGenericTitle(
	doc: DocumentLike,
	el: ElementLike,
	labelText: string,
	placeholder: string,
	attrText: string,
	kind: 'text' | 'textarea',
	liveLimit: number | null,
): boolean {
	if (kind !== 'text') return false;
	if (liveLimit !== null && liveLimit > 25) return false;
	const selfSig = `${labelText} ${placeholder} ${attrText}`;
	if (EXPLICIT_MAIN_NAME_RE.test(selfSig)) return false;
	if (!/(?:^|\s)제목(?:을|\s|$|\*)/.test(`${labelText} ${placeholder}`)) return false;

	return matchesAncestorPanelWithExclusions(doc, el, {
		positiveNodeRe: START_PANEL_CUE_RE,
		disqualifyingNodeRe: MAIN_BIO_OR_SYSTEM_CUE_RE,
		skipSelfNode: true,
		maxLabelLen: 60,
	});
}

const CREATOR_COMMENT_ALL_RE = new RegExp(CREATOR_COMMENT_RE.source, 'gi');

/** The box's own name as 작가 코멘트 is the creator_comment field, not a reader's comment box or a sub-item. */
function withoutCreatorComment(text: string): string {
	return text.replace(CREATOR_COMMENT_ALL_RE, ' ');
}

function hasExcludedControlSignal(el: ElementLike, immediateLabel: string, groupSlot?: AutoDetectSlot): boolean {
	const placeholder = withoutCreatorComment(normalizeText(el.getAttribute('placeholder') ?? el.getAttribute('data-placeholder')));
	const nonPlaceholderSignal = withoutCreatorComment(
		[el.getAttribute('aria-label'), tokenizeAttr(el.getAttribute('name')), tokenizeAttr(el.getAttribute('id')), immediateLabel]
			.filter(Boolean)
			.join(' '),
	);
	const quickSignal = [placeholder, nonPlaceholderSignal].filter(Boolean).join(' ');

	if (EXCLUDE_SEARCH_AUTH_CHAT_RE.test(quickSignal)) return true;
	if (EXCLUDE_AUXILIARY_SUBITEM_RE.test(nonPlaceholderSignal)) return true;
	if (groupSlot === 'start_title' && (INTRO_TITLE.test(placeholder) || SCENE_TITLE.test(placeholder))) return false;
	if (EXCLUDE_AUXILIARY_SUBITEM_RE.test(placeholder)) return true;
	if (groupSlot === 'example_input' || groupSlot === 'example_output') return false;
	if (EXCLUDE_SHORT_EXAMPLE_BOX_RE.test(nonPlaceholderSignal)) return true;
	if (placeholder.length <= 60 && EXCLUDE_SHORT_EXAMPLE_BOX_RE.test(placeholder)) return true;
	return false;
}

function readWrappingOrForLabel(doc: DocumentLike, el: ElementLike): string {
	const parts: string[] = [];
	for (let cur = el.parentElement; cur; cur = cur.parentElement) {
		if (cur.tagName.toUpperCase() === 'LABEL') {
			const txt = collectDirectDescriptiveText(cur, el);
			if (txt) parts.push(txt);
			break;
		}
		if (CONTAINER_BOUNDARY_TAGS.has(cur.tagName.toUpperCase())) break;
	}

	const id = el.getAttribute('id');
	if (id) {
		try {
			for (const lbl of Array.from(doc.querySelectorAll('label'))) {
				if (lbl.getAttribute('for') === id) {
					const txt = collectDirectDescriptiveText(lbl);
					if (txt) parts.push(txt);
				}
			}
		} catch {
			// Ignore query errors on partial DOMs.
		}
	}

	return normalizeText(parts.join(' '));
}

function isCounterOnlyText(text: string): boolean {
	const stripped = text.replace(/\b\d[\d,]*\s*\/\s*\d[\d,]*\s*(?:자|chars?)?\b/gi, '').replace(/[·•()토큰약\d\s]/g, '');
	return stripped.length === 0;
}

function collectDirectDescriptiveText(node: ElementLike, excludeEl?: ElementLike): string {
	const tag = node.tagName.toUpperCase();
	if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON' || isContentEditableElement(node)) {
		return '';
	}
	let raw = normalizeText(node.textContent);
	if (excludeEl) {
		const childText = normalizeText(excludeEl.textContent);
		if (childText && raw.includes(childText)) raw = normalizeText(raw.replace(childText, ' '));
	}
	if (!raw || raw.length > 80 || isCounterOnlyText(raw)) return '';
	if (hasCssClass(node, 'material-symbols-outlined')) return '';
	return raw;
}

function isShortLeafLabelDiv(node: ElementLike): boolean {
	if (node.tagName.toUpperCase() !== 'DIV') return false;
	const queue: ElementLike[] = Array.from(node.children ?? []);
	while (queue.length > 0) {
		const cur = queue.shift();
		if (!cur) continue;
		const tag = cur.tagName.toUpperCase();
		if (LEAF_LABEL_DISALLOWED_DESCENDANTS.has(tag) || isContentEditableElement(cur)) return false;
		for (const child of Array.from(cur.children ?? [])) queue.push(child);
	}
	return true;
}

function inspectSurroundingContext(
	doc: DocumentLike,
	el: ElementLike,
	candidateCountPerNode: ReadonlyMap<ElementLike, number>,
): { labelText: string; counter: CounterReading | null; hasTokenHint: boolean } {
	const labels: string[] = [];
	const seen = new Set<string>();
	const addLabel = (raw: string) => {
		const cleaned = normalizeText(raw.replace(/^[*\s]+|[*\s]+$/g, ''));
		if (!cleaned || cleaned.length > 80 || isCounterOnlyText(cleaned)) return;
		if (HELPER_LABEL_NOISE_RE.test(cleaned)) return;
		if (seen.has(cleaned)) return;
		seen.add(cleaned);
		labels.push(cleaned);
	};

	const direct = readWrappingOrForLabel(doc, el);
	if (direct) addLabel(direct);

	let counter: CounterReading | null = null;
	let hasTokenHint = false;

	const scanSubtreeForLabelsAndCounters = (container: ElementLike) => {
		const queue: ElementLike[] = Array.from(container.children ?? []);
		while (queue.length > 0) {
			const cur = queue.shift();
			if (!cur) continue;
			if (cur === el || isContentEditableElement(cur) || cur.getAttribute('hidden') !== null ||
				cur.getAttribute('inert') !== null || cur.getAttribute('aria-hidden') === 'true' ||
				isHiddenClassOnly(cur) || INLINE_HIDDEN_STYLE.test(cur.getAttribute('style') ?? '')) continue;
			const tag = cur.tagName.toUpperCase();
			if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON' || tag === 'ASIDE') continue;

			const raw = normalizeText(cur.textContent);
			if (raw.includes('토큰') || /\btokens?\b/i.test(raw)) hasTokenHint = true;

			if (counter === null && raw.length <= 40) counter = parseCounterText(raw);

			if (HEADING_OR_LABEL_TAGS.has(tag) && !hasCssClass(cur, 'material-symbols-outlined')) {
				addLabel(raw);
			} else if (tag === 'DIV' && raw.length > 0 && raw.length <= 40 && isShortLeafLabelDiv(cur)) {
				addLabel(raw);
			}

			if (tag === 'LABEL' && cur.querySelector?.('input')) continue;
			for (const child of Array.from(cur.children ?? [])) queue.push(child);
		}
	};

	let wrapper: ElementLike | null = el.parentElement;
	let depth = 0;
	while (wrapper && depth < MAX_WRAPPER_ANCESTORS) {
		const tag = wrapper.tagName.toUpperCase();
		if ((candidateCountPerNode.get(wrapper) ?? 0) > 1) break;
		scanSubtreeForLabelsAndCounters(wrapper);
		if (CONTAINER_BOUNDARY_TAGS.has(tag)) break;
		wrapper = wrapper.parentElement;
		depth += 1;
	}

	return {
		labelText: normalizeText(labels.join(' ')),
		counter,
		hasTokenHint,
	};
}

/**
 * Generates a deterministic per-element fingerprint so user-corrected slot mappings survive
 * across URL ID changes on the same domain without relying on fragile CSS paths.
 */
export function buildBaseFingerprint(
	el: ElementLike,
	candidateIndex: number,
	placeholder: string,
	labelText: string,
): string {
	const tag = el.tagName.toLowerCase();
	const id = normalizeText(el.getAttribute('id'));
	if (id && !EPHEMERAL_ID_RE.test(id)) return `id:${id}`;

	const name = normalizeText(el.getAttribute('name'));
	if (name) return `name:${tag}:${name}`;

	if (placeholder) return `ph:${tag}:${placeholder.slice(0, 60)}`;
	if (labelText) return `lbl:${tag}:${labelText.slice(0, 60)}`;
	return `idx:${tag}:${candidateIndex}`;
}

function isVisibleTextControl(doc: DocumentLike, el: ElementLike): boolean {
	if (isInsideEditableAncestor(el)) return false;
	if (hasHiddenOrChromeAncestor(doc, el)) return false;
	if (el.getAttribute('disabled') !== null || el.getAttribute('readonly') !== null) return false;
	const nameAttr = (el.getAttribute('name') ?? '').toLowerCase();
	if (nameAttr === 'hiddentextarea') return false;
	if (el.tagName.toUpperCase() === 'INPUT') {
		const inputType = (el.getAttribute('type') ?? el.type ?? '').toLowerCase();
		if (!ALLOWED_TEXT_INPUT_TYPES.has(inputType)) return false;
	}
	return true;
}

export function collectVisibleTextControls(doc: DocumentLike): ElementLike[] {
	const raw = Array.from(doc.querySelectorAll('input, textarea, [contenteditable="true"]'));
	const unique: ElementLike[] = [];
	const seen = new Set<ElementLike>();
	for (const el of raw) {
		if (seen.has(el)) continue;
		seen.add(el);
		if (isVisibleTextControl(doc, el)) unique.push(el);
	}
	return unique;
}

/** The lorebook's own title, alone or with its count ("로어북", "로어북 3 / 500"); "로어북 편집" titles a whole page. */
const LOREBOOK_SECTION_TITLE_RE = /^(?:로어북|설정집|키워드북|lorebook|world\s*info)(?:\s*[(\[]?\s*\d[\d,\s/개)\]]*)?$/i;
const SECTION_TITLE_TAGS = new Set(['H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LEGEND', 'LABEL', 'STRONG', 'SPAN', 'P']);
const SECTION_TITLE_MAX = 16;

/** A short title-like child (a heading, or a leaf label one level down), or '' for anything else. */
function sectionTitleText(node: ElementLike, depth = 0): string {
	const tag = node.tagName.toUpperCase();
	if (SECTION_TITLE_TAGS.has(tag) || isShortLeafLabelDiv(node)) {
		const text = normalizeText(node.textContent);
		if (text.length > 0 && text.length <= SECTION_TITLE_MAX) return text;
	}
	if (depth > 0 || tag !== 'DIV') return '';
	const firstChild = node.children?.[0];
	return firstChild ? sectionTitleText(firstChild, depth + 1) : '';
}

const TEXT_BOX_SELECTOR = 'input, textarea, [contenteditable="true"]';
const HEADING_TAGS = new Set(['H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LEGEND']);

function isHeading(node: ElementLike): boolean {
	return HEADING_TAGS.has(node.tagName.toUpperCase()) || node.getAttribute('role') === 'heading';
}

/** A card's own title: a heading, or a head row that starts with one ("작가 코멘트" beside its count). */
function isCardHeading(node: ElementLike): boolean {
	if (isHeading(node)) return true;
	const firstChild = node.children?.[0];
	return node.tagName.toUpperCase() === 'DIV' && !!firstChild && isHeading(firstChild);
}

function visibleBoxCount(doc: DocumentLike, node: ElementLike): number {
	return Array.from(node.querySelectorAll?.(TEXT_BOX_SELECTOR) ?? []).filter((box) => isVisibleTextControl(doc, box)).length;
}

/**
 * A box inside a section titled or labelled as the lorebook (its heading, its aria-label, or the tab that names its
 * panel): the entry's own name, keywords and content, never the character's. The nearest title decides: a sibling
 * card (anything holding boxes of its own) is never a title, and a one-box card titled as something else (작가 코멘트
 * below the lorebook card, in a view or tab that may itself be named 로어북) keeps its box out of the lorebook.
 */
function isInsideLorebookSection(doc: DocumentLike, el: ElementLike): boolean {
	let branch = el;
	for (let cur = el.parentElement, depth = 0; cur && depth < 8; branch = cur, cur = cur.parentElement, depth += 1) {
		const tag = cur.tagName.toUpperCase();
		if (tag === 'BODY' || tag === 'HTML' || tag === 'FORM') break;
		const children = Array.from(cur.children ?? []);
		const at = children.indexOf(branch);
		for (const child of children.slice(0, at < 0 ? children.length : at).reverse()) {
			if (child.querySelector?.(TEXT_BOX_SELECTOR)) continue;
			const title = sectionTitleText(child);
			if (!title) continue;
			if (LOREBOOK_SECTION_TITLE_RE.test(title)) return true;
			if ((isCardHeading(child) || CREATOR_COMMENT_RE.test(title)) && visibleBoxCount(doc, cur) === 1) return false;
		}
		const named = [cur.getAttribute('aria-label')];
		const labelledBy = cur.getAttribute('aria-labelledby');
		if (labelledBy) {
			for (const id of labelledBy.split(/\s+/).filter(Boolean)) {
				named.push(doc.querySelector(`[id="${id.replace(/["\\]/g, '')}"]`)?.textContent ?? null);
			}
		}
		if (named.some((text) => LOREBOOK_SECTION_TITLE_RE.test(normalizeText(text)))) return true;
	}
	return false;
}

// A generic AI draft hint is shared by private prompts and public prologues.
// Only a unique pair of example boxes or a complete opening group distinguishes them.
const DRAFT_HINT = /자동\s*생성.*프롬프트.*초안/i;
const EXAMPLE_INPUT = /^입력\s*예시$/;
const EXAMPLE_OUTPUT = /^출력\s*예시$/;
const SCENE_TITLE = /^상황,\s*등장인물\s*등$/;
const SCENE_BODY = /사용자.*역할.*등장인물.*관계.*세계관/;
const INTRO_TITLE = /^인트로(?:의)?\s*제목/;

function groupSlots(doc: DocumentLike, controls: ElementLike[]): Map<ElementLike, AutoDetectSlot> {
	const groups = new Map<ElementLike, ElementLike[]>();
	const slots = new Map<ElementLike, AutoDetectSlot>();
	for (const el of controls) {
		let group = el.parentElement;
		while (group && !CONTAINER_BOUNDARY_TAGS.has(group.tagName.toUpperCase())) group = group.parentElement;
		if (!group) continue;
		if (!groups.has(group)) groups.set(group, []);
		groups.get(group)!.push(el);
	}
	for (const [group, fields] of groups) {
		const one = (pattern: RegExp) => {
			const found = fields.filter(el => pattern.test(normalizeText(el.getAttribute('placeholder') ?? el.getAttribute('data-placeholder'))));
			return found.length === 1 ? found[0] : undefined;
		};
		// A blank editor may lose its hint when populated. Prefer explicit labels;
		// only consider a paired fallback when the surrounding section gives context.
		const workTitle = one(/^(?:작품|스토리)\s*(?:명|제목)/);
		const intro = one(INTRO_TITLE);
		if (workTitle || intro) {
			const editors = fields.filter(isContentEditableElement);
			if (editors.length === 2) {
				const counts = new Map<ElementLike, number>();
				for (const field of fields) {
					for (let node = field.parentElement; node && node !== group; node = node.parentElement) {
						counts.set(node, (counts.get(node) ?? 0) + 1);
					}
				}
				const pair = editors.map(el => {
					const ctx = inspectSurroundingContext(doc, el, counts);
					const hint = normalizeText(el.getAttribute('aria-label') || ctx.labelText || el.getAttribute('data-placeholder'));
					return { el, hint, limit: ctx.counter?.limit ?? 0 };
				});
				const [first, second] = pair;
				const [brief, full] = first.limit < second.limit ? pair : [second, first];
				if (workTitle && !intro && editors.every(el => !el.getAttribute('data-language')) &&
					brief.limit > 0 && brief.limit < full.limit &&
					(!brief.hint || /한\s*(?:눈|줄|문장)|요약|간단/.test(brief.hint)) &&
					(!full.hint || /상세.*(?:설명|소개)|공개\s*소개/.test(full.hint))) {
					slots.set(brief.el, 'shortDescription');
					slots.set(full.el, 'description');
				}
				// A dedicated opening group has a public scene and separate instructions.
				// Never override the visible labels when the two are reversed.
				if (intro && !workTitle && first.limit > 0 && first.limit === second.limit &&
					editors.every(el => el.getAttribute('data-language') === 'markdown') &&
					(!first.hint || /처음.*상황|첫\s*(?:메시지|인사)/.test(first.hint)) &&
					(!second.hint || /추가\s*설정|지침/.test(second.hint))) {
					slots.set(intro, 'start_title');
					slots.set(first.el, 'firstMessage');
				}
			}
		}
		const draft = one(DRAFT_HINT);
		const input = one(EXAMPLE_INPUT);
		const output = one(EXAMPLE_OUTPUT);
		const title = one(SCENE_TITLE);
		const scene = one(SCENE_BODY);
		if (draft && fields.length === 3 && input && output && fields.every(el => el.tagName.toUpperCase() === 'TEXTAREA')) {
			slots.set(draft, 'characterPrompt');
			slots.set(input, 'example_input');
			slots.set(output, 'example_output');
		}
		if (draft && fields.length === 4 && title && scene && one(/사용자.*가이드/) && !input && !output) {
			slots.set(draft, 'firstMessage');
			slots.set(title, 'start_title');
			slots.set(scene, 'start_detail');
		}
		const profile = one(/캐릭터.*외모.*성격/);
		if (profile && one(/캐릭터\s*검색/) && one(/^나레이션$/)) slots.set(profile, 'character_profile');
		if (intro && one(/처음\s*등장.*상황/)) slots.set(intro, 'start_title');

		// Ignore repeatable situations unless exactly one editor is explicitly marked as the primary one.
		const heading = one(START_TITLE_RE);
		const instructions = one(/배경.*성격.*행동\s*원칙/);
		if (heading && instructions && one(/시작\s*상황으로.*프롬프트/)) {
			const primary = Array.from(group.querySelectorAll?.('label') ?? []).filter(label =>
				!hasHiddenOrChromeAncestor(doc, label) &&
				/대표\s*시작\s*상황/.test(label.textContent ?? '') && label.querySelector?.('input[type="checkbox"]')?.checked,
			);
			if (primary.length === 1) {
				slots.set(heading, 'start_title');
				slots.set(instructions, 'start_detail');
			}
		}
	}
	return slots;
}

function editableCandidates(doc: DocumentLike, controls: ElementLike[], slots: Map<ElementLike, AutoDetectSlot>): ElementLike[] {
	return controls.filter((el) => {
		if (isInsideSubEntityRepeater(el) || isInsideLorebookSection(doc, el)) return false;
		const immediateLabel = readWrappingOrForLabel(doc, el);
		return !hasExcludedControlSignal(el, immediateLabel, slots.get(el));
	});
}

export function collectEditableCandidates(doc: DocumentLike): ElementLike[] {
	const controls = collectVisibleTextControls(doc);
	return editableCandidates(doc, controls, groupSlots(doc, controls));
}

function previousSiblingText(el: ElementLike): string {
	const parent = el.parentElement;
	if (!parent) return '';
	const siblings = Array.from(parent.children ?? []);
	const before = siblings[siblings.indexOf(el) - 1];
	if (!before) return '';
	const txt = normalizeText(before.textContent);
	return txt.length <= 30 ? txt : '';
}

/**
 * The side of an example-chat pair a box holds: its own label says user or character, and the nearest heading before
 * it inside a small group (a few controls at most) is 예시 대화.
 */
function exampleChatRole(el: ElementLike, ownText: string): 'user' | 'char' | null {
	if (EXAMPLE_ROLE_DISQUALIFIER_RE.test(ownText) || EXPLICIT_MAIN_NAME_RE.test(ownText)) return null;
	const user = EXAMPLE_USER_ROLE_RE.test(ownText);
	const char = EXAMPLE_CHAR_ROLE_RE.test(ownText);
	if (user === char) return null;
	let holder = el;
	for (let cur = el.parentElement, depth = 0; cur && depth < 5; holder = cur, cur = cur.parentElement, depth += 1) {
		const tag = cur.tagName.toUpperCase();
		if (tag === 'BODY' || tag === 'HTML') break;
		if ((cur.querySelectorAll?.('input, textarea, [contenteditable="true"]') ?? []).length > EXAMPLE_GROUP_MAX_CONTROLS) break;
		let heading = '';
		for (const child of Array.from(cur.children ?? [])) {
			if (child === holder) break;
			const childTag = child.tagName.toUpperCase();
			if (!EXAMPLE_GROUP_HEADING_TAGS.has(childTag) || (childTag === 'DIV' && !isShortLeafLabelDiv(child))) continue;
			const txt = normalizeText(child.textContent);
			if (txt.length > 0 && txt.length <= 40) heading = txt;
		}
		if (heading && EXAMPLE_CHAT_RE.test(heading)) return user ? 'user' : 'char';
		if (tag === 'FORM' || tag === 'MAIN') break;
	}
	return null;
}

export function extractCandidateFeatures(doc: DocumentLike, candidates: readonly ElementLike[],
	controls = collectVisibleTextControls(doc), slots = groupSlots(doc, controls)): CandidateFeatures[] {
	const boundaryControls = new Set<ElementLike>([...controls, ...candidates]);
	const candidateCountPerNode = new Map<ElementLike, number>();
	for (const el of boundaryControls) {
		for (let cur = el.parentElement; cur; cur = cur.parentElement) {
			candidateCountPerNode.set(cur, (candidateCountPerNode.get(cur) ?? 0) + 1);
		}
	}

	const usedFingerprints = new Map<string, number>();

	return candidates.map((el, candidateIndex) => {
		const isEditable = isContentEditableElement(el);
		const tag = el.tagName.toUpperCase();
		const kind: 'text' | 'textarea' = tag === 'INPUT' && !isEditable ? 'text' : 'textarea';
		const placeholder = normalizeText(el.getAttribute('placeholder') ?? el.getAttribute('data-placeholder'));
		const attrText = normalizeText(
			[el.getAttribute('name'), el.getAttribute('id'), el.getAttribute('aria-label')]
				.map(tokenizeAttr)
				.filter(Boolean)
				.join(' '),
		);

		const ctx = inspectSurroundingContext(doc, el, candidateCountPerNode);
		const domLimit =
			parsePositiveInt(el.getAttribute('maxlength')) ??
			(typeof el.maxLength === 'number' && el.maxLength > 0 && el.maxLength < MAX_REASONABLE_LIMIT ? el.maxLength : null) ??
			parsePositiveInt(el.getAttribute('data-prompt-budget-max'));

		const isSingleLine = kind === 'text' && !isEditable;
		const tagContext = TAG_FIELD_CONTEXT_RE.test(`${ctx.labelText} ${placeholder} ${attrText}`);
		// "0/5" by a single-line tag box, or any "0/5개", counts the entries the box takes, not characters.
		const itemCounter =
			ctx.counter !== null && (ctx.counter.unit === 'items' || (ctx.counter.unit === null && isSingleLine && tagContext))
				? ctx.counter
				: null;

		let liveLimit: number | null = null;
		let limitSource: LimitSource = 'none';
		if (domLimit !== null) {
			liveLimit = domLimit;
			limitSource = 'dom_maxlength';
		} else if (ctx.counter !== null && itemCounter === null) {
			liveLimit = ctx.counter.limit;
			limitSource = 'dom_counter';
		}
		const chipInput = isSingleLine && tagContext && (itemCounter !== null || CHIP_ENTER_HINT_RE.test(placeholder));

		const rowsHint = parsePositiveInt(el.getAttribute('rows'));
		const combinedLabelAndPlaceholder = normalizeText(`${ctx.labelText} ${placeholder} ${attrText}`);
		// Identical AI helper text can refer to a public greeting on one step and a private prompt on another.
		const base = buildBaseFingerprint(el, candidateIndex, placeholder, ctx.labelText);
		const baseFp = slots.has(el) && DRAFT_HINT.test(placeholder) ? base + ':' + slots.get(el) : base;
		const seenCount = (usedFingerprints.get(baseFp) ?? 0) + 1;
		usedFingerprints.set(baseFp, seenCount);
		const fingerprint = seenCount === 1 ? baseFp : `${baseFp}#${seenCount}`;
		const rawLabel = ctx.labelText || placeholder || attrText || '입력칸';

		return {
			candidateIndex,
			candidateCount: candidates.length,
			fingerprint,
			kind,
			isContentEditable: isEditable,
			isMarkdownEditor: isEditable && isMarkdownEditorElement(el),
			placeholder,
			attrText,
			labelText: ctx.labelText,
			rawLabel,
			combinedLabelAndPlaceholder,
			sanitizedTagCombined: stripMarkupTagMentions(combinedLabelAndPlaceholder),
			sanitizedTagPlaceholder: stripMarkupTagMentions(placeholder),
			sanitizedPromptPlaceholder: stripAutoDraftHelperMentions(placeholder),
			liveLimit,
			limitSource,
			itemLimit: itemCounter?.limit ?? null,
			itemCount: itemCounter?.used ?? null,
			chipInput,
			currentLength: readCandidateCharLength(el, isEditable),
			hasTokenHint: ctx.hasTokenHint,
			rowsHint,
			groupSlot: slots.get(el),
			inStartSubPanel: isInsideStartSituationSubPanel(doc, el),
			isGenericStartTitle: isStartTabGenericTitle(doc, el, ctx.labelText, placeholder, attrText, kind, liveLimit),
			exampleRole: exampleChatRole(
				el,
				normalizeText(
					`${readWrappingOrForLabel(doc, el)} ${previousSiblingText(el)} ${placeholder} ${el.getAttribute('aria-label') ?? ''}`,
				),
			),
		};
	});
}

export function scoreCandidateAllSlots(
	features: CandidateFeatures,
): Record<AutoDetectSlot, { score: number; reasons: string[] }> {
	const result = {} as Record<AutoDetectSlot, { score: number; reasons: string[] }>;

	for (const slot of AUTO_DETECT_SLOTS) {
		if (features.groupSlot) {
			result[slot] = { score: features.groupSlot === slot ? 9 : 0, reasons: ['structure:authoring-group'] };
			continue;
		}
		let score = 0;
		const reasons: string[] = [];
		for (const rule of AUTO_DETECT_RULES[slot]) {
			let hit = false;
			if (rule.source === 'structure') {
				hit = rule.test ? rule.test(features) : false;
			} else if (rule.pattern) {
				const haystack =
					rule.source === 'label'
						? features.labelText
						: rule.source === 'placeholder'
							? features.placeholder
							: rule.source === 'attr'
								? features.attrText
								: rule.source === 'tagCleanPlaceholder'
									? features.sanitizedTagPlaceholder
									: rule.source === 'promptCleanPlaceholder'
										? features.sanitizedPromptPlaceholder
										: rule.source === 'tagCleanCombined'
											? features.sanitizedTagCombined
											: features.combinedLabelAndPlaceholder;
				hit = haystack.length > 0 && rule.pattern.test(haystack);
			}
			if (hit) {
				score += rule.weight;
				reasons.push(`${rule.reason}(${rule.weight > 0 ? '+' : ''}${rule.weight})`);
			}
		}
		result[slot] = { score: Number(score.toFixed(2)), reasons };
	}

	return result;
}

function solveMaxWeightMatching(
	matrix: readonly Record<AutoDetectSlot, { score: number; reasons: string[] }>[],
	allowedCandidates: ReadonlySet<number>,
	reservedSlots: ReadonlySet<AutoDetectSlot>,
): Array<{ candidateIndex: number; slot: AutoDetectSlot; score: number; reasons: string[] }> {
	const indices = Array.from(allowedCandidates).sort((a, b) => a - b);
	const m = indices.length;
	const usedSlots = new Set<AutoDetectSlot>(reservedSlots);
	let bestTotal = -Infinity;
	let bestCount = 0;
	let bestPairs: Array<{ candidateIndex: number; slot: AutoDetectSlot; score: number; reasons: string[] }> = [];

	const maxPerStep = indices.map((candIdx) =>
		Math.max(
			0,
			...AUTO_DETECT_SLOTS.filter((s) => !reservedSlots.has(s)).map((slot) =>
				matrix[candIdx][slot].score >= MIN_SLOT_SCORE ? matrix[candIdx][slot].score : 0,
			),
		),
	);
	const suffixBound = new Array<number>(m + 1).fill(0);
	for (let i = m - 1; i >= 0; i -= 1) suffixBound[i] = suffixBound[i + 1] + maxPerStep[i];

	const current: Array<{ candidateIndex: number; slot: AutoDetectSlot; score: number; reasons: string[] }> = [];

	const dfs = (step: number, total: number) => {
		if (total + suffixBound[step] < bestTotal - 1e-9) return;
		if (step === m) {
			if (total > bestTotal + 1e-9 || (Math.abs(total - bestTotal) <= 1e-9 && current.length > bestCount)) {
				bestTotal = total;
				bestCount = current.length;
				bestPairs = [...current];
			}
			return;
		}

		const candIdx = indices[step];
		const options = AUTO_DETECT_SLOTS
			.filter((slot) => !usedSlots.has(slot) && matrix[candIdx][slot].score >= MIN_SLOT_SCORE)
			.sort((a, b) => matrix[candIdx][b].score - matrix[candIdx][a].score);

		for (const slot of options) {
			usedSlots.add(slot);
			current.push({
				candidateIndex: candIdx,
				slot,
				score: matrix[candIdx][slot].score,
				reasons: matrix[candIdx][slot].reasons,
			});
			dfs(step + 1, total + matrix[candIdx][slot].score);
			current.pop();
			usedSlots.delete(slot);
		}

		dfs(step + 1, total);
	};

	dfs(0, 0);
	return bestPairs;
}

/**
 * Runs the full Fathom-style prepass, feature extraction, weighted scoring, and 1:1 assignment
 * on a document with zero platform-map knowledge, optionally applying per-domain remembered overrides.
 */
export function detectKoreanAuthoringForm(
	doc: DocumentLike,
	savedSlots?: Readonly<Record<string, AutoDetectSlotChoice>>,
): KoreanAutoDetectResult {
	const controls = collectVisibleTextControls(doc);
	const slots = groupSlots(doc, controls);
	const candidates = editableCandidates(doc, controls, slots);
	const featuresList = extractCandidateFeatures(doc, candidates, controls, slots);
	const matrix = featuresList.map(scoreCandidateAllSlots);

	const baselinePairs = solveMaxWeightMatching(
		matrix,
		new Set(featuresList.map((f) => f.candidateIndex)),
		new Set<AutoDetectSlot>(),
	);
	const suggestedByCandidate = new Map<number, AutoDetectSlot>();
	for (const pair of baselinePairs) suggestedByCandidate.set(pair.candidateIndex, pair.slot);

	const reservedSlots = new Set<AutoDetectSlot>();
	const skippedByUserSet = new Set<number>();
	const fixedByCandidate = new Map<number, AutoDetectSlot>();

	if (savedSlots) {
		for (const f of featuresList) {
			const override = Object.hasOwn(savedSlots, f.fingerprint) ? savedSlots[f.fingerprint] : undefined;
			if (!override) continue;
			if (override === 'skip') {
				skippedByUserSet.add(f.candidateIndex);
			} else if ((AUTO_DETECT_SLOTS as readonly string[]).includes(override) && !reservedSlots.has(override)) {
				reservedSlots.add(override);
				fixedByCandidate.set(f.candidateIndex, override);
			}
		}
	}

	const freeCandidates = new Set<number>();
	for (const f of featuresList) {
		if (!skippedByUserSet.has(f.candidateIndex) && !fixedByCandidate.has(f.candidateIndex)) {
			freeCandidates.add(f.candidateIndex);
		}
	}

	const freePairs = solveMaxWeightMatching(matrix, freeCandidates, reservedSlots);
	const chosenByCandidate = new Map<number, { slot: AutoDetectSlot; score: number; reasons: string[]; remembered: boolean }>();

	for (const [candIdx, slot] of fixedByCandidate) {
		chosenByCandidate.set(candIdx, {
			slot,
			score: Math.max(MIN_SLOT_SCORE, matrix[candIdx][slot].score),
			reasons: ['user:remembered-mapping', ...matrix[candIdx][slot].reasons],
			remembered: true,
		});
	}
	for (const pair of freePairs) {
		chosenByCandidate.set(pair.candidateIndex, { ...pair, remembered: false });
	}

	const matches: DetectedSlotMatch[] = [];
	const unmatched: UnmatchedCandidate[] = [];
	const allCandidates: AutoDetectedCandidateInfo[] = [];

	for (let i = 0; i < candidates.length; i += 1) {
		const f = featuresList[i];
		const row = matrix[i];
		const picked = chosenByCandidate.get(i);
		const suggestedSlot = suggestedByCandidate.get(i) ?? null;

		if (!picked) {
			const sortedSlots = [...AUTO_DETECT_SLOTS].sort((a, b) => row[b].score - row[a].score);
			const bestSlot = row[sortedSlots[0]].score > 0 ? sortedSlots[0] : null;
			const skippedByUser = skippedByUserSet.has(i);
			unmatched.push({
				element: candidates[i],
				fingerprint: f.fingerprint,
				candidateIndex: i,
				kind: f.kind,
				placeholder: f.placeholder,
				labelText: f.labelText,
				rawLabel: f.rawLabel,
				liveLimit: f.liveLimit,
				limitSource: f.limitSource,
				currentLength: f.currentLength,
				bestSlot,
				bestScore: bestSlot ? row[bestSlot].score : 0,
				skippedByUser,
			});
			allCandidates.push({
				element: candidates[i],
				fingerprint: f.fingerprint,
				candidateIndex: i,
				kind: f.kind,
				isContentEditable: f.isContentEditable,
				rawLabel: f.rawLabel,
				placeholder: f.placeholder,
				labelText: f.labelText,
				liveLimit: f.liveLimit,
				limitSource: f.limitSource,
				currentLength: f.currentLength,
				assignedSlot: null,
				suggestedSlot,
				confidence: 'low',
				ambiguousPromptDescription: false,
				defaultChecked: false,
				remembered: skippedByUser,
			});
			continue;
		}

		const otherSlots = AUTO_DETECT_SLOTS
			.filter((s) => s !== picked.slot)
			.sort((a, b) => row[b].score - row[a].score);
		const runnerUpSlot = row[otherSlots[0]].score > 0 ? otherSlots[0] : null;
		const runnerUpScore = runnerUpSlot ? row[runnerUpSlot].score : 0;
		const margin = Number((picked.score - runnerUpScore).toFixed(2));

		const otherPromptDesc =
			picked.slot === 'characterPrompt'
				? row.description.score
				: picked.slot === 'description'
					? row.characterPrompt.score
					: -Infinity;

		const ambiguousPromptDescription =
			!picked.remembered &&
			(picked.slot === 'characterPrompt' || picked.slot === 'description') &&
			otherPromptDesc >= MIN_SLOT_SCORE &&
			picked.score - otherPromptDesc < PROMPT_DESC_AMBIGUITY_MARGIN;

		let confidence: ConfidenceLevel = 'low';
		if (picked.remembered || (picked.score >= 6.5 && margin >= 2.0 && !ambiguousPromptDescription)) {
			confidence = 'high';
		} else if (picked.score >= 4.5 && !ambiguousPromptDescription) {
			confidence = 'medium';
		}

		const defaultChecked = picked.remembered || (confidence !== 'low' && !ambiguousPromptDescription);

		matches.push({
			element: candidates[i],
			fingerprint: f.fingerprint,
			candidateIndex: i,
			slot: picked.slot,
			suggestedSlot,
			score: picked.score,
			privateScene: f.groupSlot === 'start_detail',
			runnerUpSlot,
			runnerUpScore,
			margin,
			confidence,
			ambiguousPromptDescription,
			defaultChecked,
			remembered: picked.remembered,
			liveLimit: f.liveLimit,
			limitSource: f.limitSource,
			itemLimit: f.itemLimit,
			itemCount: f.itemCount,
			chipInput: f.chipInput,
			currentLength: f.currentLength,
			kind: f.kind,
			isContentEditable: f.isContentEditable,
			placeholder: f.placeholder,
			labelText: f.labelText,
			rawLabel: f.rawLabel,
			reasons: picked.reasons,
		});

		allCandidates.push({
			element: candidates[i],
			fingerprint: f.fingerprint,
			candidateIndex: i,
			kind: f.kind,
			isContentEditable: f.isContentEditable,
			rawLabel: f.rawLabel,
			placeholder: f.placeholder,
			labelText: f.labelText,
			liveLimit: f.liveLimit,
			limitSource: f.limitSource,
			currentLength: f.currentLength,
			assignedSlot: picked.slot,
			suggestedSlot,
			confidence,
			ambiguousPromptDescription,
			defaultChecked,
			remembered: picked.remembered,
		});
	}

	const pageScore = Number(matches.reduce((sum, m) => sum + m.score, 0).toFixed(2));
	const maxScore = matches.reduce((mx, m) => Math.max(mx, m.score), 0);

	const allInputSignals = Array.from(doc.querySelectorAll('input, textarea'))
		.filter((el) => {
			for (let cur = el.parentElement; cur; cur = cur.parentElement) {
				if (CHROME_ANCESTOR_TAGS.has(cur.tagName.toUpperCase())) return false;
			}
			return true;
		})
		.map((el) => `${el.getAttribute('placeholder') ?? ''} ${el.getAttribute('name') ?? ''} ${el.getAttribute('id') ?? ''}`)
		.join(' ');
	const negativeSignalCount = (allInputSignals.match(new RegExp(PAGE_NEGATIVE_OVERALL_RE.source, 'gi')) ?? []).length;

	const hasRemembered = fixedByCandidate.size > 0;
	const tagStep = matches.length === 1 && matches[0].slot === 'tags' && maxScore >= 10 &&
		Array.from(doc.querySelectorAll('button')).some(button =>
			/^(?:등록하기|캐릭터 등록|작품 게시|공개 설정으로 저장)$/.test(normalizeText(button.textContent)) &&
			button.getAttribute('hidden') === null && button.getAttribute('disabled') === null);
	const isLikelyAuthoringPage =
		negativeSignalCount < 2 &&
		(hasRemembered || tagStep ||
			(matches.length >= 2 && maxScore >= 4.5) ||
			(matches.length === 1 && maxScore >= 6.0 && STRONG_SINGLE_SLOTS.has(matches[0].slot)));

	return {
		isLikelyAuthoringPage,
		pageScore,
		candidateCount: candidates.length,
		matches,
		unmatched,
		allCandidates,
	};
}
