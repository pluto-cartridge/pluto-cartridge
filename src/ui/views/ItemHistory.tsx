/**
 * Hookless inline version history & restore view for any local vault item.
 */
import type { LocalCartridge, VaultItemRevision } from '../../localVault';
import { itemKind } from '../../localVault';
import { formatActivityTime } from '../format';
import { Icon } from './Icon';
import type { ScreenProps } from './parts';

function revisionLabel(item: LocalCartridge, rev: VaultItemRevision, index: number): string {
	const newer = index === 0 ? item : item.revisions?.[index - 1]?.snapshot;
	const before = rev.snapshot;
	const changes = [];
	if (before.name !== newer?.name) changes.push(before.kind === 'usernote' ? '제목' : '이름');
	if (before.usernote?.content !== newer?.usernote?.content) changes.push('본문');
	if (before.persona?.appearance !== newer?.persona?.appearance) changes.push('외형');
	if (before.fields?.characterPrompt !== newer?.fields?.characterPrompt) changes.push('프롬프트');
	return (changes.length ? changes.join('·') + ' 변경' : rev.summary) + ' · ' + (index + 1) + '단계 전';
}

function revisionSnippet(rev: VaultItemRevision): string {
	const { snapshot } = rev;
	if (snapshot.kind === 'persona' && snapshot.persona) {
		const p = snapshot.persona;
		return [
			`이름: ${p.personaName}`,
			p.appearance ? `외형: ${p.appearance}` : '',
			p.personality ? `성격: ${p.personality}` : '',
			p.background ? `배경: ${p.background}` : '',
			p.extra ? `기타: ${p.extra}` : '',
		]
			.filter(Boolean)
			.join('\n');
	}
	if (snapshot.kind === 'usernote' && snapshot.usernote) {
		return `${snapshot.usernote.title}\n\n${snapshot.usernote.content}`.trim();
	}
	const f = snapshot.fields;
	return [
		snapshot.name,
		f?.shortDescription ? `한 줄 소개: ${f.shortDescription}` : '',
		f?.characterPrompt ? `프롬프트: ${f.characterPrompt}` : '',
		f?.firstMessage ? `첫 인사말: ${f.firstMessage}` : '',
	]
		.filter(Boolean)
		.join('\n');
}

export function ItemHistory({ state, ctl, item }: ScreenProps & { item: LocalCartridge }) {
	const now = Date.now();
	const revisions = item.revisions ?? [];
	const selectedRevId = state.vaultUi.historyRevId;
	const selectedRev = selectedRevId ? revisions.find((r) => r.id === selectedRevId) ?? null : null;
	const kind = itemKind(item);
	const kindTitle = kind === 'persona' ? '프로필 페르소나' : kind === 'usernote' ? '유저 노트' : '캐릭터 카트리지';

	return (
		<>
			<div className="hist-head">
				<button
					type="button"
					className="circ"
					title="기록 닫기"
					aria-label="항목 기록 닫기"
					onClick={() => ctl.vault.closeHistory()}
				>
					<Icon name="x" size={14} />
				</button>
				<div className="d-head-info">
					<h2 className="d-title">항목 기록</h2>
					<div className="d-sub">
						<span>
							{item.name} · {kindTitle}
						</span>
					</div>
				</div>
			</div>

			<div className="hist-body">
				<div className="meta-card">
					<div className="meta-row">
						<span className="meta-ico">
							<Icon name="wand" size={15} />
						</span>
						<div className="fg">
							<div className="meta-k">최근 자동 채우기</div>
							<div className="meta-v">{formatActivityTime(item.lastAutofillAt, now)}</div>
						</div>
					</div>
					<div className="meta-row">
						<span className="meta-ico">
							<Icon name="bolt" size={15} />
						</span>
						<div className="fg">
							<div className="meta-k">생성일</div>
							<div className="meta-v">{formatActivityTime(item.createdAt, now)}</div>
						</div>
					</div>
				</div>

				<div className="hist-list" role="list" aria-label="버전 기록 목록">
					<button
						type="button"
						className={`rev-row${selectedRev === null ? ' sel' : ''}`}
						onClick={() => ctl.vault.selectHistoryRevision(null)}
					>
						<span className="meta-ico">
							<Icon name="clock" size={15} />
						</span>
						<span className="grow">
							<span className="meta-k">현재 버전</span>
							<span className="meta-v">{formatActivityTime(item.updatedAt, now)}</span>
						</span>
					</button>

					{revisions.map((rev, index) => (
						<button
							type="button"
							key={rev.id}
							className={`rev-row${selectedRev?.id === rev.id ? ' sel' : ''}`}
							onClick={() => ctl.vault.selectHistoryRevision(rev.id)}
						>
							<span className="meta-ico">
								<Icon name="clock" size={15} />
							</span>
							<span className="grow">
								<span className="meta-k">{revisionLabel(item, rev, index)}</span>
								<span className="meta-v">{formatActivityTime(rev.updatedAt, now)}</span>
							</span>
							<Icon name="chevR" size={14} />
						</button>
					))}
				</div>

				{revisions.length === 0 ? (
					<p className="fine">아직 이전 버전 기록이 없어요. 내용을 수정하면 최대 15개까지 자동으로 남아요.</p>
				) : selectedRev ? (
					<div className="rev-preview">
						<div className="fl">
							<span>{selectedRev.summary} 미리보기</span>
							<span>{formatActivityTime(selectedRev.updatedAt, now)}</span>
						</div>
						<div className="fv">{revisionSnippet(selectedRev)}</div>
						<div className="rev-prev-acts">
							<button
								type="button"
								className="btn brand pill"
								onClick={() => void ctl.vault.restoreHistoryRevision(item.id, selectedRev.id)}
							>
								<Icon name="restore" size={14} />
								<span>이 버전으로 복원</span>
							</button>
						</div>
					</div>
				) : null}
			</div>
		</>
	);
}
