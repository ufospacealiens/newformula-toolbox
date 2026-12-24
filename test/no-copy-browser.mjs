// 工具箱、遊戲區不能反白、不能複製；要打字的地方照常（主意大師 2026-12-24）
// 只跑這一份：node test/no-copy-browser.mjs；要截圖：NOCOPY_SHOTS=資料夾
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const PUB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public'), SITE = 'https://newformula.pages.dev', SHOTS = process.env.NOCOPY_SHOTS || '';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.txt': 'text/plain', '.json': 'application/json', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch({ channel: 'msedge' })).catch(() => chromium.launch());
const errors = [];
try {
  await Promise.all([1280, 390].map(async (width) => {
    const ctx = await browser.newContext({ viewport: { width, height: 820 }, deviceScaleFactor: 1 });
    await ctx.route('**/*', (route) => {
      const u = new URL(route.request().url());
      if (u.origin !== SITE) return route.abort();
      if (u.pathname === '/api/game/me') return route.fulfill({ json: { ready: true, logged: true, name: '小魚乾', coins: 1234, gift: { claimed: true, pos: 3, count: 3, amounts: [100, 100, 150, 150, 200, 200, 500] }, level: { lv: 3, name: '手感來了', points: 200, at: 100, next: 300 }, shop: { equipped: {} }, rename: { cards: 1 }, relief: { available: false } } });
      if (u.pathname.startsWith('/api/')) return route.fulfill({ status: 500, json: {} });
      const f = path.join(PUB, u.pathname === '/' ? 'index.html' : u.pathname);
      return fs.existsSync(f) ? route.fulfill({ body: fs.readFileSync(f), contentType: MIME[path.extname(f)] || 'application/octet-stream' }) : route.fulfill({ status: 404 });
    });
    const p = await ctx.newPage();
    p.setDefaultTimeout(8000); p.on('pageerror', (e) => errors.push(width + ' ' + e.message));
    const picked = () => p.evaluate(() => getSelection().toString().trim());
    const none = async (what) => assert.equal(await picked(), '', `${width} ${what} 不能反白`);
    const center = async (sel) => { const l = p.locator(sel).first(); await l.scrollIntoViewIfNeeded(); const b = await l.boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
    for (const [zone, hash, intro] of [['工具箱', '/', '#intro'], ['遊戲區', '/#games', '#intro-games']]) {
      await p.goto('about:blank'); await p.goto(SITE + hash);
      await p.locator('#rack button, #rack a').first().waitFor(); await p.waitForTimeout(250);
      // 從左上空白一路拖到右下、全選、連點三下
      await p.mouse.move(4, 60); await p.mouse.down(); await p.mouse.move(width / 2, 400, { steps: 6 }); await p.mouse.move(width - 6, 780, { steps: 6 });
      if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `${width}-${zone}-拖曳.png`) });
      await none(zone + '拖曳'); await p.mouse.up();
      await p.keyboard.press('Control+A'); await none(zone + '全選');
      if (await p.locator(intro + ' h2').isVisible()) { await p.mouse.click(...await center(intro + ' h2'), { clickCount: 3 }); await none(zone + '介紹連點'); }
    }
    // 說明牌、帳號視窗
    await p.locator('#rack button').first().click(); await p.locator('#p-name').waitFor(); await p.waitForTimeout(350);
    await p.mouse.click(...await center('#p-name'), { clickCount: 3 }); await none('說明牌');
    await p.keyboard.press('Escape'); await p.waitForTimeout(350);
    await p.locator('#p-avatar').click(); await p.mouse.click(...await center('#acct-name'), { clickCount: 3 }); await none('帳號視窗');
    // 要打字的地方照常能打、能全選、能改
    await p.locator('#rename-open').click();
    const box = p.locator('#rename-dlg input').first(); await box.waitFor(); await box.fill('小魚乾'); await box.press('Control+A');
    assert.deepEqual(await box.evaluate((e) => [e.selectionStart, e.selectionEnd, getComputedStyle(e).userSelect]), [0, 3, 'text'], '改名框要能全選');
    await box.pressSequentially('阿明'); assert.equal(await box.inputValue(), '阿明', '改名框要能重打');
    // 該能選的還是能選：聊天內容、數據
    assert.deepEqual(await p.evaluate(() => ['#ch-dlg', '#private-stats', '#music-zone', '#unlock input'].map((s) => getComputedStyle(document.querySelector(s)).userSelect)), ['auto', 'auto', 'auto', 'text']);
    await ctx.close();
  }));
  assert.deepEqual(errors, []);
} finally { await browser.close(); }
console.log('PASS 工具箱、遊戲區不能反白和複製；改名、密碼、聊天、音樂區、數據照常');
