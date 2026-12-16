/**
 * Hookless inline editor for creating or editing a Profile Persona or User Note inside the detail pane.
 */
import { MANUAL_CONFLICT, type VaultItemKind } from '../../localVault';
import { Icon } from './Icon';
import type { ScreenProps } from './parts';

function kindLabel(kind: Exclude<VaultItemKind, 'cartridge'>, mode: 'create' | 'edit'): string {
	if (kind === 'persona') return mode === 'edit' ? '페르소나 편집' : '새 프로필 페르소나';
	return mode === 'edit' ? '유저 노트 편집' : '새 유저 노트';
}

export function ItemEditor({ state, ctl }: ScreenProps) {
	const ed = state.vaultUi.editor;
	if (!ed) return null;

	return (
		<>
			<div className="save-top">
				<button
					type="button"
					className="circ"
					title="취소"
					aria-label="편집 취소"
					onClick={() => ctl.vault.closeEditor()}
				>
					<Icon name="x" size={14} />
				</button>
				<span className="source-pill">
					<Icon name={ed.kind === 'persona' ? 'user' : 'note'} size={12} />
					<span>{kindLabel(ed.kind, ed.mode)}</span>
				</span>
				<button
					type="button"
					className="btn brand pill"
					disabled={ed.busy}
					onClick={() => void ctl.vault.saveEditor()}
				>
					{ed.busy ? '저장 중...' : '보관함에 저장'}
				</button>
			</div>

			{ed.error && <div role="alert" className="err">
					{ed.error}
					{ed.error === MANUAL_CONFLICT && (
						<button type="button" className="btn sm" disabled={ed.busy} onClick={() => void ctl.vault.saveEditor(true)}>사본으로 저장</button>
					)}
				</div>}
			<div className="ed-body">
				<div className="title-card">
					<label htmlFor="ed-primary-name">{ed.kind === 'persona' ? '페르소나 이름' : '노트 제목'}</label>
					<input
						id="ed-primary-name"
						placeholder={ed.kind === 'persona' ? '예: 강태훈' : '예: 느와르 소설체 출력 지침'}
						value={ed.kind === 'persona' ? ed.personaName : ed.title}
						maxLength={120}
						onChange={(event) => {
							const v = event.currentTarget.value;
							ctl.vault.patchEditor(ed.kind === 'persona' ? { personaName: v } : { title: v });
						}}
					/>
				</div>

				<div className="ed-field">
					<label htmlFor="ed-vault-select">저장할 보관함</label>
					<select
						id="ed-vault-select"
						className="vault-sel"
						value={ed.vaultId}
						onChange={(event) => ctl.vault.patchEditor({ vaultId: event.currentTarget.value })}
					>
						{state.vaultFolders.map((folder) => (
							<option key={folder.id} value={folder.id}>
								{folder.name}
							</option>
						))}
					</select>
				</div>

				{ed.kind === 'persona' ? (
					<>
						<div className="ed-field">
							<label htmlFor="ed-persona-appearance">외형</label>
							<textarea
								id="ed-persona-appearance"
								placeholder="키, 인상, 복장, 눈빛 등 외형 묘사"
								value={ed.appearance}
								onChange={(event) => ctl.vault.patchEditor({ appearance: event.currentTarget.value })}
							/>
						</div>
						<div className="ed-field">
							<label htmlFor="ed-persona-personality">성격 · 말투</label>
							<textarea
								id="ed-persona-personality"
								placeholder="성격, 대화 어조, 행동 습관"
								value={ed.personality}
								onChange={(event) => ctl.vault.patchEditor({ personality: event.currentTarget.value })}
							/>
						</div>
						<div className="ed-field">
							<label htmlFor="ed-persona-background">배경 설정</label>
							<textarea
								id="ed-persona-background"
								placeholder="과거 이력, 소속, 캐릭터와의 관계"
								value={ed.background}
								onChange={(event) => ctl.vault.patchEditor({ background: event.currentTarget.value })}
							/>
						</div>
						<div className="ed-field">
							<label htmlFor="ed-persona-extra">기타 메모</label>
							<textarea
								id="ed-persona-extra"
								placeholder="추가 지시사항이나 소지품 등"
								value={ed.extra}
								onChange={(event) => ctl.vault.patchEditor({ extra: event.currentTarget.value })}
							/>
						</div>
					</>
				) : (
					<>
						<div className="ed-field">
							<label>적용 조건</label>
							<div className="seg-switch" role="group" aria-label="노트 적용 조건">
								<button
									type="button"
									className={`seg-sw-btn${ed.applyScope === 'always' ? ' on' : ''}`}
									aria-pressed={ed.applyScope === 'always'}
									onClick={() => ctl.vault.patchEditor({ applyScope: 'always' })}
								>
									항상 적용
								</button>
								<button
									type="button"
									className={`seg-sw-btn${ed.applyScope === 'keyword' ? ' on' : ''}`}
									aria-pressed={ed.applyScope === 'keyword'}
									onClick={() => ctl.vault.patchEditor({ applyScope: 'keyword' })}
								>
									키워드 조건
								</button>
							</div>
							{ed.applyScope === 'keyword' ? (
								<>
									{ed.keywords.length > 0 ? (
										<div className="tag-row">
											{ed.keywords.map((kw) => (
												<span key={kw} className="tag-chip sand">
													<span>#{kw}</span>
													<button
														type="button"
														className="tag-x"
														aria-label={`${kw} 키워드 삭제`}
														onClick={() => ctl.vault.removeEditorKeyword(kw)}
													>
														×
													</button>
												</span>
											))}
										</div>
									) : null}
									<div className="kw-row">
										<input
											className="kw-inp"
											placeholder="키워드 입력 후 추가 (예: 전투, 아카데미)"
											aria-label="키워드 입력"
											value={ed.keywordDraft}
											onChange={(event) => ctl.vault.patchEditor({ keywordDraft: event.currentTarget.value })}
											onKeyDown={(event) => {
												if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
													event.preventDefault();
													ctl.vault.addEditorKeyword(ed.keywordDraft);
												}
											}}
										/>
										<button
											type="button"
											className="btn sm"
											onClick={() => ctl.vault.addEditorKeyword(ed.keywordDraft)}
										>
											추가
										</button>
									</div>
								</>
							) : null}
						</div>

						<div className="ed-field">
							<label htmlFor="ed-note-content">노트 본문</label>
							<textarea
								id="ed-note-content"
								placeholder="채팅 지시문, 세계관 요약, 문체 지침 등"
								value={ed.content}
								onChange={(event) => ctl.vault.patchEditor({ content: event.currentTarget.value })}
							/>
						</div>
					</>
				)}

				<div className="ed-field">
					<label htmlFor="ed-tag-input">태그</label>
					{ed.tags.length > 0 ? (
						<div className="tag-row">
							{ed.tags.map((tag) => (
								<span key={tag} className="tag-chip">
									<span>#{tag}</span>
									<button
										type="button"
										className="tag-x"
										aria-label={`${tag} 태그 삭제`}
										onClick={() => ctl.vault.removeEditorTag(tag)}
									>
										×
									</button>
								</span>
							))}
						</div>
					) : null}
					<div className="kw-row">
						<input
							id="ed-tag-input"
							className="kw-inp"
							placeholder="태그 입력"
							aria-label="태그 입력"
							value={ed.tagDraft}
							onChange={(event) => ctl.vault.patchEditor({ tagDraft: event.currentTarget.value })}
							onKeyDown={(event) => {
								if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
									event.preventDefault();
									ctl.vault.addEditorTag(ed.tagDraft);
								}
							}}
						/>
						<button type="button" className="btn sm" onClick={() => ctl.vault.addEditorTag(ed.tagDraft)}>
							추가
						</button>
					</div>
				</div>

			</div>
		</>
	);
}
