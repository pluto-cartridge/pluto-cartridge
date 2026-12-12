/**
 * Shared confirmation panel rendered only on platform-agnostic auto-detected sites.
 * Lets creators inspect or fix each detected slot, reset per-domain overrides, and import/export mapping JSON profiles.
 */
import { AUTO_DETECT_SLOTS, AUTO_DETECT_SLOT_LABELS, type AutoDetectSlotChoice } from '../../koreanAutoDetect';
import { formatChars } from '../format';
import type { ScreenProps } from './parts';

export function AutoDetectPanel({ state, ctl }: ScreenProps) {
	const inspection = state.page.inspection;
	const candidates = inspection?.autoDetected ? (inspection.autoDetectCandidates ?? []) : [];
	if (candidates.length === 0) return null;

	const hasRemembered = candidates.some((item) => item.remembered);
	const scope = inspection?.autoDetectScope;
	const isSave = state.screen === 'save';
	const statusMsg = state.page.autoDetectMessage;

	return (
		<div className="auto-panel">
			<div className="sect">
				<h3>자동 감지 칸 확인</h3>
				<div className="auto-acts">
					<label className="tlink auto-file-btn">
						<span>가져오기</span>
						<input
							type="file"
							accept="application/json,.json"
							hidden
							onChange={(event) => {
								const file = event.currentTarget.files?.[0];
								event.currentTarget.value = '';
								if (file) void file.text().then((text) => ctl.importAutoDetectMappings(text));
							}}
						/>
					</label>
					{hasRemembered ? (
						<>
							<button type="button" className="tlink" onClick={() => void ctl.exportAutoDetectMappings(scope)}>
								내보내기
							</button>
							<button type="button" className="tlink" onClick={() => void ctl.resetAutoDetectMappings()}>
								초기화
							</button>
						</>
					) : null}
				</div>
			</div>
			<p className="fine">
				칸 짝이 맞는지 확인해 주세요. 고친 내용은 이 브라우저에만 기억하고 JSON으로 나누거나 가져올 수 있어요.
			</p>
			{statusMsg ? <p className="fine">{statusMsg}</p> : null}
			<div className="list">
				{candidates.map((cand) => {
					const needsCheck =
						cand.assignedSlot !== null &&
						(cand.ambiguousPromptDescription || cand.confidence === 'low') &&
						!cand.remembered;
					const metaParts: string[] = [];
					if (cand.liveLimit !== null) metaParts.push(`최대 ${formatChars(cand.liveLimit)}자`);
					if (isSave && cand.currentLength > 0) metaParts.push(`현재 ${formatChars(cand.currentLength)}자`);
					return (
						<div className="r auto-row" key={cand.fingerprint}>
							<span className="grow">
								<span className="auto-lb-line">
									<span className="lb">{cand.rawLabel}</span>
									{needsCheck ? <span className="auto-warn">확인 필요</span> : null}
								</span>
								{metaParts.length > 0 ? <span className="pv">{metaParts.join(' · ')}</span> : null}
							</span>
							<select
								className="auto-select"
								aria-label={`${cand.rawLabel} 연결 칸`}
								value={cand.assignedSlot ?? 'skip'}
								onChange={(event) =>
									void ctl.setAutoDetectSlot(cand.fingerprint, event.currentTarget.value as AutoDetectSlotChoice)
								}
							>
								<option value="skip">건너뛰기</option>
								{AUTO_DETECT_SLOTS.map((slot) => (
									<option key={slot} value={slot}>
										{AUTO_DETECT_SLOT_LABELS[slot]}
									</option>
								))}
							</select>
						</div>
					);
				})}
			</div>
		</div>
	);
}
