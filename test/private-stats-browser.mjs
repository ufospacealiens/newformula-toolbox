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
const before = new Map(screenshots ? ['index.html', 'app.js', 'styles.css'].map((name) => [name, execFileSync('git', ['show', `origin/main:public/${name}`])]) : []);
const policy = (await readFile(join(assetDir, '_headers'), 'utf8')).match(/^\s*Content-Security-Policy: (.+)$/m)[1];
const type = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8', '.json': 'application/json', '.woff2': 'font/woff2', '.png': 'image/png' };
const fixtures = statsFixture({ unavailable: ['d1Storage'] });
const loadStats = makeStatsLoader({ clock: () => Date.parse('2026-12-02T00:02:00Z'), fetcher: fixtures });
const stats = makeStatsHandler(async (env) => ({ ...await loadStats(env), updatedAt: Date.now() - 120000 }));
const env = { ...statsTestEnv, PRIVATE: { get: () => null } };
let legacy = false, calls = 0, delay = 0;
const server = createServer(async (incoming, out) => {
  const url = new URL(incoming.url, `http://${incoming.headers.host}`);
  if (url.pathname.startsWith('/api/private/')) {
    const params = { path: url.pathname.slice('/api/private/'.length) };
    const body = incoming.method === 'POST' ? Buffer.concat(await Array.fromAsync(incoming)) : undefined;
    const request = new Request(url, { method: incoming.method, headers: incoming.headers, body });
    let response;
    if (params.path === 'stats') {
      calls++;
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
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  await context.route('https://fonts.googleapis.com/**', (route) => route.fulfill({ contentType: 'text/css', body: '' }));
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  const toggle = page.locator('#stats-toggle');
  const panel = page.locator('#private-stats');
  const footer = page.locator('footer.foot');
  async function visit() {
    await page.goto(origin);
    await page.locator('#rack .slot').first().waitFor();
    await page.evaluate(() => document.fonts.ready);
  }
  async function login() {
    await page.locator('#lock').click();
    await page.locator('#unlock-pw').fill(env.PRIVATE_PASSWORD);
    await page.locator('#unlock-ok').click();
    await page.locator('#lock.open').waitFor();
  }
  async function logout() {
    await page.locator('#lock').click();
    await page.locator('#unlock-ok').click();
    await page.locator('#lock:not(.open)').waitFor();
  }
  const shot = (locator, name) => locator.screenshot({ path: screenshots && join(screenshots, `${name}.png`), animations: 'disabled' });
  let originalLocked;
  if (screenshots) {
    legacy = true;
    await visit();
    originalLocked = await shot(footer, '01-現在-未解鎖');
    await login();
    await shot(footer, '03-現在-解鎖後');
    await logout();
    legacy = false;
  }
  await visit();
  assert.equal(await toggle.isVisible(), false);
  assert.equal(await panel.isVisible(), false);
  if (screenshots) assert.deepEqual(await shot(footer, '02-改成-未解鎖'), originalLocked, 'Locked footer pixels changed');
  await login();
  assert.equal(await toggle.isVisible(), true);
  assert.equal(calls, 0, 'Stats must never load until requested');
  if (screenshots) await shot(footer, '04-改成-解鎖後');
  await page.evaluate(() => localStorage.removeItem('nf-private'));
  await visit();
  await toggle.waitFor();
  assert.equal(await panel.isVisible(), false);
  assert.equal(calls, 0);
  await toggle.click();
  await page.locator('#stats-cards dd').first().waitFor();
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  assert.equal(await toggle.locator('span').textContent(), '∧');
  assert.equal(calls, 1);
  assert.match(await page.locator('#stats-summary').textContent(), /網站後台今天的請求/);
  assert.match(await panel.textContent(), /1,521 次瀏覽/);
  assert.match(await panel.textContent(), /D1 存放容量暫時讀不到/);
  assert.match(await panel.textContent(), /11 點歸零/);
  assert.equal(await page.locator('#stats-sites progress.blue').count(), 5);
  if (screenshots) {
    await shot(panel, '05-改成-展開面板');
    await footer.evaluate((node) => node.scrollIntoView({ block: 'start' }));
    await page.screenshot({ path: join(screenshots, '06-改成-手機首屏.png'), type: 'png', animations: 'disabled' });
  }
  await page.setViewportSize({ width: 320, height: 720 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await toggle.click();
  assert.equal(await panel.isVisible(), false);
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await page.locator('#stats-cards dd').count(), 0);
  delay = 200;
  await toggle.click();
  await logout();
  await page.waitForTimeout(250);
  assert.equal(await toggle.isVisible(), false);
  assert.equal(await panel.isVisible(), false);
  assert.equal(await page.locator('#stats-cards dd').count(), 0);
  assert.deepEqual(pageErrors, []);
  console.log('PASS 手機頁尾、Cookie 恢復、按下才查詢、展開收起、鎖上清除與 320px 版面');
} finally {
  await browser?.close();
  server.close();
}
