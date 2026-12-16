/**
 * Two-pane workspace shell (Popup two-pane / Side Panel single-pane).
 * Hookless so headless Vitest uiHarness expands every element without DOM mounting.
 */
import type { ReactNode } from 'react';
import {
	TRASH_VAULT_ID,
	itemKind,
	type CartridgeSource,
	type LocalCartridgeSummary,
	type VaultItemKind,
} from '../../localVault';
import { formatChars } from '../format';
import {
	countByVault,
	pageContent,
	pageSupported,
	vaultLabel,
	visibleCartridges,
	type UiState,
	type VaultSort,
	type VaultTypeFilter,
} from '../state';
import { Icon, type IconName } from './Icon';
import { PlutoMark, type ScreenProps } from './parts';
import { WindowShell } from './WindowShell';

const PLATFORM_LABELS: Readonly<Record<CartridgeSource, string>> = {
	split: '스플릿',
	unknown: '자동 감지',
};

export function platformLabel(source: CartridgeSource | undefined): string {
	return PLATFORM_LABELS[source ?? 'unknown'] ?? '로컬';
}

export function itemIconSpec(kind: VaultItemKind): { icon: IconName; color: 'coral' | 'sage' | 'sand' } {
	if (kind === 'persona') return { icon: 'user', color: 'sage' };
	if (kind === 'usernote') return { icon: 'note', color: 'sand' };
	return { icon: 'box', color: 'coral' };
}

function typeLabel(filter: VaultTypeFilter): string {
	if (filter === 'cartridge') return '캐릭터 카트리지';
	if (filter === 'persona') return '프로필 페르소나';
	if (filter === 'usernote') return '유저 노트';
	return '전체';
}

function sortLabel(sort: VaultSort): string {
	if (sort === 'name') return '이름순';
	if (sort === 'oldest') return '오래된순';
	return '최근순';
}

/** "입력칸 5개 · 로어북 8개" or "입력칸 5개 중 2칸에 1,234자 · 로어북 8개". */
export function pageSummaryLine(state: UiState): string {
	const inspection = state.page.inspection;
	const content = pageContent(state);
	const read =
		inspection?.fields.filter((field) => field.presentInDom && field.kind !== 'lorebook' && field.kind !== 'collection').length ?? 0;
	const parts: string[] = [];
	if (inspection?.lorebook?.supported) parts.push(`로어북 ${inspection.lorebook.count}개`);
	for (const col of inspection?.collections ?? []) {
		if (col.supported && col.count > 0) parts.push(`${col.label} ${col.count}개`);
	}
	const extra = parts.length > 0 ? ` · ${parts.join(' · ')}` : '';
	if (content.fields === 0) return extra ? `입력칸 ${read}개${extra}` : `입력칸 ${read}개를 읽었어요`;
	const total = Math.max(read, content.fields);
	const boxes = `입력칸 ${total}개 중 ${content.fields}칸에 ${formatChars(content.chars)}자`;
	return extra ? `${boxes}${extra}` : `${boxes}가 있어요`;
}

export function pageHasContent(state: UiState): boolean {
	const inspection = state.page.inspection;
	const lorebook = inspection?.lorebook?.supported ? inspection.lorebook.count : 0;
	const cols = (inspection?.collections ?? []).reduce((sum, col) => sum + (col.supported ? col.count : 0), 0);
	return pageContent(state).fields > 0 || lorebook > 0 || cols > 0;
}

function rowSubtitle(item: LocalCartridgeSummary): string {
	const kind = itemKind(item);
	if (kind === 'persona') {
		return item.shortDescription.trim() || '프로필 페르소나';
	}
	if (kind === 'usernote') {
		if (item.applyScope === 'keyword' && item.keywords?.length) {
			return item.keywords.map((kw) => `#${kw}`).join(' ');
		}
		return item.shortDescription.trim() || '항상 적용';
	}
	return item.shortDescription.trim() || (item.sourcePlatform !== 'unknown' ? platformLabel(item.sourcePlatform) : '캐릭터 카트리지');
}

function TopBar({ state, ctl }: ScreenProps) {
	const { vaultUi, account, layout, vault, vaultFolders } = state;
	const { openMenu, vaultFilter, query, creatingVault, newVaultName } = vaultUi;
	const supported = pageSupported(state);
	const currentVaultTitle = vaultLabel(vaultFilter, vaultFolders);

	return (
		<header className="topbar">
			<button
				type="button"
				className={`circ ghost${openMenu === 'drawer' ? ' open' : ''}`}
				data-popover-trigger="drawer"
				title="탐색 서랍"
				aria-label="탐색 서랍"
				aria-expanded={openMenu === 'drawer'}
				onClick={() => ctl.vault.toggleHeaderMenu('drawer')}
			>
				<Icon name="menu" size={15} />
			</button>

			<button
				type="button"
				className={`scope-pill${vaultFilter !== 'all' ? ' active' : ''}${openMenu === 'vault' ? ' open' : ''}`}
				data-popover-trigger="vault"
				aria-label="보관함 선택"
				aria-expanded={openMenu === 'vault'}
				onClick={() => ctl.vault.toggleHeaderMenu('vault')}
			>
				{vaultFilter === 'all' ? (
					<PlutoMark />
				) : vaultFilter === TRASH_VAULT_ID ? (
					<Icon name="trash" size={14} />
				) : (
					<Icon name="folder" size={14} />
				)}
				<span className="txt">{currentVaultTitle}</span>
				<Icon name="chevD" size={12} />
			</button>

			<span className="searchbar">
				<Icon name="search" size={14} />
				<input
					placeholder={`${currentVaultTitle}에서 검색...`}
					aria-label="보관함 검색"
					value={query}
					onChange={(event) => ctl.vault.setQuery(event.currentTarget.value)}
				/>
				{query ? (
					<button type="button" className="search-clr" aria-label="검색 지우기" onClick={() => ctl.vault.setQuery('')}>
						<Icon name="x" size={12} />
					</button>
				) : null}
			</span>

			<button
				type="button"
				className={`circ plus${openMenu === 'quick' ? ' open' : ''}`}
				data-popover-trigger="quick"
				title="새 항목 만들기"
				aria-label="빠른 작업 · 새 항목 만들기"
				aria-expanded={openMenu === 'quick'}
				onClick={() => ctl.vault.toggleHeaderMenu('quick')}
			>
				<Icon name="plus" size={15} />
			</button>

			{openMenu === 'drawer' ? (
				<div className="popover drawer" role="menu">
					<div className="pop-user">
						<span className="u-ico">
							<PlutoMark />
						</span>
						<span className="grow">
							<span className="u-t">{account.connected ? 'Pluto 계정 연결됨' : '계정 없이 사용 중'}</span>
							<span className="u-s">{account.connected ? `확장 키 ${account.keyPreview}` : '이 브라우저에만 저장됨'}</span>
						</span>
					</div>
					<div className="pop-sep" />
					<button
						type="button"
						className="pop-item"
						onClick={() => {
							ctl.vault.closeMenus();
							ctl.go('vault');
						}}
					>
						<Icon name="vaultAll" size={15} />
						<span className="grow">전체 항목 보기</span>
						<span className="cnt">{countByVault(vault, 'all')}</span>
					</button>
					<button
						type="button"
						className="pop-item"
						disabled={vault.length === 0}
						onClick={() => void ctl.vault.exportJson()}
					>
						<Icon name="export" size={15} />
						<span className="grow">JSON 내보내기</span>
					</button>
					<label className="pop-item" role="button" tabIndex={0} onKeyDown={event => {
						if (event.key === 'Enter' || event.key === ' ') {
							event.preventDefault();
							event.currentTarget.querySelector('input')?.click();
						}
					}}>
						<Icon name="fileIn" size={15} />
						<span className="grow">JSON 가져오기</span>
						<input
							type="file"
							accept="application/json,.json"
							hidden
							onChange={(event) => {
								const file = event.currentTarget.files?.[0];
								event.currentTarget.value = '';
								ctl.vault.closeMenus();
								if (file) void file.text().then((text) => ctl.vault.importJson(text));
							}}
						/>
					</label>
					<div className="pop-sep" />
					<button
						type="button"
						className="pop-item"
						onClick={() => {
							ctl.vault.closeMenus();
							void ctl.exportAutoDetectMappings();
						}}
					>
						<Icon name="export" size={15} />
						<span className="grow">폼 매핑 내보내기</span>
					</button>
					<label className="pop-item" role="button" tabIndex={0} onKeyDown={event => {
						if (event.key === 'Enter' || event.key === ' ') {
							event.preventDefault();
							event.currentTarget.querySelector('input')?.click();
						}
					}}>
						<Icon name="fileIn" size={15} />
						<span className="grow">폼 매핑 가져오기</span>
						<input
							type="file"
							accept="application/json,.json"
							hidden
							onChange={(event) => {
								const file = event.currentTarget.files?.[0];
								event.currentTarget.value = '';
								ctl.vault.closeMenus();
								if (file) void file.text().then((text) => ctl.importAutoDetectMappings(text));
							}}
						/>
					</label>
					{layout === 'popup' ? (
						<button
							type="button"
							className="pop-item"
							onClick={() => {
								ctl.vault.closeMenus();
								ctl.pin();
							}}
						>
							<Icon name="panel" size={15} />
							<span className="grow">사이드 패널에 고정</span>
						</button>
					) : null}
					{layout !== 'window' ? (
						<button
							type="button"
							className="pop-item"
							onClick={() => {
								ctl.vault.closeMenus();
								ctl.openLargerWindow();
							}}
						>
							<Icon name="external" size={15} />
							<span className="grow">넓은 화면으로 열기</span>
						</button>
					) : null}
					<div className="pop-sep" />
					<button type="button" className="pop-item" onClick={() => ctl.inline.openSettings()}>
						<Icon name="sliders" size={15} />
						<span className="grow">칸 옆 아이콘</span>
						<Icon name="chevR" size={14} />
					</button>
					<button
						type="button"
						className="pop-item"
						onClick={() => {
							ctl.vault.closeMenus();
							ctl.openAccount();
						}}
					>
						<Icon name="user" size={15} />
						<span className="grow">계정 및 동기화</span>
						<Icon name="chevR" size={14} />
					</button>
				</div>
			) : null}

			{openMenu === 'vault' ? (
				<div className="popover vault" role="menu">
					<button
						type="button"
						className={`pop-item two${vaultFilter === 'all' ? ' sel' : ''}`}
						onClick={() => ctl.vault.setVaultFilter('all')}
					>
						<span className="pop-badge coral">
							<PlutoMark />
						</span>
						<span className="grow">
							<span className="p-t">전체 항목</span>
							<span className="p-s">{countByVault(vault, 'all')}개 항목</span>
						</span>
						{vaultFilter === 'all' ? <Icon name="check" size={14} /> : null}
					</button>

					<div className="pop-sep" />

					{vaultFolders.map((folder) => {
						const cnt = countByVault(vault, folder.id);
						const active = vaultFilter === folder.id;
						return (
							<button
								type="button"
								key={folder.id}
								className={`pop-item two${active ? ' sel' : ''}`}
								onClick={() => ctl.vault.setVaultFilter(folder.id)}
							>
								<span className={`pop-badge ${folder.color}`}>
									<Icon name="folder" size={15} />
								</span>
								<span className="grow">
									<span className="p-t">{folder.name}</span>
									<span className="p-s">{cnt}개 항목</span>
								</span>
								{active ? <Icon name="check" size={14} /> : null}
							</button>
						);
					})}

					<div className="pop-sep" />

					<button
						type="button"
						className={`pop-item two${vaultFilter === TRASH_VAULT_ID ? ' sel' : ''}`}
						onClick={() => ctl.vault.setVaultFilter(TRASH_VAULT_ID)}
					>
						<span className="pop-badge slate">
							<Icon name="trash" size={15} />
						</span>
						<span className="grow">
							<span className="p-t">휴지통</span>
							<span className="p-s">{countByVault(vault, TRASH_VAULT_ID)}개 항목</span>
						</span>
						{vaultFilter === TRASH_VAULT_ID ? <Icon name="check" size={14} /> : null}
					</button>

					<div className="pop-foot">
						{creatingVault ? (
							<div className="vault-new-row">
								<input
									className="kw-inp"
									placeholder="새 보관함 이름"
									aria-label="새 보관함 이름"
									value={newVaultName}
									maxLength={48}
									onChange={(event) => ctl.vault.setNewVaultName(event.currentTarget.value)}
									onKeyDown={(event) => {
										if (event.key === 'Enter') void ctl.vault.commitCreateVault();
										if (event.key === 'Escape') ctl.vault.cancelCreateVault();
									}}
								/>
								<button type="button" className="btn sm brand" onClick={() => void ctl.vault.commitCreateVault()}>
									보관함 추가
								</button>
								<button type="button" className="btn sm" onClick={() => ctl.vault.cancelCreateVault()}>
									취소
								</button>
							</div>
						) : (
							<button type="button" className="pop-foot-btn" onClick={() => ctl.vault.startCreateVault()}>
								+ 새 보관함 만들기
							</button>
						)}
					</div>
				</div>
			) : null}

			{openMenu === 'quick' ? (
				<div className="popover quick" role="menu">
					{supported ? (
						<>
							<button
								type="button"
								className="pop-item"
								onClick={() => {
									ctl.vault.closeMenus();
									void ctl.openSave();
								}}
							>
								<span className="pop-badge coral">
									<Icon name="save" size={14} />
								</span>
								<span className="grow">현재 페이지 카트리지 담기</span>
							</button>
							<button
								type="button"
								className="pop-item"
								onClick={() => {
									ctl.vault.closeMenus();
									void ctl.openPicker();
								}}
							>
								<span className="pop-badge coral">
									<Icon name="fill" size={14} />
								</span>
								<span className="grow">카트리지 골라 채우기</span>
							</button>
							<div className="pop-sep" />
						</>
					) : null}
					<button type="button" className="pop-item" onClick={() => ctl.vault.openCreateEditor('persona')}>
						<span className="pop-badge sage">
							<Icon name="user" size={14} />
						</span>
						<span className="grow">새 프로필 페르소나</span>
					</button>
					<button type="button" className="pop-item" onClick={() => ctl.vault.openCreateEditor('usernote')}>
						<span className="pop-badge sand">
							<Icon name="note" size={14} />
						</span>
						<span className="grow">새 유저 노트</span>
					</button>
					<div className="pop-sep" />
					<label className="pop-item" role="button" tabIndex={0} onKeyDown={event => {
						if (event.key === 'Enter' || event.key === ' ') {
							event.preventDefault();
							event.currentTarget.querySelector('input')?.click();
						}
					}}>
						<span className="pop-badge slate">
							<Icon name="fileIn" size={14} />
						</span>
						<span className="grow">JSON 파일 불러오기</span>
						<input
							type="file"
							accept="application/json,.json"
							hidden
							onChange={(event) => {
								const file = event.currentTarget.files?.[0];
								event.currentTarget.value = '';
								ctl.vault.closeMenus();
								if (file) void file.text().then((text) => ctl.vault.importJson(text));
							}}
						/>
					</label>
					<button
						type="button"
						className="pop-item"
						disabled={vault.length === 0}
						onClick={() => void ctl.vault.exportJson()}
					>
						<span className="pop-badge sand">
							<Icon name="export" size={14} />
						</span>
						<span className="grow">JSON 내보내기</span>
					</button>
				</div>
			) : null}
		</header>
	);
}

function VaultListItem({ item, state, ctl }: ScreenProps & { item: LocalCartridgeSummary }) {
	const ui = state.vaultUi;
	const kind = itemKind(item);
	const ico = itemIconSpec(kind);

	if (ui.renamingId === item.id) {
		return (
			<div className="vitem rename-row">
				<span className={`item-ico ${ico.color}`} aria-hidden="true">
					<Icon name={ico.icon} size={15} />
				</span>
				<input
					className="rename"
					aria-label="새 이름"
					value={ui.renameDraft}
					maxLength={80}
					autoFocus
					onFocus={(event) => event.currentTarget.select()}
					onChange={(event) => ctl.vault.setRenameDraft(event.currentTarget.value)}
					onKeyDown={(event) => {
						if (event.key === 'Enter') void ctl.vault.commitRename();
						if (event.key === 'Escape') ctl.vault.cancelRename();
					}}
				/>
				<button type="button" className="btn sm" onClick={() => void ctl.vault.commitRename()}>
					저장
				</button>
				<button type="button" className="tlink" onClick={() => ctl.vault.cancelRename()}>
					취소
				</button>
			</div>
		);
	}

	const selected = item.id === ui.selectedId;
	const bulkSelected = ui.bulkIds.includes(item.id);
	const confirming = ui.confirmDeleteId === item.id;
	const menuOpen = ui.menuId === item.id;
	const inTrash = ui.vaultFilter === TRASH_VAULT_ID;
	const busy =
		state.account.busy ||
		(state.fill.busy && state.fill.cartridge?.id === item.id) ||
		(state.save.busy && state.save.mergeInto?.id === item.id) ||
		Boolean(ui.editor?.busy && ui.editor.id === item.id);

	return (
		<div className="vitem">
			<div className={`vrow${selected ? ' sel' : ''}${busy ? ' is-busy' : ''}`}>
				{ui.bulkMode ? (
					<button
						type="button"
						className={`chk${bulkSelected ? ' on' : ''}`}
						aria-label={`${item.name} 선택`}
						onClick={() => ctl.vault.toggleBulkId(item.id)}
					>
						{bulkSelected ? <Icon name="check" size={12} /> : null}
					</button>
				) : null}
				<button type="button" className="vrow-hit" onClick={() => void ctl.vault.select(item.id)}>
					<span className={`item-ico ${ico.color}`} aria-hidden="true">
						<Icon name={ico.icon} size={15} />
					</span>
					<span className="info">
						<span className="nm-line">
							<span className="nm">{item.name}</span>
							{item.pinned ? (
								<span className="pin-mark" title="맨 위에 고정됨">
									<Icon name="pin" size={12} />
								</span>
							) : null}
						</span>
						<span className="meta">{rowSubtitle(item)}</span>
					</span>
				</button>
				{!ui.bulkMode ? (
					<button
						type="button"
						className="vrow-more"
						data-row-menu-trigger={item.id}
						aria-label={`${item.name} 메뉴`}
						aria-expanded={menuOpen}
						onClick={() => ctl.vault.toggleMenu(item.id)}
					>
						<Icon name="more" size={14} />
					</button>
				) : null}
			</div>

			{menuOpen ? (
				<div className="r-acts">
					{inTrash ? (
						<>
							<button type="button" className="tlink strong" onClick={() => void ctl.vault.restoreItem(item.id)}>
								복원
							</button>
							<button type="button" className="tlink" onClick={() => ctl.vault.askDelete(item.id)}>
								영구 삭제
							</button>
						</>
					) : (
						<>
							<button type="button" className="tlink strong" onClick={() => ctl.vault.startRename(item.id)}>
								이름 바꾸기
							</button>
							{kind === 'cartridge' && pageSupported(state) ? (
								<button type="button" className="tlink strong" onClick={() => void ctl.openFill(item.id)}>
									여기에 채우기
								</button>
							) : kind !== 'cartridge' && state.layout !== 'window' ? (
								<button type="button" className="tlink strong" onClick={() => void ctl.fillItem(item.id)}>
									채우기
								</button>
							) : null}
							<button type="button" className="tlink" onClick={() => void ctl.vault.trashItem(item.id)}>
								휴지통으로
							</button>
						</>
					)}
				</div>
			) : null}

			{confirming ? (
				<div className="r-acts">
					<span className="ask">영구 삭제할까요? 되돌릴 수 없어요.</span>
					<button type="button" className="tlink strong" onClick={() => void ctl.vault.confirmDelete()}>
						삭제
					</button>
					<button type="button" className="tlink" onClick={() => ctl.vault.cancelDelete()}>
						취소
					</button>
				</div>
			) : null}
		</div>
	);
}

export function LeftVaultPane({ state, ctl }: ScreenProps) {
	const ui = state.vaultUi;
	const items = visibleCartridges(state.vault, ui);
	const inTrash = ui.vaultFilter === TRASH_VAULT_ID;

	return (
		<aside className="pane-list" aria-label="보관함 항목 목록"
			inert={state.layout === 'panel' && state.screen === 'vault' && Boolean(ui.panelDetailOpen || ui.editor || ui.cartEditor || ui.historyOpen)}>
			<div className="list-tools">
				{ui.bulkMode ? (
					<div className="bulk-bar">
						<span className="cnt">{ui.bulkIds.length}개 선택됨</span>
						<div className="bulk-acts">
							<button
								type="button"
								className="chip-btn danger"
								disabled={ui.bulkIds.length === 0}
								onClick={() => void ctl.vault.deleteBulkSelected()}
							>
								{inTrash ? '선택 영구 삭제' : '선택 휴지통으로'}
							</button>
							<button type="button" className="chip-btn" onClick={() => ctl.vault.toggleBulkMode()}>
								취소
							</button>
						</div>
					</div>
				) : (
					<div className="filter-row">
						<div className="filter-pills">
							<span className={`fpill-wrap${ui.typeFilter !== 'all' ? ' active' : ''}`}>
								<button
									type="button"
									className="fpill"
									data-popover-trigger="type"
									aria-label="종류 필터"
									aria-expanded={ui.openMenu === 'type'}
									onClick={() => ctl.vault.toggleHeaderMenu('type')}
								>
									<span>
										{typeLabel(ui.typeFilter)} ({items.length})
									</span>
								</button>
								{ui.typeFilter !== 'all' ? (
									<button
										type="button"
										className="fpill-x"
										aria-label="종류 필터 해제"
										onClick={() => ctl.vault.setTypeFilter('all')}
									>
										<Icon name="x" size={12} />
									</button>
								) : null}
							</span>

							<span className={`fpill-wrap${ui.sort !== 'recent' ? ' active' : ''}`}>
								<button
									type="button"
									className="fpill"
									data-popover-trigger="sort"
									aria-label="정렬 기준"
									aria-expanded={ui.openMenu === 'sort'}
									onClick={() => ctl.vault.toggleHeaderMenu('sort')}
								>
									<span>{sortLabel(ui.sort)}</span>
								</button>
							</span>
						</div>

						<button
							type="button"
							className={`bulk-btn${state.layout === 'window' ? ' win' : ''}`}
							title="선택 모드"
							aria-label="선택 모드"
							disabled={items.length === 0}
							onClick={() => ctl.vault.toggleBulkMode()}
						>
							<Icon name="chevDD" size={14} />
							{state.layout === 'window' ? <span>선택 모드</span> : null}
						</button>
					</div>
				)}

				{ui.openMenu === 'type' ? (
					<div className="popover list-pop" role="menu">
						<div className="pop-hd">종류별 보기</div>
						{(
							[
								['all', '전체'],
								['cartridge', '캐릭터 카트리지'],
								['persona', '프로필 페르소나'],
								['usernote', '유저 노트'],
							] as Array<[VaultTypeFilter, string]>
						).map(([id, text]) => (
							<button
								type="button"
								key={id}
								className={`pop-item${ui.typeFilter === id ? ' sel' : ''}`}
								onClick={() => ctl.vault.setTypeFilter(id)}
							>
								<span className="grow">{text}</span>
								{ui.typeFilter === id ? <Icon name="check" size={12} /> : null}
							</button>
						))}
					</div>
				) : null}

				{ui.openMenu === 'sort' ? (
					<div className="popover list-pop" role="menu">
						<div className="pop-hd">정렬 기준</div>
						{(
							[
								['recent', '최근순'],
								['name', '이름순'],
								['oldest', '오래된순'],
							] as Array<[VaultSort, string]>
						).map(([id, text]) => (
							<button
								type="button"
								key={id}
								className={`pop-item${ui.sort === id ? ' sel' : ''}`}
								onClick={() => ctl.vault.setSort(id)}
							>
								<span className="grow">{text}</span>
								{ui.sort === id ? <Icon name="check" size={12} /> : null}
							</button>
						))}
					</div>
				) : null}
			</div>

			{ui.message ? <div className="list-msg">{ui.message}</div> : null}

			<div className="list-scroll">
				{items.length > 0 ? (
					items.map((item) => <VaultListItem key={item.id} item={item} state={state} ctl={ctl} />)
				) : state.account.busy ? (
					<div className="skel-list" role="status" aria-label="보관함 불러오는 중">
						{[0, 1, 2, 3].map((idx) => (
							<div key={idx} className="skel-row">
								<span className="skel-ico" aria-hidden="true" />
								<span className="skel-lines">
									<span className={`skel-bar ${idx % 2 === 0 ? 'w72' : 'w58'}`} />
									<span className="skel-bar w44" />
								</span>
							</div>
						))}
					</div>
				) : (
					<p className="fine" style={{ padding: '14px 12px' }}>
						{inTrash && !countByVault(state.vault, TRASH_VAULT_ID)
							? '휴지통이 비어 있어요.'
							: ui.query.trim() || ui.typeFilter !== 'all'
								? '조건에 맞는 항목이 없어요.'
								: '캐릭터 작성 페이지에서 칸 옆 행성 아이콘을 눌러 저장해 보세요.'}
						{(ui.query.trim() || ui.typeFilter !== 'all') && (
							<button type="button" className="tlink strong" onClick={() => {
								ctl.vault.setQuery('');
								ctl.vault.setTypeFilter('all');
							}}>검색과 필터 해제</button>
						)}
					</p>
				)}
			</div>
		</aside>
	);
}

/** Reads the page again; shown on every page, since a page the panel did not recognise may show its form later. */
function RereadButton({ ctl }: Pick<ScreenProps, 'ctl'>) {
	return (
		<button type="button" className="ib" title="다시 읽기" aria-label="다시 읽기" onClick={() => void ctl.refreshPage()}>
			<Icon name="refresh" size={14} />
		</button>
	);
}

export function WorkspaceShell({ state, ctl, children }: ScreenProps & { children: ReactNode }) {
	if (state.layout === 'window') {
		return <WindowShell state={state} ctl={ctl}>{children}</WindowShell>;
	}
	const inspection = state.page.inspection;
	const supported = pageSupported(state);
	const hasContent = supported && pageHasContent(state);
	const saveAsPrimary = hasContent;
	const { account, layout } = state;

	return (
		<div className="screen">
			<TopBar state={state} ctl={ctl} />
			{supported ? (
				<div className="ctx-bar">
					<div className="ctx-left">
						<span className="live-dot" aria-hidden="true" />
						<span className="ctx-site">{inspection?.platformDisplayName}</span>
						<span className="ctx-tab">
							· {inspection?.autoDetected ? '자동 감지 · 확인 필요' : (inspection?.activeTabLabel ?? '제작')}
						</span>
						<span className="ctx-stat">· {pageSummaryLine(state)}</span>
					</div>
					<div className="ctx-acts">
						{state.screen !== 'save' ? (
							<button
								type="button"
								className={`ctx-save${saveAsPrimary ? ' primary' : ''}`}
								onClick={() => void ctl.openSave()}
							>
								<Icon name="save" size={12} />
								<span>이 페이지 저장</span>
							</button>
						) : null}
						<RereadButton ctl={ctl} />
						<button type="button" className="ib" title="계정" aria-label="계정" onClick={() => ctl.openAccount()}>
							<span className={`avatar${account.connected ? ' on' : ''}`}>
								<Icon name="user" size={12} />
							</span>
						</button>
						{layout === 'popup' ? (
							<>
								<button type="button" className="ib" title="사이드 패널에 고정" aria-label="사이드 패널에 고정" onClick={() => ctl.pin()}>
									<Icon name="panel" size={14} />
								</button>
								<button type="button" className="ib" title="넓은 화면으로 열기" aria-label="넓은 화면으로 열기" onClick={() => ctl.openLargerWindow()}>
									<Icon name="external" size={14} />
								</button>
							</>
						) : null}
					</div>
				</div>
			) : (
				<div className="ctx-bar">
					<div className="ctx-left">
						<span className="live-dot off" aria-hidden="true" />
						<span className="ctx-stat">
							{layout === 'panel' && state.page.error
								? '탭을 읽으려면 툴바의 Pluto 아이콘을 눌러 주세요'
								: '페르소나 · 유저 노트 채우기와 복사는 모든 웹에서 쓸 수 있어요'}
						</span>
					</div>
					<div className="ctx-acts">
						<RereadButton ctl={ctl} />
						<button type="button" className="ib" title="계정" aria-label="계정" onClick={() => ctl.openAccount()}>
							<span className={`avatar${account.connected ? ' on' : ''}`}>
								<Icon name="user" size={12} />
							</span>
						</button>
						{layout === 'popup' ? (
							<>
								<button type="button" className="ib" title="사이드 패널에 고정" aria-label="사이드 패널에 고정" onClick={() => ctl.pin()}>
									<Icon name="panel" size={14} />
								</button>
								<button type="button" className="ib" title="넓은 화면으로 열기" aria-label="넓은 화면으로 열기" onClick={() => ctl.openLargerWindow()}>
									<Icon name="external" size={14} />
								</button>
							</>
						) : null}
					</div>
				</div>
			)}

			<div className="split">
				<LeftVaultPane state={state} ctl={ctl} />
				<main className="pane-detail">{children}</main>
			</div>
		</div>
	);
}
