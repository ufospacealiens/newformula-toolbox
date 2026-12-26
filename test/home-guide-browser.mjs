// 導覽：登入了、又是用手機或平板的瀏覽器打開的人，教他把官網加到主畫面，遊戲才會全螢幕（2026-12-25 主意大師要的）
// 只跑這一份：node test/home-guide-browser.mjs；要截圖：GUIDE_SHOTS=資料夾
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const PUB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public'), SITE = 'https://newformula.pages.dev', SHOTS = process.env.GUIDE_SHOTS || '';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.txt': 'text/plain', '.json': 'application/json', '.webp': 'image/webp', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const CSP = fs.readFileSync(path.join(PUB, '_headers'), 'utf8').match(/Content-Security-Policy: (.+)/)[1].trim();
const safari = (v) => `Mozilla/5.0 (iPhone; CPU iPhone OS ${v}_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/${v}.0 Mobile/15E148 Safari/604.1`;
const PHONE = { ios: safari(26), ios18: safari(18), android: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36' };
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch({ channel: 'msedge' })).catch(() => chromium.launch());
const errors = [], wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function visit({ ua = 'ios', width = 390, height = 700, logged = true, home = false, off = false } = {}) {
  const small = width < 1000, ctx = await browser.newContext({ viewport: { width, height }, isMobile: small, hasTouch: small, deviceScaleFactor: 2, ...(PHONE[ua] && { userAgent: PHONE[ua] }) }), files = [];
  await ctx.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== SITE) return route.abort();
    files.push(u.pathname);
    if (u.pathname === '/before') return route.fulfill({ contentType: 'text/html', body: '<title>前一頁</title>' });
    if (u.pathname === '/api/game/me') return route.fulfill({ json: logged ? { ready: true, logged: true, name: '小魚乾', coins: 1234, gift: { claimed: true, pos: 3, count: 3, amounts: [100, 150, 200, 250, 300, 400, 1000] }, level: { lv: 3, name: '手感來了', points: 200, at: 100, next: 300 }, shop: { equipped: {} }, rename: {}, relief: { available: false } } : { ready: true, logged: false } });
    if (u.pathname.startsWith('/api/')) return route.fulfill({ status: 500, json: {} });
    const f = path.join(PUB, u.pathname === '/' ? 'index.html' : u.pathname);
    return fs.existsSync(f) ? route.fulfill({ body: fs.readFileSync(f), contentType: MIME[path.extname(f)] || 'application/octet-stream', headers: { 'content-security-policy': CSP } }) : route.fulfill({ status: 404 });
  });
  if (home) await ctx.addInitScript(() => Object.defineProperty(Navigator.prototype, 'standalone', { get: () => true }));
  if (off) await ctx.addInitScript(() => localStorage.setItem('nf-home-guide', 'off'));
  const p = await ctx.newPage();
  p.setDefaultTimeout(8000);
  p.on('pageerror', (e) => errors.push(`${ua} ${width} ${e.message}`));
  p.on('console', (m) => { if (/Content Security Policy/i.test(m.text())) errors.push(`${ua} ${width} 被安全設定擋住：${m.text().slice(0, 160)}`); });
  await p.goto(SITE + '/before'); await p.goto(SITE + '/#games');
  return { p, files, open: () => p.locator('#hg-dlg[open]').count(), bar: p.locator('#hg-bar'), shot: (name) => SHOTS && p.screenshot({ path: path.join(SHOTS, `${name}-${width}x${height}.png`) }), done: () => ctx.close() };
}
const pop = (p) => p.locator('#hg-dlg[open]').waitFor();
// 字和按鈕都在視窗裡、沒有左右捲動、按鈕好按
const fits = (p, name) => p.evaluate(() => {
  const d = document.getElementById('hg-dlg'), D = d.getBoundingClientRect(), bad = [];
  if (document.documentElement.scrollWidth > innerWidth) bad.push('網頁左右會捲');
  if (d.scrollWidth > d.clientWidth) bad.push('視窗左右會捲');
  if (D.left < 0 || D.right > innerWidth || D.top < 0 || D.bottom > innerHeight + 1) bad.push('視窗超出畫面');
  for (const e of d.querySelectorAll('h2, p, small, button, img, svg, li')) { const r = e.getBoundingClientRect(); if (r.left < D.left || r.right > D.right) bad.push('超出視窗：' + (e.textContent || e.tagName).slice(0, 12)); if (e.scrollWidth > e.clientWidth + 1 && e.tagName !== 'svg' && getComputedStyle(e).display !== 'inline') bad.push('字被切掉：' + e.textContent.slice(0, 12)); }
  for (const e of d.querySelectorAll('.dl-ok, .gdlg-x')) if (e.getBoundingClientRect().height < 40) bad.push('按鈕太小：' + e.textContent);
  const x = d.querySelector('.gdlg-x').getBoundingClientRect(), t = document.createRange(); t.selectNodeContents(d.querySelector('h2')); if ([...t.getClientRects()].some((r) => r.right > x.left + 6 && r.bottom > x.top && r.top < x.bottom)) bad.push('標題碰到 ✕');
  return bad;
}).then((bad) => assert.deepEqual(bad, [], name));

try {
  await Promise.all([
    // 第一次：禮包開著的時候不搶，關掉才出現；返回鍵只關它；之後不再自動出現，上面的細條還在
    (async () => {
      const v = await visit(), { p } = v;
      await p.locator('#p-gift').tap(); await wait(3200); assert.equal(await v.open(), 0, '禮包開著，不能疊上去');
      await p.locator('#gift-x').tap(); await pop(p);
      assert.match(await p.locator('#hg-dlg').innerText(), /因為你已經登入 Google 了，建議你從主畫面打開，這樣遊戲的體驗才是最佳狀態。/);
      assert.equal(await p.evaluate(() => document.activeElement.id), 'hg-dlg', '✕ 不能一打開就框紅線');
      await wait(500); await p.evaluate(() => history.back()); await wait(700);
      assert.equal(new URL(p.url()).pathname, '/', '按返回只關導覽，不會離開官網'); assert.equal(await v.open(), 0);
      await p.waitForFunction(() => !history.state?.nfBack); await p.reload(); await v.bar.waitFor(); await wait(3200);
      assert.equal(await v.open(), 0, '自動出現只有一次');
      await p.locator('.hg-open').tap(); await pop(p); await p.locator('.hg-how').tap(); await p.getByText('三個步驟，只要設定一次').waitFor(); await p.locator('.hg-ok').tap(); await wait(300);
      assert.equal(await v.open(), 0); assert.equal(await v.bar.isVisible(), true, '看完教學，細條還在');
      await p.waitForFunction(() => !history.state?.nfBack);
      await p.locator('.hg-x').tap(); assert.equal(await v.bar.isVisible(), false, '按 ✕ 就收起來'); await p.reload(); await p.locator('#p-gift').waitFor(); await wait(1200); assert.equal(await v.bar.isVisible(), false, '收起來以後不會再出現');
      await v.done();
    })(),
    // 收起來以後，帳號視窗裡找得到
    (async () => {
      const v = await visit({ ua: 'android', width: 412, off: true }), { p } = v;
      await p.locator('#p-avatar').tap(); await p.locator('.hg-entry').waitFor(); await v.shot('帳號視窗');
      const box = await p.evaluate(() => ['acct-gift', 0].map((id) => (id ? document.getElementById(id) : document.querySelector('.hg-entry')).getBoundingClientRect()).map((r) => [r.left, r.right, r.height].map(Math.round)));
      assert.deepEqual(box[0], box[1], '跟每日禮包那一列一樣大、對齊');
      await p.locator('.hg-entry').tap(); await pop(p); assert.equal(await p.locator('#acct-dlg[open]').count(), 0); await v.done();
    })(),
    // 看不到的人：電腦、沒登入、已經從主畫面打開；連檔案都不下載
    ...[['電腦', { ua: '', width: 1280 }], ['沒登入', { logged: false }], ['從主畫面打開', { home: true }], ['從主畫面打開的 Android', { ua: 'android', home: true }]].map(async ([name, o]) => {
      const v = await visit(o); await wait(3400);
      assert.equal(await v.p.locator('#hg-bar, #hg-dlg, .hg-entry').count(), 0, name); assert.ok(!v.files.some((f) => f.includes('home-guide') || f.includes('guide-home')), name + '不下載'); await v.done();
    }),
    // 每種手機講自己的做法，字和圖都放得下
    ...[['ios', 440, 767, /網址旁邊的「⋯」/, /加入主畫面/], ['ios18', 375, 553, /點「分享」/, /加入主畫面/], ['android', 360, 640, /右上角的「⋮」/, /安裝並建立捷徑/], ['ios', 320, 568, /「⋯」/, /加入主畫面/], ['ios', 768, 954, /「⋯」/, /加入主畫面/]].map(async ([ua, width, height, one, two]) => {
      const v = await visit({ ua, width, height }), { p } = v; await pop(p); await wait(500);
      await fits(p, `${ua} ${width} 第一頁`); await v.shot(`${ua}-第一頁`);
      await p.locator('.hg-how').tap(); await wait(200);
      const says = await p.locator('#hg-dlg .dl-say').allInnerTexts(); assert.equal(says.length, 3); assert.match(says[0], one); assert.match(says[1], two);
      await fits(p, `${ua} ${width} 步驟`); await v.shot(`${ua}-步驟`);
      await p.locator('.hg-ok').tap(); await wait(300);
      const bar = await p.evaluate(() => { const q = (s) => document.querySelector(s).getBoundingClientRect(), b = q('#hg-bar'), m = q('.mode-row'); return { over: [...document.querySelectorAll('#hg-bar *')].filter((e) => e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline').map((e) => e.textContent.slice(0, 10)), h: Math.round(b.height), inside: b.left >= 0 && b.right <= innerWidth, below: b.top >= m.bottom }; });
      assert.ok(!bar.over.length && bar.h <= 60 && bar.inside && bar.below, `${ua} ${width} 細條 ` + JSON.stringify(bar)); await v.done();
    }),
    // Android 有「一鍵加入」：按一下就好；按了不要，還是看得到步驟；加好了細條就不見
    ...['dismissed', 'accepted'].map(async (outcome) => {
      const v = await visit({ ua: 'android', width: 412 }), { p } = v; await v.bar.waitFor();
      await p.evaluate((outcome) => { const e = new Event('beforeinstallprompt', { cancelable: true }); e.prompt = async () => { window.asked = (window.asked || 0) + 1; }; e.userChoice = Promise.resolve({ outcome }); window.dispatchEvent(e); }, outcome);
      await pop(p); await p.locator('.hg-how').tap(); await v.shot('android-一鍵加入'); await p.locator('.hg-one').tap(); await wait(400);
      assert.equal(await p.evaluate(() => window.asked), 1);
      if (outcome === 'accepted') { assert.equal(await v.open(), 0); assert.equal(await v.bar.isVisible(), false); } else assert.equal(await p.locator('#hg-dlg .dl-say').count(), 3, '按了不要，換成照步驟做');
      await v.done();
    }),
  ]);
  assert.deepEqual(errors, []);
  console.log('PASS 導覽：只教登入的手機玩家、自動出現一次、收得起來、帳號視窗找得到');
} finally { await browser.close(); }
