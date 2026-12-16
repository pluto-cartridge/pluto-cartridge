const { chromium } = require('playwright'),
	assert = require('node:assert/strict'),
	path = require('node:path'),
	fs = require('node:fs');
(async () => {
	const ctx = await chromium.launchPersistentContext('', {
		channel: 'chrome',
		headless: true,
		args: ['--headless=new', '--enable-unsafe-extension-debugging'],
		ignoreDefaultArgs: ['--disable-extensions'],
	});
	const report = [];
	try {
		const p = ctx.pages()[0],
			cdp = await ctx.browser().newBrowserCDPSession();
		const { id } = await cdp.send('Extensions.loadUnpacked', {
			path: path.resolve(process.env.EXT || 'dist'),
		});
		const dev = await ctx.newCDPSession(p);
		const q = await ctx.newPage();
		ctx.setDefaultTimeout(3200);
		const click = (name) =>
			q.getByRole('button', { name, exact: true }).first().click();
		const field = (name, v) =>
			q.getByRole('textbox', { name, exact: true }).fill(v);
		await q.setViewportSize({ width: 740, height: 750 });
		await q.goto('chrome-extension://' + id + '/popup.html');

		await click('시작하기');
		await click('확인했어요');
		await click('새 페르소나');
		await field('페르소나 이름', '테스트A');
		await field('외형', '파란 모자');
		await field('성격 · 말투', '차분한 말투');
		await field('배경 설정', '작은 등대');
		await click('보관함에 저장');
		await q.getByText('페르소나 채우기', { exact: true }).first().waitFor();
		await click('빠른 작업 · 새 항목 만들기');
		await click('새 유저 노트');
		await field('노트 제목', '바다수첩');
		await field('노트 본문', '초록 지도');
		await click('보관함에 저장');
		await q.getByText('노트 채우기', { exact: true }).first().waitFor();
		await q.goto('chrome-extension://' + id + '/sidepanel.html');
		await p.bringToFront();
		const undo = async () => {
			function find(n) {
				return n.attributes?.includes('undo')
					? n
					: [...(n.children || []), ...(n.shadowRoots || [])]
							.map(find)
							.find(Boolean);
			}
			for (let i = 0; i < 24; i++) {
				const node = find(
					(
						await dev.send('DOM.getDocument', {
							depth: -1,
							pierce: true,
						})
					).root,
				);
				if (node) {
					const {
						model: { content: c },
					} = await dev.send('DOM.getBoxModel', {
						nodeId: node.nodeId,
					});
					await p.mouse.click((c[0] + c[4]) / 2, (c[1] + c[5]) / 2);
					return true;
				}
				await p.waitForTimeout(55);
			}
			return false;
		};
		const { render } = await import('./neutral.mjs');

		const combined =
			'외형: 파란 모자\n\n성격: 차분한 말투\n\n배경: 작은 등대';
		let html = '';
		const neutral =
			'http://localhost:' + (process.env.PORT || 41743) + '/blank/';
		await p.route(neutral + '**', (r) =>
			r.fulfill({ contentType: 'text/html', body: html }),
		);
		const visit = async (i, v) => {
			html = render(i, v);
			await p.goto(neutral + require('node:crypto').randomUUID());
		};
		async function run(site, tab, persona, expected) {
			const controls = p.locator('form input,form textarea,form [contenteditable]');
			await controls.first().waitFor();
			const read = () =>
				controls.evaluateAll((xs) =>
					xs.map((x) =>
						x.isContentEditable
							? x.innerText
							: x.type === 'checkbox'
								? x.checked
								: x.value,
					),
				);
			await q.reload();
			await p.bringToFront();
			await q.locator('.ext[data-screen]').waitFor();
			await q.waitForTimeout(270);
			if (
				await q
					.getByRole('button', { name: '목록으로', exact: true })
					.isVisible()
			)
				await click('목록으로');
			const button = q
				.getByRole('button', {
					name: persona ? /^테스트A / : /^바다수첩 /,
				})
				.first();
			await button.click();
			const before = await read();
			await click(persona ? '페르소나 채우기' : '노트 채우기');
			await p.waitForTimeout(350);
			const after = await read();
			const want = Object.assign([...before], expected);
			const undone = Object.keys(expected).length ? await undo() : false;
			await p.waitForTimeout(200);
			const restored =
				JSON.stringify(before) === JSON.stringify(await read());
			const ok =
				JSON.stringify(after) === JSON.stringify(want) &&
				restored &&
				undone === !!Object.keys(expected).length;
			const r = { site, tab, after, want, undone, restored, ok };
			report.push(r);
			console.log(site, tab, ok ? 'OK' : JSON.stringify(r));
		}
		const cases = [
			['테스트A', '파란 모자', '차분한 말투', '작은 등대', null, null],
			['테스트A', combined, null, null],
			['바다수첩', '초록 지도', null],
			['바다수첩', '초록 지도', null],
			[null, null, null, null, null],
			[null, null, null],
			[null, null, null],
		];
		for (let i = 2; i <= 8; i++)
			for (let v = 0; v < 3; v++) {
				await visit(i, v);
				const want = cases[i - 2].slice();
				if (v === 1) want.reverse();
				if (v === 2) want.push(...want.splice(0, 2));
				await p
					.locator('form input,form textarea,form [contenteditable]')
					.evaluateAll((xs) =>
						xs.forEach((x, j) => {
							if (x.isContentEditable) x.innerText = '보존' + j;
							else x.value = '보존' + j;
						}),
					);
				const expected = Object.fromEntries(
					want.map((x, j) => [j, x]).filter(([, x]) => x),
				);
				await run(
					'neutral',
					i + '-' + v,
					[2, 3, 8].includes(i),
					expected,
				);
			}
		assert(
			report.every((x) => x.ok),
			'check mismatches in report',
		);
	} finally {
		await ctx.close();
		if (process.argv[2])
			fs.writeFileSync(process.argv[2], JSON.stringify(report, null, 2));
	}
})().catch((e) => {
	console.error(e);
	process.exitCode = 1;
});
