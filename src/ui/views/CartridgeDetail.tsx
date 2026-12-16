/**
 * Stacked-card right detail pane for the selected local item (Cartridge / Profile Persona / User Note),
 * with active-tab Autofill, 1-click Copy, Website provenance chips, Activity timestamps, and History timeline.
 */
import {
	DEFAULT_VAULT_ID,
	TRASH_VAULT_ID,
	isTrashedItem,
	itemKind,
	itemVaultId,
	type LocalCartridge,
} from '../../localVault';
import { planHasLorebookAssist, planWrites, plannedCollections, plannedLorebook } from '../fillPlan';
import { formatActivityTime } from '../format';
import { countByVault, pageSupported, selectDetailFillPlan, vaultLabel, visibleCartridges } from '../state';
import { AutoDetectPanel } from './AutoDetectPanel';
import { CartridgeEditor } from './CartridgeEditor';
import { CartridgeFields, TextRow } from './CartridgeFields';
import { FillPlanCluster } from './FillPlanCluster';
import { Icon } from './Icon';
import { ItemEditor } from './ItemEditor';
import { ItemHistory } from './ItemHistory';
import { Guard, NudgeRow, type ScreenProps } from './parts';
import { itemIconSpec, pageHasContent, platformLabel } from './WorkspaceShell';

function WebsitesAndActivity({
	state,
	ctl,
	fullItem,
	fallbackItem,
}: ScreenProps & { fullItem: LocalCartridge | null; fallbackItem: { id: string; websites?: string[]; lastAutofillAt?: string | null; updatedAt: string } }) {
	const now = Date.now();
	const websites = fullItem?.websites ?? fallbackItem.websites ?? [];
	const lastAutofillAt = fullItem?.lastAutofillAt ?? fallbackItem.lastAutofillAt ?? null;
	const updatedAt = fullItem?.updatedAt ?? fallbackItem.updatedAt;
	const createdAt = fullItem?.createdAt ?? fallbackItem.updatedAt;
	const revCount = fullItem?.revisions?.length ?? 0;

	return (
		<>
			<fieldset className="cluster">
				<div className="fcard">
					<span className="fi">
						<Icon name="globe" size={15} />
					</span>
					<span className="fg">
						<span className="fl">
							<span>웹사이트</span>
						</span>
						{websites.length > 0 ? (
							<div className="url-list">
								{websites.map((url, idx) => {
									const copied = state.vaultUi.copiedKey === `web-${idx}`;
									return (
										<button
											type="button"
											key={url}
											className="url-chip"
											onClick={() => void ctl.vault.copyField(`web-${idx}`, url)}
										>
											<span className="url-txt">{url}</span>
											<span className="url-cpy">{copied ? '복사됨' : '복사'}</span>
										</button>
									);
								})}
							</div>
						) : (
							<span className="meta-v">복사하거나 채우기를 실행한 웹사이트가 이곳에 기록돼요.</span>
						)}
					</span>
				</div>
			</fieldset>

			<div className="meta-card">
				<div className="meta-row">
					<span className="meta-ico">
						<Icon name="wand" size={15} />
					</span>
					<div className="fg">
						<div className="meta-k">최근 자동 채우기</div>
						<div className="meta-v">{formatActivityTime(lastAutofillAt, now)}</div>
					</div>
				</div>
				<div className="meta-row">
					<span className="meta-ico">
						<Icon name="pencil" size={15} />
					</span>
					<div className="fg">
						<div className="meta-k">최근 수정</div>
						<div className="meta-v">{formatActivityTime(updatedAt, now)}</div>
					</div>
				</div>
				<div className="meta-row">
					<span className="meta-ico">
						<Icon name="bolt" size={15} />
					</span>
					<div className="fg">
						<div className="meta-k">생성일</div>
						<div className="meta-v">{formatActivityTime(createdAt, now)}</div>
					</div>
				</div>
				<button type="button" className="btn hist-btn" onClick={() => void ctl.vault.openHistory(fallbackItem.id)}>
					<Icon name="clock" size={14} />
					<span>{revCount > 0 ? `항목 기록 보기 (${revCount})` : '항목 기록 보기'}</span>
				</button>
			</div>
		</>
	);
}

export function CartridgeDetail({ state, ctl }: ScreenProps) {
	if (state.vaultUi.editor) {
		return <ItemEditor state={state} ctl={ctl} />;
	}

	const visible = visibleCartridges(state.vault, state.vaultUi);
	const item = visible.find((entry) => entry.id === state.vaultUi.selectedId) ?? visible[0] ?? null;
	const fullItem = state.vaultUi.selectedItem?.id === item?.id ? state.vaultUi.selectedItem : null;
	const spec = state.vaultUi.selectedSpec;
	const supported = pageSupported(state);
	const hasContent = supported && pageHasContent(state);
	const detailPlan = supported ? selectDetailFillPlan(state) : null;
	const inTrash = state.vaultUi.vaultFilter === TRASH_VAULT_ID || Boolean(item && isTrashedItem(item));

	if (state.vaultUi.historyOpen && fullItem) {
		return <ItemHistory state={state} ctl={ctl} item={fullItem} />;
	}

	if (!item) {
		const total = countByVault(state.vault, state.vaultUi.vaultFilter);
		const filtered = total > 0 && Boolean(state.vaultUi.query.trim() || state.vaultUi.typeFilter !== 'all');
		return (
			<div className="d-scroll">
				<div className="empty-pane">
					<span className="empty-ico">
						<Icon name="box" size={18} />
					</span>
					<h2 className="d-title" style={{ whiteSpace: 'normal', textAlign: 'center' }}>
						{filtered ? (inTrash ? '휴지통 ' + total + '개 중 일치하는 항목이 없어요' : '검색 결과가 없어요') : inTrash
							? '휴지통이 비어 있어요'
							: state.vault.length === 0
								? '아직 담은 항목이 없어요'
								: '선택한 항목이 없어요'}
					</h2>
					<p className="fine center">
						{filtered ? '검색어를 지우거나 종류 필터를 해제해 보세요.' : inTrash
							? '삭제한 항목은 휴지통에 모여 언제든 복원하거나 영구 삭제할 수 있어요.'
							: supported && hasContent
								? '위 「이 페이지 저장」을 누르면 지금 입력된 내용을 카트리지로 담고, + 버튼으로 페르소나나 노트를 만들 수 있어요.'
								: '캐릭터 작성 페이지에서 이름과 프롬프트를 쓴 뒤 칸 옆 행성 아이콘을 눌러 ‘이 화면을 카트리지로 저장’을 선택하세요.'}
					</p>
					{filtered ? (
						<button type="button" className="btn pill" onClick={() => {
							ctl.vault.setQuery('');
							ctl.vault.setTypeFilter('all');
						}}>전체 보기</button>
					) : !inTrash ? (
						<div className="row-btns" style={{ marginTop: 4 }}>
							<button type="button" className="btn pill" onClick={() => ctl.vault.openCreateEditor('persona')}>
								<Icon name="user" size={14} />
								<span>새 페르소나</span>
							</button>
							<button type="button" className="btn pill" onClick={() => ctl.vault.openCreateEditor('usernote')}>
								<Icon name="note" size={14} />
								<span>새 유저 노트</span>
							</button>
						</div>
					) : null}
				</div>
				<NudgeRow nudge={state.nudge} ctl={ctl} />
				<div className="detail-guard">
					<Guard />
				</div>
			</div>
		);
	}

	const kind = itemKind(item);
	const ico = itemIconSpec(kind);
	const itemFolderId = itemVaultId(item);
	const folderName = itemFolderId === TRASH_VAULT_ID ? '휴지통' : vaultLabel(itemFolderId, state.vaultFolders);
	const subtitle =
		kind === 'cartridge' && item.sourcePlatform !== 'unknown'
			? `${folderName} · ${platformLabel(item.sourcePlatform)}`
			: folderName;

	const canFillNow = detailPlan ? planWrites(detailPlan) : false;
	const canAssistLorebook = !canFillNow && planHasLorebookAssist(detailPlan);
	const fillPrimary = supported && !hasContent && canFillNow;
	const loreReady = plannedLorebook(detailPlan);
	const colReady = plannedCollections(detailPlan);
	const compactFillLabel = detailPlan
		? detailPlan.count > 0
			? `${detailPlan.count}칸 채우기`
			: loreReady > 0
				? `로어북 ${loreReady}개 채우기`
				: `${colReady}개 채우기`
		: '채우기';

	const persona = fullItem?.persona;
	const usernote = fullItem?.usernote;
	const confirmingDelete = state.vaultUi.confirmDeleteId === item.id;

	return (
		<div key={item.id} className="detail-swap">
			<div className="d-head">
				<div className="d-head-top">
					<div className="d-head-info">
						{state.layout === 'panel' ? (
							<button
								type="button"
								className="circ ghost"
								title="목록으로"
								aria-label="목록으로"
								onClick={() => ctl.vault.closePanelDetail()}
							>
								<Icon name="chevL" size={14} />
							</button>
						) : null}
						<span className={`item-ico ${ico.color}`} aria-hidden="true">
							<Icon name={ico.icon} size={15} />
						</span>
						<div className="d-head-text">
							<h2 className="d-title">{item.name}</h2>
							<div className="d-sub">
								<span className="d-sub-txt">{subtitle}</span>
							</div>
						</div>
					</div>

					<div className="d-acts">
						{inTrash ? (
							<>
								<button type="button" className="btn brand pill" onClick={() => void ctl.vault.restoreItem(item.id)}>
									<Icon name="restore" size={14} />
									<span>복원하기</span>
								</button>
								<button type="button" className="btn pill danger" onClick={() => ctl.vault.askDelete(item.id)}>
									<Icon name="trash" size={14} />
									<span>영구 삭제</span>
								</button>
							</>
						) : (
							<>
								{kind === 'cartridge' ? (
									supported && canFillNow ? (
										<button
											type="button"
											className={fillPrimary ? 'btn brand pill' : 'btn pill'}
											disabled={state.fill.busy}
											onClick={() => void ctl.fillSelectedFromDetail(item.id)}
										>
											<Icon name="fill" size={14} />
											<span>{compactFillLabel}</span>
										</button>
									) : supported && canAssistLorebook ? (
										<button
											type="button"
											className="btn brand pill"
											disabled={state.fill.busy}
											onClick={() => void ctl.mountLorebookPicker(item.id)}
										>
											<Icon name="fill" size={14} />
											<span>드롭다운 켜기</span>
										</button>
									) : (
										<button
											type="button"
											className="btn brand pill"
											disabled={!spec}
											onClick={() => void ctl.vault.copyAll(item.name, spec, fullItem)}
										>
											<Icon name={state.vaultUi.copiedKey === 'all' ? 'check' : 'copy'} size={14} />
											<span>{state.vaultUi.copiedKey === 'all' ? '전체 복사됨' : '전체 복사'}</span>
										</button>
									)
								) : (
									<>
										{state.layout !== 'window' && <button type="button" className="btn brand pill" onClick={() => void ctl.fillItem(item.id)}>
											<Icon name="fill" size={14} />
											<span>{kind === 'persona' ? '페르소나 채우기' : '노트 채우기'}</span>
										</button>}
										<button
											type="button"
											className="circ ghost"
											title="편집"
											aria-label="편집"
											onClick={() => void ctl.vault.openEditEditor(item.id)}
										>
											<Icon name="pencil" size={14} />
										</button>
									</>
								)}

								{kind !== 'cartridge' || (supported && canFillNow) ? (
									<button
										type="button"
										className={state.layout === 'window' ? 'btn brand pill' : 'btn pill'}
										disabled={kind === 'cartridge' && !spec}
										onClick={() => void ctl.vault.copyAll(item.name, spec, fullItem)}
									>
										<Icon name={state.vaultUi.copiedKey === 'all' ? 'check' : 'copy'} size={14} />
										<span>{state.vaultUi.copiedKey === 'all' ? '복사됨' : '전체 복사'}</span>
									</button>
								) : null}

								{kind === 'cartridge' ? (
									<button type="button" className="btn pill" title="카트리지 편집" onClick={() => ctl.cartEdit.open(item.id)}>
										<Icon name="pencil" size={14} />
										<span>편집</span>
									</button>
								) : null}

								<button
									type="button"
									className={`circ ghost${state.vaultUi.openMenu === 'detailMore' ? ' open' : ''}`}
									data-popover-trigger="detailMore"
									title="추가 작업"
									aria-label="추가 작업"
									aria-expanded={state.vaultUi.openMenu === 'detailMore'}
									onClick={() => ctl.vault.toggleHeaderMenu('detailMore')}
								>
									<Icon name="moreV" size={14} />
								</button>

								{state.vaultUi.openMenu === 'detailMore' ? (
									<div className="popover detail-pop" role="menu">
										{kind === 'cartridge' ? (
											<button
												type="button"
												className="pop-item"
												onClick={() => {
													ctl.vault.closeMenus();
													ctl.cartEdit.open(item.id);
												}}
											>
												<Icon name="pencil" size={14} />
												<span className="grow">편집</span>
											</button>
										) : null}
										<button type="button" className="pop-item" onClick={() => void ctl.vault.duplicateItem(item.id)}>
											<Icon name="duplicate" size={14} />
											<span className="grow">복제</span>
										</button>
										<button
											type="button"
											className="pop-item"
											onClick={() => void ctl.vault.setPinned(item.id, item.pinned !== true)}
										>
											<Icon name="pin" size={14} />
											<span className="grow">{item.pinned ? '고정 해제' : '맨 위에 고정'}</span>
										</button>
										{kind === 'cartridge' && supported ? (
											<>
												<button
													type="button"
													className="pop-item"
													onClick={() => {
														ctl.vault.closeMenus();
														void ctl.openPicker();
													}}
												>
													<Icon name="box" size={14} />
													<span className="grow">다른 카트리지 고르기</span>
												</button>
												<button
													type="button"
													className="pop-item"
													onClick={() => {
														ctl.vault.closeMenus();
														void ctl.openFill(item.id);
													}}
												>
													<Icon name="sliders" size={14} />
													<span className="grow">채우기 화면으로 열기</span>
												</button>
												<div className="pop-sep" />
											</>
										) : null}
										<button
											type="button"
											className="pop-item"
											onClick={() => void ctl.vault.openHistory(item.id)}
										>
											<Icon name="clock" size={14} />
											<span className="grow">항목 기록 보기</span>
										</button>
										<button type="button" className="pop-item" onClick={() => ctl.vault.startRename(item.id)}>
											<Icon name="pencil" size={14} />
											<span className="grow">이름 바꾸기</span>
										</button>
										{state.vaultFolders.length > 0 ? (
											<>
												<div className="pop-sep" />
												<div className="pop-hd">보관함 이동</div>
												{state.vaultFolders.map((folder) => (
													<button
														type="button"
														key={folder.id}
														className={`pop-item${(fullItem?.vaultId ?? DEFAULT_VAULT_ID) === folder.id ? ' sel' : ''}`}
														onClick={() => void ctl.vault.moveToVault(item.id, folder.id)}
													>
														<Icon name="folder" size={14} />
														<span className="grow">{folder.name}</span>
														{(fullItem?.vaultId ?? DEFAULT_VAULT_ID) === folder.id ? (
															<Icon name="check" size={12} />
														) : null}
													</button>
												))}
											</>
										) : null}
										<div className="pop-sep" />
										<button
											type="button"
											className="pop-item danger"
											onClick={() => void ctl.vault.trashItem(item.id)}
										>
											<Icon name="trash" size={14} />
											<span className="grow">휴지통으로 옮기기</span>
										</button>
									</div>
								) : null}
							</>
						)}
					</div>
				</div>
			</div>

			<div className="d-scroll">
				{state.layout === 'window' && !inTrash && <p className="fine">채우려면 작성 중인 웹 탭에서 Pluto 확장을 열어 주세요.</p>}
				{confirmingDelete ? (
					<div className="merge-banner">
						<span>이 항목을 영구 삭제할까요? 되돌릴 수 없어요.</span>
						<div className="d-acts">
							<button type="button" className="btn sm danger" onClick={() => void ctl.vault.confirmDelete()}>
								영구 삭제
							</button>
							<button type="button" className="btn sm" onClick={() => ctl.vault.cancelDelete()}>
								취소
							</button>
						</div>
					</div>
				) : null}

				{kind === 'cartridge' && supported && detailPlan && !inTrash ? <FillPlanCluster plan={detailPlan} state={state} ctl={ctl} /> : null}
				{kind === 'cartridge' && supported && state.page.inspection?.autoDetected && !inTrash ? (
					<AutoDetectPanel state={state} ctl={ctl} />
				) : null}

				{kind === 'persona' && persona ? (
					<fieldset className="cluster">
						<TextRow state={state} ctl={ctl} icon="user" label="페르소나 이름" copyKey="persona-name" text={persona.personaName} />
						{persona.appearance ? (
							<TextRow state={state} ctl={ctl} icon="text" label="외형" copyKey="persona-app" text={persona.appearance} />
						) : null}
						{persona.personality ? (
							<TextRow state={state} ctl={ctl} icon="sliders" label="성격 · 말투" copyKey="persona-pers" text={persona.personality} />
						) : null}
						{persona.background ? (
							<TextRow state={state} ctl={ctl} icon="box" label="배경 설정" copyKey="persona-bg" text={persona.background} />
						) : null}

						{persona.extra || (persona.tags && persona.tags.length > 0) ? (
							<div className="fcard">
								<span className="fi">
									<Icon name="tag" size={15} />
								</span>
								<span className="fg">
									<span className="fl">
										<span>기타 · 태그</span>
									</span>
									{persona.extra ? <span className="fv">{persona.extra}</span> : null}
									{persona.tags && persona.tags.length > 0 ? (
										<div className="tag-row">
											{persona.tags.map((tag) => (
												<span className="tag-chip sage" key={tag}>
													#{tag}
												</span>
											))}
										</div>
									) : null}
								</span>
							</div>
						) : null}
					</fieldset>
				) : null}

				{kind === 'usernote' && usernote ? (
					<fieldset className="cluster">
						<TextRow state={state} ctl={ctl} icon="note" label="노트 제목" copyKey="note-title" text={usernote.title || item.name} />

						<div className="fcard">
							<span className="fi">
								<Icon name="tag" size={15} />
							</span>
							<span className="fg">
								<span className="fl">
									<span>적용 조건</span>
								</span>
								<div className="tag-row">
									<span className={`tag-chip ${usernote.applyScope === 'keyword' ? 'sand' : 'accent'}`}>
										{usernote.applyScope === 'keyword' ? '키워드 조건' : '항상 적용'}
									</span>
									{(usernote.keywords ?? []).map((kw) => (
										<span className="tag-chip" key={kw}>
											#{kw}
										</span>
									))}
								</div>
							</span>
						</div>

						<TextRow state={state} ctl={ctl} icon="text" label="노트 본문" copyKey="note-body" text={usernote.content} open />
					</fieldset>
				) : null}

				{kind === 'cartridge' ? <CartridgeFields state={state} ctl={ctl} item={item} fullItem={fullItem} /> : null}

				{!inTrash ? (
					<WebsitesAndActivity state={state} ctl={ctl} fullItem={fullItem} fallbackItem={item} />
				) : null}

				<NudgeRow nudge={state.nudge} ctl={ctl} />
				<div className="detail-guard">
					<Guard />
				</div>
			</div>
			{state.vaultUi.toast ? (
				<div className="ce-toast" role="status">
					<Icon name="check" size={14} />
					<span>{state.vaultUi.toast}</span>
				</div>
			) : null}
			{state.vaultUi.cartEditor?.id === item.id ? <CartridgeEditor state={state} ctl={ctl} /> : null}
		</div>
	);
}
