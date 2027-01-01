// 官網等級、大頭貼裁切去 EXIF GPS、商店按鈕「整修中」四種關法、升級彈窗防重複與嚴格 CSP 瀏覽器回歸測試
const assert = require('node:assert/strict');
const { chromium } = require('playwright-core');
const { createServer } = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const site = path.join(__dirname, '..', 'public');
const originalCsp = fs.readFileSync(path.join(site, '_headers'), 'utf8')
  .split(/\r?\n/).find((line) => line.trimStart().toLowerCase().startsWith('content-security-policy:'))
  .split(': ').slice(1).join(': ');
const contentTypes = {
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

function injectExifGpsIntoJpeg(jpegBytes, gpsText) {
  assert.equal(jpegBytes[0], 0xff);
  assert.equal(jpegBytes[1], 0xd8);
  const payload = Buffer.concat([
    Buffer.from('Exif\0\0MM\x00\x2a\x00\x00\x00\x08\x00\x00', 'binary'),
    Buffer.from(gpsText, 'utf8'),
  ]);
  const segLen = payload.length + 2;
  const app1 = Buffer.alloc(4 + payload.length);
  app1[0] = 0xff;
  app1[1] = 0xe1;
  app1.writeUInt16BE(segLen, 2);
  payload.copy(app1, 4);
  return Buffer.concat([jpegBytes.subarray(0, 2), app1, jpegBytes.subarray(2)]);
}

async function testLevelAvatarBrowser() {
  const server = createServer((req, res) => {
    const name = new URL(req.url, 'http://localhost').pathname.slice(1) || 'index.html';
    const type = contentTypes[path.extname(name)];
    const file = path.resolve(site, name);
    if (!type || !file.startsWith(site + path.sep) || !fs.existsSync(file)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': type, 'Content-Security-Policy': originalCsp });
    fs.createReadStream(file).pipe(res);
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ channel: 'chrome' })
    .catch(() => chromium.launch({ channel: 'msedge' }))
    .catch(() => chromium.launch());

  try {
    const cspErrors = [];
    const pageErrors = [];
    let uploadedBytes = null;
    let avatarV = 0;
    let mockCoins = 2450;
    let mockLv = { lv: 6, name: '老司機', points: 3240, at: 2800, next: 5000, dailyPoints: 85, dailyCap: 150 };

    const makeMe = (logged = true) => logged ? {
      ready: true,
      logged: true,
      name: '小配方測試',
      coins: mockCoins,
      gift: { pos: 2, claimed: true, count: 2, amount: 200, amounts: [100, 150, 200, 250, 300, 400, 1000] },
      relief: { available: false, usedToday: false, below: 100, to: 500 },
      rename: { canChange: true, nextAt: 0 },
      level: mockLv,
      avatar: { slug: 'a1b2c3d4e5f60708', v: avatarV, url: avatarV ? `/api/game/avatar/a1b2c3d4e5f60708?v=${avatarV}` : '' },
    } : { ready: true, logged: false };

    let isLogged = true;
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 } });
    // 網站檔案直接從硬碟給瀏覽器，不經過本機連線：本機連線偶爾會斷，讓測試誤報（12/22，和 shop-browser 一樣）
    await ctx.route((u) => u.origin === origin && !u.pathname.startsWith('/api/'), (route) => {
      const name = new URL(route.request().url()).pathname.slice(1) || 'index.html';
      const type = contentTypes[path.extname(name)];
      const file = path.resolve(site, name);
      if (!type || !file.startsWith(site + path.sep) || !fs.existsSync(file)) return route.fulfill({ status: 404 });
      return route.fulfill({ status: 200, body: fs.readFileSync(file), headers: { 'Content-Type': type, 'Content-Security-Policy': originalCsp } });
    });
    await ctx.route('https://fonts.googleapis.com/**', (route) => route.fulfill({ status: 200, contentType: 'text/css', body: '' }));
    await ctx.route(`${origin}/api/**`, async (route) => {
      const req = route.request();
      const u = new URL(req.url());
      if (u.pathname === '/api/live') return route.fulfill({ status: 200, json: {} });
      if (u.pathname === '/api/game/me') return route.fulfill({ status: 200, json: makeMe(isLogged) });
      if (u.pathname === '/api/game/avatar' && req.method() === 'POST') {
        uploadedBytes = req.postDataBuffer();
        avatarV += 1;
        return route.fulfill({ status: 200, json: { ok: true, ...makeMe(true) } });
      }
      if (u.pathname.startsWith('/api/game/avatar/')) {
        if (!uploadedBytes) return route.fulfill({ status: 404 });
        const mime = uploadedBytes[0] === 0x52 ? 'image/webp' : 'image/jpeg';
        return route.fulfill({ status: 200, contentType: mime, body: uploadedBytes });
      }
      return route.fulfill({ status: 200, json: {} });
    });

    const page = await ctx.newPage();
    page.setDefaultTimeout(10000);
    page.on('pageerror', (e) => pageErrors.push(e.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error' || /Content Security Policy/i.test(msg.text())) {
        cspErrors.push(msg.text());
      }
    });

    // 1. 登入狀態：官網遊戲頁看得到商店按鈕與籌碼框，四種方法都關得掉，不扣金幣
    await page.goto(origin + '/#games');
    await page.locator('#p-shop').waitFor({ state: 'visible' });
    await page.locator('#p-avatar .nf-av.lv6').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#p-shop').textContent(), '商店');
    assert.equal(await page.locator('#wallet-num').textContent(), '2,450');
    assert.equal(await page.locator('#p-av-lv').textContent(), 'LV.6 老司機');

    const openShop = async () => {
      await page.locator('#p-shop').click();
      await page.locator('#nf-shop-dlg[open]').waitFor({ state: 'visible' });
      assert.equal(await page.locator('#nf-shop-sign').textContent(), '商店');
      assert.equal(await page.locator('#nf-shop-coins').textContent(), '2,450');
    };
    const assertShopClosed = async () => {
      await page.waitForFunction(() => !document.getElementById('nf-shop-dlg')?.open);
    };

    // 關法 1：按「✕」
    await openShop();
    await page.locator('#nf-shop-x').click();
    await assertShopClosed();

    // 關法 2：按視窗外面背景（dialog backdrop 點在左上角視窗外座標）
    await openShop();
    await page.mouse.click(5, 5);
    await assertShopClosed();

    // 關法 3：按 Esc 鍵
    await openShop();
    await page.keyboard.press('Escape');
    await assertShopClosed();

    // 關法 4：按瀏覽器返回鍵
    await openShop();
    await page.goBack();
    await assertShopClosed();

    // 確認原本「整修中」視窗已拿掉且點逛商店不扣金幣
    assert.equal(await page.locator('#nf-shop-closed-dlg').count(), 0);
    assert.equal(await page.locator('#wallet-num').textContent(), '2,450', '逛商店不會自動扣金幣');

    // 2. 上傳帶有拍照地點 (EXIF GPS) 的真實 JPEG -> 裁切 -> 驗證上傳結果無 EXIF/GPS 且為 256x256 <= 60KB
    await page.locator('#p-avatar').click();
    await page.locator('#acct-dlg[open]').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#acct-lv-name').textContent(), 'LV.6 老司機');
    assert.equal(await page.locator('#acct-lv-next').textContent(), '下一級：？？？');
    assert.equal(await page.locator('#acct-lv-day').textContent(), '今天 85 / 150 分');

    const base64Jpg = await page.evaluate(() => {
      const c = document.createElement('canvas');
      c.width = 400; c.height = 300;
      const g = c.getContext('2d');
      const grad = g.createLinearGradient(0, 0, 400, 300);
      grad.addColorStop(0, '#c0392b');
      grad.addColorStop(1, '#2c3e50');
      g.fillStyle = grad;
      g.fillRect(0, 0, 400, 300);
      g.fillStyle = '#f1c40f';
      g.beginPath(); g.arc(200, 150, 80, 0, Math.PI * 2); g.fill();
      return c.toDataURL('image/jpeg', 0.92).split(',')[1];
    });
    const GPS_MARKER = 'GPS_SECRET_TAIPEI_25.0330N_121.5654E';
    const jpgWithGps = injectExifGpsIntoJpeg(Buffer.from(base64Jpg, 'base64'), GPS_MARKER);
    assert.ok(jpgWithGps.includes(Buffer.from('Exif')), '輸入測試檔應含 Exif');
    assert.ok(jpgWithGps.includes(Buffer.from(GPS_MARKER)), '輸入測試檔應含 GPS 地點字串');

    await page.locator('#avatar-file-inp').setInputFiles({
      name: 'vacation-gps.jpg',
      mimeType: 'image/jpeg',
      buffer: jpgWithGps,
    });
    await page.locator('#avatar-crop-dlg[open]').waitFor({ state: 'visible' });
    // 從裁切畫布拖移滑出視窗外再放開，不可誤關裁切視窗
    const cropBox = await page.locator('#crop-canvas').boundingBox();
    await page.mouse.move(cropBox.x + cropBox.width / 2, cropBox.y + cropBox.height / 2);
    await page.mouse.down();
    await page.mouse.move(5, 5, { steps: 5 });
    await page.mouse.up();
    assert.equal(await page.evaluate(() => Boolean(document.getElementById('avatar-crop-dlg')?.open)), true, '拖大頭貼滑出框不可誤關視窗');
    await page.locator('#crop-ok').click();
    await page.waitForFunction(() => !document.getElementById('avatar-crop-dlg')?.open);
    assert.ok(uploadedBytes && uploadedBytes.length > 100, '應送出裁切後的大頭貼檔案');
    assert.ok(uploadedBytes.length <= 60 * 1024, `上傳大小須 <= 60KB，實際 ${uploadedBytes.length}`);
    assert.equal(uploadedBytes.includes(Buffer.from('Exif')), false, '存下來的檔案不可含 Exif');
    assert.equal(uploadedBytes.includes(Buffer.from(GPS_MARKER)), false, '存下來的檔案不可含拍照地點');

    const dims = await page.evaluate(async (b64) => {
      const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const bmp = await createImageBitmap(new Blob([bin]));
      const out = { w: bmp.width, h: bmp.height };
      bmp.close();
      return out;
    }, uploadedBytes.toString('base64'));
    assert.deepEqual(dims, { w: 256, h: 256 }, '輸出頭貼必須為 256x256');
    // 頭貼已更新為 ?v=1
    await page.locator('#p-avatar .nf-av img[src*="?v=1"]').waitFor({ state: 'visible' });

    // 3. 餵入壞檔：顯示友善提示、不發送上傳
    const prevUploads = avatarV;
    await page.locator('#avatar-file-inp').setInputFiles({
      name: 'broken.jpg',
      mimeType: 'image/jpeg',
      buffer: Buffer.from('not-a-valid-image'),
    });
    await page.waitForFunction(() => (document.getElementById('game-toast')?.textContent || '').includes('這張照片讀不到'));
    assert.equal(avatarV, prevUploads, '壞檔不得觸發上傳');
    await page.locator('#acct-x').click();

    // 4. 升級彈窗：一次跳兩級 (LV.6 -> LV.8) 只放一次、顯示最後那一級，重整不再跳
    const lvlResult = await page.evaluate(async () => {
      const mod = await import('/nf-ui.js');
      let safe = false;
      const tracker = mod.createLevelUpTracker({ isSafe: () => safe, isMuted: () => true });
      tracker.initFromAccount({ logged: true, name: '小配方測試', level: { lv: 6 }, avatar: { slug: 'testlvlslug12345', v: 0 } });
      // 牌局進行中連續跳級（6->7、7->8），此時不該彈出
      tracker.noteAward({ beforeLv: 6, afterLv: 7, name: '小配方測試', avatarSlug: 'testlvlslug12345', avatarV: 0 });
      tracker.noteAward({ beforeLv: 7, afterLv: 8, name: '小配方測試', avatarSlug: 'testlvlslug12345', avatarV: 0 });
      const openDuringGame = Boolean(document.getElementById('nf-lvlup-dlg')?.open);
      // 畫面空下來：一次只跳出最終的 LV.8
      safe = true;
      tracker.flush();
      const openAfter = Boolean(document.getElementById('nf-lvlup-dlg')?.open);
      const title = document.getElementById('nf-lvlup-title')?.textContent;
      const sub = document.getElementById('nf-lvlup-sub')?.textContent;
      document.querySelector('#nf-lvlup-dlg .nf-lvlup-ok')?.click();
      // 模擬重整再收同一級：不能再跳
      const tracker2 = mod.createLevelUpTracker({ isSafe: () => true, isMuted: () => true });
      tracker2.initFromAccount({ logged: true, name: '小配方測試', level: { lv: 8 }, avatar: { slug: 'testlvlslug12345', v: 0 } });
      tracker2.noteAward({ beforeLv: 6, afterLv: 8, name: '小配方測試', avatarSlug: 'testlvlslug12345', avatarV: 0 });
      const reopenedAfterReload = Boolean(document.getElementById('nf-lvlup-dlg')?.open);
      // 模擬下一局開始前自動收起（玩家沒按「太好了」，dismiss() 須立即關閉視窗不擋出手）
      const tracker3 = mod.createLevelUpTracker({ isSafe: () => true, isMuted: () => true });
      tracker3.initFromAccount({ logged: true, name: '小配方測試', level: { lv: 8 }, avatar: { slug: 'testdismiss99999', v: 0 } });
      tracker3.noteAward({ beforeLv: 8, afterLv: 9, name: '小配方測試', avatarSlug: 'testdismiss99999', avatarV: 0 });
      const openBeforeDismiss = Boolean(document.getElementById('nf-lvlup-dlg')?.open);
      tracker3.dismiss();
      const openAfterDismiss = Boolean(document.getElementById('nf-lvlup-dlg')?.open);
      return { openDuringGame, openAfter, title, sub, reopenedAfterReload, openBeforeDismiss, openAfterDismiss };
    });
    assert.deepEqual(lvlResult, {
      openDuringGame: false,
      openAfter: true,
      title: '這不是人吧',
      sub: 'LV.6 老司機  →  LV.8',
      reopenedAfterReload: false,
      openBeforeDismiss: true,
      openAfterDismiss: false,
    });

    // 5. 沒登入時官網點商店，顯示「登入後才能逛商店」與登入按鈕
    isLogged = false;
    await page.reload();
    await page.locator('#p-shop-guest').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#p-shop-guest').textContent(), '商店');
    await page.locator('#p-shop-guest').click();
    await page.locator('#nf-shop-dlg[open]').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#nf-shop-guest p').textContent(), '登入後才能逛商店');
    await page.locator('#nf-shop-login-link').waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    await assertShopClosed();

    assert.deepEqual(pageErrors, [], `瀏覽器不可有未捕捉錯誤：${pageErrors.join('; ')}`);
    assert.deepEqual(cspErrors, [], `嚴格 CSP 下不可有 console / CSP 錯誤：${cspErrors.join('; ')}`);
    await ctx.close();
  } finally {
    await browser.close();
    server.close();
  }
  console.log('PASS 官網等級大頭貼裁切去 EXIF GPS、商店整修中四種關法、升級彈窗合併防重與嚴格 CSP 瀏覽器回歸');
}

module.exports = testLevelAvatarBrowser;
if (require.main === module) {
  testLevelAvatarBrowser().catch((err) => { console.error(err); process.exit(1); });
}
