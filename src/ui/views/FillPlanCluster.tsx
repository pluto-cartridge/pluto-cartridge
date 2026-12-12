/**
 * Shared stacked detail-card rows for Fill readiness (verdict, image syntax note, lorebook, collections,
 * over-limit choices, manual notes, and collapsible fitting fields). Reused identically in Home detail and FillCard.
 */
import {
	FILL_CHOICES,
	LOREBOOK_CHOICES,
	LOREBOOK_OVER_CHOICES,
	ROW_LOREBOOK_CHOICES,
	planVerdict,
	planWrites,
	type FillPlan,
	type PlanChoiceRow,
	type PlanLorebook,
} from '../fillPlan';
import { formatChars } from '../format';
import { Icon } from './Icon';
import { type ScreenProps } from './parts';

function ChoiceLine<T extends string>({
	label,
	choices,
	value,
	onPick,
}: {
	label: string;
	choices: ReadonlyArray<{ id: T; label: string }>;
	value: T;
	onPick: (id: T) => void;
}) {
	return (
		<div className="choice-line" role="group" aria-label={label}>
			{choices.map((choice, index) => (
				<span key={choice.id} className="opt">
					{index > 0 ? <span className="sep">·</span> : null}
					<button type="button" aria-pressed={value === choice.id} onClick={() => onPick(choice.id)}>
						{choice.label}
					</button>
				</span>
			))}
		</div>
	);
}

function ChoiceRow({ row, open, ctl }: { row: PlanChoiceRow; open: boolean; ctl: ScreenProps['ctl'] }) {
	return (
		<div className="fcard warn-tint">
			<span className="fi">
				<Icon name="sliders" size={15} />
			</span>
			<span className="fg">
				<span className="fl">
					<span>{row.label}</span>
					<span className="nums">
						{formatChars(row.from)} → {formatChars(row.to)}자
						<button type="button" className="why-btn" aria-expanded={open} onClick={() => ctl.toggleWhy(row.key)}>
							왜?
						</button>
					</span>
				</span>
				{open ? <div className="why-note">{row.why}</div> : null}
				<ChoiceLine
					label={`${row.label} 넣는 방법`}
					choices={FILL_CHOICES}
					value={row.choice}
					onPick={(choice) => ctl.setChoice(row.key, choice)}
				/>
				{row.choice === 'pluto' ? (
					<div className="pluto-note">
						<span>Pluto에서 이 칸을 {formatChars(row.to)}자에 맞게 줄여요</span>
						<span aria-hidden="true">·</span>
						<button type="button" className="tlink" onClick={() => ctl.openShortenInPluto(row.key)}>
							열기 ›
						</button>
					</div>
				) : null}
			</span>
		</div>
	);
}

function LorebookRow({ lorebook, done, ctl }: { lorebook: PlanLorebook; done: boolean; ctl: ScreenProps['ctl'] }) {
	if (lorebook.kind === 'assisted') {
		return (
			<div className="fcard">
				<span className="fi">
					<Icon name="box" size={15} />
				</span>
				<span className="fg">
					<span className="fl">
						<span>로어북 {lorebook.count}개</span>
						<span>
							{lorebook.existing > 0
								? `이 페이지에 ${formatChars(lorebook.existing)}개 있어요`
								: `${formatChars(lorebook.chars)}자`}
						</span>
					</span>
					<div className="lb-note">{lorebook.note}</div>
					{!done && lorebook.overCount > 0 && lorebook.maxContentChars ? (
						<div className="lb-over">
							{formatChars(lorebook.maxContentChars)}자를 넘는 항목 {lorebook.overCount}개는 목록에 경고로 표시돼요
						</div>
					) : null}
				</span>
			</div>
		);
	}
	if (lorebook.kind === 'manual') {
		return (
			<div className="fcard">
				<span className="fi">
					<Icon name="box" size={15} />
				</span>
				<span className="fg">
					<span className="fl">
						<span>로어북 {lorebook.count}개</span>
					</span>
					<div className="lb-note">{lorebook.note}</div>
				</span>
			</div>
		);
	}
	const choosing = !done && lorebook.existing > 0;
	const over = !done && lorebook.kind === 'rows' && lorebook.choice !== 'skip' ? lorebook.over : null;
	return (
		<div className="fcard">
			<span className="fi">
				<Icon name="box" size={15} />
			</span>
			<span className="fg">
				<span className="fl">
					<span>로어북 {lorebook.count}개</span>
					<span>{choosing ? `이 페이지에 ${lorebook.existing}개 있어요` : `${formatChars(lorebook.chars)}자`}</span>
				</span>
				{choosing ? (
					<ChoiceLine
						label="로어북 넣는 방법"
						choices={lorebook.kind === 'rows' ? ROW_LOREBOOK_CHOICES : LOREBOOK_CHOICES}
						value={lorebook.choice}
						onPick={(choice) => ctl.setLorebookChoice(choice)}
					/>
				) : null}
				{over ? (
					<>
						<div className="lb-over">
							{formatChars(over.maxChars)}자를 넘는 항목 {over.count}개
						</div>
						<ChoiceLine
							label="긴 로어북 항목 넣는 방법"
							choices={LOREBOOK_OVER_CHOICES}
							value={over.choice}
							onPick={(choice) => ctl.setLorebookOverLimit(choice)}
						/>
					</>
				) : null}
				{!done && lorebook.refusedNote ? <div className="lb-note">{lorebook.refusedNote}</div> : null}
			</span>
		</div>
	);
}

function CollectionRow({ col, done }: { col: FillPlan['collections'][number]; done: boolean }) {
	const suffix =
		col.mode === 'manual'
			? '직접 입력'
			: col.accepted < col.count
				? `${col.count}개 중 ${col.accepted}개 들어감`
				: `${col.count}개 들어감`;
	return (
		<div className="fcard">
			<span className="fi">
				<Icon name="box" size={15} />
			</span>
			<span className="fg">
				<span className="fl">
					<span>
						{col.label} {col.count}개
					</span>
					<span>{suffix}</span>
				</span>
				{!done && col.note ? <div className="lb-note">{col.note}</div> : null}
			</span>
		</div>
	);
}

export function FillPlanCluster({
	plan,
	state,
	ctl,
	showVerdict = true,
}: {
	plan: FillPlan;
	showVerdict?: boolean;
} & ScreenProps) {
	const done = state.fill.result !== null;
	const hasWarn = plan.choiceRows.length > 0;
	const needsChoiceWaiting = !done && !planWrites(plan) && hasWarn;
	const hasBody =
		showVerdict ||
		plan.lorebook !== null ||
		plan.collections.length > 0 ||
		plan.choiceRows.length > 0 ||
		plan.manualRows.length > 0 ||
		plan.fitRows.length > 0;

	return (
		<>
			{plan.imageSyntaxNote ? (
				<div className="img-syntax-note" role="note">
					<span className="fi">
						<Icon name="info" size={14} />
					</span>
					<span>{plan.imageSyntaxNote}</span>
				</div>
			) : null}
			{hasBody ? (
				<fieldset className="cluster">
					{showVerdict ? (
						<div className={`fcard${hasWarn ? ' warn-tint' : ''}`}>
							<span className="fi">
								<Icon name={hasWarn ? 'sliders' : 'check'} size={15} />
							</span>
							<span className="fg">
								<span className="fl">
									<span>이 페이지 채우기 준비</span>
									<span>{state.page.inspection?.platformDisplayName}</span>
								</span>
								<div className="verdict-row">
									<span className="verdict-t">{planVerdict(plan)}</span>
								</div>
								{needsChoiceWaiting ? (
									<button type="button" className="btn cta full" style={{ marginTop: 8, height: 32, fontSize: 12 }} disabled>
										넣을 방법을 고르면 채워요
									</button>
								) : null}
							</span>
						</div>
					) : null}
					{plan.choiceRows.map((row) => (
						<ChoiceRow key={row.key} row={row} open={state.fill.whyOpen === row.key} ctl={ctl} />
					))}
					{plan.lorebook ? <LorebookRow lorebook={plan.lorebook} done={done} ctl={ctl} /> : null}
					{plan.collections.map((col) => (
						<CollectionRow key={col.key} col={col} done={done} />
					))}
					{plan.manualRows.map((row) => (
						<div className="fcard" key={row.key}>
							<span className="fi">
								<Icon name="info" size={15} />
							</span>
							<span className="fg">
								<span className="fl">
									<span>{row.label}</span>
									<span>{row.note}</span>
								</span>
							</span>
						</div>
					))}
					{plan.fitRows.length > 0 ? (
						<div className="fcard">
							<span className="fi">
								<Icon name="check" size={15} />
							</span>
							<span className="fg">
								<button
									type="button"
									className="fit-btn"
									aria-expanded={state.fill.fitOpen}
									onClick={() => ctl.toggleFit()}
								>
									<span>그대로 들어가는 칸 {plan.fitRows.length}개</span>
									<span className="chev">
										<Icon name="chevR" size={14} />
									</span>
								</button>
								{state.fill.fitOpen ? (
									<div className="fit-grid">
										{plan.fitRows.map((row) => (
											<div className="fit-item" key={row.key}>
												<span>{row.label}</span>
												<span>{row.value}</span>
											</div>
										))}
									</div>
								) : null}
							</span>
						</div>
					) : null}
				</fieldset>
			) : null}
		</>
	);
}
