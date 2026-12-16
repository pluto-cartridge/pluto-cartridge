// Independent forms. The server renders only the labels, native controls and layout.
// No service DOM, IDs, classes, field keys, hints or site scripts reach the browser.
export const samples = [
	[
		'작품 제목',
		'+한 줄 소개',
		'+상세 설명',
		'+캐릭터 프롬프트',
		'+첫 메시지',
		'?검색',
	],
	['캐릭터명', '+공개 소개', '+시스템 프롬프트', '+첫 인사', '?검색'],
	['이름', '+외모', '+성격', '+배경', '나이', '?검색'],
	['닉네임', '+페르소나 내용', '별명', '?검색'],
	['노트 제목', '+노트 본문', '?검색'],
	['이름', '+유저 노트', '?검색'],
	['?검색', '+댓글', '+메시지 입력', '+', '+'],
	['+내용', '+내용', '?검색'],
	['+외형', '+외형', '?검색'],
];
export function render(index, variant) {
	const fields = samples[index].map((entry, i) => {
		const label = entry.replace(/^[+?]/, '');
		const type = entry[0];
		const control =
			type === '+'
				? variant === 2 && i % 2
					? '<div contenteditable="true" role="textbox"></div>'
					: '<textarea></textarea>'
				: type === '?'
					? '<input type="search">'
					: '<input>';
		return variant === 0
			? '<p><label>' + label + control + '</label></p>'
			: '<div><label>' +
					label +
					'</label><div>' +
					control +
					'</div></div>';
	});
	if (variant === 1) fields.reverse();
	if (variant === 2) fields.push(...fields.splice(0, 2));
	return (
		'<!doctype html><html lang="ko"><meta charset="utf-8"><title>입력 연습</title><style>body{font:16px system-ui;max-width:620px;margin:36px auto;padding:16px}input,textarea,[contenteditable]{display:block;border:1px solid #999;padding:10px;width:90%;font:inherit;margin:5px 0 15px}textarea,[contenteditable]{min-height:58px}</style><body><form>' +
		fields.join('') +
		'</form></body></html>'
	);
}
