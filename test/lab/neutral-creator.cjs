const { chromium } = require('playwright'),
	path = require('node:path'),
	assert = require('node:assert/strict'),
	fs = require('node:fs');
(async () => {
	const { render } = await import('./neutral.mjs');
	const ctx = await chromium.launchPersistentContext('', {
		channel: 'chrome',
		headless: true,
		args: ['--headless=new', '--enable-unsafe-extension-debugging'],
		ignoreDefaultArgs: ['--disable-extensions'],
	});
	const results = [];
	try {
		const p = ctx.pages()[0],
			cdp = await ctx.browser().newBrowserCDPSession();
		const { id } = await cdp.send('Extensions.loadUnpacked', {
			path: path.resolve(process.env.EXT || 'dist'),
		});
		const q = await ctx.newPage();
		await q.goto('chrome-extension://' + id + '/popup.html');
		for (const name of ['시작하기', '확인했어요'])
			await q.getByRole('button', { name, exact: true }).click();
		await p.bringToFront();
		const send = (type, data = {}) =>
			q.evaluate((o) => chrome.runtime.sendMessage(o), { type, ...data });
		const origin = 'http://localhost:41743/';
		let html;
		await p.route(origin + '**', (r) =>
			r.fulfill({ contentType: 'text/html', body: html }),
		);
		const schema = [
			[
				'name',
				'shortDescription',
				'description',
				'characterPrompt',
				'firstMessage',
				'-',
			],
			['name', 'description', 'characterPrompt', 'firstMessage', '-'],
		];
		const data = {
			name: '테스트B',
			shortDescription: '항구의 하루',
			description: '공개 안내',
			characterPrompt: '비공개 원고',
			firstMessage: '반가워요',
		};
		const go = async (n) => {
			const i = Math.floor(n / 3),
				v = n % 3;
			html = render(i, v);
			await p.goto(origin + require('node:crypto').randomUUID());
			const keys = schema[i].slice();
			if (v === 1) keys.reverse();
			if (v === 2) keys.push(...keys.splice(0, 2));
			return keys;
		};
		const controls = p.locator(
			'form input,form textarea,form [contenteditable=true]',
		);
		const write = async (vals) => {
			for (const [i, t] of vals.entries()) await controls.nth(i).fill(t);
		};
		const read = () =>
			controls.evaluateAll((xs) =>
				xs.map((x) => (x.isContentEditable ? x.innerText : x.value)),
			);
		const cards = [];
		for (let i = 0; i < 6; i++) {
			const keys = await go(i);
			await write(keys.map((k) => data[k] || '보존'));
			const r = await send('EXTRACT_ACTIVE_TAB');
			const fields = r.extraction?.importPayload.fields || {};
			const missing = keys.filter(
				(k) => k !== '-' && fields[k] !== data[k],
			);
			if (JSON.stringify(fields).includes('보존'))
				missing.push('search leak');
			console.log('save', i, missing);
			results.push({ save: i, missing });
			if (!r.ok) {
				cards.push(null);
				continue;
			}
			const saved = await send('SAVE_LOCAL_CARTRIDGE', {
				payload: r.extraction.importPayload,
			});
			const card = saved.localSaved.cartridge.id;
			const loaded = await send('GET_LOCAL_CARTRIDGE', { id: card });
			cards.push({
				spec: loaded.localSpec,
				source: 'local',
				cartridgeId: card,
			});
		}
		for (let i = 0; i < 6; i++)
			for (let j = 0; j < 6; j++) {
				if (i === j || !cards[i]) continue;
				const keys = await go(j);
				const initial = keys.map((k) =>
					schema[Math.floor(i / 3)].includes(k) && k !== '-'
						? ''
						: '기존값',
				);
				await write(initial);
				const fill = await send('FILL_ACTIVE_TAB', cards[i]);
				const actual = await read();
				const wrong = keys.filter(
					(k, t) => actual[t] !== (initial[t] || data[k]),
				);
				results.push({ from: i, to: j, wrong, ok: fill.ok });
				if (wrong.length || !fill.ok)
					console.log(i, j, wrong, fill.error);
			}
		for (let i = 6; i <= 8; i++)
			for (let v = 0; v < 3; v++) {
				html = render(i, v);
				await p.goto(origin + require('node:crypto').randomUUID());
				const before = await read();
				const r = await send('EXTRACT_ACTIVE_TAB');
				if (cards[0]) await send('FILL_ACTIVE_TAB', cards[0]);
				results.push({
					negative: i,
					variant: v,
					ok:
						!r.extraction?.extractedFields?.length &&
						JSON.stringify(before) === JSON.stringify(await read()),
				});
			}
		assert.equal(results.length, 45);
		assert(
			results.every(
				(r) => !r.missing?.length && !r.wrong?.length && r.ok !== false,
			),
		);
		console.log('PASS neutral creator');
	} finally {
		await ctx.close();
		fs.writeFileSync(process.argv[2], JSON.stringify(results, null, 2));
	}
})().catch((e) => {
	console.error(e);
	process.exitCode = 1;
});
