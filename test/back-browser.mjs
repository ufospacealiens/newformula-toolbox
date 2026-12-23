// 手機返回鍵：一次只退一層（聊天、禮包、帳號、說明牌先關），什麼都沒開才離開（主意大師 2026-12-23 同意）
// 另外：從 LINE 打開時，請 LINE 改用手機原本的瀏覽器（LINE 裡 Google 不給登入）。只跑這一份：node test/back-browser.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const PUB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public'), SITE = 'https://newformula.pages.dev';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.txt': 'text/plain', '.json': 'application/json', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch({ channel: 'msedge' })).catch(() => chromium.launch());
const errors = [];
const visit = async (options = {}) => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true, ...options });
  const seen = [];
  await ctx.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== SITE) return route.abort();
    if (route.request().isNavigationRequest()) seen.push(u.pathname + u.search + u.hash);
    if (u.pathname === '/before') return route.fulfill({ contentType: 'text/html', body: '<title>前一頁</title>' });
    if (u.pathname === '/api/game/me') return route.fulfill({ json: { ready: true, logged: true, name: '小魚乾', coins: 1234, gift: { claimed: true, pos: 3, count: 3, amounts: [100, 150, 200, 250, 300, 400, 1000] }, level: { lv: 3, name: '手感來了', points: 200, at: 100, next: 300 }, shop: { equipped: {} }, rename: {}, relief: { available: false } } });
    if (u.pathname.startsWith('/api/')) return route.fulfill({ status: 500, json: {} });
    const f = path.join(PUB, u.pathname === '/' ? 'index.html' : u.pathname);
    return fs.existsSync(f) ? route.fulfill({ body: fs.readFileSync(f), contentType: MIME[path.extname(f)] || 'application/octet-stream' }) : route.fulfill({ status: 404 });
  });
  const p = await ctx.newPage();
  p.setDefaultTimeout(8000);
  p.on('pageerror', (e) => errors.push(e.message));
  return { ctx, p, seen };
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  const { ctx, p } = await visit();
  await p.goto(SITE + '/before');
  await p.goto(SITE + '/#games');
  await p.locator('#p-gift').waitFor();
  await wait(700);
  const back = async () => { await p.evaluate(() => history.back()); await wait(700); };
  const home = () => new URL(p.url()).pathname === '/';
  for (const [name, open, dlg] of [['禮包', '#p-gift', '#gift-dlg'], ['帳號', '#p-avatar', '#acct-dlg']]) {
    await p.locator(open).tap();
    await p.locator(dlg + '[open]').waitFor();
    await wait(400);
    await back();
    assert.ok(home() && !(await p.locator(dlg + '[open]').count()), `${name}開著按返回，只關${name}`);
  }
  // 說明牌：關掉後還在遊戲區，不會又被網址叫回來
  await p.locator('#rack .slot').first().tap();
  await p.waitForFunction(() => document.body.classList.contains('sheet-open'));
  await wait(800);
  await back();
  await wait(500);
  assert.ok(home() && !(await p.evaluate(() => document.body.classList.contains('sheet-open'))), '說明牌開著按返回，只關說明牌');
  assert.equal(new URL(p.url()).hash, '#games', '還在遊戲區');
  // 自己按 × 關掉：不會多墊一層，按一次返回就離開
  await p.locator('#p-gift').tap();
  await wait(500);
  await p.locator('#gift-x').tap();
  await wait(700);
  await back();
  assert.ok(!home(), '什麼都沒開時按返回，照樣離開');
  await ctx.close();

  // 從 LINE 打開：換成「用外面的瀏覽器開」的網址，只換一次；一般瀏覽器不動
  const line = await visit({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari Line/15.8.0' });
  for (const hash of ['', '#games']) {
    line.seen.length = 0;
    await line.p.goto('about:blank');
    await line.p.goto(SITE + '/' + hash).catch(() => {}); // 換網址時第一次會被中斷
    await wait(1500);
    assert.deepEqual(line.seen.map((x) => x.replace(/#.*/, '')), ['/', '/?openExternalBrowser=1']);
    assert.equal(new URL(line.p.url()).hash, hash);
  }
  await line.ctx.close();
  assert.deepEqual(errors, []);
  console.log('PASS 返回鍵一次退一層、LINE 裡改用外面的瀏覽器開');
} finally {
  await browser.close();
}
