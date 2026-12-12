/** State 8: the Pluto account. Not connecting is as easy as connecting, and the vault stays either way. */
import { relativeTime } from '../format';
import { Icon, type IconName } from './Icon';
import { BackHeader, type ScreenProps } from './parts';

const BENEFITS: Array<{ icon: IconName; title: string; detail: string }> = [
	{ icon: 'cloud', title: '보관함 백업', detail: '브라우저를 지워도 카트리지가 남아요' },
	{ icon: 'devices', title: '여러 기기에서 같은 보관함', detail: '집과 회사 컴퓨터에서 이어서 써요' },
	{ icon: 'box', title: 'Pluto 캐릭터 가져오기', detail: 'Pluto에서 만든 캐릭터를 바로 채워요' },
];

function PlutoCharacters({ state, ctl }: ScreenProps) {
	const { pluto, busy } = state.account;
	if (pluto.status === 'loading' || pluto.status === 'idle') return <p className="fine">Pluto 캐릭터를 불러오는 중…</p>;
	if (pluto.status === 'error') return <p className="fine">{pluto.error}</p>;
	if (pluto.items.length === 0) return <p className="fine">Pluto에 아직 캐릭터가 없어요</p>;
	return (
		<div className="list">
			{pluto.items.map((item) => (
				<div className="r" key={item.id}>
					<span className="grow">
						<span className="lb">{item.name || '이름 없는 캐릭터'}</span>
						{item.shortDescription ? <span className="pv">{item.shortDescription}</span> : null}
					</span>
					<button type="button" className="btn sm" disabled={busy} onClick={() => void ctl.account.pull(item.id)}>
						담기
					</button>
				</div>
			))}
		</div>
	);
}

function Connected({ state, ctl }: ScreenProps) {
	const { account } = state;
	const synced = account.syncedAt ? `${relativeTime(account.syncedAt)} 보냄` : '아직 보내지 않았어요';
	return (
		<>
			<div className="bd scroll">
				<div className="pagecard">
					<span className="avatar on lg">
						<Icon name="user" />
					</span>
					<span className="grow">
						<span className="t">Pluto 계정으로 연결됨</span>
						<span className="s">확장 키 {account.keyPreview}</span>
					</span>
				</div>
				<div className="list">
					<div className="r">
						<Icon name="cloud" />
						<span className="grow">
							<span className="lb">보관함 동기화</span>
							<span className="pv">
								{synced} · 카트리지 {state.vault.length}개
							</span>
						</span>
						<button type="button" className="ib" aria-label="지금 동기화" disabled={account.busy} onClick={() => void ctl.account.syncNow()}>
							<Icon name="refresh" />
						</button>
					</div>
				</div>
				{account.message ? <p className="fine">{account.message}</p> : null}
				<div className="sect">
					<h3>Pluto 캐릭터</h3>
					<span className="m">보관함에 담아 채워요</span>
				</div>
				<PlutoCharacters state={state} ctl={ctl} />
			</div>
			<footer className="ft flat center">
				<button type="button" className="link" disabled={account.busy} onClick={() => void ctl.account.disconnect()}>
					연결 끊기
				</button>
				<span className="fine">끊어도 보관함은 이 브라우저에 남아요</span>
			</footer>
		</>
	);
}

/** The key step: paste the extension key; the Pluto address is for local development. */
function KeyStep({ state, ctl }: ScreenProps) {
	const { account } = state;
	return (
		<>
			<label className="flabel" htmlFor="pluto-key">
				확장 키
			</label>
			<span className="input">
				<input
					id="pluto-key"
					className="grow"
					type="password"
					autoComplete="off"
					placeholder="확장 키 붙여 넣기"
					value={account.keyDraft}
					onChange={(event) => ctl.account.setKeyDraft(event.currentTarget.value)}
				/>
				<Icon name="lock" size={14} />
			</span>
			<p className="fine">
				Pluto에서 받은 확장 키를 붙여 넣어 주세요. 키는 이 브라우저에만 저장돼요.{' '}
				<button type="button" className="tlink" onClick={() => ctl.account.openKeyPage()}>
					키 만들기 ›
				</button>
			</p>
			<details className="origin">
				<summary className="fine">Pluto 주소 {account.apiOrigin}</summary>
				<span className="input">
					<input
						className="grow"
						aria-label="Pluto 주소"
						value={account.originDraft}
						onChange={(event) => ctl.account.setOriginDraft(event.currentTarget.value)}
					/>
					<button type="button" className="btn sm" disabled={account.busy} onClick={() => void ctl.account.saveOrigin()}>
						저장
					</button>
				</span>
			</details>
		</>
	);
}

function Disconnected({ state, ctl }: ScreenProps) {
	const { account } = state;
	const keyStep = account.step === 'key';
	return (
		<>
			<div className="bd scroll">
				<div className="acc-head">
					<h1 className="big-t left">계정 없이도 전부 쓸 수 있어요</h1>
					<p className="big-s left">연결하면 이런 게 더 편해져요</p>
				</div>
				<ul className="benefits">
					{BENEFITS.map((item) => (
						<li key={item.title}>
							<span className="pi">
								<Icon name={item.icon} />
							</span>
							<span>
								<span className="lb">{item.title}</span>
								<span className="pv">{item.detail}</span>
							</span>
						</li>
					))}
				</ul>
				{keyStep ? <KeyStep state={state} ctl={ctl} /> : null}
				{account.message ? <p className="fine">{account.message}</p> : null}
			</div>
			<footer className="ft flat">
				<div className="row-btns even">
					<button type="button" className="btn lg" onClick={() => ctl.account.continueWithout()}>
						계정 없이 계속 쓰기
					</button>
					{keyStep ? (
						<button
							type="button"
							className="btn brand lg"
							disabled={account.busy || account.keyDraft.trim() === ''}
							onClick={() => void ctl.account.connect()}
						>
							연결
						</button>
					) : (
						<button type="button" className="btn brand lg" onClick={() => ctl.account.startConnect()}>
							Pluto 계정 연결
						</button>
					)}
				</div>
				<span className="fine center">연결해도 보관함은 이 브라우저에 그대로 남아요</span>
			</footer>
		</>
	);
}

export function Account({ state, ctl }: ScreenProps) {
	return (
		<div className="screen">
			<BackHeader state={state} ctl={ctl} title="계정" />
			{state.account.connected ? <Connected state={state} ctl={ctl} /> : <Disconnected state={state} ctl={ctl} />}
		</div>
	);
}
