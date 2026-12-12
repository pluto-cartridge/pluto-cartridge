/** State 3+: the cartridge is in the vault. The same words also show as the page toast. */
import { savedCountsText } from '../format';
import { Icon } from './Icon';
import { Cart, Guard, LockupHeader, NudgeRow, type ScreenProps } from './parts';

export function SaveDone({ state, ctl }: ScreenProps) {
	const saved = state.save.saved;
	return (
		<div className="screen">
			<LockupHeader state={state} ctl={ctl} />
			<div className="bd hero">
				{saved ? (
					<>
						<Cart
							id={saved.cartridge.id}
							name={saved.cartridge.name}
							width={126}
							sub={`${state.page.inspection?.platformDisplayName ?? ''}에서 저장`}
						/>
						<h1 className="big-t">보관함에 담았어요</h1>
						<p className="big-s">{savedCountsText(saved, saved.lorebook, saved.collections ?? 0)}</p>
						<div className="row-btns">
							<button type="button" className="btn" onClick={() => ctl.go('vault')}>
								<Icon name="box" />
								보관함 열기
							</button>
							<button
								type="button"
								className="btn"
								disabled={state.save.carrying}
								onClick={() => void ctl.carryToAnotherPage(saved.cartridge.id)}
							>
								<Icon name="fill" />
								{state.save.carrying ? '이동 기다리는 중' : '다른 곳에 채우기'}
							</button>
						</div>
						{state.save.carrying ? (
							<p className="ack-foot">다른 사이트 제작 페이지를 열면 바로 채울 수 있어요</p>
						) : state.layout === 'panel' && state.page.status === 'ready' ? (
							<button type="button" className="tlink" onClick={() => ctl.home()}>
								이 페이지로 돌아가기
							</button>
						) : null}
					</>
				) : (
					<h1 className="big-t">보관함에 담았어요</h1>
				)}
			</div>
			<footer className="ft flat">
				<NudgeRow nudge={state.nudge} ctl={ctl} />
				<Guard />
			</footer>
		</div>
	);
}
