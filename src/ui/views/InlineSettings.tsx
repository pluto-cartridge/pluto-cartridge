/** The in-page field icon's settings: the global switch, auto-open and the sites where the icon is off. */
import { Icon } from './Icon';
import { BackHeader, type ScreenProps } from './parts';

/** `https://example.com:8443` -> `example.com:8443`. */
export function siteLabel(origin: string): string {
	try {
		return new URL(origin).host;
	} catch {
		return origin;
	}
}

function Switch({ label, on, disabled, onToggle }: { label: string; on: boolean; disabled: boolean; onToggle: () => void }) {
	return (
		<button type="button" role="switch" className="ce-switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={onToggle}>
			<span className="ce-switch-track" aria-hidden="true">
				<span className="ce-switch-knob" />
			</span>
		</button>
	);
}

export function InlineSettings({ state, ctl }: ScreenProps) {
	const { view, busy, error } = state.inline;
	const enabled = view?.enabled ?? true;
	const autoOpen = view?.autoOpen ?? true;
	const noAsk = view?.noAsk ?? [];
	const paused = view?.paused ?? [];
	return (
		<div className="screen">
			<BackHeader state={state} ctl={ctl} title="칸 옆 아이콘" />
			<div className="bd scroll">
				<div className="list">
					<div className="r">
						<span className="grow">
							<span className="lb">칸 옆 아이콘</span>
						</span>
						<Switch label="칸 옆 아이콘" on={enabled} disabled={busy || !view} onToggle={() => void ctl.inline.setEnabled(!enabled)} />
					</div>
					<div className="r">
						<span className="grow">
							<span className="lb">칸을 누를 때 목록 자동으로 열기</span>
							<span className="pv">빈 칸을 누르면 카트리지 목록이 바로 열려요</span>
						</span>
						<Switch
							label="칸을 누를 때 목록 자동으로 열기"
							on={autoOpen}
							disabled={busy || !view || !enabled}
							onToggle={() => void ctl.inline.setAutoOpen(!autoOpen)}
						/>
					</div>
				</div>
				<div className="sect">
					<h3>아이콘을 끈 사이트</h3>
					<span className="m">{paused.length}곳</span>
				</div>
				{paused.length === 0 ? (
					<p className="fine">아이콘을 끈 사이트가 없어요.</p>
				) : (
					<div className="list">
						{paused.map((origin) => (
							<div className="r" key={origin}>
								<Icon name="globe" />
								<span className="grow">
									<span className="lb">{siteLabel(origin)}</span>
								</span>
								<button
									type="button"
									className="btn sm"
									disabled={busy}
									aria-label={`${siteLabel(origin)} 다시 켜기`}
									onClick={() => void ctl.inline.resume(origin)}
								>
									다시 켜기
								</button>
							</div>
						))}
					</div>
				)}
				{noAsk.length > 0 && (
					<>
						<div className="sect">
							<h3>저장 제안을 끈 사이트</h3>
							<span className="m">{noAsk.length}곳</span>
						</div>
						<div className="list">
							{noAsk.map((origin) => (
								<div className="r" key={origin}>
									<Icon name="globe" />
									<span className="grow"><span className="lb">{siteLabel(origin)}</span></span>
									<button type="button" className="btn sm" disabled={busy}
										aria-label={`${siteLabel(origin)} 다시 묻기`}
										onClick={() => void ctl.inline.resumePrompts(origin)}>
										다시 묻기
									</button>
								</div>
							))}
						</div>
					</>
				)}
				{error ? <p className="fine">{error}</p> : null}
				<p className="fine">칸을 누르면 이 브라우저에서 입력칸을 찾아요. 직접 저장하거나 사이트에서 저장 제안을 준비할 때는 입력한 내용도 읽어요.</p>
			</div>
		</div>
	);
}
