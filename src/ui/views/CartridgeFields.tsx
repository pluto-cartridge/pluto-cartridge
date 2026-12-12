/**
 * Read-only field rows of the detail pane: click-to-copy text rows whose 복사 badge shows on hover or focus, the
 * lorebook preview and the user's own fields.
 */
import type { ReactNode } from 'react';
import { sharedCustomFields, type CartridgeCustomField } from '../../cartridgeEdit';
import type { LocalCartridge } from '../../localVault';
import { exampleChatsText } from '../../specFields';
import type { ExpandableField, UiState } from '../state';
import type { UiController } from '../controller';
import { copyRowProps } from '../rowCopy';
import { Icon, type IconName } from './Icon';

export function CopyBadge({ fieldKey, copiedKey, onCopy }: { fieldKey: string; copiedKey: string | null; onCopy: () => void }) {
	const copied = copiedKey === fieldKey;
	return (
		<button type="button" className={`copy-badge${copied ? ' ok' : ''}`} onClick={onCopy}>
			<Icon name={copied ? 'check' : 'copy'} size={12} />
			<span>{copied ? '복사됨' : '복사'}</span>
		</button>
	);
}

type ClampClass = 'clamp2' | 'clamp3' | 'clamp4';

interface TextRowProps {
	state: UiState;
	ctl: UiController;
	icon: IconName;
	label: string;
	/** Shown after the label (custom field type chips). */
	labelExtra?: ReactNode;
	copyKey: string;
	text: string;
	/** What a click copies when it differs from the shown value (list fields show chips and copy them joined). */
	copyText?: string;
	/** Rows that clamp in the popup until opened; omitted for short single-value rows. */
	expand?: { field: ExpandableField; threshold: number; clamp: ClampClass };
	/** Always shown whole (note body). */
	open?: boolean;
	/** Shown in place of an empty value; rows without one hide the value line. */
	placeholder?: string;
	children?: ReactNode;
}

export function TextRow({ state, ctl, icon, label, labelExtra, copyKey, text, copyText = text, expand, open: alwaysOpen, placeholder, children }: TextRowProps) {
	const isWindow = state.layout === 'window';
	const open = alwaysOpen === true || (expand !== undefined && (isWindow || state.vaultUi.expandedField === expand.field));
	const valueClass = open ? 'fv long-open' : expand ? `fv ${expand.clamp}` : 'fv';
	const copy = () => void ctl.vault.copyField(copyKey, copyText);
	return (
		<div className={copyText ? 'fcard copy-row' : 'fcard'} {...(copyText ? copyRowProps(label, copy) : {})}>
			<span className="fi">
				<Icon name={icon} size={15} />
			</span>
			<span className="fg">
				<span className="fl">
					{labelExtra ? (
						<span className="cf-label">
							<span>{label}</span>
							{labelExtra}
						</span>
					) : (
						<span>{label}</span>
					)}
					{expand && !isWindow && text.length > expand.threshold ? (
						<span className="fl-acts">
							<button type="button" className="tlink" onClick={() => ctl.vault.toggleExpandField(expand.field)}>
								{open ? '접기' : '전체 보기'}
							</button>
						</span>
					) : null}
				</span>
				{text || placeholder ? <span className={valueClass}>{text || placeholder}</span> : null}
				{children}
			</span>
			{copyText ? (
				<span className="fact">
					<CopyBadge fieldKey={copyKey} copiedKey={state.vaultUi.copiedKey} onCopy={copy} />
				</span>
			) : null}
		</div>
	);
}

function customFieldText(field: CartridgeCustomField): string {
	return Array.isArray(field.value) ? field.value.join(', ') : field.value.trim();
}

const CUSTOM_TYPE_LABEL: Record<CartridgeCustomField['type'], string> = {
	text: '텍스트',
	list: '목록',
	memo: '메모',
};

function CustomFieldRow({ state, ctl, field }: { state: UiState; ctl: UiController; field: CartridgeCustomField }) {
	const memo = field.type === 'memo';
	const label = field.label.trim() || '이름 없는 필드';
	const labelExtra = memo ? (
		<span className="tag-chip sand cf-badge">
			<Icon name="lock" size={12} />
			나만 보기
		</span>
	) : (
		<span className="tag-chip cf-badge">{CUSTOM_TYPE_LABEL[field.type]}</span>
	);
	if (Array.isArray(field.value)) {
		const items = field.value;
		return (
			<TextRow
				state={state}
				ctl={ctl}
				icon="tag"
				label={label}
				labelExtra={labelExtra}
				copyKey={`cf-${field.id}`}
				text=""
				copyText={customFieldText(field)}
			>
				<div className="tag-row">
					{items.map((value, idx) => (
						<span className="tag-chip" key={idx}>
							{value}
						</span>
					))}
				</div>
			</TextRow>
		);
	}
	return (
		<TextRow
			state={state}
			ctl={ctl}
			icon={memo ? 'lock' : 'note'}
			label={label}
			labelExtra={labelExtra}
			copyKey={`cf-${field.id}`}
			text={customFieldText(field)}
			expand={{
				field: `custom:${field.id}`,
				threshold: 100,
				clamp: 'clamp3',
			}}
		/>
	);
}

export function CartridgeFields({
	state,
	ctl,
	item,
	fullItem,
}: {
	state: UiState;
	ctl: UiController;
	item: {
		shortDescription?: string;
		charCounts: { lorebookEntryCount: number };
	};
	fullItem: LocalCartridge | null;
}) {
	const spec = state.vaultUi.selectedSpec;
	const isWindow = state.layout === 'window';
	const loreOpen = isWindow ? !state.vaultUi.lorebookPreviewOpen : state.vaultUi.lorebookPreviewOpen;

	const characterName = spec?.name?.trim() || '';
	const promptText = spec?.characterPrompt?.trim() || '';
	const description = spec?.description?.trim() || '';
	const firstMessage = spec?.firstMessage?.trim() || '';
	const greetings = (spec?.alternativeGreetings ?? []).flatMap((greeting) => {
		const content = greeting.content?.trim() ?? '';
		return content ? [{ title: greeting.title?.trim() ?? '', content }] : [];
	});
	const exampleChats = exampleChatsText(spec?.exampleChats).trim();
	const introText = spec?.shortDescription?.trim() || item.shortDescription || '';
	const cartridgeTags = (spec?.tags ?? []).filter((tag) => tag.trim().length > 0);
	const lorebookEntries = (spec?.lorebooks ?? []).flatMap((book) => book.entries);
	const lorebookCount = item.charCounts.lorebookEntryCount || lorebookEntries.length;
	const customFields = (fullItem?.customFields ?? []).filter((field) => customFieldText(field).length > 0);
	const memoCount = customFields.length - sharedCustomFields(customFields).length;

	return (
		<>
			<fieldset className="cluster">
				{characterName ? (
					<TextRow state={state} ctl={ctl} icon="user" label="캐릭터 이름" copyKey="character-name" text={characterName} />
				) : null}

				<TextRow
					state={state}
					ctl={ctl}
					icon="sliders"
					label="시스템 프롬프트"
					copyKey="prompt"
					text={promptText}
					placeholder="저장된 프롬프트가 없어요"
					expand={{
						field: 'prompt',
						threshold: 140,
						clamp: 'clamp4',
					}}
				/>

				{description ? (
					<TextRow
						state={state}
						ctl={ctl}
						icon="user"
						label="캐릭터 설명"
						copyKey="description"
						text={description}
						expand={{
							field: 'description',
							threshold: 140,
							clamp: 'clamp4',
						}}
					/>
				) : null}

				{firstMessage ? (
					<TextRow
						state={state}
						ctl={ctl}
						icon="text"
						label="첫 인사말"
						copyKey="first"
						text={firstMessage}
						expand={{
							field: 'first',
							threshold: 100,
							clamp: 'clamp3',
						}}
					/>
				) : null}

				{greetings.map((greeting, idx) => (
					<TextRow
						key={`greeting-${idx}`}
						state={state}
						ctl={ctl}
						icon="text"
						label={`추가 인사말 ${idx + 1}${greeting.title ? ` · ${greeting.title}` : ''}`}
						copyKey={`greeting-${idx}`}
						text={greeting.content}
						expand={{
							field: `greeting:${idx}`,
							threshold: 100,
							clamp: 'clamp3',
						}}
					/>
				))}

				{exampleChats ? (
					<TextRow
						state={state}
						ctl={ctl}
						icon="note"
						label="예시 대화"
						copyKey="examples"
						text={exampleChats}
						expand={{
							field: 'examples',
							threshold: 140,
							clamp: 'clamp4',
						}}
					/>
				) : null}

				{lorebookCount > 0 ? (
					<div className="fcard">
						<span className="fi">
							<Icon name="box" size={15} />
						</span>
						<span className="fg">
							<button
								type="button"
								className="fit-btn"
								aria-expanded={loreOpen}
								onClick={() => ctl.vault.toggleLorebookPreview()}
							>
								<span>로어북 {lorebookCount}개</span>
								<span className="chev">
									<Icon name="chevR" size={14} />
								</span>
							</button>
							{loreOpen && lorebookEntries.length > 0 ? (
								isWindow ? (
									<div className="lb-card-list">
										{lorebookEntries.map((entry, idx) => {
											const title = entry.title || `로어북 ${idx + 1}`;
											const copy = () => void ctl.vault.copyField(`lb-${idx}`, entry.content);
											return (
												<div
													className={entry.content ? 'lb-entry copy-row' : 'lb-entry'}
													key={idx}
													{...(entry.content ? copyRowProps(title, copy) : {})}
												>
													<div className="lb-entry-hd">
														<span>{title}</span>
														{entry.content ? (
															<CopyBadge fieldKey={`lb-${idx}`} copiedKey={state.vaultUi.copiedKey} onCopy={copy} />
														) : null}
													</div>
													{entry.keywords && entry.keywords.length > 0 ? (
														<div className="tag-row">
															{entry.keywords.map((kw, kIdx) => (
																<span className="tag-chip" key={kIdx}>
																	{kw}
																</span>
															))}
														</div>
													) : null}
													{entry.content ? <div className="lb-entry-body">{entry.content}</div> : null}
												</div>
											);
										})}
									</div>
								) : (
									<div className="lb-titles">
										{lorebookEntries.slice(0, 8).map((entry, idx) => (
											<span key={idx}>{entry.title || '제목 없음'}</span>
										))}
									</div>
								)
							) : null}
						</span>
					</div>
				) : null}

				{introText || cartridgeTags.length > 0 ? (
					<TextRow
						state={state}
						ctl={ctl}
						icon="tag"
						label={introText ? '한 줄 소개' : '태그'}
						copyKey="intro"
						text={introText}
						expand={{
							field: 'intro',
							threshold: 100,
							clamp: 'clamp2',
						}}
					>
						{cartridgeTags.length > 0 ? (
							<div className="tag-row">
								{cartridgeTags.map((tag, idx) => (
									<span className="tag-chip" key={idx}>
										#{tag}
									</span>
								))}
							</div>
						) : null}
					</TextRow>
				) : null}
			</fieldset>

			{customFields.length > 0 ? (
				<fieldset className="cluster">
					<div className="cf-legend">
						<span>내 필드</span>
						<span className="cf-legend-meta">
							{customFields.length}개{memoCount > 0 ? ` · 나만 보는 메모 ${memoCount}개` : ''}
						</span>
					</div>
					{customFields.map((field) => (
						<CustomFieldRow key={field.id} state={state} ctl={ctl} field={field} />
					))}
				</fieldset>
			) : null}
		</>
	);
}
