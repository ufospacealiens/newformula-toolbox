// 等級、每日上限、並發原子性、突變檢查、大頭貼覆蓋與安全性測試
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { LEVELS, DAILY_CAP, POINTS, levelOf } from '../public/levels.js';
import { handleGame, awardMatchXp, sniffAvatarMime, AVATAR_MAX_BYTES, twDay } from '../lib/game-server.js';

const SCHEMA_GAME = fs.readFileSync(new URL('../schema/game.sql', import.meta.url), 'utf8');
const SCHEMA_MIG = fs.readFileSync(new URL('../schema/level-avatar.sql', import.meta.url), 'utf8');

/** 建立近似 Cloudflare D1 的本機 SQLite 模擬（支援序列化 batch 交易與非同步交錯） */
function createMockD1({ runMigration = false } = {}) {
  const sql = new DatabaseSync(':memory:');
  sql.exec(SCHEMA_GAME);
  if (runMigration) sql.exec(SCHEMA_MIG);
  let txChain = Promise.resolve();
  const stmt = (q, args = []) => ({
    q,
    args,
    bind: (...a) => stmt(q, a),
    first: async () => sql.prepare(q).get(...args) ?? null,
    all: async () => ({ results: sql.prepare(q).all(...args) }),
    run: async () => ({ meta: { changes: sql.prepare(q).run(...args).changes } }),
  });
  const db = {
    sql,
    prepare: (q) => stmt(q),
    batch: (list) => {
      const exec = txChain.then(async () => {
        // 微小延遲讓並發呼叫真正交錯排隊，驗證交易內計算不超發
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
  return db;
}

function seedPlayer(db, id, name = '測試玩家', coins = 1000) {
  db.sql.prepare('INSERT INTO players (id, name, coins, created_at) VALUES (?, ?, ?, ?)').run(id, name, coins, 1000);
}

function seedSession(db, playerId, token = 'a'.repeat(64), expiresAt = Date.now() + 86400e3) {
  const hash = crypto.createHash('sha256').update(token).digest('hex');
  db.sql.prepare('INSERT INTO sessions (token_hash, player_id, expires_at) VALUES (?, ?, ?)').run(hash, playerId, expiresAt);
  return `nf_game=${token}`;
}

/** 產生合法最小 WebP / JPEG 位元組供測試用 */
function makeWebp() {
  return Buffer.from('UklGRjgAAABXRUJQVlA4ICwAAACQAQCdASoQABAAAgA0JaACdLoAA5gA/vmTb/+QH/+QH/+QH/8gP+IXeyAwAA==', 'base64');
}

function makeJpeg() {
  return Buffer.from('/9j/4AAQSkZJRgABAgAAAQABAAD//gAPTGF2YzYzLjEuMTAwAP/bAEMACAQEBAQEBQUFBQUFBgYGBgYGBgYGBgYGBgcHBwgICAcHBwYGBwcICAgICQkJCAgICAkJCgoKDAwLCw4ODhERFP/EAEwAAQEAAAAAAAAAAAAAAAAAAAAGAQEBAAAAAAAAAAAAAAAAAAAGBxABAAAAAAAAAAAAAAAAAAAAABEBAAAAAAAAAAAAAAAAAAAAAP/AABEIABAAEAMBIgACEQADEQD/2gAMAwEAAhEDEQA/AIsATX9//9k=', 'base64');
}

/** 可重用的核心檢驗函式（正常版應全過；突變版應失敗） */
async function checkIdempotency(awardFn) {
  const db = createMockD1({ runMigration: true });
  seedPlayer(db, 'g:u1', '甲');
  seedPlayer(db, 'g:u2', '乙');
  const now = Date.parse('2026-12-10T05:00:00Z');
  const r1 = await awardFn(db, {
    matchKey: 'ww:match-same-1',
    game: 'werewolf',
    participantAccountIds: ['g:u1', 'g:u2'],
    recipientAccountIds: ['g:u1', 'g:u2'],
    now,
  });
  const r2 = await awardFn(db, {
    matchKey: 'ww:match-same-1',
    game: 'werewolf',
    participantAccountIds: ['g:u1', 'g:u2'],
    recipientAccountIds: ['g:u1', 'g:u2'],
    now: now + 5000,
  });
  assert.equal(r1.ok, true);
  assert.equal(r1.results['g:u1'].awarded, 25);
  assert.equal(r1.results['g:u1'].alreadyDone, false);
  assert.equal(r2.ok, true);
  assert.equal(r2.results['g:u1'].awarded, 0);
  assert.equal(r2.results['g:u1'].alreadyDone, true);
  const row = db.sql.prepare('SELECT points FROM player_levels WHERE player_id = ?').get('g:u1');
  assert.equal(row.points, 25, '同一局重送兩次，總分只能加一次');
  const logCount = db.sql.prepare('SELECT COUNT(*) n FROM xp_log WHERE match_key = ?').get('ww:match-same-1').n;
  assert.equal(logCount, 2, 'xp_log 每位玩家只記一筆');
}

async function checkDailyCap(awardFn) {
  const db = createMockD1({ runMigration: true });
  seedPlayer(db, 'g:cap1', '甲');
  seedPlayer(db, 'g:cap2', '乙');
  const beforeMidnight = Date.parse('2026-12-10T15:59:00Z'); // 台灣 2026-12-10 23:59
  const dayStr = twDay(beforeMidnight);
  assert.equal(dayStr, '2026-12-10');
  db.sql.prepare(
    'INSERT INTO player_levels (player_id, points, daily_day, daily_points, avatar_slug, avatar_v, updated_at) VALUES (?, 140, ?, 140, ?, 0, ?)'
  ).run('g:cap1', dayStr, 'slugcap1aaaaaaaa', beforeMidnight);

  // 140 分再玩狼人殺 (+25) 只能加 10 分到 150
  const r1 = await awardFn(db, {
    matchKey: 'ww:cap-1',
    game: 'werewolf',
    participantAccountIds: ['g:cap1', 'g:cap2'],
    recipientAccountIds: ['g:cap1', 'g:cap2'],
    now: beforeMidnight,
  });
  assert.equal(r1.ok, true);
  assert.equal(r1.results['g:cap1'].awarded, 10, '140 分再玩狼人殺只加 10');
  assert.equal(r1.results['g:cap1'].afterPoints, 150);
  assert.equal(r1.results['g:cap1'].dailyPoints, 150);

  // 同日再玩一場：0 分
  const r2 = await awardFn(db, {
    matchKey: 'cc:cap-2',
    game: 'chinese-chess',
    participantAccountIds: ['g:cap1', 'g:cap2'],
    recipientAccountIds: ['g:cap1', 'g:cap2'],
    now: beforeMidnight + 30_000,
  });
  assert.equal(r2.results['g:cap1'].awarded, 0, '同日達 150 上限後不再加分');
  assert.equal(r2.results['g:cap1'].afterPoints, 150);

  // 跨台灣時間午夜 (16:00:00Z = 00:00 TW) 歸零
  const afterMidnight = Date.parse('2026-12-10T16:00:00Z');
  assert.equal(twDay(afterMidnight), '2026-12-11');
  const r3 = await awardFn(db, {
    matchKey: 'ww:cap-3',
    game: 'werewolf',
    participantAccountIds: ['g:cap1', 'g:cap2'],
    recipientAccountIds: ['g:cap1', 'g:cap2'],
    now: afterMidnight,
  });
  assert.equal(r3.results['g:cap1'].awarded, 25, '跨台灣午夜歸零，完整拿到 25 分');
  assert.equal(r3.results['g:cap1'].afterPoints, 175);
  assert.equal(r3.results['g:cap1'].dailyPoints, 25);
}

async function checkOutOfOrderDays(award) {
  const db = createMockD1({ runMigration: true });
  seedPlayer(db, 'g:day-test');
  seedPlayer(db, 'g:day-other');
  const day1 = Date.parse('2026-12-10T15:59:00Z');
  const day2 = day1 + 120000;
  const grant = async (matchKey, now) => {
    const res = await award(db, {
      matchKey, game: 'werewolf', now,
      participantAccountIds: ['g:day-test', 'g:day-other'],
      recipientAccountIds: ['g:day-test'],
    });
    assert.equal(res.ok, true);
    return res.results['g:day-test'].awarded;
  };
  for (let n = 0; n < 6; n++) assert.equal(await grant('yesterday-' + n, day1), 25);
  for (let n = 0; n < 6; n++) assert.equal(await grant('today-' + n, day2), 25);
  assert.equal(await grant('late-old-round', day1), 0, 'a late retry still uses its original daily cap');
  assert.equal(await grant('next-today-round', day2), 0, 'a late retry cannot reset the next day');
  const row = db.sql.prepare('SELECT points, daily_day, daily_points FROM player_levels WHERE player_id = ?').get('g:day-test');
  assert.deepEqual([row.points, row.daily_day, row.daily_points], [300, twDay(day2), 150]);
}

export async function runLevelAvatarTests() {
  await checkOutOfOrderDays(awardMatchXp);
  // 1. 十個等級門檻：剛好到、少 1 分各測一次
  const expectedThresholds = [
    [1, 0, '路過看看'],
    [2, 60, '菜雞起飛'],
    [3, 200, '手感來了'],
    [4, 600, '桌上常客'],
    [5, 1400, '有兩把刷子'],
    [6, 2800, '老司機'],
    [7, 5000, '深藏不露'],
    [8, 8000, '這不是人吧'],
    [9, 12000, '神一般存在'],
    [10, 18000, '遊戲區傳說'],
  ];
  assert.equal(LEVELS.length, 10);
  for (const [lv, at, name] of expectedThresholds) {
    const exact = levelOf(at);
    assert.deepEqual([exact.lv, exact.name, exact.at], [lv, name, at], `LV.${lv} 門檻剛好到 (${at})`);
    if (lv > 1) {
      const below = levelOf(at - 1);
      assert.equal(below.lv, lv - 1, `LV.${lv} 門檻少 1 分 (${at - 1}) 應為 LV.${lv - 1}`);
    }
  }
  assert.equal(levelOf(-50).lv, 1);
  assert.equal(levelOf(999999).lv, 10);
  assert.equal(levelOf(999999).next, null);
  assert.equal(DAILY_CAP, 150);
  assert.deepEqual(POINTS, { 'liar-dice': 2, 'texas-holdem': 2, 'chinese-chess': 12, werewolf: 25, avalon: 25 });

  // 2. 每日上限 & 跨台灣午夜歸零
  await checkDailyCap(awardMatchXp);

  // 3. 同一局重複送兩次只給一次
  await checkIdempotency(awardMatchXp);

  // 4. 同時在兩款遊戲結束，不超過每日 150 上限
  {
    const db = createMockD1({ runMigration: true });
    seedPlayer(db, 'g:conc1', '並發甲');
    seedPlayer(db, 'g:conc2', '並發乙');
    seedPlayer(db, 'g:conc3', '並發丙');
    const now = Date.parse('2026-12-10T10:00:00Z');
    db.sql.prepare(
      'INSERT INTO player_levels (player_id, points, daily_day, daily_points, avatar_slug, avatar_v, updated_at) VALUES (?, 135, ?, 135, ?, 0, ?)'
    ).run('g:conc1', twDay(now), 'slugconc1aaaaaaa', now);

    const [rWw, rCc] = await Promise.all([
      awardMatchXp(db, {
        matchKey: 'ww:concurrent-1',
        game: 'werewolf',
        participantAccountIds: ['g:conc1', 'g:conc2'],
        recipientAccountIds: ['g:conc1', 'g:conc2'],
        now,
      }),
      awardMatchXp(db, {
        matchKey: 'cc:concurrent-1',
        game: 'chinese-chess',
        participantAccountIds: ['g:conc1', 'g:conc3'],
        recipientAccountIds: ['g:conc1', 'g:conc3'],
        now,
      }),
    ]);
    assert.equal(rWw.ok, true);
    assert.equal(rCc.ok, true);
    const totalAwarded = (rWw.results['g:conc1']?.awarded || 0) + (rCc.results['g:conc1']?.awarded || 0);
    assert.equal(totalAwarded, 15, '兩款遊戲同時結束，總共只能補滿剩餘 15 分');
    const finalRow = db.sql.prepare('SELECT points, daily_points FROM player_levels WHERE player_id = ?').get('g:conc1');
    assert.deepEqual([finalRow.points, finalRow.daily_points], [150, 150]);
  }

  // 5. 防刷分：少於 2 個不同登入真人（單人、同帳號重複、空名單）都不給分
  {
    const db = createMockD1({ runMigration: true });
    seedPlayer(db, 'g:solo', '單人');
    const now = Date.parse('2026-12-10T10:00:00Z');
    const rSolo = await awardMatchXp(db, {
      matchKey: 'ww:solo',
      game: 'werewolf',
      participantAccountIds: ['g:solo'],
      recipientAccountIds: ['g:solo'],
      now,
    });
    assert.equal(rSolo.skipped, 'need-two-humans');
    const rDup = await awardMatchXp(db, {
      matchKey: 'ww:same-acc',
      game: 'werewolf',
      participantAccountIds: ['g:solo', 'g:solo'],
      recipientAccountIds: ['g:solo'],
      now,
    });
    assert.equal(rDup.skipped, 'need-two-humans');
    assert.equal(db.sql.prepare('SELECT COUNT(*) n FROM xp_log').get().n, 0);
  }

  // 6. 突變測試：故意把「同一局只給一次」和「每日上限」改壞，測試必須會失敗
  {
    const rawSrc = fs.readFileSync(new URL('../lib/game-server.js', import.meta.url), 'utf8');
    const levelsHref = new URL('../public/levels.js', import.meta.url).href;
    const shopItemsHref = new URL('../public/shop-items.js', import.meta.url).href;
    const baseSrc = rawSrc
      .replace("'../public/levels.js'", JSON.stringify(levelsHref))
      .replace("'../public/shop-items.js'", JSON.stringify(shopItemsHref));

    const importMutant = async (mutatedSource, label) => {
      const tmpFile = path.join(os.tmpdir(), `nf-mutant-${label}-${process.pid}-${Date.now()}.mjs`);
      fs.writeFileSync(tmpFile, mutatedSource, 'utf8');
      try {
        return await import(pathToFileURL(tmpFile).href);
      } finally {
        try { fs.unlinkSync(tmpFile); } catch { /* ignore */ }
      }
    };

    // 6a. 改壞「同一局只給一次」：把 match_key 變成每次隨機（繞過主鍵防重）
    const brokenIdemSrc = baseSrc.replace(
      '.bind(String(matchKey), game, rawPoints, DAILY_CAP, today, now, accountId, dayStart, dayStart + 864e5)',
      '.bind(String(matchKey) + "-" + Math.random(), game, rawPoints, DAILY_CAP, today, now, accountId, dayStart, dayStart + 864e5)'
    );
    assert.ok(brokenIdemSrc !== baseSrc, '突變模板（防重）必須確實改到程式碼');
    const mutIdem = await importMutant(brokenIdemSrc, 'idem');
    let idemFailed = false;
    try {
      await checkIdempotency(mutIdem.awardMatchXp);
    } catch {
      idemFailed = true;
    }
    assert.equal(idemFailed, true, '把「同一局只給一次」改壞時，測試必須失敗');

    const brokenDaySrc = baseSrc.replace('SELECT SUM(awarded) FROM xp_log', 'SELECT SUM(awarded) * 0 FROM xp_log');
    assert.ok(brokenDaySrc !== baseSrc);
    const mutDay = await importMutant(brokenDaySrc, 'late-midnight');
    await assert.rejects(() => checkOutOfOrderDays(mutDay.awardMatchXp), /late retry/);

    // 6b. 改壞「每日上限」：把 MIN(?3, MAX(0, ?4 - ...)) 改成直接給滿 ?3
    const brokenCapSrc = baseSrc.replace(
      'rawPoints, DAILY_CAP, today',
      'rawPoints, DAILY_CAP + 1000, today'
    );
    assert.ok(brokenCapSrc !== baseSrc, '突變模板（每日上限）必須確實改到程式碼');
    const mutCap = await importMutant(brokenCapSrc, 'cap');
    let capFailed = false;
    try {
      await checkDailyCap(mutCap.awardMatchXp);
    } catch {
      capFailed = true;
    }
    assert.equal(capFailed, true, '把「每日上限」改壞時，測試必須失敗');
  }

  // 7. 大頭貼上傳、覆蓋（資料庫只有一張）、拒絕假圖/SVG/太大/跨站、不洩漏 players.id
  {
    const db = createMockD1({ runMigration: true });
    const now = Date.parse('2026-12-10T10:00:00Z');
    const secretPlayerId = 'g:987654321098765';
    seedPlayer(db, secretPlayerId, '大頭貼測試');
    const cookie = seedSession(db, secretPlayerId, 'b'.repeat(64), now + 86400e3);
    const SITE = 'https://newformula.pages.dev';
    const env = { GAME_DB: db, GOOGLE_CLIENT_ID: 'cid' };
    const call = (p, init = {}) => handleGame(new Request(SITE + '/api/game/' + p, init), env, p.split('?')[0], now);

    // 查 /api/game/me 不得出現 players.id
    const me0Res = await call('me', { headers: { Cookie: cookie } });
    const me0Text = await me0Res.text();
    assert.equal(me0Text.includes(secretPlayerId), false, '/api/game/me 不可洩漏玩家編號');
    const me0 = JSON.parse(me0Text);
    assert.equal(me0.level.lv, 1);
    assert.equal(me0.avatar.v, 0);
    assert.equal(me0.avatar.slug, '');
    assert.equal(db.sql.prepare('SELECT COUNT(*) n FROM player_levels').get().n, 0);

    // 上傳第 1 張合法 WebP
    const webp1 = new Uint8Array(makeWebp());
    const up1 = await call('avatar', {
      method: 'POST',
      headers: { Cookie: cookie, Origin: SITE, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'image/webp' },
      body: webp1,
    });
    assert.equal(up1.status, 200);
    const d1 = await up1.json();
    assert.equal(d1.avatar.v, 1);
    assert.match(d1.avatar.slug, /^[0-9a-f]{16}$/);
    assert.ok(!JSON.stringify(d1).includes(secretPlayerId));
    assert.equal(d1.avatar.url, `/api/game/avatar/${d1.avatar.slug}?v=1`);

    // 讀取圖片與安全標頭
    const img1 = await call(`avatar/${d1.avatar.slug}?v=1`);
    assert.equal(img1.status, 200);
    assert.equal(img1.headers.get('Content-Type'), 'image/webp');
    assert.equal(img1.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.match(img1.headers.get('Content-Security-Policy') || '', /default-src 'none'/);
    assert.equal(img1.headers.get('Cross-Origin-Resource-Policy'), 'same-origin');
    assert.match(img1.headers.get('Cache-Control') || '', /immutable/);
    assert.deepEqual(new Uint8Array(await img1.arrayBuffer()), webp1);

    // 換第 2 張合法 JPEG：覆蓋舊檔，資料庫裡那個人只有 1 筆
    const location = Buffer.from('Exif\0\0synthetic-GPS-location');
    const metadata = Buffer.from([0xff, 0xe1, 0, location.length + 2]);
    const jpg = makeJpeg();
    const jpg2 = Buffer.concat([jpg.subarray(0, 2), metadata, location, jpg.subarray(2)]);
    const up2 = await call('avatar', {
      method: 'POST',
      headers: { Cookie: cookie, Origin: SITE, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'image/jpeg' },
      body: jpg2,
    });
    assert.equal(up2.status, 200);
    const d2 = await up2.json();
    assert.equal(d2.avatar.v, 2);
    assert.equal(db.sql.prepare('SELECT COUNT(*) n FROM player_avatars WHERE player_id = ?').get(secretPlayerId).n, 1, '換兩次照片，資料庫裡那個人只有一張');
    const img2 = await call(`avatar/${d1.avatar.slug}?v=2`);
    assert.equal(img2.headers.get('Content-Type'), 'image/jpeg');
    const savedPhoto = new Uint8Array(await img2.arrayBuffer());
    assert.equal(Buffer.from(savedPhoto).includes(location), false);
    assert.equal(sniffAvatarMime(savedPhoto), 'image/jpeg');
    assert.equal((await call('avatar/' + d1.avatar.slug + '?v=1')).headers.get('Cache-Control'), 'no-store');

    // 攻擊／壞檔：假圖片、SVG、PNG、超過 60KB、跨站、未登入 -> 全數擋下，舊照片還在
    const badUploads = [
      ['fake text', new TextEncoder().encode('not an image at all'), 400],
      ['svg', new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'), 400],
      ['png', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 0, 0, 0, 0]), 400],
      ['too large', new Uint8Array(AVATAR_MAX_BYTES + 100), 413],
    ];
    for (const [label, payload, expectStatus] of badUploads) {
      const bad = await call('avatar', {
        method: 'POST',
        headers: { Cookie: cookie, Origin: SITE, 'Sec-Fetch-Site': 'same-origin' },
        body: payload,
      });
      assert.equal(bad.status, expectStatus, `應擋下 ${label}`);
    }
    // 跨站 Origin / Sec-Fetch-Site 擋下
    assert.equal((await call('avatar', {
      method: 'POST',
      headers: { Cookie: cookie, Origin: 'https://evil.test' },
      body: webp1,
    })).status, 403);
    assert.equal((await call('avatar', {
      method: 'POST',
      headers: { Cookie: cookie, 'Sec-Fetch-Site': 'cross-site' },
      body: webp1,
    })).status, 403);
    assert.equal((await call('avatar', {
      method: 'POST', headers: { Cookie: cookie }, body: webp1,
    })).status, 403);
    const preview = new Request('https://v1.newformula.pages.dev/api/game/avatar', {
      method: 'POST', headers: { Cookie: cookie, Origin: 'https://v1.newformula.pages.dev' }, body: webp1,
    });
    assert.equal((await handleGame(preview, env, 'avatar', now)).status, 403);
    assert.equal((await call('avatar', {
      method: 'POST', headers: { Cookie: cookie, Origin: SITE }, body: webp1.subarray(0, 20),
    })).status, 400);
    let stopped = false;
    const stream = new ReadableStream({
      pull(controller) { controller.enqueue(new Uint8Array(32768)); },
      cancel() { stopped = true; },
    });
    assert.equal((await call('avatar', {
      method: 'POST', headers: { Cookie: cookie, Origin: SITE }, body: stream, duplex: 'half',
    })).status, 413);
    assert.equal(stopped, true);
    // 未登入擋下
    assert.equal((await call('avatar', {
      method: 'POST',
      headers: { Origin: SITE },
      body: webp1,
    })).status, 401);

    // 確認舊照片完好無缺且版本號維持 2
    const stillImg = await call(`avatar/${d1.avatar.slug}?v=2`);
    assert.equal(stillImg.status, 200);
    assert.deepEqual(new Uint8Array(await stillImg.arrayBuffer()), savedPhoto, '被擋下後舊照片必須還在');
    assert.equal(db.sql.prepare('SELECT avatar_v FROM player_levels WHERE player_id = ?').get(secretPlayerId).avatar_v, 2);

    const simultaneous = await Promise.all([webp1, jpg2].map(async (body) => {
      const response = await call('avatar', { method: 'POST', headers: { Cookie: cookie, Origin: SITE }, body });
      assert.equal(response.status, 200);
      return (await response.json()).avatar.v;
    }));
    assert.deepEqual(simultaneous.sort(), [3, 4]);
    assert.equal(db.sql.prepare('SELECT avatar_v FROM player_levels WHERE player_id = ?').get(secretPlayerId).avatar_v, 4);

    // A WebP with optional metadata keeps its pixels and drops the metadata chunk.
    const extended = Buffer.from([86, 80, 56, 88, 10, 0, 0, 0, 8, 0, 0, 0, 15, 0, 0, 15, 0, 0]);
    const exifHeader = Buffer.alloc(8);
    exifHeader.write('EXIF');
    exifHeader.writeUInt32LE(location.length, 4);
    const webpWithLocation = Buffer.concat([
      Buffer.from(webp1.subarray(0, 12)), extended, Buffer.from(webp1.subarray(12)),
      exifHeader, location, Buffer.alloc(location.length % 2),
    ]);
    webpWithLocation.writeUInt32LE(webpWithLocation.length - 8, 4);
    const webpUpload = await call('avatar', {
      method: 'POST', headers: { Cookie: cookie, Origin: SITE }, body: webpWithLocation,
    });
    assert.equal(webpUpload.status, 200);
    const cleanedUrl = (await webpUpload.json()).avatar.url;
    const cleanedResponse = await call(cleanedUrl.slice('/api/game/'.length));
    assert.equal(cleanedResponse.status, 200);
    const cleaned = Buffer.from(await cleanedResponse.arrayBuffer());
    assert.equal(sniffAvatarMime(cleaned), 'image/webp');
    assert.equal(cleaned.includes(location), false);
    assert.equal(cleaned[20] & 8, 0);

    // A missing migration must leave an existing session and wallet readable.
    db.sql.exec('DROP TABLE player_levels');
    const old = await (await call('me', { headers: { Cookie: cookie } })).json();
    assert.equal(old.logged, true);
    assert.equal(old.coins, 1000);
    assert.equal(old.level.lv, 1);
    assert.equal(db.sql.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name = 'player_levels'").get().n, 0);

    // sniffAvatarMime 邊界檢查
    assert.equal(sniffAvatarMime(makeWebp()), 'image/webp');
    assert.equal(sniffAvatarMime(makeJpeg()), 'image/jpeg');
    assert.equal(sniffAvatarMime(new Uint8Array([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x41, 0x56, 0x49, 0x20])), null); // AVI 不是 WebP
  }

  console.log('PASS 等級門檻、每日上限與跨午夜、防重冪等、雙遊戲並發、突變檢查、大頭貼覆蓋與安全驗證');
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await runLevelAvatarTests();
}
