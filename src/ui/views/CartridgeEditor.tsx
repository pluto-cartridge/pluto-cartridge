/**
 * Cartridge content editor: a panel that slides over the detail pane and edits a draft of the cartridge's fields.
 * Hookless like every screen; focus, document keys and outside clicks run from `useCartEditorDom` in App.
 */
import type { ReactNode } from 'react';
import {
	MAX_CARTRIDGE_NAME,
	MAX_CUSTOM_FIELD_LABEL,
	MAX_CUSTOM_FIELDS,
	type CartridgeCustomField,
	type CustomFieldType,
	type DraftGreeting,
	type DraftLorebookEntry,
} from '../../cartridgeEdit';
import type { TextField } from '../cartEditActions';
import type { UiController } from '../controller';
import { cartEditorDirty, cartEditorValid, type CartEditorState, type UiState } from '../state';
import { Icon, type IconName } from './Icon';

interface ValueEvent {
	currentTarget: { value: string };
}

type EditorRows = 8 | 10 | 16;

interface EdProps {
	ed: CartEditorState;
	ctl: UiController;
}

/** ⌘ on Apple keyboards, Ctrl elsewhere. */
export function modKeyLabel(): string {
	const nav = globalThis.navigator;
	const platform = nav ? `${nav.platform ?? ''} ${nav.userAgent ?? ''}` : '';
	return /Mac|iPhone|iPad/.test(platform) ? '⌘' : 'Ctrl';
}

function rowMotion(ed: CartEditorState, key: string): string {
	if (ed.removingKeys.includes(key)) return ' removing';
	return ed.addedKey === key ? ' added' : '';
}

function TextRow({
	ed,
	ctl,
	field,
	label,
	placeholder,
	rows,
	icon,
}: EdProps & {
	field: TextField;
	label: string;
	icon: IconName;
	placeholder: string;
	rows?: EditorRows;
}) {
	const value = ed.draft[field];
	const onChange = (event: ValueEvent) => ctl.cartEdit.setText(field, event.currentTarget.value);
	return (
		<label className={`ce-row${value.trim() ? '' : ' empty'}`}>
			<RowIcon name={icon} />
			<span className="ce-main">
				<span className="ce-label">{label}</span>
				{rows ? (
					<textarea
						className="ce-input"
						data-ce-focus={field}
						data-rows={rows}
						rows={2}
						value={value}
						placeholder={placeholder}
						onChange={onChange}
					/>
				) : (
					<input
						className="ce-input"
						data-ce-focus={field}
						type="text"
						value={value}
						placeholder={placeholder}
						onChange={onChange}
						onKeyDown={(event) => ctl.cartEdit.lineKeyDown(field, event)}
					/>
				)}
			</span>
		</label>
	);
}

/** The field's line icon, the same one the detail view shows for it. */
function RowIcon({ name }: { name: IconName }) {
	return (
		<span className="ce-ico" aria-hidden="true">
			<Icon name={name} size={15} />
		</span>
	);
}

function ChipInput({
	ed,
	ctl,
	target,
	chips,
	placeholder,
	prefix = '',
}: EdProps & {
	target: string;
	chips: readonly string[];
	placeholder: string;
	prefix?: string;
}) {
	return (
		<span className="ce-chips">
			{chips.map((chip) => (
				<span className="ce-chip" key={chip}>
					<span className="ce-chip-txt">
						{prefix}
						{chip}
					</span>
					<button
						type="button"
						className="ce-chip-x"
						aria-label={`${chip} 지우기`}
						onClick={() => ctl.cartEdit.removeChip(target, chip)}
					>
						<Icon name="x" size={12} />
					</button>
				</span>
			))}
			<input
				className="ce-input ce-chip-input"
				data-ce-focus={target}
				type="text"
				value={ed.chipText[target] ?? ''}
				placeholder={placeholder}
				onChange={(event: ValueEvent) => ctl.cartEdit.chipText(target, event.currentTarget.value)}
				onKeyDown={(event) => ctl.cartEdit.chipKeyDown(target, event)}
				onBlur={() => ctl.cartEdit.chipBlur(target)}
			/>
		</span>
	);
}

function SectionHead({ title, meta }: { title: string; meta: string }) {
	return (
		<div className="ce-sec">
			<span className="ce-sec-title">{title}</span>
			<span className="ce-sec-meta">{meta}</span>
		</div>
	);
}

function AddPill({ label, onClick, expanded }: { label: string; onClick: () => void; expanded?: boolean }) {
	return (
		<button
			type="button"
			className="btn pill ce-add"
			aria-expanded={expanded}
			aria-haspopup={expanded === undefined ? undefined : 'menu'}
			data-ce-add-menu={expanded === undefined ? undefined : 'trigger'}
			onClick={onClick}
		>
			<Icon name="plus" size={14} />
			<span>{label}</span>
		</button>
	);
}

function RemoveButton({ label, onClick }: { label: string; onClick: () => void }) {
	return (
		<button type="button" className="ce-x" aria-label={label} title={label} onClick={onClick}>
			<Icon name="x" size={12} />
		</button>
	);
}

function GreetingRow({ ed, ctl, row, index }: EdProps & { row: DraftGreeting; index: number }) {
	return (
		<div className={`ce-rep${rowMotion(ed, row.key)}`}>
			<div className="ce-rep-in">
				<div className="ce-rep-body">
					<RowIcon name="text" />
					<input
						className="ce-input ce-rep-name"
						data-ce-focus={`g:${row.key}:title`}
						type="text"
						value={row.title}
						placeholder="인사말 이름 (선택)"
						aria-label={`추가 인사말 ${index + 1} 이름`}
						onChange={(event: ValueEvent) =>
							ctl.cartEdit.patchGreeting(row.key, {
								title: event.currentTarget.value,
							})
						}
						onKeyDown={(event) => ctl.cartEdit.lineKeyDown(`g:${row.key}:title`, event)}
					/>
					<textarea
						className="ce-input"
						data-ce-focus={`g:${row.key}:content`}
						data-rows={8}
						rows={2}
						value={row.content}
						placeholder="캐릭터가 대화를 여는 말"
						aria-label={`추가 인사말 ${index + 1}`}
						onChange={(event: ValueEvent) =>
							ctl.cartEdit.patchGreeting(row.key, {
								content: event.currentTarget.value,
							})
						}
					/>
					<RemoveButton label={`추가 인사말 ${index + 1} 삭제`} onClick={() => ctl.cartEdit.removeGreeting(row.key)} />
				</div>
			</div>
		</div>
	);
}

function LorebookRow({ ed, ctl, row }: EdProps & { row: DraftLorebookEntry }) {
	const name = row.title.trim() || '이름 없는 항목';
	return (
		<div className={`ce-rep${rowMotion(ed, row.key)}`}>
			<div className="ce-rep-in">
				<div className="ce-rep-body">
					<RowIcon name="box" />
					<input
						className="ce-input ce-rep-name"
						data-ce-focus={`e:${row.key}:title`}
						type="text"
						value={row.title}
						placeholder="항목 이름"
						aria-label="로어북 항목 이름"
						onChange={(event: ValueEvent) =>
							ctl.cartEdit.patchLorebookEntry(row.key, {
								title: event.currentTarget.value,
							})
						}
						onKeyDown={(event) => ctl.cartEdit.lineKeyDown(`e:${row.key}:title`, event)}
					/>
					<ChipInput
						ed={ed}
						ctl={ctl}
						target={`kw:${row.key}`}
						chips={row.keywords}
						placeholder={row.alwaysOn ? '항상 적용 중이라 키워드가 없어도 돼요' : '키워드 입력 후 Enter'}
					/>
					<textarea
						className="ce-input"
						data-ce-focus={`e:${row.key}:content`}
						data-rows={10}
						rows={2}
						value={row.content}
						placeholder="키워드가 나오면 모델에게 알려 줄 내용"
						aria-label={`${name} 내용`}
						onChange={(event: ValueEvent) =>
							ctl.cartEdit.patchLorebookEntry(row.key, {
								content: event.currentTarget.value,
							})
						}
					/>
					<button
						type="button"
						role="switch"
						className="ce-switch"
						aria-checked={row.alwaysOn}
						data-ce-switch={row.key}
						onClick={() =>
							ctl.cartEdit.patchLorebookEntry(row.key, {
								alwaysOn: !row.alwaysOn,
							})
						}
					>
						<span className="ce-switch-track" aria-hidden="true">
							<span className="ce-switch-knob" />
						</span>
						<span>항상 적용</span>
					</button>
					<RemoveButton label={`${name} 삭제`} onClick={() => ctl.cartEdit.removeLorebookEntry(row.key)} />
				</div>
			</div>
		</div>
	);
}

const CUSTOM_TYPES: {
	type: CustomFieldType;
	label: string;
	hint: string;
	icon: IconName;
}[] = [
	{
		type: 'text',
		label: '텍스트',
		hint: '한 줄부터 긴 글까지',
		icon: 'text',
	},
	{ type: 'list', label: '목록', hint: '여러 개를 칩으로', icon: 'tag' },
	{
		type: 'memo',
		label: '나만 보는 메모',
		hint: '채우기·전체 복사에서 빠져요',
		icon: 'lock',
	},
];

/** Same icons as the detail view: list = tag, memo = lock, text = note. */
function customTypeIcon(type: CustomFieldType): IconName {
	return type === 'list' ? 'tag' : type === 'memo' ? 'lock' : 'note';
}

function customTypeLabel(type: CustomFieldType): string {
	return type === 'memo' ? '메모' : (CUSTOM_TYPES.find((item) => item.type === type)?.label ?? '');
}

function CustomFieldRow({ ed, ctl, field }: EdProps & { field: CartridgeCustomField }) {
	const label = field.label.trim() || '내 필드';
	return (
		<div className={`ce-rep${rowMotion(ed, field.id)}`}>
			<div className="ce-rep-in">
				<div className="ce-rep-body">
					<RowIcon name={customTypeIcon(field.type)} />
					<span className="ce-cf-head">
						<input
							className="ce-input ce-rep-name"
							data-ce-focus={`cf:${field.id}:label`}
							type="text"
							value={field.label}
							maxLength={MAX_CUSTOM_FIELD_LABEL}
							placeholder="필드 이름 (예: 작가 코멘트)"
							aria-label="필드 이름"
							onChange={(event: ValueEvent) =>
								ctl.cartEdit.patchCustomField(field.id, {
									label: event.currentTarget.value,
								})
							}
							onKeyDown={(event) => ctl.cartEdit.lineKeyDown(`cf:${field.id}:label`, event)}
						/>
						<span className={`ce-type${field.type === 'memo' ? ' memo' : ''}`}>{customTypeLabel(field.type)}</span>
					</span>
					{Array.isArray(field.value) ? (
						<ChipInput ed={ed} ctl={ctl} target={`cf:${field.id}`} chips={field.value} placeholder="항목 입력 후 Enter" />
					) : (
						<textarea
							className="ce-input"
							data-ce-focus={`cf:${field.id}`}
							data-rows={8}
							rows={2}
							value={field.value}
							placeholder={field.type === 'memo' ? '나만 볼 메모' : '내용'}
							aria-label={`${label} 내용`}
							onChange={(event: ValueEvent) =>
								ctl.cartEdit.patchCustomField(field.id, {
									value: event.currentTarget.value,
								})
							}
						/>
					)}
					{field.type === 'memo' ? (
						<span className="ce-hint">
							<Icon name="lock" size={12} />
							<span>채우기·전체 복사에서 빠져요</span>
						</span>
					) : null}
					<RemoveButton label={`${label} 삭제`} onClick={() => ctl.cartEdit.removeCustomField(field.id)} />
				</div>
			</div>
		</div>
	);
}

function AddFieldMenu({ ed, ctl }: EdProps) {
	const full = ed.draft.customFields.length >= MAX_CUSTOM_FIELDS;
	return (
		<div className="ce-add-wrap" data-ce-add-menu="root">
			<AddPill label="필드 추가" expanded={ed.addMenuOpen} onClick={() => ctl.cartEdit.toggleAddFieldMenu()} />
			{ed.addMenuOpen ? (
				<div className="popover ce-menu" role="menu">
					{CUSTOM_TYPES.map((item) => (
						<button
							type="button"
							key={item.type}
							role="menuitem"
							className="pop-item ce-menu-item"
							disabled={full}
							onClick={() => ctl.cartEdit.addCustomField(item.type)}
						>
							<Icon name={item.icon} size={14} />
							<span className="grow ce-menu-txt">
								<span>{item.label}</span>
								<span className="ce-menu-hint">{item.hint}</span>
							</span>
						</button>
					))}
				</div>
			) : null}
		</div>
	);
}

function DiscardDialog({ ctl }: { ctl: UiController }) {
	return (
		<div
			className="ce-backdrop"
			onMouseDown={(event) => ctl.cartEdit.backdropPointer('down', event.target === event.currentTarget)}
			onMouseUp={(event) => ctl.cartEdit.backdropPointer('up', event.target === event.currentTarget)}
		>
			<div
				className="ce-dialog"
				role="alertdialog"
				aria-modal="true"
				aria-labelledby="ce-discard-title"
				aria-describedby="ce-discard-body"
			>
				<h3 id="ce-discard-title" className="ce-dialog-title">
					변경 사항을 버릴까요?
				</h3>
				<p id="ce-discard-body" className="ce-dialog-body">
					저장하지 않은 변경 사항이 있어요. 버리면 되돌릴 수 없어요.
				</p>
				<div className="ce-dialog-acts">
					<button type="button" className="btn pill" data-ce-focus="dialog-keep" onClick={() => ctl.cartEdit.keepEditing()}>
						계속 편집
					</button>
					<button type="button" className="btn pill ce-danger" onClick={() => void ctl.cartEdit.discard()}>
						버리기
					</button>
				</div>
			</div>
		</div>
	);
}

function Strip({ icon, tone, children }: { icon: IconName; tone: 'info' | 'error'; children: ReactNode }) {
	return (
		<div className={`ce-strip ${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
			<Icon name={icon} size={14} />
			<span className="grow">{children}</span>
		</div>
	);
}

export function CartridgeEditor({ state, ctl }: { state: UiState; ctl: UiController }) {
	const ed = state.vaultUi.cartEditor;
	if (!ed) return null;
	const { draft } = ed;
	const dirty = cartEditorDirty(ed);
	const valid = cartEditorValid(ed);
	const titleError = ed.titleTouched && !valid;
	const mod = modKeyLabel();
	const greetingCount = draft.alternativeGreetings.length + (draft.firstMessage.trim() ? 1 : 0);
	const entryCount = draft.lorebooks.reduce((sum, book) => sum + book.entries.length, 0);
	const multiBook = draft.lorebooks.length > 1;

	return (
		<div className="ce-clip">
			<section className={`ce-panel${ed.closing ? ' closing' : ''}`} aria-label="카트리지 편집">
				<header className="ce-head">
					<button
						type="button"
						className="circ ghost"
						aria-label="취소"
						title="취소 (Esc)"
						onClick={() => ctl.cartEdit.requestCancel()}
					>
						<Icon name="x" size={14} />
					</button>
					<div className="ce-head-title">
						<span className="ce-head-name">카트리지 편집</span>
						{dirty ? (
							<span className="ce-dirty">
								<span className="ce-dot" aria-hidden="true" />
								<span>저장하지 않은 변경 있음</span>
							</span>
						) : null}
					</div>
					<span className="ce-save-wrap" data-tip={`${mod} S 또는 ${mod} Enter`}>
						<button
							type="button"
							className="btn brand pill"
							disabled={!dirty || !valid || ed.busy}
							aria-keyshortcuts={mod === '⌘' ? 'Meta+S Meta+Enter' : 'Control+S Control+Enter'}
							onClick={() => void ctl.cartEdit.save()}
						>
							저장
						</button>
					</span>
				</header>

				<div className="ce-scroll">
					{ed.restored ? (
						<Strip icon="clock" tone="info">
							창이 닫히기 전에 고치던 내용을 이어서 열었어요.{' '}
							<button type="button" className="tlink ce-strip-link" onClick={() => void ctl.cartEdit.resetToStored()}>
								처음 상태로
							</button>
						</Strip>
					) : null}
					{ed.failed ? (
						<Strip icon="alert" tone="error">
							저장하지 못했어요. 다시 시도해 주세요.
						</Strip>
					) : null}

					<div className="ce-title-wrap">
						<input
							className="ce-title"
							data-ce-focus="name"
							type="text"
							value={draft.name}
							maxLength={MAX_CARTRIDGE_NAME}
							placeholder="이름 없는 카트리지"
							aria-label="카트리지 이름"
							aria-invalid={titleError}
							onChange={(event: ValueEvent) => ctl.cartEdit.setText('name', event.currentTarget.value)}
							onKeyDown={(event) => ctl.cartEdit.lineKeyDown('name', event)}
							onBlur={() => ctl.cartEdit.touchTitle()}
						/>
						{titleError ? (
							<p className="ce-err" role="alert">
								<Icon name="alert" size={14} />
								<span>이름을 입력해 주세요</span>
							</p>
						) : null}
					</div>

					<div className="ce-cluster">
						<TextRow ed={ed} ctl={ctl} field="characterName" label="캐릭터 이름" placeholder="대화에서 불릴 이름" icon="user" />
						<TextRow ed={ed} ctl={ctl} field="shortDescription" label="한 줄 소개" placeholder="목록에 보일 한 줄" icon="tag" />
						<div className={`ce-row${draft.tags.length > 0 || ed.chipText.tags ? '' : ' empty'}`}>
							<RowIcon name="tag" />
							<span className="ce-main">
								<span className="ce-label">태그</span>
								<ChipInput ed={ed} ctl={ctl} target="tags" chips={draft.tags} placeholder="태그 입력 후 Enter" prefix="#" />
							</span>
						</div>
					</div>

					<SectionHead title="프롬프트" meta="글자 수 제한 없이 그대로 담아요" />
					<div className="ce-cluster">
						<TextRow
							ed={ed}
							ctl={ctl}
							field="characterPrompt"
							label="시스템 프롬프트"
							icon="sliders"
							placeholder="캐릭터가 따를 지시"
							rows={16}
						/>
						<TextRow ed={ed} ctl={ctl} field="description" label="캐릭터 설명" placeholder="외모, 배경, 관계" rows={10} icon="user" />
					</div>

					<SectionHead title="인사말" meta={`${greetingCount}개`} />
					<div className="ce-cluster">
						<TextRow ed={ed} ctl={ctl} field="firstMessage" label="첫 인사말" placeholder="캐릭터의 첫 마디" rows={8} icon="text" />
						{draft.alternativeGreetings.map((row, index) => (
							<GreetingRow key={row.key} ed={ed} ctl={ctl} row={row} index={index} />
						))}
					</div>
					<AddPill label="인사말 추가" onClick={() => ctl.cartEdit.addGreeting()} />

					<div className="ce-cluster ce-gap">
						<TextRow
							ed={ed}
							ctl={ctl}
							field="exampleChats"
							label="예시 대화"
							icon="note"
							placeholder={'{{user}}: …\n{{char}}: …'}
							rows={10}
						/>
					</div>

					<SectionHead title="로어북" meta={`${entryCount}개 항목`} />
					{draft.lorebooks.map((book) =>
						book.entries.length > 0 || !multiBook ? (
							<div key={book.key} className="ce-book">
								{multiBook ? <div className="ce-book-title">{book.title.trim() || '이름 없는 로어북'}</div> : null}
								{book.entries.length > 0 ? (
									<div className="ce-cluster">
										{book.entries.map((row) => (
											<LorebookRow key={row.key} ed={ed} ctl={ctl} row={row} />
										))}
									</div>
								) : null}
							</div>
						) : null,
					)}
					<AddPill label="로어북 항목 추가" onClick={() => ctl.cartEdit.addLorebookEntry()} />

					<SectionHead title="내 필드" meta={`${draft.customFields.length}개 · 직접 만든 칸`} />
					{draft.customFields.length > 0 ? (
						<div className="ce-cluster">
							{draft.customFields.map((field) => (
								<CustomFieldRow key={field.id} ed={ed} ctl={ctl} field={field} />
							))}
						</div>
					) : null}
					<AddFieldMenu ed={ed} ctl={ctl} />

					<div className="ce-cluster ce-gap">
						<label className="ce-row">
							<RowIcon name="folder" />
							<span className="ce-main">
								<span className="ce-label">보관함</span>
								<select
									className="ce-input ce-select"
									data-ce-focus="vault"
									value={ed.vaultId}
									onChange={(event: ValueEvent) => ctl.cartEdit.setVault(event.currentTarget.value)}
								>
									{state.vaultFolders.map((folder) => (
										<option key={folder.id} value={folder.id}>
											{folder.name}
										</option>
									))}
								</select>
							</span>
						</label>
					</div>
				</div>

				{ed.confirmDiscard ? <DiscardDialog ctl={ctl} /> : null}
			</section>
		</div>
	);
}
