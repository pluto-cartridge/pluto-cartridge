const { chromium } = require('playwright'),
	assert = require('node:assert/strict'),
	path = require('node:path');
(async () => {
	const { render } = await import('./neutral.mjs');
	const ctx = await chromium.launchPersistentContext('', {
		channel: 'chrome',
		headless: true,
		args: ['--headless=new', '--enable-unsafe-extension-debugging'],
		ignoreDefaultArgs: ['--disable-extensions'],
	});
	try {
		const p = ctx.pages()[0],
			cdp = await ctx.browser().newBrowserCDPSession();
		await cdp.send('Extensions.loadUnpacked', {
			path: path.resolve(process.env.EXT || 'dist'),
		});
		const dev = await ctx.newCDPSession(p);
		ctx.setDefaultTimeout(4800);
		const shadow = async (key) => {
			function find(n) {
				return n.attributes?.includes(key)
					? n
					: [...(n.children || []), ...(n.shadowRoots || [])]
							.map(find)
							.find(Boolean);
			}
			for (let t = 0; t < 36; t++) {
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
					return;
				}
				await p.waitForTimeout(110);
			}
			throw Error('missing ' + key);
		};
		const visit = async (variant) => {
			const dest =
				'https://' + require('node:crypto').randomUUID() + '.test/edit';
			await p.route(dest, (route) =>
				route.fulfill({
					contentType: 'text/html',
					body: render(0, variant),
				}),
			);
			await p.goto(dest);
		};
		const data = [
			'테스트A',
			'한 줄 설명',
			'밤바다를 좋아하는 사람',
			'항구에서 여행자를 맞이하는 등대지기입니다.',
			'저기 불빛이 보이나요?',
			'',
		];
		const boxes = p.locator(
			'form input,form textarea,form [contenteditable]',
		);
		const fill = async (vs) => {
			for (const [i, x] of vs.entries()) await boxes.nth(i).fill(x);
		};
		const read = () =>
			boxes.evaluateAll((xs) =>
				xs.map((x) => (x.isContentEditable ? x.innerText : x.value)),
			);
		const frame = async (slug) => {
			for (let i = 0; i < 40; i++) {
				const f = p.frames().find((f) => f.url().includes(slug));
				if (f) return f;
				await p.waitForTimeout(100);
			}
			throw Error('missing ' + slug);
		};
		const open = async (idx) => {
			await boxes.nth(idx).click();
			await p.waitForTimeout(560);
			if (!p.frames().find((f) => f.url().includes('inline-dropdown')))
				await shadow('ic');
		};
		await p.waitForTimeout(500);
		await visit(0);
		await fill(data);
		await open(0);
		await (await frame('inline-dropdown')).locator('.save').click();
		// The parent frame slides in independently of the button's own layout.
		const confirm = (await frame('inline-save')).locator('.primary');
		await confirm.waitFor();
		let last, stable = 0;
		for (let i = 0; i < 40 && stable < 4; i++) {
			const box = await confirm.boundingBox();
			stable = box && box.x === last?.x && box.y === last?.y ? stable + 1 : 0;
			last = box;
			await p.waitForTimeout(50);
		}
		assert.equal(stable, 4, 'save prompt is still moving');
		await confirm.click();
		// The picker may close after confirmation. Check the persisted draft before navigating.
		const worker = ctx.serviceWorkers().find((w) => w.url().startsWith('chrome-extension://'));
		assert(worker, 'extension worker unavailable');
		let saved = false;
		for (let i = 0; i < 50; i++) {
			saved = await worker.evaluate(async (prompt) => {
				const records = await chrome.storage.local.get(null);
				return Object.entries(records).some(([key, value]) =>
					key.startsWith('pluto_vault_item_v1:') && JSON.stringify(value).includes(prompt),
				);
			}, data[3]);
			if (saved) break;
			await p.waitForTimeout(100);
		}
		assert(saved, 'draft did not reach the vault');
		console.log('save OK');
		await visit(1);
		const previous = ['검색 보존', '', '', '', '', ''];
		await fill(previous);
		await open(5);
		await (await frame('inline-dropdown'))
			.locator('[data-scope=all]')
			.click();
		await (await frame('inline-dropdown')).locator('.row').first().click();
		await p.waitForTimeout(450);
		assert.deepEqual(
			await read(),
			[...data].reverse().map((v, i) => (i ? v : previous[0])),
		);
		console.log('load OK');
		await shadow('undo');
		await p.waitForTimeout(300);
		assert.deepEqual(await read(), previous);
		console.log('undo OK');
	} finally {
		await ctx.close();
	}
})().catch((e) => {
	console.error(e);
	process.exitCode = 1;
});
