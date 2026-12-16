/** State 1: first run. One screen of what this is, then straight in; no account talk here. */
import { Icon, type IconName } from './Icon';
import { Cart, Guard, LockupHeader, type ScreenProps } from './parts';

const SAMPLES = [
	{ id: 'sample-leon', name: '레온 하르트' },
	{ id: 'sample-seoyun', name: '한서윤' },
	{ id: 'sample-draft', name: '이름 없는 카트리지', label: '이름 없는 초안' },
];

export function Intro({ state, ctl }: ScreenProps) {
	const points: Array<{ icon: IconName; text: string }> = [
		{ icon: 'user', text: '가입 없이 바로 써요' },
		{ icon: 'lock', text: '저장한 내용은 이 브라우저에만 있어요' },
		{ icon: 'text', text: '글자 수 제한 없이 그대로 담아요' },
	];
	if (state.layout === 'panel') points.push({ icon: 'panel', text: '탭을 옮겨 다녀도 패널은 열려 있어요' });
	return (
		<div className="screen">
			<LockupHeader state={state} ctl={ctl} />
			<div className="bd intro">
				<div className="intro-grid">
					<div className="fan" aria-hidden="true">
						{SAMPLES.map((sample) => (
							<Cart key={sample.id} id={sample.id} name={sample.label ?? sample.name} width={86} />
						))}
					</div>
					<div>
						<h1 className="big-t left">
							만든 캐릭터를
							<br />
							카트리지에 담아 두세요
						</h1>
						<p className="big-s left" style={{ marginTop: 4 }}>
							캐릭터 작성 페이지에서 이름과 프롬프트를 쓰고 칸 옆 행성 아이콘을 눌러 저장해 보세요.
						</p>
						<ul className="points">
							{points.map((point) => (
								<li key={point.text}>
									<span className="pi">
										<Icon name={point.icon} />
									</span>
									{point.text}
								</li>
							))}
						</ul>
					</div>
				</div>
			</div>
			<footer className="ft flat">
				<button type="button" className="btn brand lg full" onClick={() => void ctl.start()}>
					시작하기
				</button>
				<Guard text="등록 버튼은 언제나 직접 눌러요. 대신 누르지 않아요." />
			</footer>
		</div>
	);
}
