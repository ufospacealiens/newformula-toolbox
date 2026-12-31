// 遊戲商店、我的收藏、改名新規則、救濟金終身一次、互動道具扣款與五專案共用檔案一致性自動測試
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import {
  RENAME_CARD_ID,
  SHOP_TABS,
  COLLECTION_TABS,
  SHOP_ITEMS,
  SHOP_ITEM_BY_ID,
  PROPS,
  PROP_BY_ID,
  PROP_COOLDOWN_MS,
  PROP_ROUND_LIMIT,
  titleTextOf,
  isNewShopItem,
  sortShopItems,
  SHOP_PAGE_SIZE,
  NEW_ITEM_DAYS,
} from '../public/shop-items.js';
import {
  handleGame,
  currentPlayer,
  chargePropThrow,
  applyWsAccountHeaders,
  parseWsShopHeaders,
  twDay,
} from '../lib/game-server.js';

// 新品 NEW 排前面、30 天後變舊品、一頁 6 個（2026-12-21）
{
  const now = Date.parse('2026-12-21T12:00:00+08:00');
  const old = SHOP_ITEMS.filter((it) => it.category === 'title');
  assert.ok(old.every((it) => !isNewShopItem(it, now)), '開張商品不標 NEW');
  const a = { id: 'x_a', category: 'title', name: 'A', added: '2026-12-10' };
  const b = { id: 'x_b', category: 'title', name: 'B', added: '2026-12-20' };
  const gone = { id: 'x_c', category: 'title', name: 'C', added: '2026-10-01' };
  const future = { id: 'x_d', category: 'title', name: 'D', added: '2027-01-05' };
  assert.equal(isNewShopItem(a, now), true);
  assert.equal(isNewShopItem(gone, now), false, `超過 ${NEW_ITEM_DAYS} 天不再是新品`);
  assert.equal(isNewShopItem(future, now), false, '還沒到上架日不算新品');
  const sorted = sortShopItems([...old, gone, a, future, b], now).map((it) => it.id);
  assert.deepEqual(sorted.slice(0, 2), ['x_b', 'x_a'], '新品在最前面，越新越前');
  assert.deepEqual(sorted.slice(2, 2 + old.length), old.map((it) => it.id), '舊的照原本順序往後');
  assert.equal(SHOP_PAGE_SIZE, 6);
  console.log('PASS 新品 NEW 排前面、30 天後變舊品、一頁 6 個');
}

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TOOLBOX_ROOT = path.resolve(__dirname, '..');
const SCHEMA_GAME = fs.readFileSync(path.join(TOOLBOX_ROOT, 'schema', 'game.sql'), 'utf8');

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

function seedPlayer(db, id, name = '測試玩家', coins = 1000, now = 1_700_000_000_000) {
  const day = twDay(now);
  db.sql.prepare(
    'INSERT INTO players (id, name, coins, gift_pos, gift_count, gift_day, created_at) VALUES (?, ?, ?, 0, 1, ?, ?)'
  ).run(id, name, coins, day, now);
  db.sql.prepare(
    'INSERT INTO player_levels (player_id, points, daily_day, daily_points, avatar_slug, avatar_v, updated_at) VALUES (?, 3200, ?, 50, ?, 0, ?)'
  ).run(id, day, 'a1b2c3d4e5f60708', now);
}

function seedSession(db, playerId, tokenHex = crypto.randomBytes(32).toString('hex'), expiresAt = Date.now() + 86400e3) {
  const hash = crypto.createHash('sha256').update(tokenHex).digest('hex');
  db.sql.prepare('INSERT INTO sessions (token_hash, player_id, expires_at) VALUES (?, ?, ?)').run(hash, playerId, expiresAt);
  return `nf_game=${tokenHex}`;
}

async function callGame(db, apiPath, {
  method = 'GET',
  cookie = '',
  body = undefined,
  origin = 'https://newformula.pages.dev',
  now = Date.now(),
  extraEnv = {},
} = {}) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  if (method === 'POST' && origin) headers.Origin = origin;
  let payload = undefined;
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const req = new Request(`https://newformula.pages.dev/api/game/${apiPath}`, {
    method,
    headers,
    body: payload,
  });
  const routePath = apiPath.split('?')[0];
  const res = await handleGame(req, { GAME_DB: db, GOOGLE_CLIENT_ID: 'test-client-id', ...extraEnv }, routePath, now);
  const data = await res.json().catch(() => ({}));
  return { status: res.status, headers: res.headers, data };
}

/** 驗證 MP3 為合法 MPEG 單聲道音檔（Channel Mode bits === 0b11） */
function assertValidMonoMp3(filePath) {
  const buf = fs.readFileSync(filePath);
  assert.ok(buf.length > 64 && buf.length <= 50 * 1024, `${path.basename(filePath)} 大小須 <= 50KB，實際 ${buf.length}`);
  let off = 0;
  // 跳過 ID3v2 標頭（若有）
  if (buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) {
    const size = ((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f);
    off = 10 + size;
  }
  let foundFrame = false;
  for (let i = off; i < buf.length - 4; i++) {
    if (buf[i] === 0xff && (buf[i + 1] & 0xe0) === 0xe0) {
      const mpegVer = (buf[i + 1] >> 3) & 0x03;
      const layer = (buf[i + 1] >> 1) & 0x03;
      const bitrateIdx = (buf[i + 2] >> 4) & 0x0f;
      const sampleIdx = (buf[i + 2] >> 2) & 0x03;
      if (mpegVer !== 0x01 && layer === 0x01 && bitrateIdx !== 0 && bitrateIdx !== 0x0f && sampleIdx !== 0x03) {
        const channelMode = (buf[i + 3] >> 6) & 0x03;
        assert.equal(channelMode, 0x03, `${path.basename(filePath)} 必須為單聲道（Mono）`);
        foundFrame = true;
        break;
      }
    }
  }
  assert.ok(foundFrame, `${path.basename(filePath)} 找不到合法 MP3 音訊框`);
}

export async function runShopTests() {
  // 0. 規格表品項、價格、冷卻與次數上限 100% 核對
  assert.deepEqual(
    SHOP_TABS.map((t) => t.label),
    ['名牌底色', '登場動畫', '稱號'],
    '商店分頁名稱與順序必須完全一致',
  );
  assert.deepEqual(
    COLLECTION_TABS.map((t) => t.label),
    ['名牌底色', '登場動畫', '稱號'],
    '我的收藏三分類必須完全一致',
  );
  const expectedShop = [
    ['np_gold', 'nameplate', '純金名牌', 3000],
    ['np_neon', 'nameplate', '霓虹名牌', 3000],
    ['np_sakura', 'nameplate', '櫻花名牌', 3000],
    ['np_starry', 'nameplate', '星空名牌', 3000],
    ['np_flame', 'nameplate', '火焰名牌', 6000],
    ['np_casino', 'nameplate', '賭桌名牌', 6000],
    ['ent_carpet', 'entrance', '巨星紅毯', 5000],
    ['ent_firework', 'entrance', '煙火登場', 6000],
    ['ent_coinrain', 'entrance', '金幣雨', 7000],
    ['ent_cardspin', 'entrance', '撲克牌旋風', 7000],
    ['ent_thunder', 'entrance', '雷電降臨', 8000],
    ['ent_wealthgod', 'entrance', '財神駕到', 10000],
    ['title_win_again', 'title', '不好意思又贏了', 3000],
    ['title_too_strong', 'title', '實力不允許低調', 3000],
    ['title_serious_lose', 'title', '認真就輸了', 3000],
    ['title_destined', 'title', '輸贏早已注定', 3000],
    ['title_all_losers', 'title', '在座都是輸家', 3000],
    ['title_never_afraid', 'title', '有輸過沒怕過', 3000],
    [RENAME_CARD_ID, 'rename', '改名卡', 5000],
  ];
  assert.deepEqual(
    SHOP_ITEMS.map((x) => [x.id, x.category, x.name, x.price]),
    expectedShop,
    '19 項商店商品代號、分類、名稱、價格須與製作單完全相符',
  );
  const expectedProps = [
    ['tomato', '番茄', 20],
    ['egg', '雞蛋', 20],
    ['slipper', '藍白拖', 50],
    ['beer', '請喝啤酒', 50],
    ['cake', '蛋糕砸臉', 80],
    ['bomb', '炸彈', 100],
  ];
  assert.deepEqual(
    PROPS.map((p) => [p.id, p.name, p.price]),
    expectedProps,
    '6 種互動道具代號、名稱、價格須與製作單完全相符',
  );
  assert.equal(PROP_COOLDOWN_MS, 1000, '丟道具冷卻必須為 1 秒');
  assert.equal(PROP_ROUND_LIMIT, 5, '每人每局最多丟 5 次');

  // 靜態圖片 <= 60KB WebP、音效 <= 50KB 單聲道 MP3、無行內樣式、網址代碼與五專案複本一致
  const imgDir = path.join(TOOLBOX_ROOT, 'public', 'shop-img');
  const sfxDir = path.join(TOOLBOX_ROOT, 'public', 'shop-sfx');
  const webps = fs.readdirSync(imgDir).filter((f) => f.endsWith('.webp'));
  assert.equal(webps.length, 9, 'shop-img 9 張 WebP 圖檔齊全（6 道具＋1 金幣＋財神爺＋20 格火焰影格表）');
  for (const f of webps) {
    const buf = fs.readFileSync(path.join(imgDir, f));
    assert.equal(buf.subarray(0, 4).toString('ascii'), 'RIFF');
    assert.equal(buf.subarray(8, 12).toString('ascii'), 'WEBP');
    assert.ok(buf.length <= 60 * 1024, `${f} 須 <= 60KB，實際 ${buf.length}`);
  }
  const mp3s = fs.readdirSync(sfxDir).filter((f) => f.endsWith('.mp3'));
  assert.equal(mp3s.length, 15, 'shop-sfx 15 個 MP3 齊全（6 道具＋6 登場＋1 購買＋1 點擊＋1 背景音樂）');
  assert.ok(fs.statSync(path.join(sfxDir, 'shop-bgm.mp3')).size < 1.2 * 1024 * 1024, '背景音樂不要超過 1.2 MB');
  for (const f of mp3s.filter((x) => x !== 'shop-bgm.mp3')) { // 背景音樂是立體聲，另外看大小
    assertValidMonoMp3(path.join(sfxDir, f));
  }

  const stampCheck = spawnSync(process.execPath, ['scripts/stamp.mjs', '--check'], { cwd: TOOLBOX_ROOT, encoding: 'utf8' });
  assert.equal(stampCheck.status, 0, `stamp.mjs --check 失敗：${stampCheck.stdout} ${stampCheck.stderr}`);
  const sharedCheck = spawnSync(process.execPath, ['scripts/check-shared.mjs'], { cwd: TOOLBOX_ROOT, encoding: 'utf8' });
  assert.equal(sharedCheck.status, 0, `check-shared.mjs 失敗：${sharedCheck.stdout} ${sharedCheck.stderr}`);

  // ==================== 流程 6-1：買東西（19 樣全買、金幣紀錄、錢不夠、重複購買編號、雙分頁已擁有） ====================
  {
    const now = Date.parse('2026-12-16T04:00:00Z');
    const db = createMockD1();
    const totalPriceAll19 = SHOP_ITEMS.reduce((acc, it) => acc + it.price, 0);
    seedPlayer(db, 'g:buyer1', '購物狂', totalPriceAll19 + 500, now);
    const cookie = seedSession(db, 'g:buyer1');

    // 未登入與跨站請求一律擋下
    const unauth = await callGame(db, 'shop/buy', { method: 'POST', body: { itemId: 'np_gold', orderId: 'order_unauth_12345' }, now });
    assert.equal(unauth.status, 401);
    const crossOrigin = await callGame(db, 'shop/buy', {
      method: 'POST',
      cookie,
      origin: 'https://evil.example',
      body: { itemId: 'np_gold', orderId: 'order_csrf_123456' },
      now,
    });
    assert.equal(crossOrigin.status, 403);

    // 逐一買齊全部 19 項商品，核對每次扣款金額與 coin_log 完全一致
    let expectedBalance = totalPriceAll19 + 500;
    for (let i = 0; i < SHOP_ITEMS.length; i++) {
      const item = SHOP_ITEMS[i];
      const orderId = `ord_all19_${String(i).padStart(2, '0')}_${item.id}`;
      const res = await callGame(db, 'shop/buy', {
        method: 'POST',
        cookie,
        body: { itemId: item.id, orderId },
        now: now + i * 100,
      });
      assert.equal(res.status, 200, `購買 ${item.id} 應成功`);
      assert.equal(res.data.ok, true);
      expectedBalance -= item.price;
      assert.equal(res.data.coins, expectedBalance, `${item.name} 扣款後餘額須精準為 ${expectedBalance}`);
      const logRow = db.sql.prepare('SELECT delta, balance, reason FROM coin_log WHERE player_id = ? AND reason = ?')
        .get('g:buyer1', `shop:${item.id}:${orderId}`);
      assert.ok(logRow, `${item.name} 必須寫入 coin_log`);
      assert.equal(logRow.delta, -item.price);
      assert.equal(logRow.balance, expectedBalance);
    }
    assert.equal(expectedBalance, 500);
    const meAfterAll = await callGame(db, 'me', { cookie, now: now + 5000 });
    assert.equal(meAfterAll.data.shop.owned.length, 18, '18 項非堆疊外觀全部擁有');
    assert.equal(meAfterAll.data.shop.renameCards, 1, '改名卡擁有 1 張');

    // 錢不夠（剩 500 買 5,000 改名卡）：不扣錢、不加卡、不寫 coin_log
    const logCountBefore = db.sql.prepare('SELECT COUNT(*) AS n FROM coin_log').get().n;
    const poor = await callGame(db, 'shop/buy', {
      method: 'POST',
      cookie,
      body: { itemId: RENAME_CARD_ID, orderId: 'ord_not_enough_0001' },
      now: now + 6000,
    });
    assert.equal(poor.status, 402);
    assert.equal(poor.data.error, 'insufficient-coins');
    assert.equal(poor.data.coins, 500);
    assert.equal(db.sql.prepare('SELECT coins FROM players WHERE id = ?').get('g:buyer1').coins, 500);
    assert.equal(db.sql.prepare('SELECT COUNT(*) AS n FROM coin_log').get().n, logCountBefore);

    // 已擁有（不同 orderId，例如兩個分頁同時買同一款名牌）：第二次回 409 already-owned，不扣錢
    db.sql.prepare('UPDATE players SET coins = 20000 WHERE id = ?').run('g:buyer1');
    const dupOwned = await callGame(db, 'shop/buy', {
      method: 'POST',
      cookie,
      body: { itemId: 'np_gold', orderId: 'ord_second_tab_np_gold' },
      now: now + 7000,
    });
    assert.equal(dupOwned.status, 409);
    assert.equal(dupOwned.data.error, 'already-owned');
    assert.equal(db.sql.prepare('SELECT coins FROM players WHERE id = ?').get('g:buyer1').coins, 20000);

    // 同一次購買（相同 orderId）快速連點或網路斷線重送（即使是可堆疊的改名卡！）：絕對只扣一次錢、只拿一張卡
    const sameOrderId = 'ord_retry_rename_card_01';
    const [click1, click2] = await Promise.all([
      callGame(db, 'shop/buy', { method: 'POST', cookie, body: { itemId: RENAME_CARD_ID, orderId: sameOrderId }, now: now + 8000 }),
      callGame(db, 'shop/buy', { method: 'POST', cookie, body: { itemId: RENAME_CARD_ID, orderId: sameOrderId }, now: now + 8001 }),
    ]);
    assert.equal(click1.status, 200);
    assert.equal(click2.status, 200);
    assert.equal(db.sql.prepare('SELECT coins FROM players WHERE id = ?').get('g:buyer1').coins, 15000, '同 orderId 並發兩次只能扣 1 次 5000');
    const meRetry = await callGame(db, 'me', { cookie, now: now + 8500 });
    assert.equal(meRetry.data.shop.renameCards, 2, '原本 1 張 + 同 orderId 重送只能再加 1 張 = 2 張');

    // 改名卡換新的 orderId 可以正常買第 3 張
    const thirdCard = await callGame(db, 'shop/buy', {
      method: 'POST',
      cookie,
      body: { itemId: RENAME_CARD_ID, orderId: 'ord_third_rename_card_02' },
      now: now + 9000,
    });
    assert.equal(thirdCard.status, 200);
    assert.equal(thirdCard.data.coins, 10000);
    assert.equal(thirdCard.data.shop.renameCards, 3);
  }

  // ==================== 流程 6-2：戴上、切換、拿下、跨重整／登出登入／跨遊戲通行證 ====================
  {
    const now = Date.parse('2026-12-16T05:00:00Z');
    const db = createMockD1();
    seedPlayer(db, 'g:equipper', '穿搭達人', 30000, now);
    let cookie = seedSession(db, 'g:equipper');

    // 沒買過的不能戴
    const unowned = await callGame(db, 'shop/equip', {
      method: 'POST',
      cookie,
      body: { category: 'nameplate', itemId: 'np_flame' },
      now,
    });
    assert.equal(unowned.status, 403);
    assert.equal(unowned.data.error, 'not-owned');

    // 購買兩款名牌、一款登場、一款 7 字稱號
    for (const id of ['np_gold', 'np_flame', 'ent_coinrain', 'title_win_again']) {
      const r = await callGame(db, 'shop/buy', {
        method: 'POST',
        cookie,
        body: { itemId: id, orderId: `ord_eq_${id}` },
        now,
      });
      assert.equal(r.status, 200);
    }
    const coinsAfterBuy = db.sql.prepare('SELECT coins FROM players WHERE id = ?').get('g:equipper').coins;

    // 戴上 np_gold -> 換成 np_flame（同類自動替換，且免費不扣錢）
    let eqRes = await callGame(db, 'shop/equip', { method: 'POST', cookie, body: { category: 'nameplate', itemId: 'np_gold' }, now });
    assert.equal(eqRes.status, 200);
    assert.equal(eqRes.data.shop.equipped.nameplate, 'np_gold');

    eqRes = await callGame(db, 'shop/equip', { method: 'POST', cookie, body: { category: 'nameplate', itemId: 'np_flame' }, now });
    assert.equal(eqRes.status, 200);
    assert.equal(eqRes.data.shop.equipped.nameplate, 'np_flame');

    // 戴上登場動畫與稱號
    await callGame(db, 'shop/equip', { method: 'POST', cookie, body: { category: 'entrance', itemId: 'ent_coinrain' }, now });
    eqRes = await callGame(db, 'shop/equip', { method: 'POST', cookie, body: { category: 'title', itemId: 'title_win_again' }, now });
    assert.equal(eqRes.data.shop.equipped.title, 'title_win_again');
    assert.equal(titleTextOf(eqRes.data.shop.equipped.title), '不好意思又贏了');
    assert.equal(db.sql.prepare('SELECT coins FROM players WHERE id = ?').get('g:equipper').coins, coinsAfterBuy, '切換穿戴完全免費');

    // 登出再重新登入（新 session），戴的東西存在伺服器 D1，依然戴著
    const logoutRes = await callGame(db, 'logout', { method: 'POST', cookie, now: now + 1000 });
    assert.equal(logoutRes.status, 200);
    const afterLogout = await callGame(db, 'me', { cookie, now: now + 1001 });
    assert.equal(afterLogout.data.logged, false);

    cookie = seedSession(db, 'g:equipper', crypto.randomBytes(32).toString('hex'), now + 86400e3);
    const relogged = await callGame(db, 'me', { cookie, now: now + 2000 });
    assert.equal(relogged.data.logged, true);
    assert.deepEqual(relogged.data.shop.equipped, {
      nameplate: 'np_flame',
      entrance: 'ent_coinrain',
      title: 'title_win_again',
      titleText: '不好意思又贏了',
    });

    // 跨遊戲通行證交換（pass -> ticket -> 遊戲網域 me）+ WebSocket 升級標頭傳遞：換到任一款遊戲都帶著同一組裝備
    // （從遊戲自己的網址登入才要換通行證，網址多帶 own=1；官網網址底下直接就是登入的）
    const passRes = await callGame(db, 'pass?to=werewolf&own=1', { cookie, now: now + 3000 });
    assert.equal(passRes.status, 302);
    const loc = new URL(passRes.headers.get('Location'));
    const ticket = loc.searchParams.get('t') || '';
    assert.match(ticket, /^[0-9a-f]{64}$/);

    const tkReq = new Request(`https://werewolf.gametime-library-f5948618.workers.dev/api/game/ticket?t=${ticket}`);
    const tkRes = await handleGame(tkReq, { GAME_DB: db, GOOGLE_CLIENT_ID: 'test-client-id' }, 'ticket', now + 3050);
    assert.equal(tkRes.status, 302);
    const gameCookie = (tkRes.headers.get('Set-Cookie') || '').split(';')[0];
    assert.match(gameCookie, /^nf_game=[0-9a-f]{64}$/);

    const gameMeReq = new Request('https://werewolf.gametime-library-f5948618.workers.dev/api/game/me', {
      headers: { Cookie: gameCookie },
    });
    const gameMeRes = await handleGame(gameMeReq, { GAME_DB: db, GOOGLE_CLIENT_ID: 'test-client-id' }, 'me', now + 3100);
    assert.equal(gameMeRes.status, 200);
    const exData = await gameMeRes.json();
    assert.deepEqual(exData.shop.equipped, {
      nameplate: 'np_flame',
      entrance: 'ent_coinrain',
      title: 'title_win_again',
      titleText: '不好意思又贏了',
    });

    const wsUpgradeReq = new Request('https://werewolf.gametime-library-f5948618.workers.dev/api/room/1234/ws', {
      headers: { Cookie: gameCookie, 'X-NF-Account-Nameplate': 'np_gold' },
    });
    const authedMe = await currentPlayer(wsUpgradeReq, { GAME_DB: db }, now + 3100);
    const wsHeaders = new Headers(wsUpgradeReq.headers);
    applyWsAccountHeaders(wsHeaders, authedMe);
    assert.deepEqual(parseWsShopHeaders(wsHeaders), {
      nameplate: 'np_flame',
      entrance: 'ent_coinrain',
      title: 'title_win_again',
    });

    // 再點一次拿下（傳空字串），恢復預設
    const unequipTitle = await callGame(db, 'shop/equip', { method: 'POST', cookie, body: { category: 'title', itemId: '' }, now: now + 4000 });
    assert.equal(unequipTitle.status, 200);
    assert.equal(unequipTitle.data.shop.equipped.title, '');
  }

  // ==================== 流程 6-3：改名（第 1 次免費、無 7 天限制、第 2 次需改名卡、失敗不扣卡） ====================
  {
    const now = Date.parse('2026-12-16T06:00:00Z');
    const db = createMockD1();
    seedPlayer(db, 'g:renamer', '舊名字', 6000, now);
    const cookie = seedSession(db, 'g:renamer');

    // 空白、跟原本一樣、過長、特殊符號：全部不扣免費次數
    for (const bad of ['', '   ', '舊名字', '壞<script>', '壞\u0007字']) {
      const r = await callGame(db, 'rename', { method: 'POST', cookie, body: { name: bad }, now });
      assert.equal(r.status, 400, `不合格名稱 "${bad}" 應回 400`);
    }
    let me = (await callGame(db, 'me', { cookie, now })).data;
    assert.equal(me.name, '舊名字');
    assert.equal(me.rename.freeAvailable, true, '改名失敗不得消耗免費次數');

    // 第一次免費改名（剛創帳號 0 秒也能改，舊 7 天限制已移除）
    const first = await callGame(db, 'rename', { method: 'POST', cookie, body: { name: '第一次免錢' }, now: now + 100 });
    assert.equal(first.status, 200);
    assert.equal(first.data.name, '第一次免錢');
    assert.equal(first.data.rename.freeAvailable, false);
    assert.equal(first.data.coins, 6000, '第一次改名免費不扣金幣');

    // 立刻（不到 1 秒，不必等 7 天！）改第二次，沒卡被擋下並回 402 need-rename-card
    const noCard = await callGame(db, 'rename', { method: 'POST', cookie, body: { name: '想白嫖改名' }, now: now + 200 });
    assert.equal(noCard.status, 402);
    assert.equal(noCard.data.error, 'need-rename-card');
    assert.equal(db.sql.prepare('SELECT name FROM players WHERE id = ?').get('g:renamer').name, '第一次免錢');

    // 去商店買 1 張改名卡（扣 5,000 -> 剩 1,000）
    const buyCard = await callGame(db, 'shop/buy', {
      method: 'POST',
      cookie,
      body: { itemId: RENAME_CARD_ID, orderId: 'ord_rename_flow_card1' },
      now: now + 300,
    });
    assert.equal(buyCard.status, 200);
    assert.equal(buyCard.data.shop.renameCards, 1);

    // 有卡時輸入同名或空白：不扣卡！
    const sameErr = await callGame(db, 'rename', { method: 'POST', cookie, body: { name: '第一次免錢' }, now: now + 400 });
    assert.equal(sameErr.status, 400);
    me = (await callGame(db, 'me', { cookie, now: now + 410 })).data;
    assert.equal(me.shop.renameCards, 1, '同名錯誤不得扣改名卡');

    // 模擬資料庫斷線失敗：不扣卡！
    const origBatch = db.batch;
    db.batch = async () => { throw new Error('simulated network drop'); };
    const netFail = await callGame(db, 'rename', { method: 'POST', cookie, body: { name: '斷線新名字' }, now: now + 450 });
    assert.equal(netFail.status, 500);
    db.batch = origBatch;
    me = (await callGame(db, 'me', { cookie, now: now + 460 })).data;
    assert.equal(me.shop.renameCards, 1, '網路／交易失敗不得扣改名卡');
    assert.equal(me.name, '第一次免錢');

    // 正常第二次改名（距離第一次僅半秒，完全無 7 天限制）：成功改名並精準扣 1 張改名卡
    const second = await callGame(db, 'rename', { method: 'POST', cookie, body: { name: '第二次用卡改' }, now: now + 500 });
    assert.equal(second.status, 200);
    assert.equal(second.data.name, '第二次用卡改');
    assert.equal(second.data.shop.renameCards, 0);

    // 沒有卡：直接付 5,000 改名
    const coins = () => db.sql.prepare('SELECT coins FROM players WHERE id = ?').get('g:renamer').coins;
    const setCoins = (n) => db.sql.prepare('UPDATE players SET coins = ? WHERE id = ?').run(n, 'g:renamer');
    const ren = (body) => callGame(db, 'rename', { method: 'POST', cookie, body, now: now + 900 });
    setCoins(4999);
    const poor = await ren({ name: '錢不夠', pay: 5000, orderId: 'rn-poor-0001' });
    assert.equal(poor.status, 402);
    assert.equal(poor.data.error, 'insufficient-coins');
    assert.equal(poor.data.name, '第二次用卡改');
    assert.equal(coins(), 4999, '金幣不夠：不扣錢、不改名');
    setCoins(12000);
    assert.equal((await ren({ name: '價格不對', pay: 1, orderId: 'rn-bad-00001' })).status, 402, '價格不對不能改');
    assert.equal((await ren({ name: '沒有單號', pay: 5000 })).status, 402, '沒有單號不能改');
    assert.equal(coins(), 12000);
    // 中途失敗：整筆退回
    db.sql.exec("CREATE TRIGGER t_fail BEFORE INSERT ON coin_log BEGIN SELECT RAISE(ABORT, 'boom'); END");
    assert.equal((await ren({ name: '中途斷掉', pay: 5000, orderId: 'rn-fail-0001' })).status, 500);
    db.sql.exec('DROP TRIGGER t_fail');
    assert.equal(coins(), 12000, '中途失敗不扣錢');
    const paid = await ren({ name: '付錢改名', pay: 5000, orderId: 'rn-paid-0001' });
    assert.equal(paid.status, 200);
    assert.equal(paid.data.name, '付錢改名');
    assert.equal(coins(), 7000);
    // 同一張單號重送（回應斷掉）：當成功、不再扣；換名字也不能白改
    assert.equal((await ren({ name: '付錢改名', pay: 5000, orderId: 'rn-paid-0001' })).data.idempotent, true);
    assert.equal((await ren({ name: '重複單號', pay: 5000, orderId: 'rn-paid-0001' })).status, 409);
    assert.equal(coins(), 7000, '重送不重複扣');
    // 兩個分頁同時按、只夠付一次
    const race = await Promise.all([ren({ name: '同時一', pay: 5000, orderId: 'rn-race-0001' }), ren({ name: '同時二', pay: 5000, orderId: 'rn-race-0002' })]);
    assert.deepEqual(race.map((r) => r.status).sort(), [200, 402]);
    assert.equal(coins(), 2000, '絕不扣成負的');
    // 檢查完餘額、真的扣款前，金幣剛好在別處花掉：資料庫那一關也要擋住
    setCoins(6000);
    const spent = { ...db, batch: (list) => { setCoins(100); return db.batch(list); } };
    const late = await callGame(spent, 'rename', { method: 'POST', cookie, body: { name: '瞬間沒錢', pay: 5000, orderId: 'rn-late-0001' }, now: now + 950 });
    assert.equal(late.status, 402, '瞬間沒錢也不能改');
    assert.equal(coins(), 100, '瞬間沒錢不會變負的');
    const log = db.sql.prepare("SELECT COUNT(*) AS n, SUM(delta) AS d FROM coin_log WHERE player_id = 'g:renamer' AND reason LIKE 'shop:rename_card:rn-%'").get();
    assert.deepEqual([log.n, log.d], [2, -10000], '金幣紀錄對得上');
  }

  // ==================== 流程 6-4：名字全站不能重複；被搶先一步也不扣金幣、免費次數、改名卡 ====================
  {
    const now = Date.parse('2026-12-22T06:00:00Z');
    const db = createMockD1();
    const other = (id, name) => db.sql.prepare('INSERT INTO players (id, name, coins, created_at) VALUES (?, ?, 0, 1)').run(id, name);
    other('g:first', 'Arco 王');
    other('g:long', '一二三四五六七八');
    seedPlayer(db, 'g:me', '我自己', 20000, now);
    const cookie = seedSession(db, 'g:me');
    const row = () => ({ ...db.sql.prepare("SELECT p.name, p.coins, p.name_changed_at AS t, COALESCE(s.rename_cards, 0) AS cards, COALESCE(s.free_rename_used, 0) AS used FROM players p LEFT JOIN player_shop s ON s.player_id = p.id WHERE p.id = 'g:me'").get() });
    const ren = (body, on = db) => callGame(on, 'rename', { method: 'POST', cookie, body, now: now + 100 });
    // 剛查完沒人用，寫入前被別人搶走
    let k = 0;
    const stolen = (name) => ({ ...db, batch: (list) => { other('g:thief' + ++k, name); return db.batch(list); } });
    const taken = async (r, was, why) => { assert.deepEqual([r.status, r.data.error], [409, 'taken'], why); assert.deepEqual(row(), was, why + '：什麼都不能扣'); };

    const start = row();
    for (const same of ['Arco 王', 'arco王', 'ＡＲＣＯ　王', 'Ar\u200Bco 王', 'Arco 王\u3164', 'Arco王\uFE0F', '一二三四五六']) await taken(await ren({ name: same }), start, JSON.stringify(same));
    for (const bad of ['管理員', '管 理 員', '系統公告', 'Ａdmin1', '官方-客服', '站長']) { const r = await ren({ name: bad }); assert.deepEqual([r.status, r.data.error], [400, 'reserved'], bad); }
    await taken(await ren({ name: '免費搶' }, stolen('免費搶')), start, '免費改名被搶先');
    assert.equal((await ren({ name: '一二三四五' })).status, 200, '不一樣的名字照樣可以');
    const free = row(); assert.deepEqual([free.name, free.used, free.coins], ['一二三四五', 1, 20000]);
    await taken(await ren({ name: 'ARCO王', pay: 5000, orderId: 'rn-dup-00001' }), free, '付金幣也不能重複');
    await taken(await ren({ name: '付錢搶', pay: 5000, orderId: 'rn-dup-00002' }, stolen('付錢搶')), free, '付金幣被搶先');
    assert.equal(db.sql.prepare("SELECT COUNT(*) AS n FROM shop_orders WHERE player_id = 'g:me'").get().n, 0, '沒改成就沒有訂單');
    assert.equal((await ren({ name: '付錢搶2', pay: 5000, orderId: 'rn-dup-00002' })).status, 200, '同一張單號換個沒人用的名字，可以繼續');
    db.sql.exec("UPDATE player_shop SET rename_cards = 1 WHERE player_id = 'g:me'");
    const card = row(); assert.equal(card.coins, 15000);
    await taken(await ren({ name: '用卡搶' }, stolen('用卡搶')), card, '改名卡被搶先');
    assert.equal((await ren({ name: '用卡改' })).data.usedCard, true);
    assert.equal((await ren({ name: '用卡改' })).data.error, 'same');
    // 以前的長名字改短
    db.sql.exec("UPDATE players SET name = '我的名字真的很長' WHERE id = 'g:me'");
    await taken(await ren({ name: 'arco 王' }), row(), '長名字改短也不能重複');
    assert.equal((await ren({ name: '我的名字' })).data.shortened, true);
    // 只改大小寫是自己的名字，可以
    db.sql.exec("UPDATE players SET name = 'abc' WHERE id = 'g:me'; UPDATE player_shop SET rename_cards = 1 WHERE player_id = 'g:me'");
    assert.equal((await ren({ name: 'ABC' })).data.name, 'ABC');
  }

  // ==================== 流程 6-6：救濟金（< 100 且終身僅一次補到 500，隔天／隔月永不再出現） ====================
  {
    const now = Date.parse('2026-12-16T07:00:00Z');
    const db = createMockD1();
    seedPlayer(db, 'g:relief1', '東山再起', 100, now);
    const cookie = seedSession(db, 'g:relief1');

    // 剛好 100 金幣（>= 100）：不出現、不能領
    let me = (await callGame(db, 'me', { cookie, now })).data;
    assert.equal(me.relief.available, false);
    const at100 = await callGame(db, 'relief', { method: 'POST', cookie, now });
    assert.equal(at100.status, 409);

    // 輸到剩 35 金幣（< 100）且從未領過：出現救濟金，領取補到 500（+465）
    db.sql.prepare('UPDATE players SET coins = 35 WHERE id = ?').run('g:relief1');
    me = (await callGame(db, 'me', { cookie, now: now + 1000 })).data;
    assert.equal(me.relief.available, true);
    assert.equal(me.relief.used, false);

    const claim = await callGame(db, 'relief', { method: 'POST', cookie, now: now + 2000 });
    assert.equal(claim.status, 200);
    assert.equal(claim.data.coins, 500);
    assert.equal(claim.data.amount, 465);
    assert.equal(claim.data.relief.available, false);
    assert.equal(claim.data.relief.used, true);

    // 之後又花到剩 10 金幣，就算過了 30 天（跨日、跨月）也永遠不再出現、不能再領！
    db.sql.prepare('UPDATE players SET coins = 10 WHERE id = ?').run('g:relief1');
    const thirtyDaysLater = now + 30 * 86400_000;
    const futureCookie = seedSession(db, 'g:relief1', crypto.randomBytes(32).toString('hex'), thirtyDaysLater + 86400e3);
    me = (await callGame(db, 'me', { cookie: futureCookie, now: thirtyDaysLater })).data;
    assert.equal(me.relief.available, false, '領過一次後隔月再破產也永不出現');
    assert.equal(me.relief.used, true);
    const again = await callGame(db, 'relief', { method: 'POST', cookie: futureCookie, now: thirtyDaysLater });
    assert.equal(again.status, 409);
    assert.equal(db.sql.prepare('SELECT coins FROM players WHERE id = ?').get('g:relief1').coins, 10);
  }

  // ==================== 互動道具原子扣款帳本 chargePropThrow ====================
  {
    const now = Date.parse('2026-12-16T08:00:00Z');
    const db = createMockD1();
    const sumProps = PROPS.reduce((s, p) => s + p.price, 0); // 20+20+50+50+80+100 = 320
    seedPlayer(db, 'g:thrower', '神射手', sumProps + 15, now);

    let remain = sumProps + 15;
    for (const p of PROPS) {
      const txId = `tx_${p.id}_01`;
      const r = await chargePropThrow(db, { txId, accountId: 'g:thrower', game: 'liar-dice', propId: p.id, now });
      assert.equal(r.ok, true);
      assert.equal(r.price, p.price);
      remain -= p.price;
      assert.equal(r.coins, remain);

      // 重複 txId 冪等不重複扣
      const dup = await chargePropThrow(db, { txId, accountId: 'g:thrower', game: 'liar-dice', propId: p.id, now });
      assert.equal(dup.ok, true);
      assert.equal(dup.alreadyDone, true);
      assert.equal(dup.coins, remain);
    }
    assert.equal(remain, 15);

    // 剩 15 金幣丟 20 金幣番茄：拒絕且餘額維持 15
    const fail = await chargePropThrow(db, {
      txId: 'tx_poor_tomato',
      accountId: 'g:thrower',
      game: 'liar-dice',
      propId: PROP_BY_ID.tomato.id,
      now,
    });
    assert.equal(fail.ok, false);
    assert.equal(fail.code, 'insufficient-coins');
    assert.equal(fail.coins, 15);
    assert.equal(db.sql.prepare('SELECT coins FROM players WHERE id = ?').get('g:thrower').coins, 15);
  }

  // ==================== 併發改名防雙扣金幣／防誤燒改名卡（H1 回歸） ====================
  {
    const now = Date.parse('2026-12-31T10:00:00Z');
    // 假資料庫是一筆做完才換下一筆，不擋一下的話第二筆根本撞不到；讓兩筆都查完舊名字、站到寫入門口，才一起放行
    const together = (db) => {
      const run = db.batch.bind(db); let n = 0, open; const both = new Promise((r) => { open = r; }), late = setTimeout(() => open(), 500);
      db.batch = async (list) => { if (++n === 2) { clearTimeout(late); open(); } await both; return run(list); };
      return () => assert.ok(n >= 2, '兩筆要真的同時走到寫入那一步');
    };
    // 1. 付費改名：兩個不同 orderId 併發改成同一個名字，只扣一次 5,000
    {
      const db = createMockD1();
      seedPlayer(db, 'g:rn-pay', '舊名字A', 10000, now);
      db.sql.prepare('UPDATE players SET name_changed_at = ? WHERE id = ?').run(now - 1000, 'g:rn-pay');
      db.sql.prepare('INSERT INTO player_shop (player_id, rename_cards, free_rename_used, updated_at) VALUES (?, 0, 1, ?)').run('g:rn-pay', now);
      const payCookie = seedSession(db, 'g:rn-pay', crypto.randomBytes(32).toString('hex'), now + 86400e3);
      const metpay = together(db);
      const [p1, p2] = await Promise.all([
        callGame(db, 'rename', { method: 'POST', cookie: payCookie, body: { name: '新名字A', pay: 5000, orderId: 'rn-race-1' }, now }),
        callGame(db, 'rename', { method: 'POST', cookie: payCookie, body: { name: '新名字A', pay: 5000, orderId: 'rn-race-2' }, now }),
      ]);
      metpay();
      assert.deepEqual([p1.status, p2.status].sort((a, b) => a - b), [200, 400], '付費改名併發只能成功一次');
      assert.equal(db.sql.prepare('SELECT coins FROM players WHERE id = ?').get('g:rn-pay').coins, 5000, '不可雙扣 10,000');
    }

    // 2. 改名卡併發：持有 2 張改名卡同時送兩次，只消耗 1 張
    {
      const db = createMockD1();
      seedPlayer(db, 'g:rn-card', '舊名字B', 1000, now);
      db.sql.prepare('UPDATE players SET name_changed_at = ? WHERE id = ?').run(now - 1000, 'g:rn-card');
      db.sql.prepare('INSERT INTO player_shop (player_id, rename_cards, free_rename_used, updated_at) VALUES (?, 2, 1, ?)').run('g:rn-card', now);
      const cardCookie = seedSession(db, 'g:rn-card', crypto.randomBytes(32).toString('hex'), now + 86400e3);
      const metcard = together(db);
      const [c1, c2] = await Promise.all([
        callGame(db, 'rename', { method: 'POST', cookie: cardCookie, body: { name: '新名字B' }, now }),
        callGame(db, 'rename', { method: 'POST', cookie: cardCookie, body: { name: '新名字B' }, now }),
      ]);
      metcard();
      assert.deepEqual([c1.status, c2.status].sort((a, b) => a - b), [200, 400], '改名卡併發只能成功一次');
      assert.equal(db.sql.prepare('SELECT rename_cards FROM player_shop WHERE player_id = ?').get('g:rn-card').rename_cards, 1, '不可誤燒 2 張改名卡');
    }

    // 3. 免費改名＋手上有改名卡併發：第二筆撞到免費已用完，絕不可掉進下方誤燒改名卡
    {
      const db = createMockD1();
      seedPlayer(db, 'g:rn-free', '舊名字C', 1000, now);
      db.sql.prepare('INSERT INTO player_shop (player_id, rename_cards, free_rename_used, updated_at) VALUES (?, 1, 0, ?)').run('g:rn-free', now);
      const freeCookie = seedSession(db, 'g:rn-free', crypto.randomBytes(32).toString('hex'), now + 86400e3);
      const metfree = together(db);
      const [f1, f2] = await Promise.all([
        callGame(db, 'rename', { method: 'POST', cookie: freeCookie, body: { name: '新名字C' }, now }),
        callGame(db, 'rename', { method: 'POST', cookie: freeCookie, body: { name: '新名字C' }, now }),
      ]);
      metfree();
      assert.deepEqual([f1.status, f2.status].sort((a, b) => a - b), [200, 400], '免費改名併發只能成功一次');
      assert.equal(db.sql.prepare('SELECT rename_cards FROM player_shop WHERE player_id = ?').get('g:rn-free').rename_cards, 1, '免費改名併發不可誤燒手上改名卡');
    }

    // 4. 每日禮包單一 db.batch 原子寫入＋併發防重複領取與 coin_log 筆數核對
    {
      const db = createMockD1();
      seedPlayer(db, 'g:gift-race', '領禮包', 1000, now);
      db.sql.prepare('UPDATE players SET gift_day = NULL WHERE id = ?').run('g:gift-race');
      const giftCookie = seedSession(db, 'g:gift-race', crypto.randomBytes(32).toString('hex'), now + 86400e3);
      const metGift = together(db);
      const [g1, g2] = await Promise.all([
        callGame(db, 'gift', { method: 'POST', cookie: giftCookie, now }),
        callGame(db, 'gift', { method: 'POST', cookie: giftCookie, now }),
      ]);
      metGift();
      assert.deepEqual([g1.status, g2.status].sort((a, b) => a - b), [200, 409], '每日禮包併發只能成功領一次');
      const okRes = g1.status === 200 ? g1 : g2;
      const amt = okRes.data.amount;
      assert.ok(amt > 0, '禮包金額大於 0');
      assert.equal(db.sql.prepare('SELECT coins FROM players WHERE id = ?').get('g:gift-race').coins, 1000 + amt, '只加一次禮包金幣');
      const logs = db.sql.prepare("SELECT delta, balance, reason FROM coin_log WHERE player_id = 'g:gift-race' AND reason LIKE 'gift-%'").all();
      assert.equal(logs.length, 1, 'coin_log 只能記一筆');
      assert.equal(logs[0].delta, amt);
      assert.equal(logs[0].balance, 1000 + amt);
    }
  }

  // ==================== 共用 BGM 狀態機（nf-bgm.js）與安靜模式（setShopFxSilent）邊界回歸 ====================
  {
    const origDoc = globalThis.document;
    const origAudio = globalThis.Audio;
    const origCE = globalThis.CustomEvent;
    const bus = new EventTarget();
    globalThis.document = {
      hidden: false,
      addEventListener: bus.addEventListener.bind(bus),
      removeEventListener: bus.removeEventListener.bind(bus),
      dispatchEvent: bus.dispatchEvent.bind(bus),
    };
    if (!globalThis.CustomEvent) {
      globalThis.CustomEvent = class CustomEvent extends Event {
        constructor(type, init = {}) { super(type); this.detail = init.detail; }
      };
    }
    let pendingPlayResolve = null;
    class FakeAudio extends EventTarget {
      constructor(src) { super(); this.src = src; this.paused = true; this.volume = 0; this.currentTime = 0; this.preload = ''; this.loop = false; }
      play() {
        return new Promise((resolve) => {
          pendingPlayResolve = () => { this.paused = false; resolve(); };
        });
      }
      pause() { this.paused = true; }
    }
    globalThis.Audio = FakeAudio;
    try {
      const bgmSrc = fs.readFileSync(path.join(TOOLBOX_ROOT, 'public', 'nf-bgm.js'), 'utf8');
      const audioSpec = bgmSrc.match(/\.\/shop-audio\.js(?:\?v=[0-9a-f]+)?/)?.[0] || './shop-audio.js';
      const { createPlaylistBgm } = await import('../public/nf-bgm.js');
      const { setShopFxSilent, isShopFxSilent } = await import(`../public/${audioSpec.slice(2)}`);
      const bgm = createPlaylistBgm({ tracks: ['/t1.mp3', '/t2.mp3'], baseVol: 1, fadeInMs: 40, fadeOutMs: 120 });

      // 情境 1：首點商店競態 — start() 正在等 play() 時商店打開，play() 完成後必須立刻暫停不雙播
      const pStart = bgm.start(true);
      const evOpen1 = new CustomEvent('nf-shop-open', { detail: { open: true, muted: false } });
      globalThis.document.dispatchEvent(evOpen1);
      pendingPlayResolve();
      assert.equal(await pStart, false, '開商店後遲到的 play() 必須作廢');
      assert.equal(bgm.getAudio().paused, true, '不可與商店音樂雙播');

      // 情境 2：關閉商店恢復播放後，再開商店並在 40ms 內快速關閉 → 不可被舊淡出停掉或卡在音量 0
      globalThis.document.dispatchEvent(new CustomEvent('nf-shop-open', { detail: { open: false, muted: false } }));
      pendingPlayResolve();
      await new Promise((r) => setTimeout(r, 80));
      assert.equal(bgm.getAudio().paused, false);
      assert.ok(bgm.getAudio().volume > 0.5);

      globalThis.document.dispatchEvent(new CustomEvent('nf-shop-open', { detail: { open: true, muted: false } }));
      await new Promise((r) => setTimeout(r, 35));
      globalThis.document.dispatchEvent(new CustomEvent('nf-shop-open', { detail: { open: false, muted: false } }));
      await new Promise((r) => setTimeout(r, 180));
      assert.equal(bgm.getAudio().paused, false, '快速關商店不可讓遊戲 BGM 永久暫停');
      assert.ok(bgm.getAudio().volume > 0.8, '快速關商店不可讓音量卡在 0');

      // 情境 3：商店開著時曲目自然 ended 不可偷切歌播放
      globalThis.document.dispatchEvent(new CustomEvent('nf-shop-open', { detail: { open: true, muted: false } }));
      const srcBefore = bgm.getAudio().src;
      bgm.getAudio().dispatchEvent(new Event('ended'));
      assert.equal(bgm.getAudio().src, srcBefore, '商店開啟期間 ended 不可切歌偷播');
      globalThis.document.dispatchEvent(new CustomEvent('nf-shop-open', { detail: { open: false, muted: false } }));
      await new Promise((r) => setTimeout(r, 20));
      if (pendingPlayResolve) { pendingPlayResolve(); pendingPlayResolve = null; }

      // 情境 3b：歌還在載入時又點了一下（手機點一下就會連來好幾個事件）、或商店開了又關，載好後一定要在播，不可以停住
      // 真的播放器一叫 play() 就算「播放中」（paused 當下變 false），不是等載好；上面的假播放器不是這樣，所以抓不到這種
      globalThis.Audio = class extends FakeAudio { play() { this.paused = false; return new Promise((ok) => { pendingPlayResolve = ok; }); } };
      for (const between of [(t) => t.start(true), () => { for (const open of [true, false]) globalThis.document.dispatchEvent(new CustomEvent('nf-shop-open', { detail: { open, muted: false } })); }]) {
        const tap = createPlaylistBgm({ tracks: ['/t3.mp3', '/t4.mp3'], baseVol: 1, fadeInMs: 20, fadeOutMs: 120 });
        const first = tap.start(true), loaded = pendingPlayResolve;
        between(tap);
        loaded();
        await first;
        await new Promise((r) => setTimeout(r, 160));
        assert.equal(tap.getAudio().paused, false, '載入途中又點一下，音樂不可以停住');
        assert.ok(tap.getAudio().volume > 0.8, '音量要回到正常');
        tap.setWanted(false);
        tap.pause(0);
      }
      globalThis.Audio = FakeAudio;
      pendingPlayResolve = null;

      // 情境 4：面對面安靜模式 setShopFxSilent(true) 擋住 BGM 與商店音樂
      setShopFxSilent(true);
      assert.equal(isShopFxSilent(), true);
      assert.equal(bgm.gate.blocked(), true);
      const evSilent = new CustomEvent('nf-shop-open', { detail: { open: true, muted: false } });
      globalThis.document.dispatchEvent(evSilent);
      assert.equal(evSilent.detail.muted, true, '面對面安靜模式開啟商店必須回報 muted=true');
      setShopFxSilent(false);
      globalThis.document.dispatchEvent(new CustomEvent('nf-shop-open', { detail: { open: false, muted: false } }));
      bgm.pause(0);

      // 情境 5：第 4 道防線（noteMe 真實派發 nf-account）與 M6 省用量（accountSyncSig 只有資料真變動才改）
      const origWin = globalThis.window;
      const winBus = new EventTarget();
      globalThis.window = {
        addEventListener: winBus.addEventListener.bind(winBus),
        removeEventListener: winBus.removeEventListener.bind(winBus),
        dispatchEvent: winBus.dispatchEvent.bind(winBus),
      };
      try {
        const { noteMe, accountSyncSig } = await import('../public/nf-ui.js');
        let fired = 0;
        let seenAcct = null;
        let localAcct = null;
        winBus.addEventListener('nf-account', () => { fired += 1; seenAcct = localAcct; });
        const ok = noteMe({ logged: true, name: '新玩家', coins: 500, avatar: { slug: 'a', v: 1 }, shop: { equipped: { title: 't1' } } });
        assert.equal(ok, true);
        localAcct = { logged: true, name: '新玩家', coins: 500, avatar: { slug: 'a', v: 1 }, shop: { equipped: { title: 't1' } } };
        await Promise.resolve();
        assert.equal(fired, 1, 'noteMe 必須透過 microtask 真實派發 nf-account');
        assert.equal(seenAcct?.name, '新玩家', '派發時呼叫端必須已寫完本地帳號變數');

        const sig1 = accountSyncSig(localAcct);
        assert.equal(accountSyncSig({ ...localAcct }), sig1, '沒改資料時摘要一致（不重送 sync_shop）');
        assert.notEqual(accountSyncSig({ ...localAcct, name: '改名了' }), sig1, '改名會觸發同步');
        assert.notEqual(accountSyncSig({ ...localAcct, shop: { equipped: { title: 't2' } } }), sig1, '換裝備會觸發同步');
        assert.notEqual(accountSyncSig({ ...localAcct, coins: 800 }), sig1, '金幣變動會觸發同步');
      } finally {
        globalThis.window = origWin;
      }
    } finally {
      globalThis.document = origDoc;
      globalThis.Audio = origAudio;
      globalThis.CustomEvent = origCE;
    }
  }

  console.log('PASS 商店 19 品項購買冪等、穿戴同步、改名併發防雙扣、救濟金終身一次、6 道具扣款、共用 BGM 狀態機與五專案共用檔案核對');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runShopTests().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
