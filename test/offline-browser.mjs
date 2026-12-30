// 連不上的時候（2026-12-23 主意大師選 B）：名字留著變淡、寫「連線中」，連上自己恢復；不能叫已經登入的人再登入。
// 官網和隔壁五款遊戲用真的網頁跑，伺服器的回答用假的。只跑這一份：node test/offline-browser.mjs；要截圖：OFF_SHOTS=資料夾；只測一款：ONLY=狼人殺
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { playOf, serveGame } from './play-kit.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), SHOTS = process.env.OFF_SHOTS || '';
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.txt': 'text/plain', '.json': 'application/json', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const CARD = (g) => (g === 'werewolf' ? '.pop.me ' : ''); // 狼人殺的大廳右上角只有金幣，點開才是名字和商店
// [名稱, 檔案在哪, 開哪一頁, 名字在哪, 金幣在哪]
const PAGES = [
  ['官網', path.join(ROOT, 'public'), 'https://newformula.pages.dev/#games', '#p-av-frame .nf-ph', '#wallet-num'],
  ...[['吹牛骰子', 'liar-dice'], ['象棋', 'chinese-chess'], ['德州', 'texas-holdem'], ['狼人殺', 'werewolf'], ['阿瓦隆', 'avalon']].map(([n, g]) => [n, path.resolve(ROOT, '..', g, 'public'), `${playOf(g)}/`, `${CARD(g)}.hall-name`, `${CARD(g)}.hall-coin`, g]),
].filter(([n]) => !process.env.ONLY || process.env.ONLY.split(',').includes(n)).filter(([, dir]) => fs.existsSync(dir) || (console.log('提醒：隔壁沒有 ' + dir + '，這次沒測'), false));
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const ME = { ready: true, logged: true, name: '小魚乾', coins: 1234567, gift: { claimed: true, pos: 3, count: 3, amounts: [100, 100, 150, 150, 200, 200, 500] }, level: { lv: 3, name: '手感來了', points: 200, at: 100, next: 300 }, avatar: { slug: '', v: 0 }, shop: { equipped: {} }, rename: {}, relief: { available: false } };
const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch({ channel: 'msedge' })).catch(() => chromium.launch());
const wait = (ms) => new Promise((r) => setTimeout(r, ms)), errors = [];
try {
  const done = await Promise.allSettled(PAGES.flatMap((one) => [390, 1280].map(async (width) => {
    const [name, dir, url, NAME, COIN, key] = one, at = `${name} ${width}`, SITE = new URL(url).origin;
    let answer = ME, asked = 0;
    const ctx = await browser.newContext({ viewport: { width, height: 780 }, isMobile: width < 700, hasTouch: width < 700, deviceScaleFactor: 2 });
    await ctx.route('**/*', async (route) => {
      const u = new URL(route.request().url());
      if (key && await serveGame(route, key, dir)) return null;
      if (u.origin !== SITE) return route.abort();
      if (u.pathname === '/api/game/me') { asked += 1; return answer === 'net' ? route.abort() : answer ? route.fulfill({ json: answer }) : route.fulfill({ status: 500, body: 'error' }); }
      if (/^(\/play\/[a-z-]+)?\/api\//.test(u.pathname)) return route.fulfill({ status: 500, json: {} });
      const f = path.join(dir, u.pathname === '/' ? 'index.html' : decodeURIComponent(u.pathname));
      return fs.existsSync(f) ? route.fulfill({ body: fs.readFileSync(f), contentType: MIME[path.extname(f)] || 'application/octet-stream' }) : route.fulfill({ status: 404 });
    });
    if (key) await ctx.addInitScript(() => { try { for (const k of ['av_lesson', 'ww_lesson', 'ww_mic']) localStorage.setItem(k, '1'); } catch { /* 空白頁不能存 */ } }); // 看過教學的人
    const p = await ctx.newPage();
    p.setDefaultTimeout(9000);
    p.on('pageerror', (e) => errors.push(at + ' ' + e.message));
    const linking = p.locator('.nf-linking:visible'), login = p.locator('a:visible, button:visible').filter({ hasText: key === 'werewolf' ? '登入' : '用 Google 登入' });
    const card = async () => { if (CARD(key) && !await p.locator('.pop.me:visible').count()) { await p.locator('#purse').click(); await p.locator('.pop.me .hall-acct').waitFor(); } };
    const load = async () => { await p.goto('about:blank'); await p.goto(url); }, shot = async (s) => { if (SHOTS) { await wait(500); await p.screenshot({ path: path.join(SHOTS, `${name}-${width}-${s}.png`), clip: { x: 0, y: 0, width, height: 420 } }); } };
    const isUp = async (why) => { await p.waitForFunction(([n, c]) => document.querySelector(n)?.offsetParent && /1,234,567/.test(document.querySelector(c)?.textContent), [NAME, COIN]); assert.equal(await linking.count(), 0, `${at} ${why}：不能還寫連線中`); assert.equal(await p.locator('.nf-off').count(), 0, `${at} ${why}：要變回原本的深淺`); };
    try {
    // 沒登入過的裝置，一開始就連不上：只有「連線中」，不能叫他登入
    answer = 'net'; await load(); await linking.first().waitFor(); await shot('沒登入過');
    assert.equal(await login.count(), 0, `${at} 還不知道是誰，不能叫他登入`); assert.equal(await p.locator(NAME + ':visible').count(), 0);
    // 連上：自己恢復（不用重新整理），也記住了這個人
    await card(); answer = ME; await isUp('第一次連上'); await shot('連得上');
    // 打開時伺服器出錯：名字還在、變淡，金幣不能寫 0 或舊數字
    answer = null; await load(); await linking.first().waitFor(); await wait(300); await shot('連不上'); await card();
    assert.match(await p.locator(NAME).first().innerText(), width && name === '官網' ? /小/ : /小魚乾/, at + ' 名字要留著');
    assert.equal(await login.count(), 0, `${at} 已經登入的人不能又看到登入鈕`); assert.doesNotMatch(await p.locator(COIN).innerText(), /\d/, at + ' 不知道多少就不要寫數字');
    const box = await p.evaluate(([c, m]) => { const l = document.querySelector(m).getBoundingClientRect(), k = document.querySelector(c).getBoundingClientRect(); return { l: [l.left, l.right], k: [k.left, k.right], same: document.querySelector(c).contains(document.querySelector(m)), over: document.documentElement.scrollWidth - innerWidth, op: getComputedStyle(document.querySelector('.nf-off')).opacity }; }, [COIN, CARD(key) + '.nf-linking']);
    assert.ok(box.same || box.l[1] <= box.k[0], `${at} 連線中不能被金幣框蓋到 ${JSON.stringify(box)}`); assert.ok(box.over <= 0, at + ' 不能超出畫面'); assert.equal(box.op, '0.6');
    // 按商店：馬上再試一次，不是跳「請登入」
    const before = asked;
    await p.locator('.nf-shop:visible').first().click(); await wait(400);
    assert.ok(asked > before, at + ' 按商店要馬上再試'); assert.equal(await p.locator('dialog[open]').count(), 0, at + ' 連不上不能打開商店叫人登入'); await wait(400); await card();
    answer = ME; await isUp('恢復');
    // 已經看得到名字：失敗一次先安靜重試，畫面不閃；一直連不上才變淡，好了自己恢復
    const back = () => p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    if (name === '官網') await wait(5100); // 官網 5 秒內不重問
    answer = null; const n = asked; await back(); await p.waitForTimeout(500);
    assert.ok(asked > n, at + ' 切回來要重問'); assert.equal(await linking.count(), 0, at + ' 第一次失敗先不變');
    assert.equal(await login.count(), 0, at + ' 安靜重試時也不能閃出登入鈕'); assert.ok(await p.locator(NAME).first().isVisible());
    await linking.first().waitFor(); assert.equal(await login.count(), 0, at + ' 開著的時候斷線，也不能叫他登入');
    // 真的登出：看到登入鈕，之後連不上也不能再露出舊名字
    answer = { ready: true, logged: false }; await login.first().waitFor(); assert.equal(await linking.count(), 0);
    answer = null; await load(); await linking.first().waitFor(); assert.equal(await p.locator(NAME + ':visible').count(), 0, at + ' 登出後不能還記得他');
    } catch (e) { e.message = `${at}：${e.message}`; if (SHOTS) await p.screenshot({ path: path.join(SHOTS, `${at}-失敗.png`) }); throw e; }
    await ctx.close();
  })));
  const bad = done.filter((d) => d.status === 'rejected').map((d) => d.reason.message.split('\n')[0]);
  assert.deepEqual([...bad, ...errors], []);
  console.log(`PASS 連不上：名字留著變淡、寫連線中、自己恢復（${PAGES.map((x) => x[0]).join('、')}，手機和電腦）`);
} finally { await browser.close(); }
