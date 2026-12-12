/** Pieces every screen shares: the Pluto mark, cartridges, headers, the never-submit line and the nudge row. */
import { artBackground, cartridgePalette, type ArtPalette } from '../cartridgeArt';
import type { UiController } from '../controller';
import { nudgeCopy, type AccountHint } from '../nudges';
import type { UiState } from '../state';
import { Icon } from './Icon';

export interface ScreenProps {
	state: UiState;
	ctl: UiController;
}

export function PlutoMark({ className = 'mk' }: { className?: string }) {
	return <img src="icons/icon-128.png" className={className} alt="" aria-hidden="true" draggable={false} />;
}

function Bust({ palette }: { palette: ArtPalette }) {
	return (
		<svg className="bust" viewBox="0 0 100 100" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
			<circle cx="50" cy="44" r="15" fill={palette[0]} opacity=".55" />
			<path d="M20 100c2-22 14-34 30-34s28 12 30 34z" fill={palette[0]} opacity=".55" />
		</svg>
	);
}

/** The label picture of a cartridge: colour field and bust, or the cream draft label with the Pluto mark. */
export function CartArt({ palette }: { palette: ArtPalette | null }) {
	if (!palette) {
		return (
			<span className="art empty">
				<PlutoMark />
			</span>
		);
	}
	return (
		<span className="art" style={{ background: artBackground(palette) }}>
			<Bust palette={palette} />
		</span>
	);
}

const CART_PATH = 'M22 0 H252 Q257 0 261 4 L296 39 Q300 43 300 48 V378 Q300 400 278 400 H22 Q0 400 0 378 V22 Q0 0 22 0 Z';

/** A cartridge drawn at `width` px; names show from 90 px up. */
export function Cart({
	id,
	name,
	width,
	sub,
	selected = false,
}: {
	id: string;
	name: string;
	width: number;
	sub?: string;
	selected?: boolean;
}) {
	const showName = width >= 90;
	return (
		<span className={`cart${selected ? ' sel' : ''}`} style={{ width }} aria-hidden="true">
			<svg className="body" viewBox="0 0 300 400">
				<path d={CART_PATH} />
			</svg>
			<span className="lbl">
				<CartArt palette={cartridgePalette(id, name)} />
			</span>
			{showName ? <span className="nm">{name}</span> : null}
			{showName && sub ? <span className="mkr">{sub}</span> : null}
			{selected ? (
				<span className="badge">
					<Icon name="check" size={12} />
				</span>
			) : null}
		</span>
	);
}

/** The small hero cartridge of the fill card and the toast. */
export function HeroCart({ id, name }: { id: string; name: string }) {
	return (
		<span className="cart-hero" aria-hidden="true">
			<svg className="cbody" viewBox="0 0 300 400">
				<path d={CART_PATH} />
			</svg>
			<span className="cart-art">
				<CartArt palette={cartridgePalette(id, name)} />
			</span>
		</span>
	);
}

function PinButton({ ctl, state }: ScreenProps) {
	if (state.layout !== 'popup') return null;
	return (
		<button type="button" className="ib" title="사이드 패널에 고정" aria-label="사이드 패널에 고정" onClick={() => ctl.pin()}>
			<Icon name="panel" size={15} />
		</button>
	);
}

/** Pluto Cartridge lockup with the vault and account shortcuts; `bare` keeps only the lockup. */
export function LockupHeader({ state, ctl, bare = false }: ScreenProps & { bare?: boolean }) {
	const { connected } = state.account;
	const lockup = (
		<span className="lockup">
			<PlutoMark />
			<span className="wd">Pluto</span>
			<span className="sub">Cartridge</span>
		</span>
	);
	if (bare) return <header className="hd bare">{lockup}</header>;
	return (
		<header className="hd">
			{lockup}
			{state.screen !== 'vault' ? (
				<button type="button" className="ib" title="보관함" aria-label="보관함" onClick={() => ctl.go('vault')}>
					<Icon name="box" />
				</button>
			) : null}
			<button type="button" className="ib" title="계정" aria-label="계정" onClick={() => ctl.openAccount()}>
				<span className={`avatar${connected ? ' on' : ''}`}>
					<Icon name="user" size={14} />
				</span>
			</button>
			<PinButton state={state} ctl={ctl} />
		</header>
	);
}

/** Back arrow and a screen title (or the page name on the fill card). */
export function BackHeader({ state, ctl, title, quiet = false }: ScreenProps & { title: string; quiet?: boolean }) {
	return (
		<header className={quiet ? 'top-bare' : 'hd bordered'}>
			<button type="button" className="ib" title="뒤로" aria-label="뒤로" onClick={() => ctl.back()}>
				<Icon name="chevL" size={18} />
			</button>
			<span className={quiet ? 'plat-txt' : 'title'}>{title}</span>
			<PinButton state={state} ctl={ctl} />
		</header>
	);
}

export function Guard({ text = '등록 버튼은 직접 눌러 주세요' }: { text?: string }) {
	return (
		<div className="guard">
			<Icon name="shield" size={12} />
			<span>{text}</span>
		</div>
	);
}

export function NudgeRow({ nudge, ctl }: { nudge: AccountHint | null; ctl: UiController }) {
	if (!nudge) return null;
	const copy = nudgeCopy(nudge);
	return (
		<div className="nudge" role="note">
			<span className="nm">
				<Icon name={copy.icon} size={15} />
			</span>
			<span className="grow">
				{copy.lead}
				<b>{copy.strong}</b>
				{copy.tail}
			</span>
			<button type="button" className="go" onClick={() => ctl.openNudge()}>
				{copy.action}
				<Icon name="chevR" size={12} />
			</button>
			<button type="button" className="x" aria-label="닫기" onClick={() => void ctl.dismissNudge()}>
				<Icon name="x" size={12} />
			</button>
		</div>
	);
}

/** A notice in the shape of the page card: icon, one bold line, one muted line. */
export function NoticeCard({ icon, title, detail }: { icon: 'ban' | 'refresh'; title: string; detail: string }) {
	return (
		<div className="pagecard">
			<span className="ptag">
				<Icon name={icon} />
			</span>
			<span className="grow">
				<span className="t">{title}</span>
				<span className="s">{detail}</span>
			</span>
		</div>
	);
}
