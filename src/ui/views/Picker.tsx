/** State 4: pick the cartridge to fill with, shown as small cartridges. Search covers name and one-line intro. */
import { isTrashedItem, itemKind } from '../../localVault';
import { relativeTime } from '../format';
import { filterCartridges } from '../state';
import { Icon } from './Icon';
import { BackHeader, Cart, type ScreenProps } from './parts';

export function Picker({ state, ctl }: ScreenProps) {
	const cartridges = state.vault.filter((item) => !isTrashedItem(item) && itemKind(item) === 'cartridge');
	const items = filterCartridges(cartridges, state.pickerQuery);
	const now = Date.now();
	return (
		<div className="screen">
			<BackHeader state={state} ctl={ctl} title="여기에 채우기" />
			<div className="bd scroll">
				<span className="input">
					<Icon name="search" size={14} />
					<input
						className="grow"
						placeholder="카트리지 검색"
						aria-label="카트리지 검색"
						value={state.pickerQuery}
						onChange={(event) => ctl.setPickerQuery(event.currentTarget.value)}
					/>
				</span>
				<div className="sect">
					<h3>최근 저장</h3>
					<span className="m">{cartridges.length}개</span>
				</div>
				{items.length > 0 ? (
					<div className="cgrid">
						{items.map((item) => (
							<button
								type="button"
								key={item.id}
								className="cell"
								aria-pressed={item.id === state.pickerId}
								onClick={() => ctl.selectCartridge(item.id)}
							>
								<Cart id={item.id} name={item.name} width={100} selected={item.id === state.pickerId} />
								<span className="meta">{relativeTime(item.updatedAt, now)}</span>
							</button>
						))}
					</div>
				) : (
					<p className="fine">
						{cartridges.length === 0
							? '보관함이 비어 있어요. 내용이 있는 만들기 페이지에서 먼저 저장해 주세요.'
							: '찾는 카트리지가 없어요.'}
					</p>
				)}
			</div>
			<footer className="ft">
				<button
					type="button"
					className="btn brand lg full"
					disabled={!state.pickerId}
					onClick={() => void ctl.confirmPick()}
				>
					이 카트리지로 맞춰 보기
				</button>
			</footer>
		</div>
	);
}
