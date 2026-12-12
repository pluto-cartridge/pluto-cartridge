/** The one-time confirmation after 시작하기: three lines, one button, shown again only when its copy version rises. */
import { Icon, type IconName } from './Icon';
import { LockupHeader, type ScreenProps } from './parts';

const ROWS: Array<{ icon: IconName; title: string; detail: string }> = [
	{ icon: 'user', title: '내 작품만 옮겨요', detail: '직접 만들었거나 옮겨도 되는 작품만 담고 채워요.' },
	{ icon: 'fill', title: '확장은 칸만 채워요', detail: '등록 버튼을 누르는 일과 각 사이트 규칙은 직접 챙겨요.' },
	{ icon: 'lock', title: '브라우저에만 저장돼요', detail: '계정을 연결하기 전에는 이 브라우저 밖으로 안 보내요.' },
];

export function FirstUseAck({ state, ctl }: ScreenProps) {
	return (
		<div className="screen">
			<LockupHeader state={state} ctl={ctl} bare />
			<div className="bd ack">
				<h1 className="big-t left">시작하기 전에 확인해 주세요</h1>
				<ul className="list ack-rows">
					{ROWS.map((row) => (
						<li key={row.title} className="r">
							<span className="pi">
								<Icon name={row.icon} />
							</span>
							<span className="grow">
								<span className="ack-t">{row.title}</span>
								<span className="ack-d">{row.detail}</span>
							</span>
						</li>
					))}
				</ul>
			</div>
			<footer className="ft flat">
				<button type="button" className="btn brand lg full" onClick={() => void ctl.acknowledgeFirstUse()}>
					확인했어요
				</button>
				<p className="ack-foot">이 화면은 한 번만 떠요</p>
			</footer>
		</div>
	);
}
