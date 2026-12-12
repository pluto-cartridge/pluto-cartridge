/**
 * State 5: Fill readiness card inside right detail pane (popup two-pane) or full 1-pane body (side panel).
 * Reuses FillPlanCluster so choices, lorebook rules, image syntax notes, and fitting fields stay unified with Home.
 */
import { fillCtaLabel, planHasLorebookAssist, planVerdict, planWrites, type FillPlan } from '../fillPlan';
import { fillResultDetail, fillResultTitle } from '../fillResult';
import { selectFillPlan } from '../state';
import { AutoDetectPanel } from './AutoDetectPanel';
import { FillPlanCluster } from './FillPlanCluster';
import { Icon } from './Icon';
import { BackHeader, Guard, HeroCart, NudgeRow, type ScreenProps } from './parts';
import { WorkspaceShell } from './WorkspaceShell';

function OtherTabs({ plan }: { plan: FillPlan }) {
	if (plan.otherTabs.length === 0) return null;
	return (
		<>
			<div className="sp-other-hd">
				<span>다른 탭 {plan.otherTabs.length}개</span>
				<span>탭을 열면 이어서 채워요</span>
			</div>
			{plan.otherTabs.map((tab) => (
				<div className="sp-other-row" key={tab.id}>
					<div>
						<div className="tn">{tab.label}</div>
						<div className="td">{tab.summary}</div>
					</div>
					<span className="tm">{tab.fitText}</span>
				</div>
			))}
		</>
	);
}

function FillBody({ state, ctl, headerTitle }: ScreenProps & { headerTitle: string }) {
	const { fill, layout } = state;
	const inspection = state.page.inspection;
	const plan = selectFillPlan(state);
	const panel = layout === 'panel';
	const cartridge = fill.cartridge;
	const result = fill.result;
	const ready = planWrites(plan);
	const assistReady = !ready && planHasLorebookAssist(plan);

	return (
		<>
			{panel ? (
				<BackHeader state={state} ctl={ctl} title={headerTitle} quiet />
			) : (
				<div className="d-head" style={{ paddingBottom: 2 }}>
					<div className="d-head-top">
						<button type="button" className="ib" title="뒤로" aria-label="뒤로" onClick={() => ctl.back()}>
							<Icon name="chevL" size={16} />
						</button>
						<span className="d-sub" style={{ flex: 1 }}>
							{headerTitle}
						</span>
					</div>
				</div>
			)}
			<div className="scroll-body">
				{panel && inspection?.activeTabLabel ? (
					<div className="sp-tab-label">
						<strong>{inspection.activeTabLabel}</strong>
						<span>지금 보는 탭</span>
					</div>
				) : null}
				<div className="t1-hero">
					<div className="t1-cart-row">
						{cartridge ? <HeroCart id={cartridge.id} name={cartridge.name} /> : null}
						<div className="grow">
							<div className="title">
								{result
									? fillResultTitle(result.filled, result.lorebook, result.collections)
									: plan
										? planVerdict(plan)
										: '카트리지를 읽는 중이에요'}
							</div>
							<div className="detail">
								<span>
									{result
										? fillResultDetail(
												cartridge?.name ?? '',
												result.skipped,
												result.toPluto,
												result.lorebookNote,
												result.collectionNote,
											)
										: cartridge?.name}
								</span>
								<span>·</span>
								<button type="button" className="tlink" onClick={() => void ctl.openPicker()}>
									바꾸기
								</button>
							</div>
						</div>
					</div>
					{result ? null : (
						<div className="cta-wrap">
							<button
								type="button"
								className={ready || assistReady ? 'btn brand cta full' : 'btn cta full'}
								disabled={(!ready && !assistReady) || fill.busy}
								onClick={() => void (assistReady ? ctl.mountLorebookPicker(cartridge?.id) : ctl.fill())}
							>
								{fillCtaLabel(plan, panel)}
							</button>
							{assistReady && fill.pickerMounted ? (
								<div className="picker-mounted-row">
									<span>입력칸 드롭다운 도우미가 켜져 있어요</span>
									<button type="button" className="tlink" onClick={() => void ctl.unmountLorebookPicker()}>
										끄기
									</button>
								</div>
							) : null}
						</div>
					)}
					{fill.error ? <p className="err">{fill.error}</p> : null}
				</div>
				{plan ? (
					<div className="t1-list">
						<FillPlanCluster plan={plan} state={state} ctl={ctl} showVerdict={false} />
					</div>
				) : null}
				{panel && plan ? <OtherTabs plan={plan} /> : null}
				{!result ? (
					<div className="t1-auto-wrap">
						<AutoDetectPanel state={state} ctl={ctl} />
					</div>
				) : null}
			</div>
			<footer className="bottom-quiet">
				<NudgeRow nudge={state.nudge} ctl={ctl} />
				{!panel && plan && plan.otherTabs.length > 0 ? (
					<div className="pin-row">
						<span>다른 탭 {plan.otherTabs.length}개는 탭을 열면 이어서 채워요</span>
						<button type="button" className="tlink strong" onClick={() => ctl.pin()}>
							<Icon name="panel" size={14} />
							옆에 고정
						</button>
					</div>
				) : null}
				<Guard />
			</footer>
		</>
	);
}

export function FillCard({ state, ctl }: ScreenProps) {
	const plan = selectFillPlan(state);
	const panel = state.layout === 'panel';
	const inspection = state.page.inspection;
	const tabCount = plan ? plan.otherTabs.length + 1 : 1;
	const place = inspection?.platformDisplayName ?? '';
	const headerTitle =
		panel && plan && plan.otherTabs.length > 0
			? `${place} · ${tabCount}개 탭`
			: [place, inspection?.activeTabLabel].filter(Boolean).join(' · ');

	if (panel) {
		return (
			<div className="screen">
				<FillBody state={state} ctl={ctl} headerTitle={headerTitle} />
			</div>
		);
	}
	return (
		<WorkspaceShell state={state} ctl={ctl}>
			<FillBody state={state} ctl={ctl} headerTitle={headerTitle} />
		</WorkspaceShell>
	);
}
