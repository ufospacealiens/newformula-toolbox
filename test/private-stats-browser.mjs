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
import { statsFixture, statsFullEnv, statsTestEnv } from './private-stats.mjs';

const assetDir = resolve('public');
const screenshots = process.argv[2] && resolve(process.argv[2]);
const beforeRef = screenshots && process.argv[3];
const before = new Map(beforeRef ? ['index.html', 'app.js', 'styles.css', 'private-stats.js'].map((name) => [name, execFileSync('git', ['show', `${beforeRef}:public/${name}`])]) : []);
const policy = (await readFile(join(assetDir, '_headers'), 'utf8')).match(/^\s*Content-Security-Policy: (.+)$/m)[1];
const type = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.txt': 'text/plain; charset=utf-8', '.json': 'application/json', '.woff2': 'font/woff2', '.png': 'image/png' };
const fixtures = statsFixture({ unavailable: ['d1Storage'] });
const loadStats = makeStatsLoader({ clock: () => Date.parse('2026-12-02T00:02:00Z'), fetcher: fixtures });
const highStats = makeStatsLoader({ clock: () => Date.parse('2026-12-02T00:02:00Z'), fetcher: statsFixture({ workerRequests: 96000 }) });
const at = { clock: () => Date.parse('2026-12-02T00:02:00Z') };
const scenes = {
  三個都接好: makeStatsLoader({ ...at, fetcher: statsFixture({ workerRequests: 6240, extra: true }) }),
  快滿了: makeStatsLoader({ ...at, fetcher: statsFixture({ workerRequests: 86000, extra: true }) }),
  零星斷線: makeStatsLoader({ ...at, fetcher: statsFixture({ workerRequests: 6240, extra: true, invocations: { pages: [['site', 'success', 380, 0], ['site', 'internalError', 4]] } }) }),
  常斷線: makeStatsLoader({ ...at, fetcher: statsFixture({ workerRequests: 6240, extra: true, invocations: { pages: [['site', 'success', 380, 0], ['site', 'internalError', 1234]] } }) }),
  當掉: makeStatsLoader({ ...at, fetcher: statsFixture({ workerRequests: 6240, extra: true, errors: 1 }) }),
  讀不到: makeStatsLoader({ ...at, fetcher: statsFixture({ workerRequests: 6240, extra: true, unavailable: ['github'] }) }),
};
let legacy = false, urgent = false, delay = 0, scene = '';
const requests = { list: 0, session: 0, stats: 0 };
const stats = makeStatsHandler(async (env) => {
  const data = scene ? await scenes[scene](statsFullEnv) : await (urgent ? highStats : loadStats)(env);
  // 「現在」的截圖用舊畫面，要給它舊格式的資料
  const old = legacy ? { firebase: { connected: false, quotas: [] }, lamps: { ...data.lamps, firebase: { state: 'off', highest: null } } } : {};
  return { ...data, ...old, updatedAt: Date.now() - 120000 };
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
          assert.equal(width, 720);
          await preview.screenshot({
            path: join(screenshots, `${name}.png`), type: 'png', fullPage: true, animations: 'disabled',
            clip: { x: 0, y: Math.floor(top) - 10, width: 1440, height: Math.ceil(height) + 16 },
          });
        }
        await preview.context().close();
      }
    }
  }
  if (screenshots) {
    for (const name of Object.keys(scenes)) for (const width of [360, 390, 1440]) {
      scene = name;
      const preview = await createPage(width < 1000);
      await preview.setViewportSize({ width, height: width < 1000 ? 844 : 900 });
      await visit(preview);
      await login(preview);
      await preview.locator('#stats-toggle').click();
      await preview.locator('#stats-lamps dd').first().waitFor();
      await shot(preview.locator('#private-stats'), `${name}-${width}`);
      await preview.context().close();
    }
    scene = '';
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
  assert.match(await panel.textContent(), /1,609 次瀏覽/);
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
  assert.deepEqual(await page.locator('#stats-lamps .stats-card').evaluateAll((cards) => cards.map((card) => [card.dataset.state ?? '按鈕', card.innerText.replace(/\s+/g, ' ')])),
    [['ok', 'GitHub ✓ 正常 檢查都通過'], ['near', 'Cloudflare ⚠ 快滿了 最高用到 81%'], ['按鈕', 'Firebase 看用量 › 點開看']]);
  assert.deepEqual(await panel.locator('.stats-section h3').allTextContents(), ['Cloudflare 免費額度', 'Firebase 免費額度', 'GitHub 專案大小', '聊天大廳今天的用量', '各網站今天被開的次數']);
  assert.match(await panel.textContent(), /11 點歸零/);
  assert.equal(await page.locator('#stats-sites progress.blue').count(), 6);
  await page.locator('#stats-rooms-group > summary').click();
  assert.match(await panel.innerText(), /遊戲房間：存放空間/);
  assert.equal(await panel.locator('.stats-project .stats-warn').count(), 0);
  assert.equal(await panel.locator('.stats-project .stats-pass').count(), 1);
  assert.equal(await panel.locator('.stats-project .stats-note').count(), 6);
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
  assert.equal(await page.locator('#stats-lamps > *, #stats-github > *, #stats-firebase[href]').count(), 0, '收起後不留資料');
  // 三個都接好；最窄 320 也不能超出去
  scene = '三個都接好';
  await toggle.click();
  await page.locator('#stats-lamps dd').first().waitFor();
  assert.deepEqual(await page.locator('#stats-lamps .stats-card').evaluateAll((cards) => cards.map((card) => card.innerText.replace(/\s+/g, ' '))),
    ['GitHub ✓ 正常 專案大小都正常', 'Cloudflare ✓ 正常 最高用到 12%', 'Firebase 看用量 › 點開看']);
  // 整格都點得到、另開分頁；下面那顆按鈕去同一個地方
  await page.context().route('https://console.firebase.google.com/**', (route) => route.fulfill({ contentType: 'text/html', body: '用量頁' }));
  for (const [name, spot] of [['.stats-door', { x: 4, y: 4 }], ['#stats-firebase', undefined]]) {
    const [opened] = await Promise.all([page.context().waitForEvent('page'), page.locator(name).click({ position: spot })]);
    assert.equal(opened.url(), statsFullEnv.FIREBASE_USAGE_URL);
    await opened.close();
  }
  assert.ok((await page.locator('#stats-firebase').boundingBox()).height >= 38);
  assert.match(await panel.textContent(), /素材備份（最大）0\.32 GB.*這個月自動檢查 24 次，最近一次都通過。橫條到底＝5 GB/s);
  assert.ok(await page.locator('#stats-lamps dd').evaluateAll((all) => all.every((node) => node.scrollWidth <= node.clientWidth)));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await toggle.click();
  // 零星斷線照樣正常，只在錯誤次數旁邊寫；最窄 320 也不能超出去
  for (const [name, lampText, cardText, message] of [
    ['零星斷線', 'Cloudflare ✓ 正常 最高用到 12%', '今天錯誤次數 0 次 另有斷線 4 次', '一切正常，免費額度都還很夠'],
    ['常斷線', 'Cloudflare ⚠ 常斷線 最高用到 12%', '今天錯誤次數 0 次 另有斷線 1,234 次', '今天連線中斷特別多'],
    ['當掉', 'Cloudflare ⚠ 有錯誤 最高用到 12%', '今天錯誤次數 1 次', '需注意：今天有網站後台錯誤'],
  ]) {
    scene = name;
    await toggle.click();
    await page.locator('#stats-lamps dd').first().waitFor();
    const words = (id, i) => page.locator(id + ' .stats-card').nth(i).evaluate((card) => card.innerText.replace(/\s+/g, ' ').trim());
    assert.deepEqual([await words('#stats-lamps', 1), await words('#stats-cards', 3), await page.locator('#stats-summary').textContent()], [lampText, cardText, message]);
    assert.ok(await page.locator('.stats-cards dd').evaluateAll((all) => all.every((node) => node.scrollWidth <= node.clientWidth)), name);
    await toggle.click();
  }
  scene = '';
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
  console.log('PASS 訪客零私人請求、Cookie 恢復、按下才查詢、三個燈、額度分組、顏色、展開收起與 320px 版面');
} finally {
  await browser?.close();
  server.close();
}
