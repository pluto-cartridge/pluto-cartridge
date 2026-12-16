/**
 * 3-pane Larger Window (`popup.html?view=window`) desktop workspace:
 * left Vault rail + JSON backup/account footer, wide search + quick create bar,
 * middle item list, and right detail pane. Hookless for uiHarness SSR expansion.
 */
import type { ReactNode } from 'react';
import { TRASH_VAULT_ID } from '../../localVault';
import { formatBytes } from '../format';
import { countByVault, vaultLabel } from '../state';
import { Icon } from './Icon';
import { PlutoMark, type ScreenProps } from './parts';
import { LeftVaultPane } from './WorkspaceShell';

export function WindowShell({ state, ctl, children }: ScreenProps & { children: ReactNode }) {
	const { vault, vaultFolders, vaultUi, account } = state;
	const { vaultFilter, query, creatingVault, newVaultName } = vaultUi;
	const bytes = vault.reduce((sum, item) => sum + item.bytes, 0);
	const currentVaultTitle = vaultLabel(vaultFilter, vaultFolders);

	return (
		<div className="screen win-shell">
			<aside className="win-rail" aria-label="보관함 및 동기화 메뉴">
				<div className="win-brand">
					<PlutoMark />
					<span>Pluto Cartridge</span>
				</div>

				<nav className="win-nav" aria-label="보관함 목록">
					<div className="win-sec">
						<span>보관함</span>
						<button
							type="button"
							className="win-sec-btn"
							title="새 보관함 만들기"
							aria-label="새 보관함 만들기"
							onClick={() => ctl.vault.startCreateVault()}
						>
							<Icon name="plus" size={14} />
						</button>
					</div>

					{creatingVault ? (
						<div className="vault-new-row" style={{ padding: '0 6px 6px' }}>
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
								추가
							</button>
						</div>
					) : null}

					<button
						type="button"
						className={`pop-item${vaultFilter === 'all' ? ' sel' : ''}`}
						onClick={() => ctl.vault.setVaultFilter('all')}
					>
						<span className="pop-badge coral">
							<PlutoMark />
						</span>
						<span className="grow">전체 항목</span>
						<span className="cnt">{countByVault(vault, 'all')}</span>
					</button>

					{vaultFolders.map((folder) => (
						<button
							type="button"
							key={folder.id}
							className={`pop-item${vaultFilter === folder.id ? ' sel' : ''}`}
							onClick={() => ctl.vault.setVaultFilter(folder.id)}
						>
							<span className={`pop-badge ${folder.color}`}>
								<Icon name="folder" size={14} />
							</span>
							<span className="grow">{folder.name}</span>
							<span className="cnt">{countByVault(vault, folder.id)}</span>
						</button>
					))}

					<div className="pop-sep" />

					<button
						type="button"
						className={`pop-item${vaultFilter === TRASH_VAULT_ID ? ' sel' : ''}`}
						onClick={() => ctl.vault.setVaultFilter(TRASH_VAULT_ID)}
					>
						<span className="pop-badge slate">
							<Icon name="trash" size={14} />
						</span>
						<span className="grow">휴지통</span>
						<span className="cnt">{countByVault(vault, TRASH_VAULT_ID)}</span>
					</button>
				</nav>

				<footer className="win-rail-ft">
					<button
						type="button"
						className="pop-item"
						disabled={vault.length === 0}
						onClick={() => void ctl.vault.exportJson()}
					>
						<Icon name="export" size={14} />
						<span className="grow">JSON 내보내기</span>
					</button>
					<label className="pop-item" role="button" tabIndex={0} onKeyDown={event => {
						if (event.key === 'Enter' || event.key === ' ') {
							event.preventDefault();
							event.currentTarget.querySelector('input')?.click();
						}
					}}>
						<Icon name="fileIn" size={14} />
						<span className="grow">JSON 가져오기</span>
						<input
							type="file"
							accept="application/json,.json"
							hidden
							onChange={(event) => {
								const file = event.currentTarget.files?.[0];
								event.currentTarget.value = '';
								if (file) void file.text().then((text) => ctl.vault.importJson(text));
							}}
						/>
					</label>

					<div className="pop-sep" />

					<button type="button" className="win-acc-btn" onClick={() => ctl.openAccount()}>
						<span className={`avatar${account.connected ? ' on' : ''}`}>
							<Icon name="user" size={12} />
						</span>
						<span className="grow">
							<span className="u-t">{account.connected ? 'Pluto 계정 연결됨' : '계정 없이 사용 중'}</span>
							<span className="u-s">
								{formatBytes(bytes)} · {countByVault(vault, 'all')}개 항목
							</span>
						</span>
						<Icon name="chevR" size={14} />
					</button>
				</footer>
			</aside>

			<div className="win-main">
				<header className="win-topbar">
					<label className="searchbar" aria-label="보관함 검색">
						<Icon name="search" size={14} />
						<input
							type="search"
							placeholder={`${currentVaultTitle}에서 검색...`}
							value={query}
							onChange={(event) => ctl.vault.setQuery(event.currentTarget.value)}
						/>
						{query ? (
							<button
								type="button"
								className="search-clr"
								aria-label="검색어 지우기"
								onClick={() => ctl.vault.setQuery('')}
							>
								<Icon name="x" size={12} />
							</button>
						) : null}
					</label>

					<div className="ctx-acts">
						<button type="button" className="btn pill" onClick={() => ctl.vault.openCreateEditor('persona')}>
							<Icon name="user" size={14} />
							<span>새 페르소나</span>
						</button>
						<button type="button" className="btn pill" onClick={() => ctl.vault.openCreateEditor('usernote')}>
							<Icon name="note" size={14} />
							<span>새 유저 노트</span>
						</button>
					</div>
				</header>

				<div className="win-split">
					<LeftVaultPane state={state} ctl={ctl} />
					<main className="pane-detail win-detail">{children}</main>
				</div>
			</div>
		</div>
	);
}
