// 第一次登入：先問要叫什麼名字；回官網的見面禮寫「送你多少」，不是現在剩多少（2026-12-24 主意大師同意）
// 只跑這一份：node test/first-login-browser.mjs；要截圖：FIRST_SHOTS=資料夾
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const PUB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public'), SITE = 'https://newformula.pages.dev', SHOTS = process.env.FIRST_SHOTS || '';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.txt': 'text/plain', '.json': 'application/json', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const NEXT = '/api/game/pass?to=werewolf&r=2614';
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch({ channel: 'msedge' })).catch(() => chromium.launch());
const errors = [];
// 假的伺服器：isNew＝第一次登入；asked＝收到哪些名字；answer＝取名時怎麼回
async function visit({ width = 390, isNew = true, next = NEXT, answer = () => ({ json: { ok: true } }), coins = 1000 } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height: 700 }, isMobile: width < 700, hasTouch: width < 700, deviceScaleFactor: 1.5 }), asked = [], went = [];
  await ctx.route('**/*', (route) => {
    const req = route.request(), u = new URL(req.url());
    if (u.origin !== SITE) return route.abort();
    if (u.pathname === '/api/game/login') return route.fulfill({ json: { isNew, next, logged: true, name: 'Christ', coins: 1000 } });
    if (u.pathname === '/api/game/first-name') { asked.push(req.postDataJSON().name); return route.fulfill(answer(asked.length)); }
    if (u.pathname === '/api/game/pass') { went.push(u.pathname + u.search); return route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<p>進遊戲了</p>' }); }
    if (u.pathname === '/api/game/me') return route.fulfill({ json: { ready: true, logged: true, name: 'Christ', coins, gift: { claimed: true, pos: 1, count: 1, amounts: [100, 150, 200, 250, 300, 400, 1000] }, level: { lv: 1, name: '新手上路', points: 0, at: 0, next: 100 }, avatar: {}, shop: { equipped: {} }, rename: { freeAvailable: true }, relief: { available: false } } });
    if (u.pathname.startsWith('/api/')) return route.fulfill({ status: 500, json: {} });
    const f = path.join(PUB, u.pathname === '/' ? 'index.html' : u.pathname === '/login' ? 'login.html' : u.pathname);
    return fs.existsSync(f) ? route.fulfill({ body: fs.readFileSync(f), contentType: MIME[path.extname(f)] || 'application/octet-stream' }) : route.fulfill({ status: 404 });
  });
  const p = await ctx.newPage();
  p.setDefaultTimeout(8000); p.on('pageerror', (e) => errors.push(e.message));
  await p.goto(SITE + '/login#id_token=x&state=y');
  return { p, asked, went, done: () => ctx.close() };
}
const box = (p) => p.locator('#name-box'), ok = (p) => p.locator('#name-ok'), inp = (p) => p.locator('#name-inp'), tip = (p) => p.locator('#name-msg');
const inGame = (p) => p.getByText('進遊戲了').waitFor();

try {
  await Promise.all([
    // 不改：直接按就進去，不送改名
    ...[320, 360, 390, 1280].map(async (width) => {
      const v = await visit({ width }); await box(v.p).waitFor();
      assert.equal(await v.p.locator('h1').innerText(), '你要叫什麼名字？'); assert.equal(await inp(v.p).inputValue(), 'Christ'); assert.equal(await v.p.locator('#msg').isVisible(), false);
      const m = await v.p.evaluate(() => ({ over: document.documentElement.scrollWidth - innerWidth, h: document.getElementById('name-ok').getBoundingClientRect().height, f: getComputedStyle(document.getElementById('name-inp')).fontSize }));
      assert.ok(m.over <= 0 && m.h >= 44 && m.f === '20px', width + ' ' + JSON.stringify(m));
      if (SHOTS) await v.p.screenshot({ path: path.join(SHOTS, `取名-${width}.png`) });
      await ok(v.p).click(); await inGame(v.p);
      assert.deepEqual([v.asked, v.went], [[], [NEXT]], '帶著房號回遊戲'); await v.done();
    }),
    // 改名：第一個被人用過就留在這一頁，換一個才進去
    (async () => {
      const v = await visit({ answer: (n) => (n === 1 ? { status: 409, json: { error: 'taken' } } : { json: { ok: true } }) }); await box(v.p).waitFor();
      await inp(v.p).fill('小美'); await ok(v.p).click(); await v.p.getByText('這個名字有人取過了').waitFor();
      if (SHOTS) await v.p.screenshot({ path: path.join(SHOTS, '取名-有人用過.png') });
      assert.equal(v.went.length, 0); await inp(v.p).fill('  克莉絲 '); await inp(v.p).press('Enter'); await inGame(v.p);
      assert.deepEqual(v.asked, ['小美', '克莉絲']); await v.done();
    })(),
    // 空白不送；伺服器出錯時有路可以走，不會卡在這一頁
    (async () => {
      const v = await visit({ answer: () => ({ status: 500, json: {} }) }); await box(v.p).waitFor();
      await inp(v.p).fill('   '); await ok(v.p).click(); assert.equal(await tip(v.p).innerText(), '請輸入名字'); assert.equal(v.asked.length, 0);
      await inp(v.p).fill('小美'); await ok(v.p).click(); await v.p.getByText('先用原本的名字進去').click(); await inGame(v.p); await v.done();
    })(),
    // 不是第一次：不問
    (async () => { const v = await visit({ isNew: false }); await inGame(v.p); assert.equal(v.asked.length, 0); await v.done(); })(),
    // 見面禮：在遊戲裡第一次登入，玩過幾局才回官網（同一個分頁）
    ...[1650, 0, 1000].map(async (coins) => {
      const v = await visit({ coins }); await box(v.p).waitFor(); await ok(v.p).click(); await inGame(v.p);
      await v.p.goto(SITE + '/#games'); await v.p.waitForFunction(() => { const e = document.getElementById('stage-amt'); return e && !e.hidden && e.textContent; }, null, { timeout: 9000 });
      await v.p.waitForTimeout(2300);
      assert.equal(await v.p.locator('#stage-amt').innerText(), '+1,000', `現在有 ${coins}，見面禮還是寫送的 1,000`);
      if (SHOTS) await v.p.screenshot({ path: path.join(SHOTS, `見面禮-現在有${coins}.png`) });
      await v.p.locator('#stage').waitFor({ state: 'hidden' }); await v.p.waitForTimeout(200);
      assert.match(await v.p.locator('#wallet').innerText(), new RegExp(coins.toLocaleString('en-US')), '收下以後，錢包是真的數字');
      await v.p.reload(); await v.p.waitForTimeout(1500); assert.equal(await v.p.locator('#stage[open]').count(), 0, '只歡迎一次'); await v.done();
    }),
  ]);
  assert.deepEqual(errors, []);
} finally { await browser.close(); }
console.log('PASS 第一次登入先問名字、見面禮寫送的金幣');
