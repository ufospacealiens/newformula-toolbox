// 四款遊戲共用的提示（2026-12-23 主意大師定案）：遊戲區關閉中、手機橫拿請轉直（平板不提示）、金幣不夠寫明天可領多少、有新版自己換。
// 隔壁四款遊戲用真的網頁跑，伺服器的回答用假的。只跑這一份：node test/game-notice-browser.mjs；要截圖：NOTICE_SHOTS=資料夾
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { CORS, SITE, homeOf, playOf, serveGame } from './play-kit.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), SHOTS = process.env.NOTICE_SHOTS || '';
const GAMES = [['吹牛骰子', 'liar-dice'], ['象棋', 'chinese-chess'], ['德州', 'texas-holdem'], ['狼人殺', 'werewolf'], ['阿瓦隆', 'avalon']]
  .filter(([, g]) => fs.existsSync(path.resolve(ROOT, '..', g)) || (console.log('提醒：隔壁沒有 ' + g + '，這次沒測'), false));
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
const today = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
const me = (x = {}) => ({ ready: true, logged: true, name: '小魚乾', coins: 50, today: today(), gift: { claimed: true, pos: 3, count: 3, amounts: [100, 100, 150, 150, 200, 200, 500] }, level: { lv: 3, name: '手感來了', points: 200, at: 100, next: 300 }, avatar: { slug: '', v: 0 }, shop: { equipped: {} }, rename: {}, relief: { available: false }, ...x });
const browser = await chromium.launch({ channel: 'chrome' }).catch(() => chromium.launch({ channel: 'msedge' })).catch(() => chromium.launch());
const wait = (ms) => new Promise((r) => setTimeout(r, ms)), errors = [];

async function open(game, { width = 390, height = 780, phone = true, clock = false, go = '/' } = {}) {
  const [name, g] = game, dir = path.resolve(ROOT, '..', g, 'public'), PLAY = playOf(g);
  const s = { me: me(), closed: false, bump: false, loads: 0, peeks: 0, sockets: [] };
  const ctx = await browser.newContext({ viewport: { width, height }, screen: { width, height }, isMobile: phone, hasTouch: phone, deviceScaleFactor: phone ? 2 : 1 });
  await ctx.route('**/*', async (route) => {
    const q = route.request(), u = new URL(q.url()), at = u.pathname.replace(`/play/${g}/`, '/'), page = q.resourceType() === 'document';
    if (page && u.origin === SITE && at === '/') s.loads += 1;
    if (!page && u.origin === homeOf(g) && at === '/') s.peeks += 1; // 看有沒有新版：直接看遊戲自己的首頁（固定檔案，不算 Cloudflare 用量）
    if (await serveGame(route, g, dir, (html) => (s.bump === 'all' || (s.bump === 'peek' && !page) ? html.replace(/app\.js\?v=[^"]+/g, 'app.js?v=next') : html))) return null;
    if (u.href === homeOf(g) + '/api/lobby') return route.fulfill({ headers: CORS, json: { rooms: {}, closed: s.closed } }); // 大廳人數也直接問遊戲，不用官網轉手
    if (u.origin !== SITE) return route.abort();
    if (u.pathname === '/api/game/me') return route.fulfill({ json: s.me });
    if (at === '/api/new' && s.me.coins < 500) return route.fulfill({ status: 402, json: { error: '金幣不夠', coins: s.me.coins } });
    if (at.startsWith('/api/')) return route.fulfill({ status: 200, json: { ok: true, coinRooms: true, exists: true, playerCount: 1, maxPlayers: 6, phase: 'waiting' } });
    return route.fulfill({ status: 404 });
  });
  await ctx.routeWebSocket(/./, (ws) => { s.sockets.push(ws); });
  if (g === 'avalon') await ctx.addInitScript(() => { for (const k of ['av_lesson', 'av_mic']) localStorage.setItem(k, '1'); }); // 看過教學、同意過麥克風的人
  const p = await ctx.newPage();
  p.setDefaultTimeout(9000);
  p.on('pageerror', (e) => errors.push(`${name} ${e.message}`));
  if (clock) await p.clock.install();
  await p.goto(PLAY + go);
  if (go === '/') await p.locator('.hall-name:visible').first().waitFor();
  return { p, s, name, g, close: () => ctx.close() };
}
const shot = async (t, n) => { if (SHOTS) { await wait(300); await t.p.screenshot({ path: path.join(SHOTS, `${t.name}-${n}.png`) }); } };

// ---------- 關閉中：大廳直接蓋上；桌上的人被斷線，看得到金幣退了沒；重新開放自己消失 ----------
async function closed(game) {
  for (const o of [{}, { width: 320, height: 568 }, { width: 1280, height: 800, phone: false }]) {
    const t = await open(game, o), { p, s } = t, box = p.locator('.nf-closed'), at = `${t.name} ${o.width || 390}`;
    assert.equal(await box.count(), 0, at + ' 平常不能出現');
    s.closed = true;
    await box.waitFor();
    assert.equal((await box.innerText()).replace(/\s+/g, ' ').trim(), '目前關閉中 回遊戲區', at + ' 沒押金幣就不提金幣');
    assert.equal(await box.locator('a').getAttribute('href'), '/#games');
    await shot(t, `關閉-${o.width || 390}`);
    // 整頁都蓋住，底下什麼都按不到
    const holes = await p.evaluate(() => { const bad = []; for (let x = 4; x < innerWidth; x += 40) for (let y = 4; y < innerHeight; y += 40) { const e = document.elementFromPoint(x, y); if (!e?.closest('.nf-closed')) bad.push([x, y, e?.className]); } return bad; });
    assert.deepEqual(holes, [], at + ' 有地方沒蓋到');
    s.closed = false;
    await box.waitFor({ state: 'detached' });
    await t.close();
  }
  for (const [reason, text] of [['refund', '押著的金幣已經退回'], ['later', '金幣等一下會自動退回'], ['closed', '']]) {
    const t = await open(game, { go: game[1] === 'avalon' ? '/?r=0101&watch=1' : '/?room=1234&r=1234&watch=1' }), { p, s } = t;
    for (let i = 0; i < 100 && !s.sockets.length; i++) await wait(50);
    assert.ok(s.sockets.length, t.name + ' 沒連進房間');
    s.closed = true;
    await s.sockets.at(-1).close({ code: 4010, reason });
    await p.locator('.nf-closed').waitFor();
    if (text) await p.locator('.nf-closed p:visible', { hasText: text }).waitFor(); // 大廳先問到「關了」時，這行字會晚一點才補上（2026-12-25）
    assert.equal(await p.locator('.nf-closed p:visible').allTextContents().then((l) => l.join('')), text, `${t.name} ${reason}`);
    if (reason === 'refund') await shot(t, '關閉-退金幣');
    const n = s.sockets.length;
    await wait(1800);
    assert.equal(s.sockets.length, n, t.name + ' 關閉後不能一直重連');
    s.closed = false;
    await p.locator('.nf-closed').waitFor({ state: 'detached' });
    assert.ok(await p.locator('.hall-name:visible').count(), t.name + ' 重新開放後要在挑桌子那頁');
    await t.close();
  }
}

// ---------- 請轉直：只有手機橫拿才出現；平板、電腦、直拿都沒有 ----------
async function turn(game) {
  const phone = await open(game), { p } = phone, box = p.locator('.nf-turn');
  assert.equal(await box.count(), 0, phone.name + ' 直拿不提示');
  await p.setViewportSize({ width: 844, height: 390 });
  await box.waitFor();
  assert.equal((await box.innerText()).trim(), '請轉直');
  const full = await box.evaluate((e) => { const r = e.getBoundingClientRect(); return [r.left <= 0, r.top <= 0, r.right >= innerWidth, r.bottom >= innerHeight]; });
  assert.deepEqual(full, [true, true, true, true], phone.name + ' 要蓋滿');
  await shot(phone, '手機橫拿');
  await p.setViewportSize({ width: 390, height: 780 });
  await box.waitFor({ state: 'detached' });
  await p.setViewportSize({ width: 390, height: 330 }); // 直拿打字，鍵盤把畫面壓扁
  await wait(200);
  if (await p.evaluate(() => screen.orientation.type.startsWith('portrait'))) assert.equal(await box.count(), 0, phone.name + ' 打字不能跳請轉直');
  await p.setViewportSize({ width: 844, height: 390 });
  await box.tap(); // 有的手機不會回報轉直：點一下就收
  await box.waitFor({ state: 'detached' });
  await phone.close();
  for (const o of [{ width: 1180, height: 820 }, { width: 820, height: 1180 }, { width: 1024, height: 600 }, { width: 1280, height: 720, phone: false }, { width: 844, height: 390, phone: false }]) {
    const t = await open(game, o);
    await wait(150);
    assert.equal(await t.p.locator('.nf-turn').count(), 0, `${t.name} ${o.width}×${o.height} ${o.phone === false ? '電腦' : '平板'} 不能提示`);
    if (o.width === 1180) await shot(t, '平板橫拿');
    await t.close();
  }
}

// ---------- 金幣不夠：都領完了寫明天可領多少；還有得領就帶去領 ----------
async function poor(game) {
  const ask = async (t) => {
    if (t.g === 'werewolf') {
      await t.p.locator('#btn-go-create').click();
      await t.p.locator('[data-mode="coin"]').click();
      await t.p.locator('#btn-do-create, button:has-text("建立"):visible').last().click();
    } else {
      if (t.g === 'avalon') await t.p.locator('#tabs button').nth(1).click(); // 底注桌在第二格
      await t.p.locator('button:has-text("坐下"):visible').last().click();
    }
    const sheet = t.p.locator('.ht-sheet:visible, .pop.short:visible', { hasText: '金幣不夠' });
    await sheet.waitFor();
    return sheet;
  };
  for (const [x, want] of [[{}, 150], [{ gift: { ...me().gift, pos: 6 } }, 500], [{ gift: { ...me().gift, claimed: false } }, 0], [{ relief: { available: true } }, 0], [{ today: '2026-01-01' }, 0]]) {
    const t = await open(game);
    t.s.me = me(x);
    await t.p.reload();
    await t.p.locator('.hall-name:visible').first().waitFor();
    await wait(250);
    const sheet = await ask(t), said = (await sheet.innerText()).replace(/\s+/g, ' '), at = `${t.name} ${JSON.stringify(x)}`;
    if (want) {
      assert.ok(said.includes(`明天可領 +${want}`), at + '：' + said);
      assert.equal(await sheet.locator('a').count(), 0, at + ' 沒東西領就不要叫他去領');
      if (want === 150) await shot(t, '明天可領');
      await sheet.locator('button', { hasText: '知道了' }).click();
      await sheet.waitFor({ state: 'detached' }).catch(() => sheet.waitFor({ state: 'hidden' }));
    } else {
      assert.ok(!said.includes('明天'), at + '：' + said);
      assert.equal(await sheet.locator('a').getAttribute('href'), '/#games', at);
    }
    await t.close();
  }
}

// ---------- 有新版：在挑桌子那頁、沒開視窗才換；同一版只換一次 ----------
async function renew(game) {
  const t = await open(game, { clock: true }), { p, s } = t;
  const later = async (times) => { const want = s.peeks + times; for (let i = 0; i < 60 && s.peeks < want; i++) { await p.clock.runFor(60_000); await wait(60); } assert.ok(s.peeks >= want, t.name + ' 要會自己看有沒有新版'); await wait(200); await p.clock.runFor(2000); await wait(200); };
  await later(1);
  assert.equal(s.loads, 1, t.name + ' 沒有新版不能重新整理');
  // 正在看視窗：先不換，關掉才換
  s.bump = 'all';
  await p.evaluate(() => { const d = document.createElement('dialog'); d.id = 'probe'; document.body.append(d); d.show(); });
  await later(1);
  assert.equal(s.loads, 1, t.name + ' 開著視窗不能突然換');
  await p.evaluate(() => { document.dispatchEvent(new Event('pointerdown')); document.getElementById('probe').remove(); }); // 剛碰過畫面：等一下再換
  await p.clock.runFor(1200);
  assert.equal(s.loads, 1, t.name + ' 手還在畫面上不能換');
  for (let i = 0; i < 200 && s.loads < 2; i++) { await p.clock.runFor(1000); await wait(60); }
  assert.equal(s.loads, 2, t.name + ' 關掉視窗就換新版');
  await p.locator('.hall-name:visible').first().waitFor();
  await later(1);
  assert.equal(s.loads, 2, t.name + ' 已經是新版');
  await t.close();
  // 換完還是舊的（剛發布、還沒傳到）：不能一直轉圈
  const u = await open(game, { clock: true });
  u.s.bump = 'peek';
  for (let i = 0; i < 60 && u.s.loads < 2; i++) { await u.p.clock.runFor(60_000); await wait(60); }
  assert.equal(u.s.loads, 2, u.name + ' 看到新版要換');
  await u.p.locator('.hall-name:visible').first().waitFor();
  const asked = u.s.peeks;
  for (let i = 0; i < 60 && u.s.peeks < asked + 2; i++) { await u.p.clock.runFor(60_000); await wait(60); }
  assert.ok(u.s.peeks >= asked + 2, u.name + ' 之後還是會繼續看有沒有新版');
  await u.p.clock.runFor(3000);
  await wait(200);
  assert.equal(u.s.loads, 2, u.name + ' 同一版最多換一次');
  await u.close();
}

try {
  const jobs = GAMES.flatMap((g) => [closed, turn, poor, renew].map((fn) => fn(g).catch((e) => { e.message = `${g[0]} ${fn.name}：${e.message}`; throw e; })));
  const bad = (await Promise.allSettled(jobs)).filter((d) => d.status === 'rejected').map((d) => d.reason.message.slice(0, 400));
  assert.deepEqual([...bad, ...new Set(errors)], []);
  console.log(`PASS 關閉中、請轉直（平板不提示）、明天可領、自動換新版（${GAMES.map((x) => x[0]).join('、')}）`);
} finally { await browser.close(); }
