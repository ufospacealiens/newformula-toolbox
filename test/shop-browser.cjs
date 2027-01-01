// 官網遊戲區商店（6-1 買東西／6-2 我的收藏穿戴／6-3 改名卡流程／6-6 救濟金終身一次／375 手機排版）嚴格 CSP 真實瀏覽器測試
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { createServer } = require('node:http');
const { DatabaseSync } = require('node:sqlite');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright-core');

const TOOLBOX_ROOT = path.join(__dirname, '..');
const SITE = path.join(TOOLBOX_ROOT, 'public');
const SCHEMA_GAME = fs.readFileSync(path.join(TOOLBOX_ROOT, 'schema', 'game.sql'), 'utf8');
const ORIGINAL_CSP = fs.readFileSync(path.join(SITE, '_headers'), 'utf8')
  .split(/\r?\n/)
  .find((line) => line.trimStart().toLowerCase().startsWith('content-security-policy:'))
  .split(': ')
  .slice(1)
  .join(': ');

const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.mp3': 'audio/mpeg',
};

function createMockD1() {
  const sql = new DatabaseSync(':memory:');
  sql.exec(SCHEMA_GAME);
  let txChain = Promise.resolve();
  const stmt = (q, args = []) => ({
    q,
    args,
    bind: (...a) => stmt(q, a),
    first: async () => sql.prepare(q).get(...args) ?? null,
    all: async () => ({ results: sql.prepare(q).all(...args) }),
    run: async () => ({ meta: { changes: sql.prepare(q).run(...args).changes } }),
  });
  return {
    sql,
    prepare: (q) => stmt(q),
    batch: (list) => {
      const exec = txChain.then(async () => {
        await Promise.resolve();
        sql.exec('BEGIN');
        try {
          const out = [];
          for (const s of list) {
            const statement = sql.prepare(s.q);
            if (/\bRETURNING\b/i.test(s.q)) out.push({ results: statement.all(...s.args) });
            else out.push({ meta: { changes: statement.run(...s.args).changes } });
          }
          sql.exec('COMMIT');
          return out;
        } catch (err) {
          try { sql.exec('ROLLBACK'); } catch { /* ignore */ }
          throw err;
        }
      });
      txChain = exec.catch(() => {});
      return exec;
    },
  };
}

async function testShopBrowser() {
  const gameServer = await import(pathToFileURL(path.join(TOOLBOX_ROOT, 'lib', 'game-server.js')).href);
  const db = createMockD1();
  let clockNow = Date.now();
  const today = () => gameServer.twDay(clockNow);

  const playerId = 'g:browser-shop-user';
  db.sql.prepare(
    'INSERT INTO players (id, name, coins, gift_pos, gift_count, gift_day, created_at) VALUES (?, ?, ?, 2, 2, ?, ?)'
  ).run(playerId, '小配方測試', 2000, today(), clockNow);
  db.sql.prepare(
    'INSERT INTO player_levels (player_id, points, daily_day, daily_points, avatar_slug, avatar_v, updated_at) VALUES (?, 3240, ?, 85, ?, 0, ?)'
  ).run(playerId, today(), 'a1b2c3d4e5f60708', clockNow);

  const rawToken = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
  db.sql.prepare('INSERT INTO sessions (token_hash, player_id, expires_at) VALUES (?, ?, ?)').run(
    tokenHash,
    playerId,
    clockNow + 60 * 86400e3,
  );

  let failNextBuyNetwork = false;
  let holdBuyGate = null;

  const server = createServer(async (req, res) => {
    res.shouldKeepAlive = false; // 每次都用新連線，避免偶發 ERR_INVALID_HTTP_RESPONSE
    try {
      const u = new URL(req.url, `http://${req.headers.host}`);
      if (u.pathname === '/api/live') {
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' }).end('{}');
        return;
      }
      if (u.pathname.startsWith('/api/game/')) {
        const subPath = u.pathname.slice('/api/game/'.length);
        // 先把瀏覽器送來的內容讀完再回應，不然同一條連線的下一個請求可能收到壞掉的回應（12/21 偶發 ERR_INVALID_HTTP_RESPONSE）
        const chunks = [];
        for await (const c of req) chunks.push(c);
        const bodyBuf = Buffer.concat(chunks);
        if (subPath === 'shop/buy' && failNextBuyNetwork) {
          failNextBuyNetwork = false;
          res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify({ error: 'temp-outage' }));
          return;
        }
        if (subPath === 'shop/buy' && holdBuyGate) {
          const gate = holdBuyGate;
          holdBuyGate = null;
          gate.arrived();
          await gate.release;
        }
        const webReq = new Request(u.toString(), {
          method: req.method,
          headers: req.headers,
          body: req.method === 'GET' || req.method === 'HEAD' ? undefined : bodyBuf,
        });
        const webRes = await gameServer.handleGame(
          webReq,
          { GAME_DB: db, GOOGLE_CLIENT_ID: 'test-client-id' },
          subPath,
          clockNow,
        );
        const outHeaders = { 'Content-Security-Policy': ORIGINAL_CSP };
        webRes.headers.forEach((v, k) => { outHeaders[k] = v; });
        const setCookies = webRes.headers.getSetCookie?.() || [];
        if (setCookies.length) {
          // 本機 http 測試去除 Secure 以便瀏覽器傳遞 Cookie
          outHeaders['Set-Cookie'] = setCookies.map((c) => c.replace(/;\s*Secure/gi, ''));
        }
        const buf = Buffer.from(await webRes.arrayBuffer());
        outHeaders['Content-Length'] = buf.length;
        res.writeHead(webRes.status, outHeaders).end(buf);
        return;
      }

      res.writeHead(404).end();
    } catch (err) {
      res.writeHead(500).end(String(err));
    }
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const origin = `http://127.0.0.1:${port}`;
  // 網站檔案直接從硬碟給瀏覽器，不經過本機連線：本機連線偶爾會斷，讓測試誤報（12/22）
  const serveFiles = (context) => context.route((u) => u.origin === origin && !u.pathname.startsWith('/api/'), async (route) => {
    const name = new URL(route.request().url()).pathname.slice(1) || 'index.html';
    const type = CONTENT_TYPES[path.extname(name)];
    const file = path.resolve(SITE, name);
    if (!type || !file.startsWith(SITE + path.sep) || !fs.existsSync(file)) return route.fulfill({ status: 404 });
    return route.fulfill({ status: 200, body: fs.readFileSync(file), headers: { 'Content-Type': type, 'Content-Security-Policy': ORIGINAL_CSP } });
  });
  const browser = await chromium.launch({ channel: 'chrome' })
    .catch(() => chromium.launch({ channel: 'msedge' }))
    .catch(() => chromium.launch());

  try {
    const cspErrors = [];
    const pageErrors = [];

    // ==================== 1. 未登入：點商店顯示「登入後才能逛商店」，舊整修中視窗不存在 ====================
    const guestCtx = await browser.newContext({ viewport: { width: 1280, height: 820 }, reducedMotion: 'reduce' });
    await serveFiles(guestCtx);
    const guestPage = await guestCtx.newPage();
    guestPage.on('pageerror', (e) => pageErrors.push(e.message));
    guestPage.on('console', (m) => {
      if (m.type() === 'error' || /Content Security Policy/i.test(m.text())) cspErrors.push(m.text());
    });
    await guestPage.goto(`${origin}/#games`);
    await guestPage.locator('#p-shop-guest').waitFor({ state: 'visible' });
    assert.equal(await guestPage.locator('#nf-shop-closed-dlg').count(), 0, '舊整修中視窗已移除');
    await guestPage.locator('#p-shop-guest').click();
    await guestPage.locator('#nf-shop-dlg[open]').waitFor({ state: 'visible' });
    assert.equal(await guestPage.locator('#nf-shop-sign').textContent(), '商店');
    assert.equal(await guestPage.locator('#nf-shop-guest p').textContent(), '登入後才能逛商店');
    await guestPage.locator('#nf-shop-login-link').waitFor({ state: 'visible' });
    await guestPage.locator('#nf-shop-x').click();
    await guestPage.waitForFunction(() => !document.getElementById('nf-shop-dlg')?.open);
    await guestCtx.close();

    // ==================== 2. 已登入：試戴、取消購買、錢不夠、斷線重試冪等、購買與我的收藏穿戴 ====================
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
    await serveFiles(ctx);
    await ctx.addCookies([{ name: 'nf_game', value: rawToken, domain: '127.0.0.1', path: '/', httpOnly: true }]);
    const page = await ctx.newPage();
    page.setDefaultTimeout(12000);
    page.on('pageerror', (e) => pageErrors.push(e.message));
    page.on('console', (m) => {
      const txt = m.text();
      if (/status of (402|503)\b/.test(txt)) return; // 測試故意觸發的金幣不足(402)與斷線重試(503)
      if (m.type() === 'error' || /Content Security Policy/i.test(txt)) cspErrors.push(txt);
    });

    await page.goto(`${origin}/#games`);
    await page.locator('#p-shop').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#wallet-num').textContent(), '2,000');
    assert.equal(await page.locator('#p-av-lv').textContent(), 'LV.6 老司機');

    await page.locator('#p-shop').click();
    await page.locator('#nf-shop-dlg[open]').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#nf-shop-sign').textContent(), '商店');

    // 開店有背景音樂；點分頁有點擊聲；點登場動畫只有動畫自己的聲音
    const audio = () => page.evaluate(async () => (await import(document.querySelector('script[src*="app.js"]') ? performance.getEntriesByType('resource').map((r) => r.name).find((n) => /shop-audio\.js/.test(n)) : '')).getShopAudioDebugState());
    const waitAudio = async (ok, msg) => { for (let i = 0; i < 120; i++) { if (ok(await audio())) return; await page.waitForTimeout(100); } assert.fail(`${msg} ${JSON.stringify(await audio())}`); };
    await waitAudio((a) => a.bgmPlaying, '開店要有背景音樂');
    await page.locator('[data-shop-tab="entrance"]').click();
    await waitAudio((a) => a.lastPlayedName === 'shop-click', '點分頁要有點擊聲');
    const before = (await audio()).playCount;
    await page.locator('[data-preview-item="ent_coinrain"]').click();
    await waitAudio((a) => a.lastPlayedName === 'ent-coinrain', '登場動畫要有自己的聲音');
    assert.equal((await audio()).playCount, before + 1, '點登場動畫不疊點擊聲');
    await page.locator('#nf-shop-x').click();
    await waitAudio((a) => !a.bgmPlaying, '關店音樂要停');
    await page.waitForFunction(() => !document.getElementById('nf-shop-dlg')?.open);
    await page.waitForTimeout(200);
    await page.locator('#p-shop').click();
    await page.locator('#nf-shop-dlg[open]').waitFor({ state: 'visible' });
    await page.locator('[data-shop-tab="nameplate"]').click();

    // 四個分頁名稱與順序
    const tabTexts = await page.locator('#nf-shop-tabs [data-shop-tab]').allTextContents();
    assert.deepEqual(tabTexts, ['名牌底色', '登場動畫', '稱號']);

    // 試戴名牌、登場動畫、稱號：只更新展示台，不扣錢，也不影響商店外的真實名牌
    await page.locator('[data-preview-item="np_flame"]').click();
    await page.waitForFunction(() => document.getElementById('nf-shop-me-np')?.classList.contains('nf-np--np_flame'));
    assert.equal(await page.evaluate(() => document.getElementById('p-av-name')?.classList.contains('nf-np--np_flame')), false, '試戴不影響實際穿戴');
    await page.locator('[data-shop-tab="entrance"]').click();
    await page.locator('[data-preview-item="ent_coinrain"]').click();
    await page.locator('[data-shop-tab="title"]').click();
    await page.locator('[data-preview-item="title_win_again"]').click();
    assert.match(await page.locator('#nf-shop-me-tt').textContent(), /不好意思又贏了/);
    assert.equal(await page.locator('#nf-shop-coins').textContent(), '2,000', '試戴不扣錢');
    // 動畫在最前面，屋簷不能蓋住它
    assert.equal(await page.evaluate(() => { const z = (s) => Number(getComputedStyle(document.querySelector(s)).zIndex) || 0; return document.getElementById('nf-shop-stage-fx').parentElement.id === 'nf-shop-dlg' && z('#nf-shop-stage-fx') > Math.max(z('.nf-shop-awn'), z('.nf-shop-top'), z('.nf-shop-tabs')) && z('#nf-shop-stage-fx') < z('#nf-shop-confirm'); }), true);
    // 恢復：變回原本的樣子，恢復完不能再按
    await page.locator('#nf-shop-restore').click();
    assert.equal(await page.evaluate(() => document.getElementById('nf-shop-me-np').classList.contains('nf-np--np_flame')), false);
    assert.doesNotMatch(await page.locator('#nf-shop-me-tt').textContent(), /不好意思又贏了/);
    assert.equal(await page.locator('#nf-shop-restore').isDisabled(), true);

    // 按購買 → 確認視窗按「取消」：什麼都不發生、不扣錢
    await page.locator('[data-buy-item="title_win_again"]').click();
    await page.locator('#nf-shop-confirm:not([hidden])').waitFor({ state: 'visible' });
    await page.locator('#nf-shop-c-no').click();
    await page.waitForFunction(() => document.getElementById('nf-shop-confirm')?.hidden === true);
    assert.equal(await page.locator('#nf-shop-coins').textContent(), '2,000');

    // 錢不夠（目前 2,000 買 3,000 稱號）：顯示「金幣不夠」、不扣錢、留在商店
    await page.locator('[data-buy-item="title_win_again"]').click();
    await page.locator('#nf-shop-c-yes').click();
    await page.waitForFunction(() => (document.getElementById('nf-shop-toast')?.textContent || '').includes('金幣不夠'));
    assert.equal(await page.locator('#nf-shop-coins').textContent(), '2,000');

    // 我的收藏（B：上面三格＋下面自己有的）：空分類顯示「去商店看看」，切到別格也是空的，點了切回商店對應分頁
    await page.locator('#nf-shop-bag-btn').click();
    assert.equal(await page.locator('[data-bag-cat]').count(), 3, '上面三格：名牌底色、登場動畫、稱號');
    assert.equal(await page.locator('[data-bag-goto]').count(), 1);
    await page.locator('[data-bag-cat="title"]').click();
    await page.locator('[data-bag-goto="title"]').waitFor({ state: 'visible' });
    await page.locator('[data-bag-cat="nameplate"]').click();
    await page.locator('[data-bag-goto="nameplate"]').click();
    await page.locator('[data-buy-item="np_gold"]').waitFor({ state: 'visible' });

    // 儲值測試金幣到 30,000，測試網路暫時斷掉後按「再試一次」（同一個 orderId 絕不扣兩次！）
    db.sql.prepare('UPDATE players SET coins = 30000 WHERE id = ?').run(playerId);
    await page.locator('#nf-shop-x').click();
    await page.waitForFunction(() => !document.getElementById('nf-shop-dlg')?.open);
    await page.locator('#p-shop').click();
    await page.locator('#nf-shop-dlg[open]').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#nf-shop-coins').textContent(), '30,000');

    failNextBuyNetwork = true;
    await page.locator('[data-buy-item="np_gold"]').click();
    await page.locator('#nf-shop-c-yes').click();
    await page.waitForFunction(() => document.getElementById('nf-shop-c-yes')?.textContent === '再試一次');
    await page.locator('#nf-shop-c-yes').click();
    await page.waitForFunction(() => document.getElementById('nf-shop-coins')?.textContent === '27,000');
    // 買完問要不要戴：先不要 → 不戴上
    await page.locator('#nf-shop-got:not([hidden])').waitFor({ state: 'visible' });
    assert.match(await page.locator('#nf-shop-got').textContent(), /買到了！.*純金名牌.*先不要.*直接戴上/s);
    await page.locator('#nf-shop-g-no').click();
    assert.equal(await page.locator('#nf-shop-got').isHidden(), true);
    assert.equal(await page.evaluate(() => document.getElementById('p-av-name')?.classList.contains('nf-np--np_gold')), false, '先不要：沒有戴上');

    // 購買處理中：按 ✕、點背景或按 Esc 都不可關掉商店，等完成後才扣一次並彈出「買到了！」
    {
      let onArrived, onRelease;
      const arrived = new Promise((r) => { onArrived = r; });
      const release = new Promise((r) => { onRelease = r; });
      holdBuyGate = { arrived: onArrived, release };
      await page.locator('[data-buy-item="np_casino"]').click();
      await page.locator('#nf-shop-c-yes').click();
      await arrived;
      await page.evaluate(() => document.getElementById('nf-shop-x').click());
      assert.equal(await page.evaluate(() => document.getElementById('nf-shop-dlg')?.open), true, '購買處理中按 ✕ 不能關窗');
      assert.match(await page.locator('#nf-shop-toast').textContent(), /購買處理中/);
      await page.keyboard.press('Escape');
      assert.equal(await page.evaluate(() => document.getElementById('nf-shop-dlg')?.open), true, '購買處理中按 Esc 不能關窗');
      await page.mouse.click(5, 5);
      assert.equal(await page.evaluate(() => document.getElementById('nf-shop-dlg')?.open), true, '購買處理中點背景不能關窗');
      await page.evaluate(() => history.back());
      await page.waitForTimeout(150);
      assert.equal(await page.evaluate(() => document.getElementById('nf-shop-dlg')?.open), true, '購買處理中按返回鍵不能關窗');
      onRelease();
      await page.waitForFunction(() => document.getElementById('nf-shop-coins')?.textContent === '21,000');
    }
    // 直接戴上 → 外面的名牌馬上換掉，不用去我的收藏
    await page.locator('#nf-shop-g-yes').click();
    await page.waitForFunction(() => document.getElementById('p-av-name')?.classList.contains('nf-np--np_casino'));
    assert.equal(await page.locator('#nf-shop-got').isHidden(), true);

    await page.locator('[data-shop-tab="entrance"]').click();
    await page.locator('[data-buy-item="ent_coinrain"]').click();
    await page.locator('#nf-shop-c-yes').click();
    await page.waitForFunction(() => document.getElementById('nf-shop-coins')?.textContent === '14,000');
    // 按 Esc 只關這個小框，商店還開著
    await page.locator('#nf-shop-got:not([hidden])').waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#nf-shop-got').isHidden(), true);
    assert.equal(await page.evaluate(() => document.getElementById('nf-shop-dlg').open), true);

    await page.locator('[data-shop-tab="title"]').click();
    await page.locator('[data-buy-item="title_win_again"]').click();
    await page.locator('#nf-shop-c-yes').click();
    await page.waitForFunction(() => document.getElementById('nf-shop-coins')?.textContent === '11,000');
    await page.locator('#nf-shop-g-no').click();
    // 連點、拖曳都不會反白
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.nf-shop-card')).userSelect), 'none');

    // 進入「我的收藏」穿戴：先戴純金名牌 -> 換賭桌名牌（同類自動替換），戴金幣雨，戴 7 字稱號
    await page.locator('#nf-shop-bag-btn').click();
    await page.locator('[data-equip-item="np_gold"]').click();
    await page.waitForFunction(() => document.getElementById('p-av-name')?.classList.contains('nf-np--np_gold'));
    await page.locator('[data-equip-item="np_casino"]').click();
    await page.waitForFunction(() => (
      document.getElementById('p-av-name')?.classList.contains('nf-np--np_casino') &&
      !document.getElementById('p-av-name')?.classList.contains('nf-np--np_gold')
    ));
    // 「不戴」：拿下名牌，再戴回賭桌名牌
    await page.locator('[data-bag-off="nameplate"]').click();
    await page.waitForFunction(() => !document.getElementById('p-av-name')?.classList.contains('nf-np--np_casino'));
    await page.waitForFunction(() => document.querySelector('[data-bag-off="nameplate"].is-on'));
    await page.locator('[data-equip-item="np_casino"]').click();
    await page.waitForFunction(() => document.getElementById('p-av-name')?.classList.contains('nf-np--np_casino'));
    assert.equal((await page.locator('[data-bag-cat="nameplate"] small').textContent()).trim(), '賭桌名牌', '上面那格顯示目前戴的');
    await page.locator('[data-bag-cat="entrance"]').click();
    await page.locator('[data-equip-item="ent_coinrain"]').click();
    await page.waitForFunction(() => document.querySelector('[data-equip-item="ent_coinrain"] .is-equipped'));
    await page.locator('[data-bag-cat="title"]').click();
    await page.locator('[data-equip-item="title_win_again"]').click();
    await page.waitForFunction(() => document.getElementById('p-av-lv')?.textContent === 'LV.6 不好意思又贏了');
    assert.equal(await page.locator('#nf-shop-coins').textContent(), '11,000', '穿戴切換免費不扣金幣');

    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.nf-shop-cab')).scrollbarWidth), 'none', '電腦版不能露出白色捲軸');

    // 重新整理頁面：戴的名牌與稱號依然保留，且取代等級稱號
    await page.reload();
    await page.locator('#p-avatar').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#p-av-lv').textContent(), 'LV.6 不好意思又贏了');
    assert.equal(await page.evaluate(() => document.getElementById('p-av-name')?.classList.contains('nf-np--np_casino')), true);

    // 打開帳號視窗驗證：帳號視窗也顯示「不好意思又贏了」與賭桌名牌
    await page.locator('#p-avatar').click();
    await page.locator('#acct-dlg[open]').waitFor({ state: 'visible' });
    // 打開就播自己戴的登場動畫；名牌左右留白一樣
    await page.waitForFunction(() => document.querySelector('#acct-fx .nf-fx-ent'));
    const padDiff = await page.evaluate(() => { const s = getComputedStyle(document.getElementById('acct-name')); return Math.abs(parseFloat(s.paddingLeft) - parseFloat(s.paddingRight)); });
    assert.equal(padDiff, 0, '名牌名字要置中');
    const offCenter = await page.evaluate(() => { const c = (id) => { const r = document.getElementById(id).getBoundingClientRect(); return r.left + r.width / 2; }; return Math.abs(c('acct-name') - c('acct-av-frame')); });
    assert.ok(offCenter < 1, `名牌要對齊大頭貼正中間（偏了 ${offCenter}）`);
    assert.equal(await page.locator('#acct-lv-name').textContent(), 'LV.6 不好意思又贏了');
    assert.equal(await page.evaluate(() => document.getElementById('acct-name')?.classList.contains('nf-np--np_casino')), true);

    // ==================== 3. 流程 6-3：改名 UI（第一次免費 -> 立即第二次無卡跳商店買卡 -> 用卡改名成 12 字最長名） ====================
    assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('acct-dlg')).scrollbarWidth), 'none', '個人視窗不能露出捲軸');
    assert.equal(await page.locator('#rename-dlg').isVisible(), false, '平常只看到名字和小鉛筆');
    await page.locator('#rename-open').click();
    await page.locator('#rename-dlg[open]').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#rename-price').textContent(), '第一次免費');
    // 取消就關掉，帳號視窗還在
    await page.locator('#rename-no').click();
    assert.equal(await page.locator('#rename-dlg').isVisible(), false);
    assert.equal(await page.locator('#acct-dlg').isVisible(), true);
    await page.locator('#rename-open').click();

    // 輸入跟現在一樣的名字：提示錯誤且不消耗免費次數
    await page.locator('#rename-inp').fill('小配方測試');
    await page.locator('#rename-btn').click();
    assert.match(await page.locator('#rename-msg').textContent(), /新名稱跟現在一樣/);

    // 第一次免費改名
    await page.locator('#rename-inp').fill('免費改名成功');
    await page.locator('#rename-btn').click();
    await page.waitForFunction(() => document.getElementById('acct-name')?.textContent === '免費改名成功');
    assert.equal(await page.locator('#wallet-num').textContent(), '11,000');
    await page.locator('#rename-dlg').waitFor({ state: 'hidden' });

    // 再改一次：視窗寫清楚 5,000 和現在有多少，按「確定付」才扣；按 Enter 不扣
    const max12Name = '一二三四五六'; // 名字上限 6 個字（12/20）
    await page.locator('#rename-open').click();
    assert.match(await page.locator('#rename-price').textContent(), /5,000/);
    assert.equal(await page.locator('#rename-have').textContent(), '你有 11,000 金幣');
    assert.equal(await page.locator('#rename-btn').textContent(), '確定付 5,000');
    assert.equal(await page.evaluate(() => ['acct-dlg', 'rename-dlg'].every((id) => { const d = document.getElementById(id); return d.scrollWidth <= d.clientWidth; })), true, '手機改名時視窗不能被撐寬');
    await page.locator('#rename-inp').fill(max12Name);
    await page.locator('#rename-inp').press('Enter');
    await page.waitForTimeout(300);
    assert.equal(db.sql.prepare('SELECT coins FROM players WHERE id = ?').get(playerId).coins, 11000, '按 Enter 選字不能扣錢');
    await page.locator('#rename-btn').click();
    await page.waitForFunction((expected) => document.getElementById('acct-name')?.textContent === expected, max12Name);
    assert.equal(db.sql.prepare('SELECT coins FROM players WHERE id = ?').get(playerId).coins, 6000, '只扣 5,000');
    // 金幣不夠：只寫差多少，按「知道了」關掉，不能改名
    db.sql.prepare('UPDATE players SET coins = 4999 WHERE id = ?').run(playerId);
    await page.reload();
    await page.locator('#p-avatar').click();
    await page.locator('#rename-open').click();
    assert.equal(await page.locator('#rename-have').textContent(), '你有 4,999 金幣，還差 1');
    assert.equal(await page.locator('#rename-inp').isVisible(), false);
    await page.locator('#rename-btn').click();
    assert.equal(await page.locator('#rename-dlg').isVisible(), false);
    assert.equal(await page.locator('#acct-name').textContent(), max12Name);
    db.sql.prepare('UPDATE players SET coins = 6000 WHERE id = ?').run(playerId);
    await page.reload();
    await page.locator('#p-avatar').click();
    await page.locator('#acct-dlg[open]').waitFor({ state: 'visible' });

    // ==================== 4. 375 寬手機檢查：7 字稱號＋12 字最長名＋動態名牌沒被切掉、沒水平溢出 ====================
    await page.setViewportSize({ width: 375, height: 667 });
    const layout375 = await page.evaluate(() => {
      const badge = document.querySelector('#acct-title-row .nf-title-badge');
      const br = badge.getBoundingClientRect();
      const docOverflow = document.documentElement.scrollWidth > window.innerWidth;
      return {
        badgeText: badge.textContent,
        badgeFitsScreen: br.left >= 0 && br.right <= window.innerWidth && br.width > 50,
        badgeNotClipped: badge.scrollWidth <= badge.clientWidth + 1,
        docOverflow,
      };
    });
    assert.equal(layout375.badgeText, '不好意思又贏了');
    assert.equal(layout375.badgeFitsScreen, true, '375 手機上 7 字稱號完整在畫面內');
    assert.equal(layout375.badgeNotClipped, true, '375 手機上 7 字稱號未發生裁切');
    assert.equal(layout375.docOverflow, false, '375 手機無水平捲軸溢出');

    // 拿下稱號：恢復原本等級稱號「LV.6 老司機」
    await page.locator('#acct-open-bag').click();
    await page.locator('#nf-shop-dlg[open]').waitFor({ state: 'visible' });
    await page.locator('[data-bag-cat="title"]').click();
    await page.locator('[data-equip-item="title_win_again"]').click();
    await page.waitForFunction(() => document.getElementById('p-av-lv')?.textContent === 'LV.6 老司機');
    assert.equal(await page.locator('#acct-lv-name').textContent(), 'LV.6 老司機');
    await page.locator('#nf-shop-x').click();
    await page.waitForFunction(() => !document.getElementById('nf-shop-dlg')?.open);
    await page.locator('#acct-x').click();
    await page.waitForFunction(() => !document.getElementById('acct-dlg')?.open);

    // ==================== 5. 流程 6-6：救濟金 UI（< 100 自動降落補到 500，領一次後隔天破產也永不再出現） ====================
    db.sql.prepare('UPDATE players SET coins = 40 WHERE id = ?').run(playerId);
    await page.reload();
    await page.locator('#stage[open]').waitFor({ state: 'visible' });
    await page.waitForFunction(() => !document.getElementById('stage-btn')?.hidden);
    await page.locator('#stage-btn').click(); // 打開補給箱
    await page.waitForFunction(() => document.getElementById('stage-btn')?.textContent === '收下' && !document.getElementById('stage-btn')?.hidden);
    await page.locator('#stage-btn').click(); // 收下關閉
    await page.waitForFunction(() => !document.getElementById('stage')?.open);
    await page.waitForFunction(() => document.getElementById('wallet-num')?.textContent === '500');

    // 隔天再度破產剩 15 金幣，重新整理也絕不再跳出救濟金
    clockNow += 3 * 86400_000;
    db.sql.prepare('UPDATE players SET coins = 15, gift_day = ? WHERE id = ?').run(today(), playerId);
    await page.reload();
    await page.locator('#p-shop').waitFor({ state: 'visible' });
    await page.waitForTimeout(250);
    assert.equal(await page.evaluate(() => Boolean(document.getElementById('stage')?.open)), false, '領過一次後永不再出現救濟金');
    assert.equal(await page.locator('#wallet-num').textContent(), '15');

    assert.deepEqual(pageErrors, [], `瀏覽器不可有未捕捉錯誤：${pageErrors.join('; ')}`);
    assert.deepEqual(cspErrors, [], `嚴格 CSP 下不可有 console / CSP 錯誤：${cspErrors.join('; ')}`);
    await ctx.close();
  } finally {
    await browser.close();
    server.close();
  }
  console.log('PASS 官網商店購買／試戴／我的收藏穿戴／直接付金幣改名／救濟金終身一次／375 手機排版嚴格 CSP 瀏覽器測試');
}

module.exports = testShopBrowser;
if (require.main === module) {
  testShopBrowser().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
