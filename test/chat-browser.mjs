// 聊天大廳：真的官網頁面＋真的大廳程式（隔壁的私人專案 newformula-chat）接起來，用真的瀏覽器跑。
// 只跑這一份：node test/chat-browser.mjs；要截圖：CHAT_SHOTS=資料夾 node test/chat-browser.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { handleGame } from '../lib/game-server.js';
import { onRequestPost as chatApi } from '../functions/api/chat/[kind].js';
import { onRequestPost as adminApi } from '../functions/api/private/chat.js';
import { onRequest as privateApi } from '../functions/api/private/[[path]].js';
import { onRequestGet as session } from '../functions/api/private/session.js';
import { statsFixture, statsTestEnv } from './private-stats.mjs';
import { makeStatsLoader } from '../lib/private-stats.js';
import { makeStatsHandler } from '../functions/api/private/stats.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), PUB = path.join(ROOT, 'public');
const CHAT = path.resolve(ROOT, '../newformula-chat/test-kit.mjs'), SHOTS = process.env.CHAT_SHOTS || '';
const HOST = 'newformula-chat.gametime-library-f5948618.workers.dev', SITE = 'https://newformula.pages.dev';
const headers = fs.readFileSync(path.join(PUB, '_headers'), 'utf8');
const CSP = headers.match(/Content-Security-Policy: (.+)/)[1].trim();

// 連線網址要在安全設定裡放行，不然正式站會連不上（測試用的假連線不會被擋，所以另外查）
const src = fs.readFileSync(path.join(PUB, 'chat.js'), 'utf8');
assert.ok(src.includes(`CHAT_HOST = '${HOST}'`));
for (const s of ['https://', 'wss://']) assert.ok(CSP.match(/connect-src ([^;]+)/)[1].split(' ').includes(s + HOST), `安全設定沒有放行 ${s}${HOST}`);

if (!fs.existsSync(CHAT)) console.log('提醒：隔壁沒有 newformula-chat，這次沒測聊天大廳的畫面。');
else await run();

async function run() {
  const { makeHall, makeStore, fakeSocket, worker, rules } = await import(pathToFileURL(CHAT));
  const { mkdirSync } = fs;
  if (SHOTS) mkdirSync(SHOTS, { recursive: true });

  // ---------- 資料庫、玩家 ----------
  const sql = new DatabaseSync(':memory:');
  sql.exec(fs.readFileSync(path.join(ROOT, 'schema/game.sql'), 'utf8'));
  const stmt = (q, args = []) => ({
    q, args, bind: (...a) => stmt(q, a), first: async () => sql.prepare(q).get(...args) ?? null,
    all: async () => ({ results: sql.prepare(q).all(...args) }), run: async () => ({ meta: { changes: sql.prepare(q).run(...args).changes } }),
  });
  const db = { prepare: (q) => stmt(q), batch: async (l) => l.map((s) => (/RETURNING/i.test(s.q) ? { results: sql.prepare(s.q).all(...s.args) } : { meta: { changes: sql.prepare(s.q).run(...s.args).changes } })) };
  const sha = (t) => createHash('sha256').update(t).digest('hex');
  const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
  function player(id, name, points, np = '') {
    const token = randomBytes(32).toString('hex');
    sql.prepare('INSERT INTO players (id, name, coins, gift_pos, gift_count, gift_day, created_at) VALUES (?, ?, 12300, 0, 1, ?, 1)').run(id, name, today);
    sql.prepare('INSERT INTO player_levels (player_id, points, daily_day, daily_points, avatar_slug, avatar_v, updated_at) VALUES (?, ?, ?, 0, ?, 0, 1)').run(id, points, today, sha(id).slice(0, 16));
    if (np) {
      sql.prepare('INSERT INTO player_shop (player_id, rename_cards, free_rename_used, eq_nameplate, updated_at) VALUES (?, 0, 1, ?, 1)').run(id, np);
      sql.prepare('INSERT INTO player_items (player_id, item_id, bought_at) VALUES (?, ?, 1)').run(id, np);
    }
    sql.prepare('INSERT INTO sessions (token_hash, player_id, expires_at) VALUES (?, ?, ?)').run(sha(token), id, Date.now() + 50 * 86400e3);
    return { id, name, token };
  }
  const arco = player('g:1', 'Arco', 4000, 'np_flame'), cher = player('g:2', '阿哲', 400), mia = player('g:3', 'Mia', 9000, 'np_gold'), fish = player('g:4', '小魚乾', 3000, 'np_sakura'), king = player('g:5', '大胃王', 1800, 'np_neon'), wang = player('g:6', '老王賣瓜', 150);

  // ---------- 真的大廳 ----------
  const game = { reply: { code: '4321' }, status: 200, info: { exists: true, playerCount: 2, maxPlayers: 6, phase: 'waiting' }, asked: [] };
  const gameBind = { fetch: async (url, init) => { game.asked.push([url, init]); if (String(url).endsWith('/api/zone')) return Response.json({ ok: true }); return Response.json(String(url).endsWith('/api/new') ? game.reply : game.info, { status: String(url).endsWith('/api/new') ? game.status : 200 }); } };
  const hallEnv = { GAME_DB: db, ...Object.fromEntries(Object.values(rules.GAMES).map((g) => [g.bind, gameBind])) };
  const h = makeHall(makeStore(), hallEnv);
  let shift = 0;
  h.hall.clock = () => Date.now() + shift;
  let who = null;
  const env = { ...hallEnv, ORIGINS: SITE, HALL: { idFromName: (x) => x, get: () => ({ fetch: async (r, init) => { const u = typeof r === 'string' ? r : r.url; if (!u.endsWith('/ws')) return h.hall.fetch(new Request(u, init)); who = JSON.parse(decodeURIComponent(r.headers.get('X-Chat-Who'))); return new Response(null); } }) } };
  const viaDoor = (url, up, post) => worker.default.fetch(new Request(url, { ...(post && { method: 'POST', body: post }), headers: { Origin: SITE, ...(up && { Upgrade: 'websocket' }) } }), env);
  const join = async (p) => { const ws = fakeSocket(); await h.hall.join(ws, p); return ws; };
  const talk = async (ws, x) => { await h.do(ws, { type: 'say', x, id: randomBytes(6).toString('hex') }); };
  const prof = (p, lv, np) => ({ pid: p.id, n: p.name, lv, np });

  // ---------- 瀏覽器 ----------
  const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.png': 'image/png', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.json': 'application/json', '.webmanifest': 'application/json', '.mp3': 'audio/mpeg' };
  const statsHandler = makeStatsHandler(makeStatsLoader({ clock: () => Date.now(), fetcher: statsFixture({ workerRequests: 100 }) }));
  const privateEnv = { ...statsTestEnv, GAME_DB: db, PRIVATE: { get: () => null } };
  const browser = await chromium.launch({ channel: 'chrome', ignoreDefaultArgs: ['--hide-scrollbars'] }).catch(() => chromium.launch({ channel: 'msedge' })).catch(() => chromium.launch());
  const errors = [], fontAsked = [], calls = [];
  let net = true, peekFails = 0, sockets = [], whos = 0;

  async function open({ as = null, width = 1280, height = 800, phone = false, unlocked = false, go = '/#games' } = {}) {
    const ctx = await browser.newContext({ viewport: { width, height }, isMobile: phone, hasTouch: phone, deviceScaleFactor: phone ? 2 : 1, reducedMotion: 'reduce' });
    let cookie = '';
    await ctx.route('**/*', async (route) => {
      const q = route.request(), url = new URL(q.url());
      if (url.hostname === 'fonts.googleapis.com') { fontAsked.push(url.searchParams.get('text') || ''); return route.fulfill({ contentType: 'text/css', body: '' }); }
      if (url.hostname === HOST) {
        if (!net || (url.pathname === '/peek' && peekFails-- > 0)) return route.abort();
        const res = await viaDoor(url.href, false, q.method() === 'POST' && q.postData());
        return route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: await res.text() });
      }
      if (url.origin !== SITE) return route.abort();
      if (url.pathname.startsWith('/api/')) {
        if (!net) return route.abort();
        calls.push(q.method() + ' ' + url.pathname);
        const request = new Request(url, { method: q.method(), body: q.postData() || undefined, headers: { 'Content-Type': 'application/json', Origin: SITE, Cookie: [as && 'nf_game=' + as.token, cookie].filter(Boolean).join('; ') } });
        const [, , area, name = ''] = url.pathname.split('/');
        let res = new Response('{}', { status: 404 });
        if (area === 'game') res = await handleGame(request, { GAME_DB: db, GOOGLE_CLIENT_ID: 'test' }, url.pathname.slice(10), Date.now());
        else if (area === 'chat') res = await chatApi({ request, env: { GAME_DB: db }, params: { kind: name } });
        else if (area === 'private') {
          const arg = { request, env: privateEnv, params: { path: name } };
          res = name === 'chat' ? await adminApi(arg) : name === 'session' ? await session(arg) : name === 'stats' ? await statsHandler(arg) : await privateApi(arg);
          const set = res.headers.getSetCookie?.()[0];
          if (set) cookie = set.split(';')[0];
        } else if (area === 'live') res = Response.json({});
        const out = Object.fromEntries(res.headers);
        delete out['set-cookie'];
        return route.fulfill({ status: res.status, headers: out, body: Buffer.from(await res.arrayBuffer()) });
      }
      const file = path.join(PUB, url.pathname === '/' ? 'index.html' : url.pathname.slice(1));
      if (!file.startsWith(PUB) || !fs.existsSync(file)) return route.fulfill({ status: 404 });
      const quick = file.endsWith('.css') ? '\n*, *::before, *::after { animation: none !important; transition: none !important; }' : ''; // 這支只測聊天，滑動先關掉，位置才量得準（網頁本身不再因為「減少動態效果」關動畫，2026-12-30）
      return route.fulfill({ status: 200, body: quick ? fs.readFileSync(file, 'utf8') + quick : fs.readFileSync(file), headers: { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Content-Security-Policy': CSP } });
    });
    await ctx.routeWebSocket((u) => u.hostname === HOST, async (page) => {
      if (!net) { page.close({ code: 1011 }); return; }
      const url = page.url().replace('wss:', 'https:');
      const early = [];
      let ws = null;
      page.onMessage((m) => { if (m === '{"type":"who"}') whos++; if (m === 'ping') page.send('pong'); else if (ws) h.hall.webSocketMessage(ws, m); else early.push(m); });
      who = null;
      const res = await viaDoor(url, true);
      if (res.status !== 200) { page.close({ code: 1011 }); return; }
      const mine = who;
      ws = fakeSocket();
      ws.onsend = (t) => page.send(t);
      ws.onclosed = (code) => page.close({ code });
      page.onClose(() => { if (ws.readyState === 1) { ws.readyState = 3; h.hall.webSocketClose(ws, 1000); } });
      sockets.push({ page, ws });
      await h.hall.join(ws, mine);
      for (const m of early) h.hall.webSocketMessage(ws, m);
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (/Content Security Policy|Refused/i.test(m.text())) errors.push(m.text()); });
    await page.goto(SITE + go);
    await page.locator('#rack .slot').first().waitFor();
    if (unlocked) {
      await page.locator('#lock').click();
      await page.locator('#unlock-pw').fill(statsTestEnv.PRIVATE_PASSWORD);
      await page.locator('#unlock-ok').click();
      await page.locator('#lock.open').waitFor();
    }
    return page;
  }
  const shot = async (page, name) => { if (SHOTS) { await page.waitForTimeout(250); await page.screenshot({ path: path.join(SHOTS, name + '.png') }); } };
  const texts = (page) => page.locator('#ch-list .ch-m:not(.wait) .ch-t').allTextContents();
  const until = async (fn, what) => { for (let i = 0; i < 100; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 50)); } assert.fail('等不到：' + what); };
  const enter = async (page, id = '#ch-enter') => { await page.locator(id).click(); await page.locator('#ch-n:not(.off)').waitFor(); };
  const speak = async (page, x) => { await page.locator('#ch-in').fill(x); await page.locator('#ch-in').press('Enter'); };
  const cut = async (page, x) => { shift += 11e3; await speak(page, x); }; // 大廳時間往前跳，不會算成講太快
  const step = async (name, fn) => { await fn(); console.log('✓ ' + name); };

  try {
    const seed = {};
    for (const [p, lv, np] of [[cher, 4], [fish, 7, 'np_sakura'], [mia, 9, 'np_gold'], [wang, 3], [king, 6, 'np_neon']]) seed[p.name] = await join(prof(p, lv, np));

    await step('沒登入：看得到人數、看不到內容，要先登入', async () => {
      await talk(seed['阿哲'], '有人要玩骰子嗎，缺兩個');
      await talk(seed['小魚乾'], '我可以！');
      peekFails = 1; // 第一次連不上，幾秒後自己再試
      const page = await open();
      await page.locator('#ch-card-n', { hasText: '5 人在線' }).waitFor();
      assert.equal(await page.locator('#ch-card-last').textContent(), '登入後就能一起聊');
      assert.ok(!(await page.content()).includes('缺兩個'));
      await page.locator('#ch-enter').click();
      await page.locator('#ch-login').waitFor();
      assert.equal(await page.locator('#ch-foot').isVisible(), false);
      assert.deepEqual([await page.locator('#ch-n').textContent(), await page.locator('#ch-n').isDisabled()], ['5 人在線', true], '沒登入只看得到人數，不能看有誰');
      assert.equal(await page.locator('#ch-login a').getAttribute('href'), '/api/game/auth/start');
      assert.ok(!calls.includes('POST /api/game/chat/enter'));
      await shot(page, '電腦-沒登入');
      await page.context().close();
      // 直接打後端也拿不到
      const res = await chatApi({ request: new Request(SITE + '/api/chat/enter', { method: 'POST' }), env: { GAME_DB: db }, params: { kind: 'enter' } });
      assert.equal(res.status, 401);
      const other = await chatApi({ request: new Request(SITE + '/api/chat/enter', { method: 'POST', headers: { Origin: 'https://evil.com', Cookie: 'nf_game=' + arco.token } }), env: { GAME_DB: db }, params: { kind: 'enter' } });
      assert.equal(other.status, 403);
      assert.equal((await adminApi({ request: new Request(SITE + '/api/private/chat', { method: 'POST', headers: { Cookie: 'nf_game=' + arco.token } }), env: privateEnv })).status, 401);
    });

    await step('手機：點工具、點遊戲，說明從螢幕下面滑上來；按關閉就收起來', async () => {
      for (const [go, width, height] of [['/', 390, 664], ['/#games', 390, 664], ['/#games', 320, 568]]) {
        const page = await open({ width, height, phone: true, go });
        const box = () => page.evaluate(() => { const e = document.getElementById('panel'), r = e.getBoundingClientRect(); return { fixed: getComputedStyle(e).position === 'fixed', seen: getComputedStyle(e).visibility === 'visible' && r.top < innerHeight - 200 && r.bottom <= innerHeight + 1 }; });
        const before = await page.evaluate(() => document.documentElement.scrollHeight);
        assert.equal((await box()).seen, false);
        await page.locator('#rack .slot').first().tap();
        await until(async () => { const b = await box(); return b.fixed && b.seen; }, `${go} ${width} 點了要看得到說明`);
        assert.equal(await page.evaluate(() => document.documentElement.scrollHeight), before, '說明不能把頁面撐長');
        if (width === 390) await shot(page, go === '/' ? '手機-點工具' : '手機-點遊戲');
        await page.keyboard.press('Escape');
        await until(async () => !(await box()).seen, '收起來');
        await page.context().close();
      }
      // 電腦：說明排在聊天卡片下面
      const page = await open();
      await page.locator('#rack .slot').first().click();
      const [card, panel] = [await page.locator('#ch-card').boundingBox(), await page.locator('#panel').boundingBox()];
      assert.ok(panel.y >= card.y + card.height + 10 && panel.y < 400, '電腦的說明要在聊天卡片下面');
      await page.context().close();
    });

    const pc = await open({ as: arco });
    await step('卡片：在線人數和最新兩句；工具箱那一區不出現', async () => {
      await pc.locator('#ch-card-last p').nth(1).waitFor();
      assert.deepEqual(await pc.locator('#ch-card-last p').allTextContents(), ['阿哲有人要玩骰子嗎，缺兩個', '小魚乾我可以！']);
      await pc.locator('#tab-tools').click();
      assert.equal(await pc.locator('#ch-card').isVisible(), false);
      await pc.locator('#tab-games').click();
      const [card, intro] = [await pc.locator('#ch-card').boundingBox(), await pc.locator('#intro-games').boundingBox()];
      assert.ok(intro.y >= card.y + card.height + 10, '介紹要在卡片下面');
      const [was, now] = await pc.evaluate(() => { const c = document.getElementById('ch-card'), p = document.querySelector('#ch-card-last p'), a = c.offsetWidth, t = p.lastChild.textContent; p.lastChild.textContent = '很長的一句話'.repeat(15); const b = c.offsetWidth; p.lastChild.textContent = t; return [a, b]; });
      assert.equal(now, was, '最新一句很長，卡片也不能被撐寬');
      await shot(pc, '電腦-平常');
    });

    const mobile = await open({ as: cher, width: 390, height: 844, phone: true });
    await step('兩個人對話；別人打的程式碼只是文字；自己的不會重複', async () => {
      await enter(pc);
      await mobile.locator('#ch-bar-n').waitFor();
      await shot(mobile, '手機-平常');
      await enter(mobile, '#ch-bar');
      const picks = await pc.evaluate(async () => Object.entries((await import(document.querySelector('link[href*="/chat.js"], link[href^="chat.js"]').href)).CHAT_GAMES).map(([id, g]) => [id, g.name, g.opts]));
      assert.deepEqual(picks, JSON.parse(JSON.stringify(Object.entries(rules.GAMES).map(([id, g]) => [id, g.name, g.opts]))), '揪團選項要和伺服器一樣');
      await cut(pc, '+1，再 3 個就開');
      await until(async () => (await texts(mobile)).at(-1) === '+1，再 3 個就開', '手機收到');
      await cut(mobile, '<img src=x onerror=alert(1)> <b>哈</b>');
      await until(async () => (await texts(pc)).at(-1) === '<img src=x onerror=alert(1)> <b>哈</b>', '原樣顯示');
      assert.equal(await pc.locator('#ch-list .ch-t *').count(), 0);
      assert.equal(await pc.locator('#ch-list .wait').count(), 0);
      assert.equal((await texts(pc)).filter((t) => t.startsWith('+1')).length, 1);
      assert.equal(await pc.locator('#ch-list b.nf-np--np_flame').count(), 1, '名牌要顯示');
      assert.equal(await pc.locator('#ch-n').textContent(), '6 人在線', '同一個人不重複算');
    });

    await step('誰在線上：電腦往右變寬、聊天不動，會記住；手機從右邊滑出來，點旁邊、再按、返回都能收；有人進出會更新；收著不問伺服器', async () => {
      const at = (page, sel) => page.locator(sel).evaluate((e) => { const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round); });
      const names = (page) => page.locator('#ch-side .ch-p b').allTextContents(), isOn = (page) => page.locator('#ch-side').isVisible();
      assert.equal(whos, 0, '收著的時候不用問有誰');
      assert.equal(await isOn(pc), false);
      const [body, win] = [await at(pc, '#ch-body'), await at(pc, '#ch-dlg')];
      await pc.locator('#ch-n').click();
      await until(async () => (await names(pc)).length === 6, '名單');
      assert.deepEqual([(await names(pc))[0], [...await names(pc)].sort()], ['Arco', ['Arco', 'Mia', '大胃王', '小魚乾', '老王賣瓜', '阿哲'].sort()], '自己排第一個，人數和名單一樣');
      assert.deepEqual(await at(pc, '#ch-body'), body, '聊天的位置和寬度都不能動');
      const wide = await at(pc, '#ch-dlg'); assert.deepEqual([wide[0], wide[2] - win[2]], [win[0], 158], '往右變寬');
      assert.equal(await pc.locator('#ch-side').evaluate((e) => getComputedStyle(e).scrollbarWidth), 'none');
      await shot(pc, '電腦-誰在線上');
      const late = player('g:9', '晚到的', 10), ws = await join(prof(late, 1));
      await until(async () => (await names(pc)).includes('晚到的') && await pc.locator('#ch-n').textContent() === '7 人在線', '有人進來');
      ws.readyState = 3; h.hall.webSocketClose(ws, 1000); shift += 151e3; await h.hall.alarm();
      await until(async () => !(await names(pc)).includes('晚到的') && await pc.locator('#ch-n').textContent() === '6 人在線', '有人離開');
      await pc.locator('#ch-x').click();
      await enter(pc);
      await until(async () => (await names(pc)).length === 6 && await isOn(pc), '上次展開，這次打開還是展開');
      await pc.locator('#ch-go').click(); await pc.locator('#ch-sheet').waitFor(); await shot(pc, '電腦-展開時揪團'); await pc.keyboard.press('Escape');
      assert.equal(await isOn(pc), true, '關選單不會連名單一起關');
      await pc.locator('#ch-n').click();
      assert.deepEqual([await isOn(pc), await at(pc, '#ch-dlg')], [false, win], '收回來跟原本一樣');
      await pc.locator('#ch-x').click();
      await enter(pc);
      assert.equal(await isOn(pc), false, '收起來也會記住');

      for (const width of [320, 360, 390]) {
        const page = width === 390 ? mobile : await open({ as: wang, width, height: 740, phone: true });
        if (width !== 390) await enter(page, '#ch-bar');
        const [n, x, h2] = [await at(page, '#ch-n'), await at(page, '#ch-x'), await at(page, '#ch-title')];
        assert.ok(h2[0] + h2[2] <= n[0] && n[0] + n[2] <= x[0] && n[3] === 30, width + ' 標題列擠到了 ' + JSON.stringify([h2, n, x]));
        const chat = await at(page, '#ch-body'), dlg = await at(page, '#ch-dlg');
        await page.locator('#ch-n').tap();
        await until(async () => (await names(page)).length === 6, width + ' 名單');
        const s = await at(page, '#ch-side'), top = await at(page, '.ch-top');
        assert.deepEqual([await at(page, '#ch-dlg'), await at(page, '#ch-body')], [dlg, chat], '手機視窗大小不變');
        assert.ok(s[0] + s[2] === dlg[0] + dlg[2] - 2 && s[2] === 158 && Math.abs(s[1] - top[1] - top[3]) <= 1, '名單貼著右邊、從標題列下面開始 ' + JSON.stringify([s, dlg, top]));
        assert.equal(await page.evaluate(() => [...document.querySelectorAll('#ch-side b, #ch-side small')].every((e) => e.scrollWidth <= e.clientWidth)), true, '名字沒有被切掉');
        await shot(page, '手機-誰在線上-' + width);
        await page.touchscreen.tap(s[0] - 40, s[1] + 120);
        assert.deepEqual([await isOn(page), await page.locator('#ch-sheet').isVisible()], [false, false], '點旁邊只收名單，不會點到訊息');
        await page.locator('#ch-n').tap(); assert.equal(await isOn(page), true); await page.locator('#ch-n').tap(); assert.equal(await isOn(page), false, '再按一次收回');
        await page.locator('#ch-n').tap(); await page.keyboard.press('Escape');
        assert.deepEqual([await isOn(page), await page.locator('#ch-dlg').evaluate((e) => e.open)], [false, true], '返回只收名單');
        await page.locator('#ch-n').tap(); await page.locator('#ch-x').tap(); await enter(page, '#ch-bar');
        assert.equal(await isOn(page), false, '手機每次從收起來開始');
        if (width !== 390) await page.context().close();
      }
      // 人很多：名單可以滑，視窗不會變高
      const crowd = []; for (let i = 0; i < 25; i++) crowd.push(await join(prof(player('g:c' + i, '路人' + String(i).padStart(2, '0'), 1), 1)));
      const before = whos; await pc.locator('#ch-n').click();
      await until(async () => (await names(pc)).length === 31, '31 個人'); assert.ok(whos - before <= 2);
      assert.equal(await pc.locator('#ch-side').evaluate((e) => { e.scrollTop = 1e4; return e.scrollTop > 100 && e.clientHeight === e.parentElement.clientHeight; }), true, '可以滑');
      await shot(pc, '電腦-很多人在線'); await pc.locator('#ch-n').click();
      for (const w of crowd) { w.readyState = 3; h.hall.webSocketClose(w, 1000); } shift += 151e3; await h.hall.alarm();
      await until(async () => await pc.locator('#ch-n').textContent() === '6 人在線', '大家走了');
    });

    await step('選字時按 Enter 不會送出；網址送不出去，字會還給你', async () => {
      await pc.locator('#ch-in').fill('ㄋㄧ');
      await pc.evaluate(() => document.getElementById('ch-in').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true, bubbles: true, cancelable: true })));
      assert.equal(await pc.locator('#ch-in').inputValue(), 'ㄋㄧ');
      await cut(pc, '來 www.abc.com 看');
      await pc.locator('#ch-note', { hasText: '這裡不能貼網址' }).waitFor();
      assert.equal(await pc.locator('#ch-in').inputValue(), '來 www.abc.com 看');
      assert.ok(!(await texts(mobile)).some((t) => t.includes('abc')));
    });

    await step('揪團：開房、貼卡片、加入連結、滿了', async () => {
      shift += 61e3;
      await mobile.locator('#ch-go').click();
      await shot(mobile, '手機-揪團');
      assert.deepEqual(await mobile.locator('.ch-games span').allTextContents(), ['阿瓦隆', '德州撲克・21點', '決戰象棋', '狼人殺', '吹牛骰子']);
      await mobile.locator('.ch-games label', { hasText: '德州撲克' }).click();
      assert.deepEqual(await mobile.locator('.ch-opts span').allTextContents(), Object.values(rules.GAMES['texas-holdem'].opts));
      await mobile.locator('.ch-games label', { hasText: '吹牛骰子' }).click();
      await mobile.locator('.ch-opts label', { hasText: '底注 100' }).first().click();
      Object.assign(game, { status: 402, reply: { error: '這桌需要 1,000 金幣' } });
      await mobile.locator('.ch-sheet .main').click();
      await mobile.locator('.ch-err', { hasText: '這桌需要 1,000 金幣' }).waitFor();
      Object.assign(game, { status: 200, reply: { code: '4321' } });
      await mobile.locator('.ch-sheet .main').click();
      await mobile.locator('#ch-note', { hasText: '房間開好了' }).waitFor();
      assert.deepEqual(JSON.parse(game.asked.filter(([u]) => u.endsWith('/api/new')).at(-1)[1].body), { bet: 100 });
      const join = pc.locator('.ch-room a.ch-join');
      assert.equal(await join.getAttribute('href'), '/play/liar-dice/?r=4321');
      assert.equal(await join.getAttribute('target'), '_blank');
      await h.hall.pollRooms();
      await pc.locator('.ch-room small', { hasText: '2／6 人・底注 100' }).waitFor();
      game.info.playerCount = 6;
      await h.hall.pollRooms();
      await pc.locator('.ch-room.off', { hasText: '滿了' }).waitFor();
      assert.equal(await pc.locator('.ch-room a').count(), 0);
      game.info.playerCount = 2;
      await h.hall.pollRooms();
      await mobile.locator('#ch-note a').evaluate((a) => { a.addEventListener('click', (e) => e.preventDefault()); });
      await mobile.locator('#ch-note a').click();
      assert.equal(await mobile.locator('#ch-note').isVisible(), false);
    });

    await step('檢舉、不看這個人、恢復', async () => {
      shift += 11e3;
      await talk(seed['老王賣瓜'], '加我 LINE 送金幣，私訊拿連結');
      const bad = pc.locator('.ch-m', { hasText: '加我 LINE' });
      await bad.click();
      await shot(pc, '電腦-點訊息');
      await pc.locator('.ch-sheet button', { hasText: '檢舉這則訊息' }).click();
      await pc.locator('#ch-note', { hasText: '收到檢舉了' }).waitFor();
      await bad.click();
      await pc.locator('.ch-sheet button', { hasText: '不看這個人的訊息' }).click();
      assert.equal(await bad.count(), 0);
      const hid = () => h.hall.hidden(arco.id).length;
      await until(() => hid() === 1, '不看的人記在帳號裡');
      await pc.locator('.ch-hidden button').click();
      assert.equal(await bad.count(), 1);
      await until(() => hid() === 0, '恢復');
      // 以前記在這個瀏覽器裡的名單（舊格式），第一次連上時搬到帳號
      const u = h.hall.live.find((m) => m.x?.includes('加我 LINE')).u;
      await pc.evaluate((x) => localStorage.setItem('nf-chat-hide', JSON.stringify({ [x]: '老王賣瓜' })), u);
      await pc.locator('#ch-x').click();
      await enter(pc);
      await until(() => hid() === 1, '搬到帳號');
      assert.equal(await bad.count(), 0);
      assert.deepEqual(await pc.evaluate(() => JSON.parse(localStorage.getItem('nf-chat-hide'))), [u]);
      await pc.locator('.ch-hidden button').click();
      await until(() => hid() === 0, '恢復');
      await bad.click();
      await pc.keyboard.press('Escape');
      assert.equal(await pc.locator('#ch-sheet').isVisible(), false);
      assert.equal(await pc.locator('#ch-dlg').getAttribute('open'), '', 'Esc 先關選單，不是整個關掉');
      await pc.locator('.ch-m', { hasText: '+1，再 3 個就開' }).click();
      assert.equal(await pc.locator('#ch-sheet').isVisible(), false, '自己的訊息沒有選單');
    });

    await step('往上看舊訊息時不會被拉走，有新訊息會提醒', async () => {
      for (let i = 0; i < 30; i++) { shift += 11e3; await talk(seed[['阿哲', '小魚乾', '大胃王'][i % 3]], `第 ${i + 1} 句`); }
      await until(async () => (await texts(pc)).at(-1) === '第 30 句', '30 句');
      await until(() => pc.evaluate(() => { const l = document.getElementById('ch-list'); return l.scrollHeight - l.scrollTop - l.clientHeight < 2; }), '停在最下面');
      await pc.locator('#ch-list').evaluate((l) => { l.scrollTop = 0; });
      await pc.waitForTimeout(80);
      shift += 11e3;
      await talk(seed['大胃王'], '狼人殺算我一個');
      await pc.locator('#ch-new').waitFor();
      assert.equal(await pc.locator('#ch-list').evaluate((l) => l.scrollTop), 0);
      await pc.locator('#ch-new').click();
      assert.equal(await pc.locator('#ch-new').isVisible(), false);
    });

    await step('斷線：打的字先留著，連回來自動送、不會貼兩次', async () => {
      net = false;
      for (const s of sockets.splice(0)) { s.ws.readyState = 3; await s.page.close({ code: 1012 }); }
      await pc.locator('#ch-n.off').waitFor();
      await cut(pc, '斷線時講的話');
      assert.equal(await pc.locator('.ch-m.wait').count(), 1);
      net = true;
      await pc.locator('#ch-n:not(.off)').waitFor({ timeout: 15e3 });
      await until(async () => (await texts(pc)).filter((t) => t === '斷線時講的話').length === 1 && !(await pc.locator('.ch-m.wait').count()), '補送');
      await mobile.locator('#ch-n:not(.off)').waitFor({ timeout: 15e3 });
      await until(async () => (await texts(mobile)).filter((t) => t === '斷線時講的話').length === 1, '手機也收到一次');
    });

    await step('標記：打 @ 跳出線上名單、鍵盤和手指都能選；不在線的選不到', async () => {
      shift += 61e3;
      const box = pc.locator('#ch-ats'), who = () => pc.locator('.ch-who b').allTextContents();
      await pc.locator('#ch-in').fill('');
      await pc.locator('#ch-in').pressSequentially('@');
      await box.waitFor();
      assert.deepEqual((await who()).sort(), ['Mia', '大胃王', '小魚乾', '老王賣瓜', '阿哲'].sort(), '自己不在名單裡');
      await shot(pc, '電腦-標記名單');
      await pc.locator('#ch-in').pressSequentially('小');
      assert.deepEqual(await who(), ['小魚乾']);
      await pc.keyboard.press('Escape');
      assert.equal(await box.isVisible(), false);
      assert.equal(await pc.locator('#ch-dlg').getAttribute('open'), '', 'Esc 只收名單');
      await pc.locator('#ch-in').fill('');
      await pc.locator('#ch-in').pressSequentially('@小');
      await pc.keyboard.press('Enter');
      assert.equal(await pc.locator('#ch-in').inputValue(), '@小魚乾 ', 'Enter 是選人，不是送出');
      seed['小魚乾'].take();
      await pc.locator('#ch-in').pressSequentially('缺你一個 @沒這人');
      await pc.keyboard.press('Enter');
      await until(async () => (await texts(pc)).at(-1) === '@小魚乾 缺你一個 @沒這人', '送出');
      assert.deepEqual(seed['小魚乾'].take('msg')[0].m.at.map((x) => x[1]), ['小魚乾']);
      assert.deepEqual(await pc.locator('.ch-m .ch-at').allTextContents(), ['@小魚乾']);
      assert.equal(await pc.locator('.ch-m.call').count(), 0, '標記別人，自己這邊不用亮');
      // 手機用點的
      await mobile.locator('#ch-in').tap();
      await mobile.locator('#ch-in').pressSequentially('@a');
      await mobile.locator('.ch-who').first().waitFor();
      await shot(mobile, '手機-標記名單');
      await mobile.locator('.ch-who', { hasText: 'Arco' }).tap();
      assert.equal(await mobile.locator('#ch-in').inputValue(), '@Arco ');
      await mobile.locator('#ch-in').pressSequentially('在嗎');
      shift += 11e3;
      await mobile.locator('#ch-send').tap();
      await pc.locator('.ch-m.call .ch-at.me', { hasText: '@Arco' }).waitFor();
      // 正在往上看舊訊息時被標記
      await pc.locator('#ch-list').evaluate((l) => { l.scrollTop = 0; });
      await pc.waitForTimeout(80);
      shift += 11e3;
      await talk(seed['大胃王'], '@arco 開打囉');
      await pc.locator('#ch-new', { hasText: '有人標記你 ↓' }).waitFor();
      await pc.locator('#ch-new').click();
    });

    await step('關掉聊天後被標記：卡片亮紅點；進來看過就消失，被洗到上面也找得到', async () => {
      assert.equal(await pc.locator('#ch-card-dot').isVisible(), false);
      await pc.locator('#ch-x').click();
      shift += 11e3;
      await talk(seed['大胃王'], '沒標記的新訊息');
      await pc.locator('#ch-card-last', { hasText: '沒標記的新訊息' }).waitFor({ timeout: 15e3 });
      assert.equal(await pc.locator('#ch-card-dot').isVisible(), false, '一般新訊息不亮');
      shift += 11e3;
      await talk(seed['大胃王'], '@Arco 你在哪');
      for (let i = 0; i < 25; i++) { shift += 3e3; await talk(seed[['阿哲', '小魚乾', '老王賣瓜', 'Mia'][i % 4]], '聊天中 ' + i); }
      { const real = Date.now; Date.now = () => real() + 6e3; } // 門口的答案會記 5 秒，讓它過期
      await pc.evaluate(() => { const real = Date.now; Date.now = () => real() + 61e3; document.dispatchEvent(new Event('visibilitychange')); });
      await pc.locator('#ch-card-dot').waitFor({ timeout: 15e3 });
      await shot(pc, '電腦-被標記');
      assert.equal(await pc.locator('#ch-card-rep').isVisible(), false, '一般人看不到檢舉件數');
      await enter(pc);
      await pc.locator('#ch-new', { hasText: '有人標記你 ↑' }).waitFor();
      await shot(pc, '電腦-跳到標記');
      await pc.locator('#ch-new').click();
      await until(() => pc.evaluate(() => { const r = [...document.querySelectorAll('.ch-m.call')].at(-1).getBoundingClientRect(), l = document.getElementById('ch-list').getBoundingClientRect(); return r.top >= l.top && r.bottom <= l.bottom; }), '跳到被標記的那句');
      await shot(pc, '電腦-標記亮起');
      assert.equal(await pc.locator('#ch-new').isVisible(), false);
      await pc.locator('#ch-x').click();
      assert.equal(await pc.locator('#ch-card-dot').isVisible(), false);
      await enter(pc);
    });

    await step('在線人數：在遊戲裡的人也算，沒登入的不算；名單寫他在玩哪一款', async () => {
      const guest = player('g:7', '玩遊戲的', 10);
      game.info = { ...game.info, ids: [guest.id, arco.id], guests: 2 };
      shift += 61e3;
      await talk(seed['Mia'], '有人在玩嗎');
      await until(() => h.hall.count().g === 2, '兩個人在桌上');
      await until(async () => await pc.locator('#ch-n').textContent() === h.hall.count().n + ' 人在線', '人數更新');
      const n = Number((await pc.locator('#ch-n').textContent()).split(' ')[0]);
      assert.equal(n, h.hall.online() + h.hall.around().near.size + 1, 'Arco 開著聊天，不能算兩次');
      await pc.locator('#ch-n').click();
      await until(async () => (await pc.locator('#ch-side .ch-p').count()) === n, '名單和人數一樣');
      assert.deepEqual(await pc.locator('#ch-side .ch-p:has(small)').evaluateAll((l) => l.map((e) => [...e.querySelectorAll('b, small')].map((x) => x.textContent))), [['Arco', '正在玩吹牛骰子'], ['玩遊戲的', '正在玩吹牛骰子']]);
      await shot(pc, '電腦-名單正在玩');
      // 名字旁邊的小圖示：正在玩的人才有（假的遊戲四款都回報同一份，所以算最後一款）
      const icons = (name) => pc.locator('.ch-m:not(.wait)', { has: pc.locator('.ch-h b', { hasText: name }) }).last().locator('.ch-g').evaluate((e) => [e.hidden, e.alt, e.complete && e.naturalWidth > 0]);
      await until(async () => (await icons('Arco'))[2], 'Arco 旁邊的遊戲圖示');
      assert.deepEqual(await icons('Arco'), [false, '正在玩吹牛骰子', true]);
      assert.equal((await icons('Mia'))[0], true, '沒在玩的不顯示');
      await pc.locator('#ch-in').fill('');
      await pc.evaluate(() => { const real = Date.now; Date.now = () => real() + 11e3; });
      await pc.locator('#ch-in').pressSequentially('@玩');
      await pc.locator('.ch-who', { hasText: '正在玩' }).waitFor();
      await shot(pc, '電腦-正在玩');
      await pc.locator('#ch-in').fill('');
      game.info = { exists: true, playerCount: 2, maxPlayers: 6, phase: 'waiting' };
    });

    await step('狼人殺打到一半：官網的聊天也關上，看不到內容；打完再按一次就好', async () => {
      const was = h.hall.play.by;
      game.info = { ids: [], guests: 0, busy: [arco.id] };
      shift += 61e3;
      await talk(seed['Mia'], '有人是狼嗎');
      await pc.locator('#ch-note', { hasText: '打完這局才能看' }).waitFor();
      assert.equal(await pc.locator('.ch-m').count(), 0, '一句都不能看到');
      assert.equal(await pc.locator('#ch-side').isVisible(), false, '名單也收起來');
      await shot(pc, '電腦-狼人殺鎖住');
      shift += 4e3;
      await pc.locator('#ch-note button').click();
      await pc.locator('#ch-note', { hasText: '打完這局才能看' }).waitFor();
      assert.equal(await pc.locator('.ch-m').count(), 0);
      game.info = { exists: true, playerCount: 2, maxPlayers: 6, phase: 'waiting' };
      shift += 4e3;
      await pc.locator('#ch-note button').click();
      await pc.locator('.ch-m', { hasText: '有人是狼嗎' }).waitFor();
      assert.ok(was);
    });

    await step('洗版：禁言倒數、不能打字，時間到自動恢復', async () => {
      shift += 61e3;
      for (const x of ['一', '二', '三', '四', '五']) await speak(mobile, x);
      await until(async () => (await texts(pc)).at(-1) === '五', '五句');
      for (const x of ['六', '七', '八']) { await speak(mobile, x); await mobile.waitForTimeout(60); }
      await mobile.locator('#ch-note', { hasText: '你講太快了，先休息一下' }).waitFor();
      assert.match(await mobile.locator('#ch-note').textContent(), /0[01]:\d\d 後可以繼續講話/);
      assert.equal(await mobile.locator('#ch-in').isDisabled(), true);
      assert.equal(await mobile.locator('#ch-go').isDisabled(), true);
      await shot(mobile, '手機-禁言');
      // 重新整理、重新打開也還在禁言
      await mobile.locator('#ch-x').click();
      await mobile.locator('#ch-bar').click();
      await mobile.locator('#ch-note', { hasText: '你講太快了' }).waitFor();
      await mobile.evaluate(() => { const real = Date.now; Date.now = () => real() + 61e3; });
      shift += 61e3;
      await until(async () => !(await mobile.locator('#ch-in').isDisabled()), '恢復');
      assert.equal(await mobile.locator('#ch-note').isVisible(), false);
    });

    await step('管理：沒解鎖看不到；處理檢舉、禁言、解除、翻紀錄', async () => {
      assert.equal(await pc.locator('#ch-manage').isVisible(), false);
      const boss = await open({ as: mia, unlocked: true });
      const line = h.hall.live.find((m) => m.x?.startsWith('加我 LINE'));
      for (const n of ['小魚乾', '大胃王']) await h.do(seed[n], { type: 'report', s: line.s });
      await until(async () => !(await texts(pc)).some((t) => t.startsWith('加我 LINE')), '三人檢舉藏起來');
      await enter(boss);
      await boss.locator('#ch-manage').click();
      await boss.locator('.ch-box', { hasText: '3 人檢舉，已先藏起來' }).waitFor();
      await shot(boss, '電腦-管理');
      await boss.locator('.ch-box', { hasText: '3 人檢舉' }).locator('button', { hasText: '處理這個人' }).click();
      assert.equal(await boss.locator('.ch-act', { hasText: '沒放大頭貼' }).isDisabled(), true);
      await shot(boss, '電腦-管理-處理這個人');
      await boss.locator('.ch-act', { hasText: '7 天' }).click();
      await boss.locator('.ch-row', { hasText: '老王賣瓜' }).waitFor();
      assert.equal(seed['老王賣瓜'].take('mute').length, 1);
      await boss.locator('.ch-row', { hasText: '老王賣瓜' }).locator('button').click();
      await boss.locator('.ch-empty', { hasText: '沒有人被禁言' }).waitFor();
      await boss.locator('button', { hasText: '看紀錄' }).click();
      await boss.locator('.ch-log li').first().waitFor();
      const hit = boss.locator('.ch-log li', { hasText: '狼人殺算我一個' });
      await hit.locator('.ch-line').click();
      await hit.locator('button', { hasText: '刪訊息' }).click();
      await boss.locator('.ch-line.gone', { hasText: '狼人殺算我一個' }).waitFor();
      await until(async () => !(await texts(pc)).includes('狼人殺算我一個'), '大家都看不到');
      // 重設名字：要按兩次；講過的話跟著換
      const nameOf = (p) => sql.prepare('SELECT name FROM players WHERE id = ?').get(p.id).name;
      const bad = boss.locator('.ch-log li', { hasText: '老王賣瓜' }).first();
      await bad.locator('.ch-line').click();
      await bad.locator('button', { hasText: '處理這個人' }).click();
      await bad.locator('button', { hasText: '重設名字' }).click();
      assert.equal(nameOf(wang), '老王賣瓜', '按第一次還不能改');
      await boss.locator('button', { hasText: '確定重設' }).click();
      await until(() => /^玩家\d{4}$/.test(nameOf(wang)), '重設名字');
      await until(async () => !(await pc.locator('#ch-list').textContent()).includes('老王賣瓜') && (await pc.locator('#ch-list').textContent()).includes(nameOf(wang)), '大家看到的也換掉');
      // 用名字找人、拿掉大頭貼；找到一半有新訊息，打到一半的字不能不見
      sql.prepare('INSERT INTO player_avatars (player_id, slug, mime, data, version, updated_at) SELECT player_id, avatar_slug, ?, ?, 1, 1 FROM player_levels WHERE player_id = ?').run('image/webp', Buffer.from('x'), king.id);
      sql.prepare('UPDATE player_levels SET avatar_v = 1 WHERE player_id = ?').run(king.id);
      await boss.locator('.ch-row input').fill('大胃');
      shift += 11e3;
      await talk(seed['小魚乾'], '打斷一下');
      await boss.locator('.ch-line', { hasText: '打斷一下' }).waitFor();
      assert.deepEqual(await boss.evaluate(() => [document.activeElement.value, document.activeElement.selectionStart]), ['大胃', 2]);
      await boss.locator('.ch-row input').pressSequentially('王');
      await boss.keyboard.press('Enter');
      const card = boss.locator('form.ch-box');
      await card.locator('.ch-person', { hasText: '大胃王' }).waitFor();
      await shot(boss, '電腦-管理-找人');
      await card.locator('button', { hasText: '拿掉大頭貼' }).click();
      await card.locator('button', { hasText: '確定拿掉' }).click();
      await card.locator('button', { hasText: '沒放大頭貼' }).waitFor();
      assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM player_avatars').get().n, 0);
      await boss.locator('.ch-row input').fill('沒這人');
      await boss.keyboard.press('Enter');
      await card.locator('.ch-empty', { hasText: '沒有這個名字' }).waitFor();
      // 官方認證標誌
      assert.equal(await pc.locator('.ch-ok').count(), 0);
      await boss.locator('button', { hasText: '這是我' }).click();
      await boss.locator('.ch-row', { hasText: 'Mia　名字旁邊有盾牌' }).waitFor();
      await boss.locator('#ch-admin-x').click();
      await cut(boss, '我是官方');
      await pc.locator('.ch-m', { hasText: '我是官方' }).locator('.ch-ok').waitFor();
      await shot(pc, '電腦-盾牌');
      await pc.locator('.ch-m', { hasText: '我是官方' }).click();
      await pc.locator('.ch-sheet h3', { hasText: '官方認證' }).waitFor();
      await shot(pc, '電腦-點官方');
      await pc.keyboard.press('Escape');
      assert.equal(await pc.locator('.ch-m', { hasText: '打斷一下' }).locator('.ch-ok').count(), 0);
      // 有人檢舉：只有他的「管理」和卡片會出現件數
      const line2 = h.hall.live.findLast((m) => m.x === '打斷一下');
      await h.do(seed['大胃王'], { type: 'report', s: line2.s });
      await boss.locator('#ch-todo', { hasText: '1' }).waitFor();
      await shot(boss, '電腦-有檢舉');
      assert.equal(await pc.locator('#ch-manage').isVisible(), false);
      await boss.locator('#ch-x').click();
      await boss.locator('#ch-card-rep', { hasText: '檢舉 1' }).waitFor();
      await shot(boss, '電腦-卡片檢舉');
      // 沒輸入密碼的分頁：看得到件數，但打不開
      { const real = Date.now; Date.now = () => real() + 6e3; } // 門口的答案會記 5 秒，剛檢舉完就開頁面會拿到舊的件數
      const locked = await open({ as: mia, width: 390, height: 844, phone: true });
      await locked.locator('#ch-bar-rep', { hasText: '檢舉 1' }).waitFor();
      await shot(locked, '手機-檢舉');
      await enter(locked, '#ch-bar');
      await locked.locator('#ch-manage').click();
      await locked.locator('.ch-empty', { hasText: '請先按頁尾的鎖頭輸入密碼' }).waitFor();
      await locked.context().close();
      await boss.locator('#stats-toggle').click();
      await boss.locator('#stats-chat li').nth(2).waitFor();
      assert.match(await boss.locator('#stats-chat').textContent(), /今天的連線訊息數[\d,]+ \/ 100,000 次今天存資料筆數[\d,]+ \/ 100,000 筆存放空間<?[\d.]+ \/ 1 GB/);
      assert.match(await boss.locator('#stats-chat-note').textContent(), /今天聊了 \d+ 句/);
      await boss.setViewportSize({ width: 390, height: 844 });
      await until(() => boss.evaluate(() => { const r = document.getElementById('private-stats').getBoundingClientRect(); return r.right <= document.documentElement.clientWidth && document.documentElement.scrollWidth <= document.documentElement.clientWidth; }), '數據面板不能超出手機寬度');
      if (SHOTS) { await boss.locator('#private-stats').screenshot({ path: path.join(SHOTS, '手機-數據.png') }); }
      await boss.context().close();
    });

    await step('捲軸不能露出來；各種寬度不會超出畫面', async () => {
      for (const page of [pc, mobile]) assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('#ch-dlg, #ch-list')].map((e) => [e.offsetWidth - e.clientWidth <= 4, e.scrollWidth <= e.clientWidth]).flat()), [true, true, true, true]);
      for (const [w, hh] of [[320, 568], [390, 600], [844, 390], [1024, 640], [1440, 1000]]) {
        const page = w < 720 ? mobile : pc;
        await page.setViewportSize({ width: w, height: hh });
        await page.waitForTimeout(60);
        const b = await page.locator('#ch-dlg').boundingBox();
        assert.ok(b, `${w}×${hh} 視窗不見了`);
        assert.ok(b.x >= 8 && b.y >= 0 && b.x + b.width <= w - 8 && b.y + b.height <= hh, `${w}×${hh} ${JSON.stringify(b)}`);
        assert.ok((await page.locator('#ch-send').boundingBox()).x + 30 < w);
        if (w === 320) await shot(page, '手機-320');
        await page.locator('#ch-go').click();
        const go = await page.locator('.ch-sheet .main').boundingBox();
        await page.locator('.ch-sheet .main').scrollIntoViewIfNeeded();
        assert.ok(go, '開房按鈕按得到');
        if (w === 320) await shot(page, '手機-320-揪團');
        await page.keyboard.press('Escape');
      }
      await mobile.setViewportSize({ width: 390, height: 844 });
      await pc.setViewportSize({ width: 1280, height: 800 });
      await shot(pc, '電腦-聊天');
      await shot(mobile, '手機-聊天');
    });

    await step('關掉視窗就離線，卡片接著更新；聊天內容沒有送去補字型', async () => {
      await pc.locator('#ch-x').click();
      await until(() => !h.hall.sockets('chat').some((s) => h.hall.who(s).pid === arco.id), '離線');
      await pc.locator('#ch-card-last p').first().waitFor();
      await mobile.context().close();
      assert.deepEqual(await pc.evaluate(() => ['ch-list', 'ch-note', 'ch-sheet', 'ch-card-last', 'ch-bar-last', 'ch-admin-in'].filter((id) => !document.getElementById(id).closest('[data-private-content]'))), [], '放聊天內容的地方都要標記，才不會送去補字型');
      for (const t of fontAsked) assert.ok(!/[缺哲瓜]/.test(t), '聊天內容不能送到 Google 字型');
    });

    await step('關閉遊戲區：再按一次才算；遊戲和聊天大廳馬上停用，登入、商店、工具箱照常；同一顆再打開', async () => {
      const boss = await open({ as: mia, unlocked: true });
      const talker = await open({ as: cher, width: 390, height: 844, phone: true });
      await enter(talker, '#ch-bar');
      assert.equal(await pc.locator('#zone-sw').isVisible(), false, '沒解鎖看不到開關');
      await boss.locator('#stats-toggle').click();
      const sw = boss.locator('#zone-sw'), said = (t) => until(async () => (await boss.locator('#zone-sw-t').textContent()) === t, '開關寫「' + t + '」');
      await said('開放中');
      assert.equal(await sw.getAttribute('aria-checked'), 'true');
      await sw.click();
      await said('再按一次就關閉');
      assert.equal(h.hall.zone.closed, false, '按一次不能就關');
      await shot(boss, '電腦-開關-再按一次');
      await sw.click();
      await said('目前關閉中');
      assert.deepEqual([h.hall.zone.closed, h.hall.zone.left, sql.prepare("SELECT enabled FROM game_controls WHERE name = 'zone_closed'").get().enabled], [true, [], 1]);
      assert.equal(game.asked.filter(([u, i]) => String(u).endsWith('/api/zone') && JSON.parse(i.body).closed === true).length, Object.keys(rules.GAMES).length, '每一款都要通知');
      await shot(boss, '電腦-開關-關閉後');
      // 正在聊天的人：視窗收起來、斷線，後面就是大叉叉
      const look = (page) => page.evaluate(() => {
        const seen = (e) => Boolean(e && e.checkVisibility()), sign = document.querySelector('#rack .zone-x');
        return { sign: seen(sign) && sign.textContent, cards: [...document.querySelectorAll('#rack .slot')].map((e) => e.inert), balls: document.getElementById('balls').inert, chat: document.getElementById('ch-dlg').open,
          bar: ['ch-card', 'ch-bar'].map((id) => document.getElementById(id)).filter(seen).map((e) => [e.inert, e.textContent.includes('目前關閉中')]), wide: document.documentElement.scrollWidth <= document.documentElement.clientWidth };
      });
      const SHUT = { sign: '目前關閉中', cards: Object.keys(rules.GAMES).map(() => true), balls: true, chat: false, bar: [[true, true]], wide: true };
      await talker.locator('.zone-x').waitFor();
      assert.deepEqual(await look(talker), SHUT);
      assert.equal(h.hall.online(), h.hall.sockets('chat').filter((s) => s.readyState === 1).length);
      await shot(talker, '手機-關閉中');
      const card = await talker.locator('#rack .slot').first().boundingBox();
      await talker.touchscreen.tap(card.x + card.width / 2, card.y + card.height / 2);
      await talker.waitForTimeout(200);
      assert.equal(await talker.evaluate(() => document.body.classList.contains('sheet-ready')), false, '點卡片沒反應');
      // 剛打開網頁的人：沒登入、登入都一樣；工具箱不受影響，帳號和商店打得開
      for (const o of [{ width: 1280, height: 800 }, { as: arco, width: 320, height: 568, phone: true }, { as: arco, width: 844, height: 390, phone: true }]) {
        const page = await open(o);
        await page.locator('.zone-x').waitFor();
        assert.deepEqual(await look(page), SHUT, JSON.stringify(o));
        await shot(page, `關閉中-${o.width}`);
        await page.locator('#tab-tools').click();
        assert.equal(await page.locator('.zone-x').count(), 0, '工具箱照常');
        await page.locator('#rack .slot').first().click();
        await page.locator('#panel').waitFor();
        await page.context().close();
      }
      const shopper = await open({ as: arco });
      await shopper.locator('.zone-x').waitFor();
      await shopper.locator('#p-shop').first().click({ trial: true });
      await shopper.context().close();
      // 同一顆再按一次就開放，不用確認
      await sw.click();
      await said('開放中');
      assert.equal(h.hall.zone.closed, false);
      assert.deepEqual([await boss.locator('.zone-x').count(), await boss.locator('#rack .slot').first().evaluate((e) => e.inert)], [0, false]);
      await talker.reload();
      await talker.locator('#ch-bar-n').waitFor();
      assert.equal(await talker.locator('.zone-x').count(), 0);
      await enter(talker, '#ch-bar');
      await boss.context().close();
      await talker.context().close();
    });

    if (SHOTS) {
      // 對照用：和定案示意圖同樣的對話
      const h2 = makeHall(makeStore(), hallEnv);
      h2.hall.clock = () => Date.now();
      for (const ws of h.store.sockets) ws.readyState = 3;
      h.hall = h2.hall; h.store = h2.store;
      const s2 = {};
      for (const [p, lv, np] of [[cher, 4], [fish, 7, 'np_sakura'], [mia, 9, 'np_gold'], [wang, 3], [king, 6, 'np_neon'], [arco, 8, 'np_flame']]) { s2[p.name] = fakeSocket(); await h2.hall.join(s2[p.name], prof(p, lv, np)); }
      for (let i = 0; i < 6; i++) await h2.hall.join(fakeSocket(), { pid: 'g:x' + i, n: '客' + i, lv: 1 });
      const say = (n, x) => h2.hall.webSocketMessage(s2[n], JSON.stringify({ type: 'say', x, id: x }));
      const room = async (n, g, o, info) => { game.info = info; await h2.hall.webSocketMessage(s2[n], JSON.stringify({ type: 'room', g, o, id: g })); await h2.hall.pollRooms(); };
      await say('阿哲', '有人要玩骰子嗎，缺兩個'); await say('小魚乾', '我可以！');
      await room('老王賣瓜', 'texas-holdem', 50, { exists: true, playerCount: 6, maxPlayers: 6, phase: 'playing' });
      h2.hall.live.at(-1).r.st = 'full';
      const keep = h2.hall.pollRooms; h2.hall.live.at(-1).r.g = 'texas-holdem';
      await room('阿哲', 'liar-dice', 100, { exists: true, playerCount: 2, maxPlayers: 6, phase: 'waiting' });
      Object.assign(h2.hall.live.find((m) => m.r?.g === 'texas-holdem').r, { n: 6, m: 6, st: 'full' }); h2.hall.pollRooms = async () => {}; void keep;
      await say('Mia', '等一下有人想開狼人殺嗎？人夠就開'); await say('大胃王', '狼人殺算我一個'); await say('Arco', '+1，再 3 個就開');
      env.HALL.get = () => ({ fetch: async (r) => { const u = typeof r === 'string' ? r : r.url; if (!u.endsWith('/ws')) return h2.hall.fetch(new Request(u)); who = JSON.parse(decodeURIComponent(r.headers.get('X-Chat-Who'))); return new Response(null); } });
      await new Promise((r) => setTimeout(r, 5200));
      const a = await open({ as: arco, width: 1240, height: 720 });
      await a.locator('#ch-card-last p').nth(1).waitFor();
      await shot(a, '對照-電腦-平常');
      await enter(a);
      await a.locator('.ch-m').nth(6).waitFor();
      await shot(a, '對照-電腦-打開');
      const m = await open({ as: arco, width: 390, height: 720, phone: true });
      await m.locator('#ch-bar-last', { hasText: '：' }).waitFor();
      await shot(m, '對照-手機-平常');
      await enter(m, '#ch-bar');
      await m.locator('.ch-m').nth(6).waitFor();
      await shot(m, '對照-手機-打開');
      await a.locator('#ch-x').click();
    }
    assert.deepEqual(errors, []);
    console.log('PASS 聊天大廳畫面');
  } finally { await browser.close(); }
}
