/**
 * State 3 Save/Create preview: top dismiss + source pill + right Save CTA,
 * large focus-ring Title card, merge banner, and stacked detail field cards.
 */
import { lorebookChars } from '../../lorebookBridge';
import { formatChars } from '../format';
import { pageCollections, pageContent, pageLorebook } from '../state';
import { AutoDetectPanel } from './AutoDetectPanel';
import { Icon } from './Icon';
import { type ScreenProps } from './parts';
import { WorkspaceShell } from './WorkspaceShell';

function LorebookRow({ state, ctl }: ScreenProps) {
	const { entries } = pageLorebook(state);
	const open = state.save.lorebookOpen;
	return (
		<div className="fcard">
			<span className="fi">
				<Icon name="box" size={15} />
			</span>
			<span className="fg">
				<button type="button" className="fit-btn" aria-expanded={open} onClick={() => ctl.toggleSaveLorebook()}>
					<span>
						로어북 {entries.length}개
						<span style={{ fontWeight: 400, color: 'var(--text-3)', marginLeft: 6 }}>
							{formatChars(lorebookChars(entries))}자
						</span>
					</span>
					<span className="chev">
						<Icon name="chevR" size={14} />
					</span>
				</button>
				{open ? (
					<div className="lb-titles">
						{entries.map((entry, index) => (
							<span key={index}>{entry.title || '제목 없음'}</span>
						))}
					</div>
				) : null}
			</span>
		</div>
	);
}

function SavePreviewBody({ state, ctl }: ScreenProps) {
	const { save } = state;
	const fields = state.page.extraction?.extractedFields.filter((field) => field.length > 0) ?? [];
	const content = pageContent(state);
	const lorebook = pageLorebook(state);
	const collections = pageCollections(state);
	const hasLorebook = lorebook.entries.length > 0;
	const hasCollections = collections.entries.length > 0;
	const hasClearing = collections.clearing.length > 0;
	const canSave = !save.busy && (fields.length > 0 || hasLorebook || hasCollections || hasClearing);
	const sourceName =
		[state.page.inspection?.platformDisplayName, state.page.inspection?.activeTabLabel].filter(Boolean).join(' · ') || '이 페이지 저장';

	return (
		<>
			<div className="save-top">
				<button type="button" className="circ" title="뒤로" aria-label="뒤로" onClick={() => ctl.back()}>
					<Icon name="x" size={14} />
				</button>
				<span className="source-pill">
					<Icon name="globe" size={12} />
					<span>{sourceName}</span>
				</span>
				<button
					type="button"
					className="btn brand pill"
					disabled={!canSave}
					onClick={() => void ctl.saveToVault()}
				>
					{save.mergeInto ? '이어 담기' : '보관함에 저장'}
				</button>
			</div>

			<div className="d-scroll">
				<div className="title-card">
					<label htmlFor="save-name">카트리지 이름</label>
					<input
						id="save-name"
						value={save.name}
						maxLength={80}
						onChange={(event) => ctl.setSaveName(event.currentTarget.value)}
					/>
				</div>

				{save.mergeInto ? (
					<div className="merge-banner">
						<span>앞 탭에서 담은 「{save.mergeInto.name}」에 이어 담아요</span>
						<button type="button" className="tlink" onClick={() => ctl.saveAsNew()}>
							새 카트리지로
						</button>
					</div>
				) : (
					<div className="ed-field">
						<label>저장할 보관함</label>
						<div className="seg-switch" role="group" aria-label="저장할 보관함">
							{state.vaultFolders.map((folder) => (
								<button
									type="button"
									key={folder.id}
									className={`seg-sw-btn${save.vaultId === folder.id ? ' on' : ''}`}
									aria-pressed={save.vaultId === folder.id}
									onClick={() => ctl.setSaveVaultId(folder.id)}
								>
									{folder.name}
								</button>
							))}
						</div>
					</div>
				)}

				<div className="sect">
					<h3>나눠 담은 칸</h3>
					<span className="m">
						{content.fields}칸 · {formatChars(content.chars)}자
					</span>
				</div>

				{fields.length > 0 || hasLorebook || hasCollections || hasClearing ? (
					<fieldset className="cluster">
						{fields.map((field) => (
							<div className="fcard" key={field.key}>
								<span className="fi">
									<Icon name="text" size={15} />
								</span>
								<span className="fg">
									<span className="fl">
										<span>{field.label}</span>
										<span>{formatChars(field.length)}자</span>
									</span>
									<span className="fv clamp2">{field.preview}</span>
								</span>
							</div>
						))}
						{hasLorebook ? <LorebookRow state={state} ctl={ctl} /> : null}
						{collections.entries.map((col) => (
							<div className="fcard" key={col.key}>
								<span className="fi">
									<Icon name="box" size={15} />
								</span>
								<span className="fg">
									<span className="fl">
										<span>{col.label}</span>
										<span>{col.count}개</span>
									</span>
								</span>
							</div>
						))}
						{collections.clearing.map((col) => (
							<div className="fcard" key={`clear-${col.key}`}>
								<span className="fi">
									<Icon name="trash" size={15} />
								</span>
								<span className="fg">
									<span className="fl">
										<span>{col.label}</span>
										<span>{col.previousCount}개 → 0개 (삭제)</span>
									</span>
								</span>
							</div>
						))}
					</fieldset>
				) : (
					<p className="fine">이 탭에는 아직 입력된 내용이 없어요.</p>
				)}

				{lorebook.status === 'unsupported' ? <p className="fine">이 페이지의 로어북은 아직 담지 못해요</p> : null}
				{lorebook.status === 'elsewhere' ? <p className="fine">{lorebook.tab} 탭을 열고 담으면 로어북도 들어가요</p> : null}
				{collections.elsewhereTabs.length > 0 ? (
					<p className="fine">{collections.elsewhereTabs.join(', ')} 탭을 열고 담으면 추가 항목도 들어가요</p>
				) : null}
				<AutoDetectPanel state={state} ctl={ctl} />
				{save.error ? <p className="err">{save.error}</p> : null}
			</div>

			<footer className="bottom-quiet">
				<div className="guard">
					<Icon name="text" size={12} />
					<span>글자 수 제한 없이 원문 그대로 저장해요</span>
				</div>
			</footer>
		</>
	);
}

export function SavePreview({ state, ctl }: ScreenProps) {
	if (state.layout === 'panel') {
		return (
			<div className="screen">
				<SavePreviewBody state={state} ctl={ctl} />
			</div>
		);
	}
	return (
		<WorkspaceShell state={state} ctl={ctl}>
			<SavePreviewBody state={state} ctl={ctl} />
		</WorkspaceShell>
	);
}
