// 官網禮包：收在金幣框裡、只有圖案，帳號視窗裡看得到領到第幾天（主意大師 2026-12-23 選 B＋C）
// 只跑這一份：node test/gift-browser.mjs；要截圖：GIFT_SHOTS=資料夾
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const PUB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public'), SITE = 'https://newformula.pages.dev', SHOTS = process.env.GIFT_SHOTS || '';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.txt': 'text/plain', '.json': 'application/json', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch({ channel: 'msedge' })).catch(() => chromium.launch());
const errors = [];
try {
  // [名稱, 今天領了沒, pos, count, 帳號視窗的七個點]
  const cases = [['領到第 3 天', true, 3, 3, 'xxx----'], ['今天還沒領', false, 3, 3, 'xxxo---'], ['七天都領完', true, 0, 7, 'xxxxxxx'], ['新的一輪', false, 0, 7, 'o------']];
  await Promise.all([320, 360, 390, 1280].map(async (width) => {
    const ctx = await browser.newContext({ viewport: { width, height: 780 }, isMobile: width < 700, hasTouch: width < 700, deviceScaleFactor: 2 });
    let gift;
    await ctx.route('**/*', (route) => {
      const u = new URL(route.request().url());
      if (u.origin !== SITE) return route.abort();
      if (u.pathname === '/api/game/me') return route.fulfill({ json: { ready: true, logged: true, name: '小魚乾', coins: 1234567, gift, level: { lv: 3, name: '手感來了', points: 200, at: 100, next: 300 }, shop: { equipped: {} }, rename: {}, relief: { available: false } } });
      if (u.pathname.startsWith('/api/')) return route.fulfill({ status: 500, json: {} }); // 自動領連不上，才看得到「還沒領」
      const f = path.join(PUB, u.pathname === '/' ? 'index.html' : u.pathname);
      return fs.existsSync(f) ? route.fulfill({ body: fs.readFileSync(f), contentType: MIME[path.extname(f)] || 'application/octet-stream' }) : route.fulfill({ status: 404 });
    });
    const p = await ctx.newPage();
    p.setDefaultTimeout(8000); p.on('pageerror', (e) => errors.push(width + ' ' + e.message));
    for (const [name, claimed, pos, count, dots] of cases) {
      gift = { claimed, pos, count, amounts: [100, 100, 150, 150, 200, 200, 500] };
      await p.goto('about:blank'); await p.goto(SITE + '/#games');
      const g = p.locator('#wallet #p-gift');
      await g.waitFor(); await p.waitForTimeout(250);
      assert.equal((await g.innerText()).trim(), '', '只有圖案');
      assert.equal(await p.locator('#p-dot').isVisible(), !claimed, name + ' 紅點'); assert.equal(await g.evaluate((e) => e.classList.contains('ready')), !claimed, name + ' 發光');
      const m = await p.evaluate(() => { const q = (s) => { const r = document.querySelector(s).getBoundingClientRect(); return { l: r.left, r: r.right, t: r.top, b: r.bottom }; }, t = document.createRange(); t.selectNodeContents(document.getElementById('wallet-num')); const n = t.getBoundingClientRect(); return { w: q('#wallet'), g: q('#p-gift'), c: q('#wallet .coin'), s: q('#p-shop'), a: q('#p-avatar'), n: { l: n.left, r: n.right }, over: document.documentElement.scrollWidth - innerWidth }; });
      assert.ok(m.g.r <= m.w.r && m.g.l >= m.w.l && m.g.t >= m.w.t && m.g.b <= m.w.b, width + ' 禮物要在金幣框裡 ' + JSON.stringify(m));
      assert.ok(m.n.l >= m.c.r - 1 && m.n.r <= m.g.l + 1, width + ' 七位數的金幣不能被蓋到 ' + JSON.stringify(m)); assert.ok(m.w.r <= m.s.l && m.a.r <= width && m.over <= 0, JSON.stringify(m));
      if (SHOTS) await p.screenshot({ path: path.join(SHOTS, width + '-' + name + '.png') });
      await g.click(); assert.equal(await p.locator('#gift-dlg').evaluate((e) => e.open), true); await p.locator('#gift-x').click();
      await p.locator('#p-avatar').click();
      assert.equal(await p.locator('#acct-gift-days i').evaluateAll((l) => l.map((e) => ({ done: 'x', today: 'o' })[e.className] || '-').join('')), dots, name);
      const row = await p.locator('#acct-gift').evaluate((e) => { const r = e.getBoundingClientRect(), d = document.getElementById('acct-dlg').getBoundingClientRect(); return [r.height, r.left - d.left, d.right - r.right, e.scrollWidth - e.clientWidth]; });
      assert.ok(row[0] <= 50 && Math.abs(row[1] - row[2]) < 2 && row[3] <= 0, width + ' 帳號視窗那一列 ' + JSON.stringify(row));
      if (SHOTS) { await p.waitForTimeout(250); await p.screenshot({ path: path.join(SHOTS, width + '-' + name + '-帳號.png') }); }
      await p.locator('#acct-gift').click(); assert.equal(await p.locator('#gift-dlg').evaluate((e) => e.open), true); assert.equal(await p.locator('#days .stamp').count(), dots.split('x').length - 1, name);
      await p.locator('#gift-x').click(); assert.equal(await p.locator('#acct-dlg').evaluate((e) => e.open), true, '關掉禮包回到帳號視窗'); await p.locator('#acct-x').click();
      await p.waitForFunction(() => !history.state?.nfBack); // 關視窗時網頁會退一步，等它退完才換頁，不然會撞在一起（2026-12-25）
    }
    await ctx.close();
  }));
  // 切回工具箱時，請求途中的自動禮包不得搶畫面（金幣仍正常更新）
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 780 } });
    let releaseGift;
    let giftRequested = false;
    const giftWait = new Promise((r) => { releaseGift = r; });
    await ctx.route('**/*', async (route) => {
      const u = new URL(route.request().url());
      if (u.origin !== SITE) return route.abort();
      if (u.pathname === '/api/game/me') return route.fulfill({ json: { ready: true, logged: true, name: '小魚乾', coins: 1000, gift: { claimed: false, pos: 0, count: 0, amounts: [100, 150, 200, 250, 300, 400, 1000] }, level: { lv: 3, name: '手感來了', points: 200, at: 100, next: 300 }, shop: { equipped: {} }, rename: {}, relief: { available: false } } });
      if (u.pathname === '/api/game/gift') {
        giftRequested = true;
        await giftWait;
        return route.fulfill({ json: { name: '小魚乾', coins: 1100, amount: 100, gift: { claimed: true, pos: 1, count: 1, amounts: [100, 150, 200, 250, 300, 400, 1000] } } });
      }
      if (u.pathname.startsWith('/api/')) return route.fulfill({ status: 500, json: {} });
      const f = path.join(PUB, u.pathname === '/' ? 'index.html' : u.pathname);
      return fs.existsSync(f) ? route.fulfill({ body: fs.readFileSync(f), contentType: MIME[path.extname(f)] || 'application/octet-stream' }) : route.fulfill({ status: 404 });
    });
    const p = await ctx.newPage();
    p.setDefaultTimeout(8000); p.on('pageerror', (e) => errors.push('race ' + e.message));
    await p.goto(SITE + '/#games');
    await p.waitForFunction(() => document.getElementById('wallet-num')?.textContent === '1,000');
    for (let i = 0; i < 40 && !giftRequested; i++) await p.waitForTimeout(25);
    assert.equal(giftRequested, true, '應送出自動領取請求');
    await p.locator('#tab-tools').click();
    releaseGift();
    await p.waitForTimeout(350);
    assert.equal(await p.locator('#stage[open]').count(), 0, '切回工具箱後，自動禮包不可跳出搶畫面');
    await p.locator('#tab-games').click();
    assert.equal(await p.locator('#wallet-num').textContent(), '1,100', '回遊戲區應看到最新金幣');
    await ctx.close();
  }
  assert.deepEqual(errors, []);
  console.log('PASS 禮包收在金幣框、帳號視窗看得到領到第幾天、切回工具箱不搶畫面（四種狀態、四種寬度）');
} finally { await browser.close(); }
