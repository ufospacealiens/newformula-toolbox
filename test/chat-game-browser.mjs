// 在四款遊戲裡聊天：隔壁吹牛骰子的共用檔（nf-chat-game.js、nf-chat.js）＋真的大廳程式，用真的瀏覽器跑。
// 只跑這一份：node test/chat-game-browser.mjs；要截圖：CHAT_SHOTS=資料夾
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { handleGame } from '../lib/game-server.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), DICE = path.resolve(ROOT, '../liar-dice/public');
const KIT = path.resolve(ROOT, '../newformula-chat/test-kit.mjs'), SHOTS = process.env.CHAT_SHOTS || '';
const TAIL = '.gametime-library-f5948618.workers.dev', SITE = 'https://liar-dice' + TAIL, HOST = 'newformula-chat' + TAIL;

if (!fs.existsSync(KIT) || !fs.existsSync(path.join(DICE, 'nf-chat-game.js'))) console.log('提醒：隔壁沒有 newformula-chat 或 liar-dice，這次沒測遊戲裡的聊天。');
else await run();

async function run() {
  const { makeHall, makeStore, fakeSocket, worker, rules } = await import(pathToFileURL(KIT));
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const sql = new DatabaseSync(':memory:'), sha = (t) => createHash('sha256').update(t).digest('hex');
  sql.exec(fs.readFileSync(path.join(ROOT, 'schema/game.sql'), 'utf8'));
  const stmt = (q, args = []) => ({ q, args, bind: (...a) => stmt(q, a), first: async () => sql.prepare(q).get(...args) ?? null, all: async () => ({ results: sql.prepare(q).all(...args) }), run: async () => ({ meta: { changes: sql.prepare(q).run(...args).changes } }) });
  const db = { prepare: (q) => stmt(q), batch: async (l) => l.map((s) => ({ meta: { changes: sql.prepare(s.q).run(...s.args).changes } })) };
  const player = (id, name) => {
    const token = randomBytes(32).toString('hex');
    sql.prepare('INSERT INTO players (id, name, coins, created_at) VALUES (?, ?, 100, 1)').run(id, name);
    sql.prepare('INSERT INTO player_levels (player_id, points, daily_day, daily_points, avatar_slug, avatar_v, updated_at) VALUES (?, 500, ?, 0, ?, 0, 1)').run(id, '2026-01-01', sha(id).slice(0, 16));
    sql.prepare('INSERT INTO sessions (token_hash, player_id, expires_at) VALUES (?, ?, ?)').run(sha(token), id, Date.now() + 50 * 86400e3);
    return { id, name, token };
  };
  const fish = player('g:4', '小魚乾'), zhe = player('g:2', '阿哲');
  const online = { ids: [], guests: 0, busy: [] }, bind = { fetch: async () => Response.json(online) };
  const hallEnv = { GAME_DB: db, ...Object.fromEntries(Object.values(rules.GAMES).map((g) => [g.bind, bind])) };
  const h = makeHall(makeStore(), hallEnv);
  let shift = 0, who = null;
  h.hall.clock = () => Date.now() + shift;
  const env = { ...hallEnv, ORIGINS: SITE, HALL: { idFromName: (x) => x, get: () => ({ fetch: async (r) => { who = JSON.parse(decodeURIComponent(r.headers.get('X-Chat-Who'))); return new Response(null); } }) } };
  const friend = fakeSocket();
  await h.hall.join(friend, { pid: zhe.id, n: zhe.name, lv: 4, g: 'werewolf' });
  const talk = (x) => { shift += 3000; return h.do(friend, { type: 'say', x, id: randomBytes(6).toString('hex') }); };
  const quiet = () => h.hall.sockets('quiet').filter((s) => h.hall.who(s).pid === fish.id);

  // 頁面：吹牛骰子真的樣式和上方列，主程式換成只裝聊天的小程式
  const html = fs.readFileSync(path.join(DICE, 'index.html'), 'utf8');
  const page0 = html.slice(0, html.indexOf('<body')) + '<body class="in-room">' + html.match(/<header class="top"[\s\S]*?<\/header>/)[0].replace(' hidden', '') + '<main style="height:600px"></main><script type="module" src="/t.js"></script></body></html>';
  const boot = `import { applyNameplateEl, avatarUrlOf, colorIndexOf, firstCharOf } from './nf-ui.js';
    import { mountGameChat } from './nf-chat-game.js';
    const $ = (id) => document.getElementById(id);
    window.keys = 0; document.addEventListener('keydown', () => window.keys++);
    window.acct = await (await fetch('/api/game/me')).json();
    window.gc = mountGameChat({ row: $('top-right'), bar: $('top'), className: 'btn-mute btn-ic', account: () => window.acct, loginHref: () => 'https://newformula.pages.dev/login?r=1234', ui: { applyNameplateEl, avatarUrlOf, colorIndexOf, firstCharOf } });
    window.gc.show(true);`;
  // 挑桌子那一頁：真的那一排，圖示要放在音樂前面
  const hallHtml = html.match(/<header class="hall-head">[\s\S]*?<\/header>/)[0], roomTop = html.match(/<header class="top"[\s\S]*?<\/header>/)[0];
  const page1 = html.slice(0, html.indexOf('<body')) + '<body>' + roomTop + '<div class="view-home hall" id="hall-box">' + hallHtml + '</div><script type="module" src="/t.js"></script></body></html>';
  const boot1 = boot.replace('window.gc.show(true);', `const { HALL_ICON } = await import('./hall.js'); $('btn-home-bgm').innerHTML = HALL_ICON.bgm; $('btn-home-rules').innerHTML = HALL_ICON.rules; window.hallRow = document.querySelector('.hall-right'); window.gc.show(true, window.hallRow);`);
  const MIME = { '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webp': 'image/webp' };
  const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch({ channel: 'msedge' })).catch(() => chromium.launch());
  const errors = [], calls = [], sockets = [];
  async function open({ as = null, width = 390, height = 780, hall = false } = {}) {
    const ctx = await browser.newContext({ viewport: { width, height }, isMobile: width < 700, hasTouch: width < 700, deviceScaleFactor: 2 });
    await ctx.route('**/*', async (route) => {
      const q = route.request(), url = new URL(q.url());
      if (url.origin !== SITE) return route.abort();
      if (url.pathname.startsWith('/api/game/')) {
        calls.push(url.pathname);
        const res = await handleGame(new Request(url, { method: q.method(), headers: { Origin: SITE, Cookie: as ? 'nf_game=' + as.token : '' } }), { GAME_DB: db, GOOGLE_CLIENT_ID: 'test' }, url.pathname.slice(10), Date.now());
        return route.fulfill({ status: res.status, contentType: 'application/json', body: await res.text() });
      }
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html; charset=utf-8', body: hall ? page1 : page0 });
      if (url.pathname === '/t.js') return route.fulfill({ contentType: 'text/javascript; charset=utf-8', body: hall ? boot1 : boot });
      const file = path.join(DICE, url.pathname);
      return fs.existsSync(file) ? route.fulfill({ body: fs.readFileSync(file), contentType: MIME[path.extname(file)] || 'application/octet-stream' }) : route.fulfill({ status: 404 });
    });
    await ctx.routeWebSocket((u) => u.hostname === HOST, async (page) => {
      const early = [];
      let ws = null;
      page.onMessage((m) => { if (m === 'ping') page.send('pong'); else if (ws) h.hall.webSocketMessage(ws, m); else early.push(m); });
      who = null;
      const res = await worker.default.fetch(new Request(page.url().replace('wss:', 'https:'), { headers: { Origin: SITE, Upgrade: 'websocket' } }), env);
      if (res.status !== 200) { page.close({ code: 1011 }); return; }
      const mine = who;
      ws = fakeSocket();
      ws.onsend = (t) => page.send(t);
      ws.onclosed = (code) => page.close({ code });
      page.onClose(() => { if (ws.readyState === 1) { ws.readyState = 3; h.hall.webSocketClose(ws, 1000); } });
      sockets.push({ page, ws, quiet: Boolean(mine.quiet) });
      await h.hall.join(ws, mine);
      for (const m of early) h.hall.webSocketMessage(ws, m);
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(SITE + '/');
    await page.locator('#btn-chat').waitFor();
    return page;
  }
  const until = async (fn, what) => { for (let i = 0; i < 160; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 50)); } assert.fail('等不到：' + what); };
  const step = async (name, fn) => { await fn(); console.log('✓ ' + name); };
  const shot = async (page, name) => { if (SHOTS) { await page.waitForTimeout(300); await page.screenshot({ path: path.join(SHOTS, name + '.png') }); } };
  const rect = (page, sel) => page.locator(sel).evaluate(async (e) => { await Promise.all(e.getAnimations().filter((x) => x.effect.getTiming().iterations !== Infinity).map((x) => x.finished)); const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; });

  try {
    let p;
    await step('進房間才有圖示；安靜連上，算在線、看不到大家聊什麼', async () => {
      p = await open({ as: fish });
      await until(() => quiet().length === 1, '安靜連線');
      assert.equal(h.hall.who(quiet()[0]).g, 'liar-dice');
      assert.equal(await p.locator('.nf-chat-dot').isVisible(), false);
      assert.equal(await p.locator('#top-right > *').first().getAttribute('id'), 'btn-chat', '在最左邊');
      await talk('大家好');
      assert.deepEqual(quiet()[0].out.map((d) => d.type), ['quiet']);
      await shot(p, '遊戲-平常');
    });
    await step('有人 @ 我：蓋在遊戲名字上 4 秒就收回，留紅點；不碰圖示、不碰牌桌、不碰手機最上緣', async () => {
      await talk('@小魚乾 缺你一個！');
      await p.locator('.nf-call', { hasText: '阿哲' }).waitFor();
      assert.equal((await p.locator('.nf-call').innerText()).replace(/\s+/g, ' ').trim(), '阿 阿哲 缺你一個！');
      const c = await rect(p, '.nf-call'), i = await rect(p, '#btn-chat'), bar = await rect(p, '#top');
      assert.ok(c.r <= i.l && c.l >= 0 && c.t >= 5 && c.b <= bar.b + 1, JSON.stringify([c, i, bar]));
      assert.equal(await p.locator('.nf-chat-dot').isVisible(), true);
      await shot(p, '遊戲-有人找');
      await p.locator('.nf-call').waitFor({ state: 'hidden', timeout: 5000 });
      assert.equal(await p.locator('.nf-chat-dot').isVisible(), true, '紅點要留著');
    });
    await step('斷線自動接回，紅點還在；鑰匙失效會自己換新的', async () => {
      quiet()[0].close(1011);
      await until(() => quiet().length === 1, '重新連上');
      await until(() => p.locator('.nf-chat-dot').isVisible(), '紅點');
      const n = calls.filter((c) => c.endsWith('/peek')).length;
      await p.evaluate(() => localStorage.setItem('nf-chat-peek', JSON.stringify({ t: 'f'.repeat(64), until: Date.now() + 9e8, n: '小魚乾' })));
      quiet()[0].close(1011);
      await until(() => quiet().length === 1, '換鑰匙後連上');
      assert.equal(calls.filter((c) => c.endsWith('/peek')).length, n + 1);
    });
    await step('點開：同一個聊天視窗，紅點消失；名字旁邊有他在玩的遊戲；打字不會觸發遊戲的快速鍵', async () => {
      await p.locator('#btn-chat').click();
      await p.locator('.ch-m', { hasText: '缺你一個' }).waitFor();
      assert.equal(await p.locator('.nf-chat-dot').isVisible(), false);
      assert.match(await p.locator('#btn-chat').getAttribute('class'), /is-on/);
      const g = p.locator('.ch-m .ch-g').first();
      await until(() => g.evaluate((e) => e.complete && e.naturalWidth > 0), '小圖示');
      assert.equal(await g.getAttribute('alt'), '正在玩狼人殺');
      await p.locator('#ch-in').pressSequentially('好，abc');
      assert.equal(await p.evaluate(() => window.keys), 0);
      await p.locator('#ch-send').click();
      await until(() => h.hall.live.at(-1).x === '好，abc', '送到大廳');
      await p.locator('.ch-m:not(.wait)', { hasText: '好，abc' }).waitFor();
      const d = await rect(p, '#ch-dlg'), i = await rect(p, '#btn-chat'), send = await rect(p, '#ch-send');
      assert.ok(d.t >= i.b && d.l === 16 && d.b === 780 - 16, JSON.stringify([d, i])); assert.deepEqual([send.w, send.h], [38, 38], '遊戲的樣式不能影響聊天視窗');
      assert.deepEqual(await p.evaluate(() => ['ch-go', 'ch-send', 'ch-x'].map((id) => getComputedStyle(document.getElementById('nf-chat').shadowRoot.getElementById(id)).color)), ['rgb(255, 255, 255)', 'rgb(255, 255, 255)', 'rgb(37, 35, 31)'], '按鈕的字要看得到');
      await shot(p, '遊戲-點開');
      // 誰在線上：遊戲裡是同一份名單，從右邊滑出來
      await p.locator('#ch-n').click();
      await p.locator('.ch-p', { hasText: '小魚乾正在玩吹牛骰子' }).waitFor();
      const s = await rect(p, '#ch-side'); assert.deepEqual([s.r, s.b, s.w], [d.r - 2, d.b - 2, 158]);
      await shot(p, '遊戲-誰在線上');
      await p.locator('#ch-n').click(); await p.locator('#ch-side').waitFor({ state: 'hidden' });
    });
    await step('聊到一半輪到我：發光加倒數，點一下回牌桌；沒輪到就收起來', async () => {
      await p.evaluate(() => window.gc.turn(Date.now() + 12000));
      await p.locator('.ch-turn', { hasText: /輪到你1[12]/ }).waitFor();
      assert.match(await p.locator('#ch-dlg').getAttribute('class'), /turn/);
      const t = await rect(p, '.ch-turn'), d = await rect(p, '#ch-dlg');
      assert.ok(t.t >= 5 && t.t < d.t && t.b > d.t && t.b < d.t + 34, JSON.stringify([t, d]));
      await shot(p, '遊戲-輪到你');
      await p.evaluate(() => window.gc.turn(0)); assert.equal(await p.locator('.ch-turn').isVisible(), false);
      await p.evaluate(() => window.gc.turn(-1)); await p.locator('.ch-turn', { hasText: /^輪到你$/ }).waitFor();
      await p.locator('.ch-turn').click();
      assert.equal(await p.locator('#ch-dlg').evaluate((e) => e.open), false);
      assert.doesNotMatch(await p.locator('#btn-chat').getAttribute('class'), /is-on/);
      await p.evaluate(() => window.gc.turn(0));
      // 坐太久要被請離座：聊天蓋住那張卡，一樣發光提醒
      await p.locator('#btn-chat').click();
      await p.evaluate(() => document.dispatchEvent(new CustomEvent('nf-idle', { detail: 45000 })));
      await p.locator('.ch-turn', { hasText: /你還在嗎？4[45]/ }).waitFor();
      await p.evaluate(() => document.dispatchEvent(new CustomEvent('nf-idle', { detail: 0 })));
      assert.equal(await p.locator('.ch-turn').isVisible(), false);
    });
    await step('狼人殺開打：開著的聊天馬上關、打不開；有人 @ 只亮紅點；打完就能看', async () => {
      await p.evaluate(() => window.gc.lock(true));
      assert.equal(await p.locator('#ch-dlg').evaluate((e) => e.open), false);
      await p.locator('.nf-call.is-lock', { hasText: '打完這局再看' }).waitFor();
      assert.equal(await p.locator('.nf-chat-lock').isVisible(), true);
      await p.locator('.nf-call').waitFor({ state: 'hidden', timeout: 5000 });
      await until(() => !h.hall.chatting().has(fish.id), '離開聊天');
      await talk('@小魚乾 你是什麼身分');
      await p.locator('.nf-chat-dot').waitFor();
      assert.equal(await p.locator('.nf-call').isVisible(), false, '不能跳出內容');
      await p.locator('#btn-chat').click();
      await p.locator('.nf-call.is-lock').waitFor();
      assert.equal(await p.locator('#ch-dlg').evaluate((e) => e.open), false);
      await shot(p, '遊戲-鎖住');
      await p.evaluate(() => window.gc.lock(false));
      await p.locator('#btn-chat').click();
      await p.locator('.ch-m', { hasText: '你是什麼身分' }).waitFor();
    });
    await step('就算改掉網頁上的鎖，伺服器也不讓看', async () => {
      online.busy = [fish.id]; shift += 61e3;
      await talk('誰是狼');
      await until(() => p.locator('#ch-dlg').evaluate((e) => !e.open), '伺服器關掉');
      assert.equal(await p.locator('.ch-m').count(), 0);
      shift += 4e3;
      await p.locator('#btn-chat').click();
      await p.locator('.nf-call.is-lock').waitFor();
      assert.equal(await p.locator('.ch-m').count(), 0);
      online.busy = []; shift += 61e3; await talk('打完了');
      await p.locator('#btn-chat').click();
      await p.locator('.ch-m', { hasText: '打完了' }).waitFor();
      await p.locator('#ch-x').click();
    });
    await step('離開房間：圖示收起來、不再連著；換帳號會換一把鑰匙', async () => {
      await p.evaluate(() => window.gc.show(false));
      assert.equal(await p.locator('#btn-chat').isVisible(), false);
      await until(() => quiet().length === 0, '斷線');
      const n = calls.filter((c) => c.endsWith('/peek')).length;
      await p.evaluate(() => window.gc.show(true)); await until(() => quiet().length === 1, '再連上');
      assert.equal(calls.filter((c) => c.endsWith('/peek')).length, n, '同一個帳號不用重拿');
      await p.evaluate(() => { window.gc.show(false); window.acct = { ...window.acct, name: '別人' }; window.gc.show(true); });
      await until(() => calls.filter((c) => c.endsWith('/peek')).length === n + 1, '重新拿鑰匙');
      await p.context().close();
    });
    await step('沒登入：看不到內容，給登入按鈕，也不會一直連', async () => {
      const at = sockets.length, g = await open();
      await g.locator('#btn-chat').click();
      await g.locator('#ch-login').waitFor();
      assert.equal(await g.locator('#ch-login a').getAttribute('href'), 'https://newformula.pages.dev/login?r=1234');
      assert.equal(await g.locator('#ch-body').isVisible(), false);
      assert.equal(await g.locator('#ch-n').isVisible(), false, '不知道幾個人在線，就不要留一顆點');
      await shot(g, '遊戲-沒登入');
      assert.equal(sockets.length, at);
      await g.context().close();
    });
    await step('挑桌子那一頁：聊天在音樂前面，整排都是圖示；被 @ 不蓋按鈕；進桌子同一條連線、紅點還在', async () => {
      for (const width of [320, 360, 390, 1280]) {
        const g = await open({ as: fish, width, hall: true });
        await until(() => quiet().length === 1, '安靜連線');
        assert.deepEqual(await g.evaluate(() => [...document.querySelector('.hall-right').children].filter((e) => !e.matches('.hall-bar')).map((e) => e.id || 'exit')), ['btn-chat', 'btn-home-bgm', 'btn-home-rules', 'exit']);
        const box = await g.evaluate(() => { const q = (e) => { const r = e.getBoundingClientRect(); return [r.left, r.right, r.top, r.bottom]; }, t = document.createRange(); t.selectNodeContents(document.querySelector('.hall-title h1')); return { h1: q(t), bts: [...document.querySelectorAll('.hall-right > .hall-bt')].map(q) }; });
        assert.ok(box.h1[1] + 4 <= box.bts[0][0], width + ' 標題被壓到 ' + JSON.stringify(box)); assert.ok(box.bts.at(-1)[1] <= width);
        assert.equal(new Set(box.bts.map((b) => Math.round(b[1] - b[0]))).size, 1, '一樣大 ' + JSON.stringify(box.bts));
        assert.equal((await g.locator('.hall-right > .hall-bt').allInnerTexts()).join(''), '', '只有圖示');
        assert.deepEqual(await g.evaluate(() => { const b = document.getElementById('btn-home-bgm'), v = () => [...b.children].map((e) => getComputedStyle(e).display); const on = v(); b.classList.add('is-off'); const off = v(); b.classList.remove('is-off'); return [on, off]; }), [['block', 'none'], ['none', 'block']], '音樂關掉換成有斜線的');
        await talk('@小魚乾 來一局嗎' + width);
        await g.locator('.nf-call', { hasText: '來一局嗎' + width }).waitFor();
        const c = await rect(g, '.nf-call');
        const hit = await g.evaluate((c) => [...document.querySelectorAll('.hall-right .hall-bt, .hall-right .hall-bar button')].filter((e) => { const r = e.getBoundingClientRect(); return r.left < c.r && r.right > c.l && r.top < c.b && r.bottom > c.t; }).map((e) => e.id), c);
        assert.deepEqual(hit, [], width + ' 提示蓋到按鈕'); assert.ok(c.l >= 0 && c.r <= width && c.w > 100, JSON.stringify(c));
        await shot(g, '挑桌子-' + width);
        const ws = quiet()[0];
        await g.evaluate(() => { document.getElementById('hall-box').hidden = true; document.getElementById('top').hidden = false; document.body.className = 'in-room'; window.gc.show(true); });
        assert.equal(await g.locator('#top-right > *').first().getAttribute('id'), 'btn-chat'); assert.match(await g.locator('#btn-chat').getAttribute('class'), /btn-mute/); assert.doesNotMatch(await g.locator('#btn-chat').getAttribute('class'), /hall-/);
        assert.equal(await g.locator('.nf-chat-dot').isVisible(), true); assert.equal(quiet().length === 1 && quiet()[0] === ws, true, '不用重新連線');
        await g.evaluate(() => { document.getElementById('hall-box').hidden = false; document.getElementById('top').hidden = true; document.body.className = ''; window.gc.show(true, window.hallRow); });
        await g.locator('#btn-chat').click(); await g.locator('.ch-m', { hasText: '來一局嗎' + width }).waitFor();
        const d = await rect(g, '#ch-dlg'); assert.ok(d.l >= 0 && d.r <= width && d.t >= 0 && d.b <= 780, JSON.stringify(d)); if (width < 700) assert.ok(d.t >= box.bts[0][3], '視窗從圖示下面開始');
        await shot(g, '挑桌子-點開-' + width);
        await g.context().close(); await until(() => quiet().length === 0, '斷線');
      }
    });
    await step('很窄的手機和電腦：不會超出畫面', async () => {
      for (const [width, height] of [[320, 568], [844, 390], [1280, 800]]) {
        const g = await open({ as: fish, width, height });
        await until(() => quiet().length === 1, '安靜連線');
        await talk('@小魚乾 這是一句很長很長的話，看看會不會把上面那一排擠壞掉或是跑出畫面');
        await g.locator('.nf-call').waitFor();
        const c = await rect(g, '.nf-call'), i = await rect(g, '#btn-chat');
        assert.ok(c.l >= 0 && c.r <= i.l && c.w <= 300, width + JSON.stringify([c, i]));
        await g.locator('.nf-call').click();
        await g.locator('.ch-m').first().waitFor();
        await g.evaluate(() => window.gc.turn(Date.now() + 9000));
        await g.locator('.ch-turn').waitFor();
        const d = await rect(g, '#ch-dlg'), t = await rect(g, '.ch-turn');
        assert.ok(d.l >= 0 && d.t >= 0 && d.r <= width && d.b <= height && t.t >= 5 && d.h > 180, width + JSON.stringify([d, t]));
        assert.equal(await g.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        await shot(g, '遊戲-' + width);
        await g.evaluate(() => window.gc.turn(0));
        await g.locator('#ch-n').click(); await g.locator('.ch-p').nth(1).waitFor();
        const w = await rect(g, '#ch-dlg'), s = await rect(g, '#ch-side'), n = await rect(g, '#ch-n'), x = await rect(g, '#ch-x');
        assert.ok(w.l >= 0 && w.r <= width && s.r <= w.r && s.b <= w.b && n.r <= x.l && n.h === 30, width + JSON.stringify([w, s, n, x])); assert.equal(w.w, width > 720 ? 698 : d.w);
        await shot(g, '遊戲-誰在線上-' + width);
        await g.context().close();
      }
    });
    assert.deepEqual(errors, []);
    console.log('PASS 在遊戲裡聊天');
  } finally { await browser.close(); }
}
