import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdir, readFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { chromium } from 'playwright-core';
import { onRequest as privateRoute } from '../functions/api/private/[[path]].js';
import { makeStatsHandler } from '../functions/api/private/stats.js';
import { onRequestGet as session } from '../functions/api/private/session.js';
import { makeStatsLoader } from '../lib/private-stats.js';
import { statsFixture, statsTestEnv } from './private-stats.mjs';

const assetDir = resolve('public');
const screenshots = process.argv[2] && resolve(process.argv[2]);
const beforeRef = screenshots && process.argv[3];
const before = new Map(beforeRef ? ['index.html', 'app.js', 'styles.css', 'private-stats.js'].map((name) => [name, execFileSync('git', ['show', `${beforeRef}:public/${name}`])]) : []);
const policy = (await readFile(join(assetDir, '_headers'), 'utf8')).match(/^\s*Content-Security-Policy: (.+)$/m)[1];
const type = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8', '.json': 'application/json', '.woff2': 'font/woff2', '.png': 'image/png' };
const fixtures = statsFixture({ unavailable: ['d1Storage'] });
const loadStats = makeStatsLoader({ clock: () => Date.parse('2026-12-02T00:02:00Z'), fetcher: fixtures });
const highStats = makeStatsLoader({ clock: () => Date.parse('2026-12-02T00:02:00Z'), fetcher: statsFixture({ workerRequests: 96000 }) });
let legacy = false, urgent = false, delay = 0;
const requests = { list: 0, session: 0, stats: 0 };
const stats = makeStatsHandler(async (env) => {
  const data = await (urgent ? highStats : loadStats)(env);
  const github = legacy ? { ...data.github, quota: { used: null, limit: 2000 } } : data.github;
  return { ...data, github, updatedAt: Date.now() - 120000 };
});
const env = { ...statsTestEnv, PRIVATE: { get: () => null } };
const server = createServer(async (incoming, out) => {
  const url = new URL(incoming.url, `http://${incoming.headers.host}`);
  if (url.pathname.startsWith('/api/private/')) {
    const params = { path: url.pathname.slice('/api/private/'.length) };
    if (Object.hasOwn(requests, params.path)) requests[params.path]++;
    const body = incoming.method === 'POST' ? Buffer.concat(await Array.fromAsync(incoming)) : undefined;
    const request = new Request(url, { method: incoming.method, headers: incoming.headers, body });
    let response;
    if (params.path === 'stats') {
      if (delay) await new Promise((done) => setTimeout(done, delay));
      response = await stats({ request, env });
    } else if (params.path === 'session') response = await session({ request, env });
    else response = await privateRoute({ request, env, params });
    const headers = Object.fromEntries(response.headers);
    if (response.headers.has('Set-Cookie')) headers['set-cookie'] = response.headers.getSetCookie();
    out.writeHead(response.status, headers).end(await response.text());
    return;
  }
  const name = url.pathname.slice(1) || 'index.html';
  const file = resolve(assetDir, name);
  const mime = type[extname(file)];
  if (!mime || !file.startsWith(assetDir + sep)) { out.writeHead(404).end(); return; }
  try {
    const data = (legacy && before.get(name)) || await readFile(file);
    out.writeHead(200, { 'Content-Type': mime, 'Content-Security-Policy': policy, 'Cache-Control': 'no-store' }).end(data);
  } catch { out.writeHead(404).end(); }
});

await new Promise((done) => server.listen(0, '127.0.0.1', done));
const origin = `http://127.0.0.1:${server.address().port}`;
let browser;
try {
  browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch({ channel: 'msedge' })).catch(() => chromium.launch());
  if (screenshots) await mkdir(screenshots, { recursive: true });
  async function createPage(mobile) {
    const viewport = mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 };
    const context = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile });
    await context.route('https://fonts.googleapis.com/**', (route) => route.fulfill({ contentType: 'text/css', body: '' }));
    return context.newPage();
  }
  const page = await createPage(true);
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  const toggle = page.locator('#stats-toggle');
  const panel = page.locator('#private-stats');
  async function visit(page) {
    await page.goto(origin);
    await page.locator('#rack .slot').first().waitFor();
    await page.evaluate(() => document.fonts.ready);
  }
  async function login(page) {
    await page.locator('#lock').click();
    await page.locator('#unlock-pw').fill(env.PRIVATE_PASSWORD);
    await page.locator('#unlock-ok').click();
    await page.locator('#lock.open').waitFor();
  }
  async function logout(page) {
    await page.locator('#lock').click();
    await page.locator('#unlock-ok').click();
    await page.locator('#lock:not(.open)').waitFor();
  }
  const shot = (locator, name) => locator.screenshot({ path: screenshots && join(screenshots, `${name}.png`), animations: 'disabled' });
  if (screenshots) {
    for (const mode of beforeRef ? ['現在', '改成'] : ['改成']) {
      for (const [label, mobile] of [['手機', true], ['電腦', false]]) {
        legacy = mode === '現在';
        const preview = await createPage(mobile);
        await visit(preview);
        await login(preview);
        const footer = preview.locator('footer.foot');
        await shot(footer, `${label}-${mode}-解鎖頁尾`);
        await preview.locator('#stats-toggle').click();
        await preview.locator('#stats-cards dd').first().waitFor();
        const opened = preview.locator('#private-stats');
        if (!legacy) {
          await preview.locator('#stats-d1-group > summary').click();
          await preview.locator('#stats-rooms-group > summary').click();
        }
        const name = `${label}-${mode}-展開面板`;
        if (mobile) await shot(opened, name);
        else {
          const { width, top, height } = await opened.evaluate((node) => {
            const box = node.getBoundingClientRect();
            return { width: box.width, top: scrollY + box.top, height: box.height };
          });
          assert.ok(legacy ? width > 720 : width === 720);
          await preview.screenshot({
            path: join(screenshots, `${name}.png`), type: 'png', fullPage: true, animations: 'disabled',
            clip: { x: 0, y: Math.floor(top) - 10, width: 1440, height: Math.ceil(height) + 16 },
          });
        }
        await preview.context().close();
      }
    }
  }
  legacy = false;
  requests.list = requests.session = requests.stats = 0;
  await visit(page);
  assert.equal(await toggle.isVisible(), false);
  assert.equal(await panel.isVisible(), false);
  assert.deepEqual(requests, { list: 0, session: 0, stats: 0 }, 'A fresh visitor must not query private endpoints');
  await login(page);
  assert.equal(await toggle.isVisible(), true);
  assert.equal(requests.stats, 0, 'Stats must never load until requested');
  await visit(page);
  await toggle.waitFor();
  assert.equal(await panel.isVisible(), false);
  assert.deepEqual(requests, { list: 1, session: 0, stats: 0 });
  await toggle.click();
  await page.locator('#stats-cards dd').first().waitFor();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  assert.equal(await toggle.textContent(), '數據');
  assert.equal(requests.stats, 1);
  assert.match(await page.locator('#stats-summary').textContent(), /網站後台今天被呼叫幾次/);
  assert.match(await panel.textContent(), /1,521 次瀏覽/);
  assert.match(await panel.textContent(), /資料庫：存放空間〔D1〕暫時讀不到/);
  assert.deepEqual(await panel.locator('.stats-quota-group > summary').allTextContents(), ['資料庫', '遊戲房間']);
  assert.equal(await page.locator('#stats-d1-group').getAttribute('open'), null);
  await page.locator('#stats-d1-group > summary').click();
  assert.equal(await page.locator('#stats-d1-quotas > li:visible').count(), 3);
  assert.equal(await page.locator('#stats-quotas > li:visible').count(), 4);
  assert.equal(await page.locator('#stats-rooms-quotas > li:visible').count(), 0);
  assert.doesNotMatch(await panel.textContent(), /本月自動檢查用量|2,000 分鐘/);
  assert.equal(await page.locator('#stats-quotas progress.yellow').evaluate((node) => getComputedStyle(node).color), 'rgb(235, 166, 16)');
  assert.equal(await page.locator('#stats-quotas .stats-used').first().evaluate((node) => getComputedStyle(node, '::after').width), '8px');
  assert.match(await panel.textContent(), /11 點歸零/);
  assert.equal(await page.locator('#stats-sites progress.blue').count(), 5);
  await page.locator('#stats-rooms-group > summary').click();
  assert.match(await panel.innerText(), /遊戲房間：存放空間/);
  assert.equal(await panel.locator('.stats-project .stats-warn').count(), 0);
  assert.equal(await panel.locator('.stats-project .stats-pass').count(), 1);
  assert.equal(await panel.locator('.stats-project .stats-note').count(), 5);
  assert.doesNotMatch(await panel.innerText(), /無檢查紀錄/);
  assert.match(await panel.innerText(), /遊戲裡每個動作都會算一次/);
  assert.equal(await panel.locator('.stats-value').filter({ hasText: /筆/ }).count(), 5); // 含聊天大廳那一列
  assert.deepEqual(await panel.locator('.stats-tag').allTextContents(), ['〔R2〕', '〔R2 A 類〕', '〔R2 B 類〕', '〔D1〕', '〔D1〕', '〔D1〕']);
  await page.setViewportSize({ width: 320, height: 720 });
  assert.ok(await panel.locator('.stats-tag').evaluateAll((tags) => tags.every((tag) => {
    const label = tag.parentElement;
    return label.offsetHeight < 2 * parseFloat(getComputedStyle(label).fontSize)
      && tag.getBoundingClientRect().right <= label.parentElement.getBoundingClientRect().right + 1;
  })));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await toggle.click();
  assert.equal(await panel.isVisible(), false);
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await page.locator('#stats-cards dd').count(), 0);
  urgent = true;
  await toggle.click();
  const redBar = page.locator('#stats-quotas progress.red');
  await redBar.waitFor();
  assert.equal(await redBar.evaluate((node) => getComputedStyle(node).color), 'rgb(223, 65, 40)');
  await toggle.click();
  delay = 200;
  await toggle.click();
  await logout(page);
  await page.waitForTimeout(250);
  assert.equal(await toggle.isVisible(), false);
  assert.equal(await panel.isVisible(), false);
  assert.equal(await page.locator('#stats-cards dd').count(), 0);
  await login(page);
  await page.evaluate(() => localStorage.removeItem('nf-private'));
  const beforeReload = { ...requests };
  await visit(page);
  assert.equal(await toggle.isVisible(), false);
  assert.deepEqual(requests, beforeReload, 'A cookie without the local marker does not trigger a private query');
  assert.deepEqual(pageErrors, []);
  console.log('PASS 訪客零私人請求、Cookie 恢復、按下才查詢、額度分組、顏色、展開收起與 320px 版面');
} finally {
  await browser?.close();
  server.close();
}
