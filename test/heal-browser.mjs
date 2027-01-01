// 剛發布時拿到「新首頁配舊檔案」：官網要自己發現、自己重抓、自己重開；平常不能多做事（heal.js）。
// 用真的網站快取設定（_headers）和真的瀏覽器快取。只跑這一份：node test/heal-browser.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const PUB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public'), read = (f) => fs.readFileSync(path.join(PUB, f));
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.txt': 'text/plain; charset=utf-8', '.json': 'application/json', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png' };
const rules = read('_headers').toString().split(/\r?\n(?=\/)/).map((b) => { const [p, ...l] = b.trim().split(/\r?\n/); return { p, cache: l.filter((x) => /^\s*Cache-Control:/.test(x)).at(-1)?.split(': ')[1], csp: l.find((x) => /^\s*Content-Security-Policy:/.test(x))?.trim().slice(25) }; });
const CSP = rules.find((r) => r.p === '/*').csp, cacheOf = (p) => rules.filter((r) => r.p === '/*' || r.p === p || (r.p.endsWith('/*') && p.startsWith(r.p.slice(0, -1)))).at(-1).cache;
const old = { 'chat.js': (t) => t.replace('export function setManage', 'function setManage'), 'styles.css': (t) => t.replaceAll('#', ' #').slice(0, 4000) };
for (const [f, fn] of Object.entries(old)) assert.notEqual(fn(String(read(f))), String(read(f)), f + ' 舊檔要真的不一樣');

// 外面的網站用啟動參數擋掉；不能用 route 攔，一攔瀏覽器快取就關掉了，測不到真的情況
const args = ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'];
const browser = await chromium.launch({ channel: 'chrome', args }).catch(() => chromium.launch({ channel: 'msedge', args })).catch(() => chromium.launch({ args }));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// stale＝這些檔案還是舊的；一台伺服器＝一個還沒更新完的機房
async function site() {
  const s = { stale: new Set(), hits: {}, down: false };
  const server = createServer((req, res) => {
    const p = decodeURIComponent(new URL(req.url, 'http://x').pathname), f = p === '/' ? 'index.html' : p.slice(1);
    s.hits[f] = (s.hits[f] || 0) + 1;
    if (s.down) return req.socket.destroy();
    if (p.startsWith('/api/') || !fs.existsSync(path.join(PUB, f))) return res.writeHead(404).end();
    const body = s.stale.has(f) ? old[f](String(read(f))) : read(f);
    return res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': cacheOf(p) || 'no-cache', 'Content-Security-Policy': CSP }).end(body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  s.url = `http://127.0.0.1:${server.address().port}/`;
  const ctx = await browser.newContext({ viewport: { width: 390, height: 780 } });
  s.open = async (clock) => { const p = await ctx.newPage(); if (clock) await p.clock.install(); p.csp = []; p.on('console', (m) => { if (/Content Security Policy/.test(m.text()) && /heal|127\.0\.0\.1/.test(m.text())) p.csp.push(m.text()); }); await p.goto(s.url, { waitUntil: 'load' }); return p; };
  s.tools = (p) => p.locator('#rack .slot').count();
  s.up = (p) => p.locator('#rack .slot').nth(5).waitFor({ timeout: 9000 });
  s.close = async () => { await ctx.close(); server.closeAllConnections(); server.close(); };
  return s;
}
const cases = {
  async '平常：只開一次、每個檔案只下載一次；第二次打開連核對都省了；訪客不下載私人模組'() {
    const s = await site(), p = await s.open(); await s.up(p); await wait(1500);
    assert.equal(s.hits['index.html'], 1); for (const f of ['app.js', 'chat.js', 'styles.css', 'heal.js']) assert.equal(s.hits[f], 1, f + ' 只能下載一次');
    for (const f of ['music.js', 'music-engine.js', 'music-mv.js', 'private-stats.js', 'chat-admin.js', 'api-credit.js']) assert.equal(s.hits[f] || 0, 0, f + ' 未解鎖不可下載');
    assert.ok(await p.evaluate(() => localStorage.getItem('nf-files').includes('chat.js'))); assert.deepEqual(p.csp, []);
    const q = await s.open(); await s.up(q); await wait(800); assert.equal(s.hits['index.html'], 2); assert.equal(s.hits['chat.js'], 1);
    assert.equal(await q.evaluate(() => performance.getEntriesByType('resource').filter((e) => e.initiatorType === 'fetch' && /\.js\?v=/.test(e.name)).length), 0, '核對過就不用再核對'); await s.close();
  },
  async '空白：拿到舊檔案，自己重抓、自己重開；之後都正常'() {
    const s = await site(); s.stale.add('chat.js');
    const p = await s.open(); assert.equal(await s.tools(p), 0, '先確認真的會空白'); s.stale.clear();
    await s.up(p); assert.equal(s.hits['index.html'], 2, '只重開一次');
    const q = await s.open(); await s.up(q); await wait(500); assert.equal(s.hits['index.html'], 3); await s.close();
  },
  async '機房過幾秒才更新完：等到好，不會一直重開'() {
    const s = await site(); s.stale.add('chat.js');
    const p = await s.open(); await wait(2000); assert.equal(s.hits['index.html'], 1, '還沒好不能重開'); s.stale.clear();
    await s.up(p); assert.equal(s.hits['index.html'], 2); await s.close();
  },
  async '昨天就記住舊檔的人：今天打開會好'() {
    const s = await site(); s.stale.add('chat.js');
    const p = await s.open(); await p.close(); s.stale.clear(); // 還沒修好就關掉
    const before = s.hits['chat.js'], q = await s.open(); await s.up(q); assert.ok(s.hits['chat.js'] > before, '要跳過記住的舊檔'); await s.close();
  },
  async '一直是舊的：不會轉圈'() {
    const s = await site(); s.stale.add('chat.js');
    const p = await s.open(true); await wait(300); assert.ok(s.hits['chat.js'] <= 2, '重抓要越等越久：' + s.hits['chat.js']);
    for (let i = 0; i < 30; i++) { await p.clock.runFor(3000); await wait(30); }
    assert.equal(s.hits['index.html'], 1, '還沒好就不要重開'); assert.equal(s.hits['chat.js'], 6, '試 5 次就停'); assert.equal(await s.tools(p), 0); await s.close();
  },
  async '只有樣式是舊的：剛打開就換好；已經在操作就不打斷，下次打開是對的'() {
    for (const touch of [false, true]) {
      const s = await site(); s.stale.add('styles.css');
      const p = await s.open(); if (touch) await p.evaluate(() => document.dispatchEvent(new Event('pointerdown', { bubbles: true })));
      await wait(700); s.stale.clear(); await wait(4500);
      if (touch) assert.equal(s.hits['index.html'], 1, '不能打斷');
      const q = await s.open(); await s.up(q);
      assert.equal(await q.evaluate(async () => (await (await fetch(document.querySelector('link[href^="styles.css"]').href)).text()).length > 5000), true); await s.close();
    }
  },
  async '檔案都對、卻起不來：只重開一次'() {
    const s = await site(), p0 = await s.open(); await s.up(p0); await p0.close();
    const n = s.hits['index.html']; const p = await p0.context().newPage(); await p.addInitScript(() => Object.defineProperty(window, 'nfUp', { get: () => false, set() {} })); await p.goto(s.url, { waitUntil: 'load' }); await wait(2500);
    assert.equal(s.hits['index.html'] - n, 2); await s.close();
  },
};
try {
  const bad = (await Promise.all(Object.entries(cases).map(async ([n, fn]) => { try { await fn(); console.log('✓ ' + n); } catch (e) { return `${n}：${e.message.slice(0, 300)}`; } }))).filter(Boolean);
  assert.deepEqual(bad, []);
  console.log('PASS 官網自己核對檔案、空白自己修好');
} finally { await browser.close(); }
process.exitCode = 0;
