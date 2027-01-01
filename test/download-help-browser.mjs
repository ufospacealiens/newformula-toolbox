// 下載說明（2026-12-18）：下載工具才有「下載時跳出警告？看這裡」，點開的三步驟視窗要開得了、關得掉、手機放得下。
// 截圖：node test/download-help-browser.mjs 截圖資料夾 [對照用的舊版本，例如 main]
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { chromium } from 'playwright-core';
import { parseTools } from '../public/tools-core.js';

const assetDir = resolve('public');
const screenshots = process.argv[2] && resolve(process.argv[2]);
const beforeRef = screenshots && process.argv[3];
const listed = parseTools(await readFile(join(assetDir, 'tools.txt'), 'utf8'));
assert.ok(listed.some((t) => t.type === '下載') && listed.some((t) => t.type === '網頁'), '工具清單要同時有下載和網頁工具才測得到');
const policy = (await readFile(join(assetDir, '_headers'), 'utf8')).match(/^\s*Content-Security-Policy: (.+)$/m)[1];
const type = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8', '.json': 'application/json', '.woff2': 'font/woff2', '.png': 'image/png', '.webp': 'image/webp' };
let legacy = false;
const fromRef = (name) => { try { return execFileSync('git', ['show', `${beforeRef}:public/${name}`], { stdio: ['ignore', 'pipe', 'ignore'] }); } catch { return null; } };
const server = createServer(async (incoming, out) => {
  const url = new URL(incoming.url, `http://${incoming.headers.host}`);
  if (url.pathname.startsWith('/api/')) { out.writeHead(404).end(); return; }
  const name = decodeURIComponent(url.pathname.slice(1)) || 'index.html';
  const file = resolve(assetDir, name);
  const mime = type[extname(file)];
  if (!mime || !file.startsWith(assetDir + sep)) { out.writeHead(404).end(); return; }
  try {
    const data = (legacy && fromRef(name)) || await readFile(file);
    out.writeHead(200, { 'Content-Type': mime, 'Content-Security-Policy': policy, 'Cache-Control': 'no-store' }).end(data);
  } catch { out.writeHead(404).end(); }
});

await new Promise((done) => server.listen(0, '127.0.0.1', done));
const origin = `http://127.0.0.1:${server.address().port}`;
let browser;
try {
  browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch({ channel: 'msedge' })).catch(() => chromium.launch());
  if (screenshots) await mkdir(screenshots, { recursive: true });
  const problems = [];
  async function open(width, mobile) {
    const context = await browser.newContext({ viewport: { width, height: mobile ? 760 : 900 }, isMobile: mobile, hasTouch: mobile });
    await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => route.request().url().startsWith('https://fonts.googleapis.com/') ? route.fulfill({ contentType: 'text/css', body: '' }) : route.abort());
    const page = await context.newPage();
    page.on('pageerror', (error) => problems.push(error.message));
    page.on('console', (msg) => { if (msg.type() === 'error' && /Content Security Policy/i.test(msg.text())) problems.push(msg.text()); });
    await page.goto(origin);
    await page.locator('#rack .slot').first().waitFor();
    await page.evaluate(() => document.fonts.ready);
    return page;
  }
  const closeSheet = async (page) => { // 手機的說明牌蓋住工具格，要先收起來
    if (await page.evaluate(() => document.body.classList.contains('sheet-open'))) { await page.locator('#close').click(); await page.waitForTimeout(400); }
  };
  const pick = async (page, id) => {
    await closeSheet(page);
    await page.locator('#slot-' + id).click();
    await page.locator('#p-name').filter({ hasText: /\S/ }).waitFor();
    await page.waitForTimeout(400); // 手機說明牌滑出
  };

  if (screenshots) {
    for (const mode of beforeRef ? ['現在', '改成'] : ['改成']) {
      legacy = mode === '現在';
      for (const [label, width, mobile] of [['手機', 390, true], ['電腦', 1440, false]]) {
        const page = await open(width, mobile);
        await pick(page, 'game-time');
        await page.locator('#panel').screenshot({ path: join(screenshots, `${label}-${mode}-說明牌.png`), animations: 'disabled' });
        if (!legacy) {
          await page.locator('#dl-help').click();
          await page.locator('#dl-dlg img').last().evaluate((img) => img.decode());
          await page.locator('#dl-dlg').screenshot({ path: join(screenshots, `${label}-${mode}-說明視窗.png`), animations: 'disabled' });
          await page.screenshot({ path: join(screenshots, `${label}-${mode}-說明視窗整頁.png`), animations: 'disabled' });
        }
        await page.context().close();
      }
    }
    legacy = false;
  }

  for (const [width, mobile] of [[1440, false], [390, true], [320, true]]) {
    const page = await open(width, mobile);
    const help = page.locator('#dl-help'), dlg = page.locator('#dl-dlg');
    // 固定規則（使用者 2026-12-18）：每個能下載檔案的工具都要有說明；清單新增工具時自動跟著檢查
    for (const t of listed) {
      await pick(page, t.id);
      const want = t.type === '下載' && Boolean(await page.locator('#go').getAttribute('href'));
      assert.equal(await help.isVisible(), want, want ? `${t.id} 能下載，要有說明連結（寬 ${width}）` : `${t.id} 不是下載檔案，不放說明連結`);
    }
    await closeSheet(page);
    await page.locator('#tab-games').click();
    await page.locator('#slot-liar-dice').click();
    await page.waitForTimeout(400);
    assert.equal(await help.isVisible(), false, '遊戲不放說明連結');
    await closeSheet(page);
    await page.locator('#tab-tools').click();
    await pick(page, 'game-time');

    // 打開：三張圖都載入、橫向不超出畫面、按鈕在視窗裡
    await help.click();
    await dlg.waitFor();
    assert.equal(await dlg.evaluate((d) => d.open), true);
    for (const img of await dlg.locator('img').all()) await img.evaluate((node) => node.decode());
    const box = await dlg.evaluate((d) => {
      const r = d.getBoundingClientRect();
      return { left: r.left, right: r.right, vw: innerWidth, vh: innerHeight, bottom: r.bottom, wide: d.scrollWidth > d.clientWidth, imgs: [...d.querySelectorAll('img')].map((i) => i.naturalWidth) };
    });
    assert.ok(box.left >= 0 && box.right <= box.vw && box.bottom <= box.vh, `說明視窗要在畫面裡（寬 ${width}）`);
    assert.equal(box.wide, false, `說明視窗不能左右捲（寬 ${width}）`);
    assert.ok(box.imgs.length === 3 && box.imgs.every((w) => w > 0), '三張步驟圖都要載入');
    for (const text of ['下載可疑檔案', '其他資訊', '仍要執行', '保留', '只要是從這個網站下載的就可以放心']) assert.ok((await dlg.textContent()).includes(text), '說明少了：' + text);

    assert.equal(await dlg.evaluate((d) => getComputedStyle(d).scrollbarWidth), 'none', '說明視窗不露捲軸');
    // 點視窗裡的空白或從視窗內拖到外面不關；點外面、×、我知道了、Esc 都會關
    const r = await dlg.boundingBox();
    await page.mouse.click(r.x + 6, r.y + 6);
    assert.equal(await dlg.evaluate((d) => d.open), true, '點視窗內的空白不能關掉');
    await page.mouse.move(r.x + r.width / 2, r.y + 40);
    await page.mouse.down();
    await page.mouse.move(Math.max(2, r.x - 8), 4, { steps: 4 });
    await page.mouse.up();
    assert.equal(await dlg.evaluate((d) => d.open), true, '從視窗內拖到外面放開不能誤關');
    await page.mouse.click(Math.max(2, r.x - 8), 4);
    assert.equal(await dlg.evaluate((d) => d.open), false, '點視窗外面要關掉');
    for (const close of ['#dl-x', '#dl-ok', 'Escape']) {
      await help.click();
      await dlg.waitFor();
      if (close === 'Escape') await page.keyboard.press('Escape'); else await page.locator(close).click();
      assert.equal(await dlg.evaluate((d) => d.open), false, close + ' 要能關掉說明視窗');
    }
    await page.context().close();
  }
  assert.deepEqual(problems, [], '網頁不能有錯誤或被安全規則擋下');
} finally {
  await browser?.close();
  server.close();
}
console.log('PASS 下載說明：只在下載工具出現、三步驟視窗開關與 320px 版面');
