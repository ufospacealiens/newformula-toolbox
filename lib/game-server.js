// 遊戲區帳號：Google 登入、金幣、每日禮包、救濟金、等級積分、大頭貼與共用商店（伺服器端）
// 網址：/api/game/…（functions/api/game/[[path]].js 轉到這裡；四款遊戲的 src/account.js 為同步複本）
// Cloudflare 上要設定（正式版和預覽版都要）：
//   D1 資料庫綁定，名稱 GAME_DB → 資料庫 newformula-game（表格見 schema/game.sql）
// Google 登入用的「用戶端 ID」寫在下面 CLIENT_ID（它本來就會出現在登入網址裡，不是密碼）。
// 不需要任何密碼或金鑰：Google 登入用「跳轉回來帶身分證明」的方式，伺服器用 Google 公開的鑰匙驗證。
//
// 規則（使用者 2026-11-26、2026-12-10、2026-12-16 決定）：
//   新帳號 1,000 金幣，所有遊戲共用；不能儲值、不能換錢、玩家之間不能送金幣或道具
//   每日禮包 7 天一輪，漏領不會重來；台灣時間半夜 12 點換日
//   救濟金每個帳號一輩子只能領一次（金幣不到 100 才出現，補到 500，領過不再出現）
//   改名：拿掉 7 天限制；每個帳號第一次改名免費，之後每次使用一張商店買的「改名卡」（5,000 金幣）
//   商店：名牌底色、登場動畫、稱號永久擁有，購買帶訂單編號冪等防重；我的收藏可免費穿脫切換
//   帳號只登一次：官網是「登入中心」，四款遊戲就在官網底下（/play/代號/，見 lib/play.js），登入直接共用；
//   在別的網址的（揪旅、預覽站、以前把遊戲自己的網址加到主畫面的人）才發一張 1 分鐘、只能用一次的通行證帶過去；
//   登入狀態 60 天，有回來就自動延長
//   等級與大頭貼：四款遊戲共用十個等級與每日 150 分上限（台灣時間換日），分數一律由伺服器寫入；
//   大頭貼僅存最新一張（<= 60KB，僅 WebP/JPEG），以隨機公開代號提供網址，絕不曝光玩家帳號編號。

import { LEVELS, DAILY_CAP, POINTS, levelOf } from '../public/levels.js';
import {
  RENAME_CARD_ID,
  EQUIP_CATEGORIES,
  SHOP_ITEMS,
  SHOP_ITEM_BY_ID,
  PROPS,
  PROP_BY_ID,
  PROP_COOLDOWN_MS,
  PROP_ROUND_LIMIT,
  validEquippedId,
  titleTextOf,
} from '../public/shop-items.js';

export {
  LEVELS,
  DAILY_CAP,
  POINTS,
  levelOf,
  RENAME_CARD_ID,
  EQUIP_CATEGORIES,
  SHOP_ITEMS,
  SHOP_ITEM_BY_ID,
  PROPS,
  PROP_BY_ID,
  PROP_COOLDOWN_MS,
  PROP_ROUND_LIMIT,
  validEquippedId,
  titleTextOf,
};
export const CLIENT_ID = '782901186509-l4g4a0p5l0kgrkbi9phphq7quju4h5cd.apps.googleusercontent.com'; // Google Cloud 專案 newformula-game 的「新配方官網」用戶端
export const START = 1000, RELIEF_BELOW = 100, RELIEF_TO = 500;
export const GIFTS = [100, 150, 200, 250, 300, 400, 1000];
export const RENAME_COOLDOWN_MS = 7 * 86400e3; // 共用名稱每 7 天可修改一次
export const NAME_MAX = 6; // 名字最多 6 個字：中文、英文、數字都算 1 個（2026-12-20 主意大師定，原本 12）
export const AVATAR_MAX_BYTES = 60 * 1024; // 大頭貼上限 60KB
const COOKIE = 'nf_game', OAUTH = 'nf_oauth', NEXT = 'nf_next', SESSION_DAYS = 60, RENEW_DAYS = 30, TICKET_MS = 60e3;
// 官網登入後可以帶著登入進去的遊戲（通行證只會發給這些網址）
export const GAMES = {
  'avalon': 'https://avalon.gametime-library-f5948618.workers.dev',
  'avalon-preview': 'https://avalon-preview.gametime-library-f5948618.workers.dev',
  'liar-dice': 'https://liar-dice.gametime-library-f5948618.workers.dev',
  'liar-dice-preview': 'https://liar-dice-preview.gametime-library-f5948618.workers.dev',
  'werewolf': 'https://werewolf.gametime-library-f5948618.workers.dev',
  'werewolf-preview': 'https://werewolf-preview.gametime-library-f5948618.workers.dev',
  'chinese-chess': 'https://chinese-chess.gametime-library-f5948618.workers.dev',
  'chinese-chess-preview': 'https://chinese-chess-preview.gametime-library-f5948618.workers.dev',
  'texas-holdem': 'https://texas-holdem.gametime-library-f5948618.workers.dev',
  'texas-holdem-preview': 'https://texas-holdem-preview.gametime-library-f5948618.workers.dev',
  'trip-planner': 'https://jotrip.pages.dev', // 揪旅：工具箱的網頁，只用帳號認人，不碰金幣
  'trip-planner-preview': 'https://preview.jotrip.pages.dev',
};
// 放在官網網址底下玩的遊戲：/play/代號/（2026-12-25 主意大師：主畫面只設一次，進任何遊戲都全螢幕）。新遊戲加在這裡就會有
export const PLAY = ['avalon', 'liar-dice', 'werewolf', 'chinese-chess', 'texas-holdem'];
const GOOGLE_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_CERTS = 'https://www.googleapis.com/oauth2/v3/certs';
const enc = new TextEncoder();

const json = (data, status = 200, cookies = []) => {
  const h = new Headers({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  for (const c of cookies) h.append('Set-Cookie', c);
  return new Response(JSON.stringify(data), { status, headers: h });
};
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const randomHex = (bytes) => hex(crypto.getRandomValues(new Uint8Array(bytes)));
const sha = async (text) => hex(await crypto.subtle.digest('SHA-256', enc.encode(text)));
const readCookie = (request, name) => (request.headers.get('Cookie') || '').match(new RegExp('(?:^|;\\s*)' + name + '=([^;]*)'))?.[1] || '';
const sessionCookie = (token, maxAge) => `${COOKIE}=${token}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
const clearOauth = `${OAUTH}=; Path=/api/game; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;
// 只有在自己電腦上測試時，才可以把 Google 換成假的
const isLocal = (url) => url.hostname === 'localhost' || url.hostname === '127.0.0.1';
export function gameTarget(key, url, env) {
  if (isLocal(url) && env.GAME_TARGETS) {
    try { const t = JSON.parse(env.GAME_TARGETS)[key]; if (t) return t; } catch { /* 測試設定寫錯就用正式的 */ }
  }
  return Object.hasOwn(GAMES, key) ? GAMES[key] : '';
}
const roomOf = (r) => (/^(?:\d{4}|\d{6})$/.test(r || '') ? r : '');
const clearNext = `${NEXT}=; Path=/api/game; Max-Age=0; HttpOnly; Secure; SameSite=Lax`;
const go = (location, cookies = []) => {
  const h = new Headers({ Location: location, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  for (const c of cookies) h.append('Set-Cookie', c);
  return new Response(null, { status: 302, headers: h });
};

// 聊天大廳的通行證：聊天服務（newformula-chat）在另一個網址，看不到這裡的登入，所以由官網或遊戲發通行證帶過去。
// 和遊戲的共用同一張 tickets 表，但前面多加了用途：聊天的不能拿去登入遊戲，遊戲的也不能拿來進聊天。
const CHAT_TTL = { chat: 60e3, 'chat-admin': 60e3, 'chat-peek': 7 * 86400e3 };
export async function issueChatPass(db, kind, playerId, now = Date.now()) {
  if (!Object.hasOwn(CHAT_TTL, kind)) throw new Error('kind');
  const token = randomHex(32);
  await db.batch([
    db.prepare('DELETE FROM tickets WHERE expires_at < ?1').bind(now),
    db.prepare('INSERT INTO tickets (token_hash, player_id, expires_at) VALUES (?1, ?2, ?3)').bind(await sha(`${kind}:${token}`), playerId, now + CHAT_TTL[kind]),
  ]);
  return { t: token, until: now + CHAT_TTL[kind] };
}

// 台灣日期（UTC+8）
export const twDay = (ms) => new Date(ms + 8 * 3600e3).toISOString().slice(0, 10);

// 看不見的字：留著的話，可以取一個看起來跟別人一模一樣的名字
const INVISIBLE = /[\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b\u200c\u200e\u200f\u202a-\u202e\u2060-\u206f\u2800\u3164\ufe00-\ufe0e\ufeff\uffa0\u{e0000}-\u{e0fff}]/gu;

export function cleanRenameInput(s) {
  const name = String(s || '').normalize('NFKC').replace(INVISIBLE, '').replace(/[\u0000-\u001f\u007f<>&"'`]/g, '').replace(/\s+/g, ' ').trim();
  return [...name].slice(0, NAME_MAX).join('');
}

export function validateRenameInput(raw) {
  const str = String(raw ?? '');
  if (/[\u0000-\u001f\u007f<>&"'`]/.test(str)) {
    return { ok: false, error: 'invalid' };
  }
  const normalized = str.normalize('NFKC').replace(INVISIBLE, '').replace(/\s+/g, ' ').trim();
  if (!normalized) {
    return { ok: false, error: 'empty' };
  }
  if (isReservedName(normalized)) return { ok: false, error: 'reserved' };
  // 超過 6 個字直接切掉，不加「…」（2026-12-20 主意大師定）
  return { ok: true, name: [...normalized].slice(0, NAME_MAX).join('').trim() };
}

export function cleanName(s) {
  return cleanRenameInput(s) || '玩家';
}

// 會讓人以為是管理員的字，誰都不能取
const isReservedName = (name) => /管理[員员]|版主|站[長长]|官方|客服|系[統统]|admin/i.test(String(name).replace(/[\s\p{P}\p{S}]+/gu, ''));

// 名字全站不能重複（2026-12-22 主意大師：「這個名字有人取過了」）。大小寫、空格、表情符號後面看不見的字都不算不同；
// 以前留下來的長名字，別人看到的只有前 6 個字，所以也只比前 6 個字
const nameKey = (x) => `lower(replace(replace(replace(substr(${x}, 1, ${NAME_MAX}), ' ', ''), char(65039), ''), char(8205), ''))`;
const usedByOther = (name, id) => `EXISTS (SELECT 1 FROM players o WHERE o.id <> ${id} AND ${nameKey('o.name')} = ${nameKey(name)})`;
// 寫進資料庫的那一刻再檢查一次：被別人搶先就變 NULL，整筆退回（金幣、免費次數、改名卡都不會扣）
const nameOrNull = (name, id) => `CASE WHEN ${usedByOther(name, id)} THEN NULL ELSE ${name} END`;
export async function nameTaken(db, name, id) {
  return Boolean((await db.prepare(`SELECT ${usedByOther('?1', '?2')} AS y`).bind(name, id).first())?.y);
}
// 第一次登入：Google 上的名字已經有人用了，就在後面加數字（小明 → 小明2）
export async function firstFreeName(db, wanted, id) {
  const base = isReservedName(wanted) ? '玩家' : wanted;
  const list = [base, ...Array.from({ length: 98 }, (_, i) => i + 2), ...Array.from({ length: 20 }, () => 1000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 9000))]
    .map((x) => (x === base ? base : [...base].slice(0, NAME_MAX - String(x).length).join('').trimEnd() + x));
  const row = await db.prepare(`SELECT value AS name FROM json_each(?1) WHERE NOT ${usedByOther('value', '?2')} ORDER BY key LIMIT 1`).bind(JSON.stringify(list), id).first();
  return row?.name || list.at(-1);
}

// 房間 WebSocket 升級時統一帶入登入帳號、等級大頭貼與穿戴商品標頭（先清掉玩家偽造的同名標頭）
export function applyWsAccountHeaders(headers, me, fallbackName = '玩家') {
  headers.delete('X-NF-Account');
  headers.delete('X-NF-Account-Name');
  headers.delete('X-NF-Account-Lv');
  headers.delete('X-NF-Account-Avatar');
  headers.delete('X-NF-Account-AvatarV');
  headers.delete('X-NF-Account-Nameplate');
  headers.delete('X-NF-Account-Entrance');
  headers.delete('X-NF-Account-Title');
  if (!me) return headers;
  headers.set('X-NF-Account', me.id);
  const displayName = me.name || fallbackName;
  if (displayName) headers.set('X-NF-Account-Name', encodeURIComponent(displayName));
  headers.set('X-NF-Account-Lv', String(levelOf(me.points || 0).lv));
  if (me.avatar_slug) headers.set('X-NF-Account-Avatar', String(me.avatar_slug));
  headers.set('X-NF-Account-AvatarV', String(Number(me.avatar_v) || 0));
  const np = validEquippedId('nameplate', me.eq_nameplate);
  const ent = validEquippedId('entrance', me.eq_entrance);
  const tt = validEquippedId('title', me.eq_title);
  if (np) headers.set('X-NF-Account-Nameplate', np);
  if (ent) headers.set('X-NF-Account-Entrance', ent);
  if (tt) headers.set('X-NF-Account-Title', tt);
  return headers;
}

export function parseWsShopHeaders(headers) {
  return {
    nameplate: validEquippedId('nameplate', headers.get('X-NF-Account-Nameplate')),
    entrance: validEquippedId('entrance', headers.get('X-NF-Account-Entrance')),
    title: validEquippedId('title', headers.get('X-NF-Account-Title')),
  };
}

// 檢驗圖片檔頭（只收真正的 WebP 或 JPEG，絕不收 SVG 或假圖片）
export function sniffAvatarMime(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 12 || bytes.length > AVATAR_MAX_BYTES) return null;
  if (bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
    && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50) {
    return 'image/webp';
  }
  if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) {
    return 'image/jpeg';
  }
  return null;
}

function originForUpload(request, url) {
  // The game servers and Pages previews share the database and only serve photos.
  if (url.origin !== 'https://newformula.pages.dev' && !isLocal(url)) return false;
  const site = request.headers.get('Sec-Fetch-Site');
  return (!site || site === 'same-origin')
    && (request.headers.get('Origin') === url.origin || site === 'same-origin');
}

async function readAvatarBody(request) {
  if (Number(request.headers.get('Content-Length')) > AVATAR_MAX_BYTES) {
    if (request.body) void request.body.cancel().catch(() => {});
    return null;
  }
  if (!request.body) return new Uint8Array(0);
  const input = request.body.getReader();
  const output = new Uint8Array(AVATAR_MAX_BYTES);
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await input.read();
      if (done) return output.subarray(0, length);
      if (value.length > AVATAR_MAX_BYTES - length) {
        void input.cancel().catch(() => {});
        return null;
      }
      output.set(value, length);
      length += value.length;
    }
  } finally {
    input.releaseLock();
  }
}

const imageSizeOk = (w, h) => w > 0 && h > 0 && w <= 256 && h <= 256;

function cleanWebp(bytes) {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const fourcc = (i) => String.fromCharCode(...bytes.subarray(i, i + 4));
  if (data.getUint32(4, true) !== bytes.length - 8) return null;
  const out = new Uint8Array(bytes.length);
  out.set(bytes.subarray(0, 12));
  let offset = 12, output = 12, image = false, alpha = false, canvas = null;
  while (offset + 8 <= bytes.length) {
    const kind = fourcc(offset), n = data.getUint32(offset + 4, true), p = offset + 8;
    const end = p + n + (n % 2);
    if (end > bytes.length) return null;
    let width, height;
    if (kind === 'VP8X' && offset === 12 && n === 10) {
      if (bytes[p] & 0xc3 || bytes[p + 1] || bytes[p + 2] || bytes[p + 3]) return null;
      width = 1 + (data.getUint32(p + 4, true) & 0xffffff);
      height = 1 + (data.getUint32(p + 6, true) >>> 8);
      if (!imageSizeOk(width, height)) return null;
      canvas = [width, height];
    } else if (kind === 'ALPH' && canvas && !alpha && !image && n > 1) {
      alpha = true;
    } else if (kind === 'VP8 ' && !image && n > 10) {
      if ((bytes[p] & 1) || bytes[p + 3] !== 0x9d || bytes[p + 4] !== 1 || bytes[p + 5] !== 0x2a) return null;
      width = data.getUint16(p + 6, true) & 0x3fff;
      height = data.getUint16(p + 8, true) & 0x3fff;
      image = true;
    } else if (kind === 'VP8L' && !image && !alpha && n > 5 && bytes[p] === 0x2f) {
      const bits = data.getUint32(p + 1, true);
      if (bits >>> 29) return null;
      width = (bits & 0x3fff) + 1;
      height = ((bits >>> 14) & 0x3fff) + 1;
      image = true;
    } else if (['EXIF', 'XMP ', 'ICCP'].includes(kind)) {
      offset = end;
      continue;
    } else {
      return null;
    }
    if (image && (!imageSizeOk(width, height) || (canvas && (width !== canvas[0] || height !== canvas[1])))) return null;
    out.set(bytes.subarray(offset, p + n), output);
    if (kind === 'VP8X') out[output + 8] &= 0x10; // preserve alpha, remove metadata flags
    output += end - offset;
    offset = end;
  }
  if (!image || offset !== bytes.length) return null;
  new DataView(out.buffer).setUint32(4, output - 8, true);
  return out.subarray(0, output);
}

function cleanJpeg(bytes) {
  const out = new Uint8Array(bytes.length);
  out.set(bytes.subarray(0, 2));
  let offset = 2, output = 2, frame = false, scan = false;
  while (offset + 1 < bytes.length && bytes[offset] === 0xff) {
    const start = offset++;
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === 0xd9) {
      if (!frame || !scan || offset !== bytes.length) return null;
      out.set([0xff, 0xd9], output);
      return out.subarray(0, output + 2);
    }
    const length = bytes[offset] * 256 + bytes[offset + 1];
    let end = offset + length;
    if (!(length >= 2 && end <= bytes.length)) return null;
    // APP and comment segments include EXIF, GPS, thumbnails and XMP.
    if ((marker >= 0xe0 && marker <= 0xef) || marker === 0xfe) {
      offset = end;
      continue;
    }
    if (marker === 0xc0 || marker === 0xc2) {
      const w = bytes[offset + 5] * 256 + bytes[offset + 6];
      const h = bytes[offset + 3] * 256 + bytes[offset + 4];
      const components = bytes[offset + 7];
      if (frame || length !== 8 + 3 * components || ![1, 3].includes(components)
        || bytes[offset + 2] !== 8 || !imageSizeOk(w, h)) return null;
      frame = true;
    } else if (marker === 0xda) {
      if (!frame || length < 8) return null;
      scan = true;
      const dataStart = end;
      while (end + 1 < bytes.length) {
        if (bytes[end++] !== 0xff) continue;
        const code = bytes[end];
        if (code === 0 || (code >= 0xd0 && code <= 0xd7)) {
          end++;
          continue;
        }
        end--;
        break;
      }
      if (end === dataStart) return null;
    } else if (![0xc4, 0xdb, 0xdd].includes(marker)) {
      return null;
    }
    out.set(bytes.subarray(start, end), output);
    output += end - start;
    offset = end;
  }
  return null;
}

function toBytes(raw) {
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  if (Array.isArray(raw)) return new Uint8Array(raw);
  return new Uint8Array(0);
}

// 給網頁看的狀態（絕不含任何玩家內部編號 id）
export function view(p, now) {
  const today = twDay(now), claimed = p.gift_day === today;
  const changedAt = Number(p.name_changed_at) || 0;
  // 名字上限改成 6 個字以前取的長名字：免費改一次、不用免費次數也不用改名卡
  const mustShorten = [...String(p.name || '')].length > NAME_MAX;
  const freeUsed = Boolean(Number(p.free_rename_used) || changedAt);
  const renameCards = Math.max(0, Number(p.rename_cards) || 0);
  const canChange = mustShorten || !freeUsed || renameCards > 0;
  const reliefUsed = Boolean(p.relief_day);
  const pts = Math.max(0, Number(p.points) || 0);
  const lvInfo = levelOf(pts);
  const dailyPoints = p.daily_day === today ? Math.max(0, Number(p.daily_points) || 0) : 0;
  const avatarSlug = String(p.avatar_slug || '');
  const avatarV = Math.max(0, Number(p.avatar_v) || 0);
  const owned = Array.isArray(p.owned_items) ? p.owned_items : [];
  const eqNameplate = validEquippedId('nameplate', p.eq_nameplate);
  const eqEntrance = validEquippedId('entrance', p.eq_entrance);
  const eqTitle = validEquippedId('title', p.eq_title);
  return {
    name: p.name, coins: p.coins, today,
    gift: { pos: p.gift_pos, count: p.gift_count, claimed, amounts: GIFTS },
    relief: {
      available: !p.holdings_busy && p.coins + (p.held_coins || 0) < RELIEF_BELOW && !reliefUsed,
      used: reliefUsed,
      usedToday: p.relief_day === today,
      below: RELIEF_BELOW,
      to: RELIEF_TO,
    },
    rename: {
      canChange,
      freeAvailable: !freeUsed,
      freeUsed,
      cards: renameCards,
      changedAt: changedAt || null,
      mustShorten,
      maxLen: NAME_MAX,
    },
    shop: {
      owned,
      renameCards,
      equipped: {
        nameplate: eqNameplate,
        entrance: eqEntrance,
        title: eqTitle,
        titleText: titleTextOf(eqTitle),
      },
    },
    level: {
      lv: lvInfo.lv,
      name: lvInfo.name,
      points: pts,
      at: lvInfo.at,
      next: lvInfo.next,
      dailyPoints,
      dailyCap: DAILY_CAP,
    },
    avatar: {
      slug: avatarSlug,
      v: avatarV,
      url: avatarSlug && avatarV > 0 ? `/api/game/avatar/${avatarSlug}?v=${avatarV}` : '',
    },
  };
}

// ---------- Google 身分證明（ID token）驗證 ----------
const b64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));
const b64json = (s) => JSON.parse(new TextDecoder().decode(b64(s)));
let keyCache = { url: '', keys: [], until: 0 };
async function googleKeys(url, now, force) {
  if (!force && keyCache.url === url && keyCache.until > now) return keyCache.keys;
  const res = await fetch(url);
  if (!res.ok) throw new Error('certs ' + res.status);
  const age = Number((res.headers.get('Cache-Control') || '').match(/max-age=(\d+)/)?.[1] || 3600);
  keyCache = { url, keys: (await res.json()).keys || [], until: now + Math.min(age, 86400) * 1000 };
  return keyCache.keys;
}
export async function verifyGoogleIdToken(token, { clientId, nonce, now, certsUrl = GOOGLE_CERTS }) {
  const parts = String(token).split('.');
  if (parts.length !== 3) throw new Error('format');
  const header = b64json(parts[0]);
  if (header.alg !== 'RS256' || !header.kid) throw new Error('alg');
  let jwk = (await googleKeys(certsUrl, now)).find((k) => k.kid === header.kid);
  if (!jwk) jwk = (await googleKeys(certsUrl, now, true)).find((k) => k.kid === header.kid); // Google 換鑰匙了
  if (!jwk) throw new Error('kid');
  const key = await crypto.subtle.importKey('jwk', { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64(parts[2]), enc.encode(parts[0] + '.' + parts[1]));
  if (!ok) throw new Error('signature');
  const c = b64json(parts[1]);
  if (c.iss !== 'accounts.google.com' && c.iss !== 'https://accounts.google.com') throw new Error('iss');
  if (c.aud !== clientId) throw new Error('aud');
  if (!(c.exp * 1000 > now - 60e3)) throw new Error('exp');
  if (!nonce || c.nonce !== nonce) throw new Error('nonce');
  if (typeof c.sub !== 'string' || !/^[\w-]{1,64}$/.test(c.sub)) throw new Error('sub');
  return c;
}

// ---------- 資料庫：等級、大頭貼與商店資料表（只新增，不改動原本的表） ----------
export async function ensurePlayerLevel(db, playerId, now = Date.now()) {
  await db.prepare(
    'INSERT OR IGNORE INTO player_levels (player_id, points, daily_day, daily_points, avatar_slug, avatar_v, updated_at) VALUES (?1, 0, NULL, 0, ?2, 0, ?3)'
  ).bind(playerId, randomHex(8), now).run();
  return db.prepare('SELECT points, daily_day, daily_points, avatar_slug, avatar_v FROM player_levels WHERE player_id = ?1')
    .bind(playerId).first();
}

async function readPlayerLevel(db, playerId) {
  try {
    return await db.prepare(
      'SELECT points, daily_day, daily_points, avatar_slug, avatar_v FROM player_levels WHERE player_id = ?1'
    ).bind(playerId).first();
  } catch {
    // Profile data is optional for session validation and wallet access.
    return null;
  }
}

async function readPlayerShop(db, playerId) {
  try {
    const [st, itemsRes] = await Promise.all([
      db.prepare(
        'SELECT rename_cards, free_rename_used, eq_nameplate, eq_entrance, eq_title FROM player_shop WHERE player_id = ?1'
      ).bind(playerId).first(),
      db.prepare(
        'SELECT item_id FROM player_items WHERE player_id = ?1 ORDER BY bought_at ASC'
      ).bind(playerId).all(),
    ]);
    const owned = (itemsRes?.results || [])
      .map((r) => String(r.item_id || ''))
      .filter((id) => SHOP_ITEM_BY_ID[id] && !SHOP_ITEM_BY_ID[id].stackable);
    const ownedSet = new Set(owned);
    return {
      rename_cards: Math.max(0, Number(st?.rename_cards) || 0),
      free_rename_used: Number(st?.free_rename_used) ? 1 : 0,
      eq_nameplate: ownedSet.has(st?.eq_nameplate) ? validEquippedId('nameplate', st.eq_nameplate) : '',
      eq_entrance: ownedSet.has(st?.eq_entrance) ? validEquippedId('entrance', st.eq_entrance) : '',
      eq_title: ownedSet.has(st?.eq_title) ? validEquippedId('title', st.eq_title) : '',
      owned_items: owned,
    };
  } catch {
    // Shop tables are optional prior to remote migration; login and wallet keep working.
    return null;
  }
}

async function loadFullPlayer(db, playerId) {
  const p = await db.prepare('SELECT * FROM players WHERE id = ?1').bind(playerId).first();
  if (!p) return null;
  const [lv, shop] = await Promise.all([
    readPlayerLevel(db, playerId),
    readPlayerShop(db, playerId),
  ]);
  if (lv) Object.assign(p, lv);
  if (shop) Object.assign(p, shop);
  return p;
}

export async function getPlayerProfiles(db, accountIds, now = Date.now()) {
  const ids = [...new Set((accountIds || []).filter((id) => typeof id === 'string' && id.length > 0))];
  if (!db || !ids.length) return {};

  await db.batch(
    ids.map((id) =>
      db.prepare(
        'INSERT OR IGNORE INTO player_levels (player_id, points, daily_day, daily_points, avatar_slug, avatar_v, updated_at) VALUES (?1, 0, NULL, 0, ?2, 0, ?3)'
      ).bind(id, randomHex(8), now)
    )
  );
  const marks = ids.map((_, i) => '?' + (i + 1)).join(', ');
  const { results } = await db.prepare(
    `SELECT player_id, points, avatar_slug, avatar_v FROM player_levels WHERE player_id IN (${marks})`
  ).bind(...ids).all();
  let shopMap = {};
  try {
    const { results: shopRows } = await db.prepare(
      `SELECT player_id, eq_nameplate, eq_entrance, eq_title FROM player_shop WHERE player_id IN (${marks})`
    ).bind(...ids).all();
    shopMap = Object.fromEntries(shopRows.map((r) => [r.player_id, r]));
  } catch { /* 商店表尚未建立時略過 */ }
  const out = {};
  for (const r of results) {
    const pts = Math.max(0, Number(r.points) || 0);
    const info = levelOf(pts);
    const sh = shopMap[r.player_id] || {};
    out[r.player_id] = {
      lv: info.lv,
      name: info.name,
      points: pts,
      avatarSlug: String(r.avatar_slug || ''),
      avatarV: Math.max(0, Number(r.avatar_v) || 0),
      nameplate: validEquippedId('nameplate', sh.eq_nameplate),
      entrance: validEquippedId('entrance', sh.eq_entrance),
      title: validEquippedId('title', sh.eq_title),
    };
  }
  return out;
}

const errText = (err) => String(err?.message || err || '');
const isUniqueError = (err) => /UNIQUE constraint failed|PRIMARY KEY/i.test(errText(err));
const isNotNullError = (err) => /NOT NULL constraint failed/i.test(errText(err));
const isNoTableError = (err) => /no such table/i.test(errText(err));

/**
 * 遊戲房間內丟互動道具扣款（伺服器端檢查過規則後呼叫）：
 * 一次完成「檢查餘額 >= 道具價格 ＋ 寫 prop_ledger 防重 ＋ 扣 players.coins ＋ 寫 coin_log」。
 * 餘額不足時整筆回滾不扣錢。
 */
export async function chargePropThrow(db, {
  txId,
  accountId,
  game,
  propId,
  now = Date.now(),
}) {
  const prop = PROP_BY_ID[String(propId || '')];
  if (!prop) return { ok: false, code: 'invalid-prop', error: '找不到這個道具' };
  if (!accountId) return { ok: false, code: 'not-logged', error: '登入後才能丟道具' };
  if (!db || !txId) return { ok: false, code: 'no-db', error: '金幣資料庫尚未連線' };

  try {
    const prev = await db.prepare('SELECT price FROM prop_ledger WHERE tx_id = ?1').bind(String(txId)).first();
    if (prev) {
      const row = await db.prepare('SELECT coins FROM players WHERE id = ?1').bind(accountId).first();
      return { ok: true, alreadyDone: true, propId: prop.id, price: Number(prev.price ?? prop.price), coins: Number(row?.coins ?? 0) };
    }
    await db.batch([
      db.prepare(
        `INSERT INTO prop_ledger (tx_id, player_id, game, prop_id, price, at)
         VALUES (?1, ?2, ?3, ?4,
           (SELECT ?5 FROM players WHERE id = ?2 AND coins >= ?5),
           ?6)`
      ).bind(String(txId), accountId, String(game || 'game'), prop.id, prop.price, now),
      db.prepare(
        'UPDATE players SET coins = coins - ?1 WHERE id = ?2'
      ).bind(prop.price, accountId),
      db.prepare(
        `INSERT INTO coin_log (player_id, delta, balance, reason, at)
         SELECT id, ?1, coins, ?2, ?3 FROM players WHERE id = ?4`
      ).bind(-prop.price, `prop:${game}:${prop.id}:${txId}`, now, accountId),
    ]);
    const row = await db.prepare('SELECT coins FROM players WHERE id = ?1').bind(accountId).first();
    return { ok: true, propId: prop.id, price: prop.price, coins: Number(row?.coins ?? 0) };
  } catch (err) {
    const existing = await db.prepare('SELECT price FROM prop_ledger WHERE tx_id = ?1').bind(String(txId)).first().catch(() => null);
    if (existing || isUniqueError(err)) {
      const row = await db.prepare('SELECT coins FROM players WHERE id = ?1').bind(accountId).first().catch(() => null);
      return { ok: true, alreadyDone: true, propId: prop.id, price: Number(existing?.price ?? prop.price), coins: Number(row?.coins ?? 0) };
    }
    if (isNotNullError(err)) {
      const row = await db.prepare('SELECT coins FROM players WHERE id = ?1').bind(accountId).first().catch(() => null);
      return { ok: false, code: 'insufficient-coins', error: '金幣不夠', coins: Number(row?.coins ?? 0) };
    }
    return { ok: false, code: isNoTableError(err) ? 'not-ready' : 'db-error', error: '扣款失敗，請稍後再試' };
  }
}

/**
 * 伺服器端結算給分（網頁端不能自己呼叫）：
 * 1. 這一局至少要有兩位不同的已登入真人（participantAccountIds 去重 >= 2）才給分。
 * 2. 同一局＋同一玩家以 xp_log(match_key, player_id) 主鍵保證絕不重複給。
 * 3. 換日歸零、計算剩餘每日 150 上限、記 xp_log、更新 player_levels 全部在同一筆交易內原子完成。
 */
export async function awardMatchXp(db, {
  matchKey,
  game,
  participantAccountIds,
  recipientAccountIds,
  now = Date.now(),
}) {
  const rawPoints = POINTS[game];
  if (!rawPoints || !matchKey) return { ok: false, error: 'invalid-args', results: {} };
  if (!db) return { ok: false, error: 'no-db', results: {} };

  const participants = [...new Set((participantAccountIds || recipientAccountIds || []).filter((id) => typeof id === 'string' && id.length > 0))];
  if (participants.length < 2) {
    return { ok: true, skipped: 'need-two-humans', results: {} };
  }
  const partSet = new Set(participants);
  const recipients = [...new Set((recipientAccountIds || []).filter((id) => typeof id === 'string' && partSet.has(id)))];
  if (!recipients.length) {
    return { ok: true, skipped: 'no-recipients', results: {} };
  }

  const today = twDay(now);
  const dayStart = Date.parse(today + 'T00:00:00+08:00');
  const results = {};

  for (const accountId of recipients) {
    let alreadyDone = false;
    try {
      await db.batch([
        db.prepare(
          'INSERT OR IGNORE INTO player_levels (player_id, points, daily_day, daily_points, avatar_slug, avatar_v, updated_at) VALUES (?1, 0, NULL, 0, ?2, 0, ?3)'
        ).bind(accountId, randomHex(8), now),
        db.prepare(
          `INSERT INTO xp_log (match_key, player_id, game, awarded, day, at)
           SELECT ?1, player_id, ?2,
             MIN(?3, MAX(0, ?4 - CASE
               WHEN daily_day = ?5 THEN daily_points
               WHEN daily_day > ?5 THEN COALESCE((
                 SELECT SUM(awarded) FROM xp_log WHERE player_id = ?7 AND at >= ?8 AND at < ?9
               ), 0)
               ELSE 0 END)),
             ?5, ?6
           FROM player_levels WHERE player_id = ?7`
        ).bind(String(matchKey), game, rawPoints, DAILY_CAP, today, now, accountId, dayStart, dayStart + 864e5),
        db.prepare(
          `UPDATE player_levels
           SET points = points + (SELECT awarded FROM xp_log WHERE match_key = ?1 AND player_id = ?2),
               daily_points = CASE WHEN daily_day > ?3 THEN daily_points ELSE
                 CASE WHEN daily_day = ?3 THEN daily_points ELSE 0 END
                 + (SELECT awarded FROM xp_log WHERE match_key = ?1 AND player_id = ?2) END,
               daily_day = CASE WHEN daily_day > ?3 THEN daily_day ELSE ?3 END,
               updated_at = MAX(updated_at, ?4)
           WHERE player_id = ?2`
        ).bind(String(matchKey), accountId, today, now),
      ]);
    } catch (err) {
      if (isUniqueError(err)) {
        alreadyDone = true;
      } else {
        return { ok: false, error: errText(err), results };
      }
    }

    const row = await db.prepare(
      `SELECT pl.points, pl.daily_day, pl.daily_points, pl.avatar_slug, pl.avatar_v, xl.awarded
       FROM player_levels pl
       LEFT JOIN xp_log xl ON xl.player_id = pl.player_id AND xl.match_key = ?1
       WHERE pl.player_id = ?2`
    ).bind(String(matchKey), accountId).first();

    if (row) {
      const afterPoints = Math.max(0, Number(row.points) || 0);
      const awarded = alreadyDone ? 0 : Math.max(0, Number(row.awarded) || 0);
      const beforePoints = Math.max(0, afterPoints - awarded);
      const beforeLv = levelOf(beforePoints).lv;
      const afterLv = levelOf(afterPoints).lv;
      const dailyPoints = row.daily_day === today ? Math.max(0, Number(row.daily_points) || 0) : 0;
      results[accountId] = {
        awarded,
        beforePoints,
        afterPoints,
        beforeLv,
        afterLv,
        leveledUp: !alreadyDone && afterLv > beforeLv,
        dailyPoints,
        dailyCap: DAILY_CAP,
        avatarSlug: String(row.avatar_slug || ''),
        avatarV: Math.max(0, Number(row.avatar_v) || 0),
        alreadyDone,
      };
    }
  }

  return { ok: true, results };
}

// ---------- 資料庫 ----------
export async function currentPlayer(request, env, now) {
  const token = readCookie(request, COOKIE);
  if (!/^[0-9a-f]{64}$/.test(token)) return null;
  const p = await env.GAME_DB.prepare(
    `SELECT p.*, s.expires_at AS session_expires
     FROM sessions s JOIN players p ON p.id = s.player_id
     WHERE s.token_hash = ?1 AND s.expires_at > ?2`
  ).bind(await sha(token), now).first();
  if (!p) return null;
  const [lv, shop] = await Promise.all([
    readPlayerLevel(env.GAME_DB, p.id),
    readPlayerShop(env.GAME_DB, p.id),
  ]);
  if (lv) Object.assign(p, lv);
  if (shop) Object.assign(p, shop);
  return p;
}
// 開一個新的登入狀態（Google 登入或通行證），回傳要放進 Cookie 的隨機碼
async function startSession(db, id, now) {
  const token = randomHex(32);
  await db.batch([
    db.prepare('DELETE FROM sessions WHERE player_id = ?1 AND expires_at < ?2').bind(id, now),
    db.prepare('INSERT INTO sessions (token_hash, player_id, expires_at) VALUES (?1, ?2, ?3)').bind(await sha(token), id, now + SESSION_DAYS * 864e5),
  ]);
  return token;
}
// ---------- 測試入口（使用者 2026-12-18 同意）：給 AI 測試員在預覽站測金幣、買東西、丟道具、救濟金 ----------
// 兩道鎖都要過才打得開：① Cloudflare 設定 TEST_MODE=on（只有預覽站有）；② 資料庫裡有 test_db_marker（只有測試資料庫 newformula-game-test 有）。
// 正式站兩樣都沒有，所以就算有人知道網址，也只會得到「找不到」。測試帳號一律是 t:1～t:20，不會碰到真人的 Google 帳號。
export const TEST_ACCOUNT = /^t:(?:[1-9]|1\d|20)$/;
export const TEST_COINS_MAX = 10_000_000;
// 測試對手（2026-12-20 主意大師同意）：測試員 11～20 專門當對手，坐進房號自己玩；金幣低於這個數字就先補滿
export const TEST_BOT_FIRST = 11, TEST_BOT_LAST = 20, TEST_BOT_COINS = 1_000_000;
const TEST_BOT_LOOKS = {
  nameplate: ['np_gold', 'np_neon', 'np_sakura', 'np_starry', 'np_flame', 'np_casino'],
  entrance: ['ent_carpet', 'ent_firework', 'ent_coinrain', 'ent_cardspin', 'ent_thunder', 'ent_wealthgod'],
  title: ['title_win_again', 'title_too_strong', 'title_serious_lose', 'title_destined', 'title_all_losers', 'title_never_afraid'],
};
export async function testModeOn(env) {
  if (String(env?.TEST_MODE || '') !== 'on' || !env?.GAME_DB) return false;
  try {
    return Boolean(await env.GAME_DB.prepare("SELECT 1 AS ok FROM test_db_marker WHERE name = 'newformula-game-test'").first());
  } catch {
    return false;
  }
}

// 測試按鈕頁（只有 testModeOn 才會被呼叫）。不用任何程式碼，只用表單按鈕，訊息只認固定代號，不把網址上的字直接印出來
const TEST_PANEL_MSG = {
  'login-ok': '已登入測試帳號', 'coins-ok': '金幣已設定', 'reset-ok': '已重來：救濟金、免費改名恢復成沒用過',
  'reset-all-ok': '已重來，並清掉買過的東西和穿戴', 'need-login': '請先登入測試帳號', 'bad-tester': '測試員號碼要 1～20', 'bad-coins': '金幣要是 0～10,000,000 的整數',
  'bot-ok': '測試對手已經坐下了，回到遊戲就看得到', 'bot-bad-code': '房號要是 4 碼或 6 碼數字', 'bot-no-room': '找不到這個房號的房間',
  'bot-no-human': '請先自己坐進那一桌，再叫測試對手', 'bot-playing': '這一局正在玩，等這局結束再叫', 'bot-full': '這桌已經坐滿了',
  'bot-none': '測試對手坐不進去（可能都已經在桌上，或這桌不收）',
};
function testPanel(tp, msg, hasRooms = false) {
  const isTester = Boolean(tp && TEST_ACCOUNT.test(tp.id));
  const who = isTester ? `${String(tp.name).replace(/[<>&"']/g, '')}（${tp.id}）・金幣 ${Number(tp.coins).toLocaleString('en-US')}` : tp ? '目前是一般帳號，請先登入測試員' : '還沒登入';
  const note = TEST_PANEL_MSG[msg] ? `<p class="msg">${TEST_PANEL_MSG[msg]}</p>` : '';
  const opts = Array.from({ length: 20 }, (_, k) => `<option value="${k + 1}"${isTester && tp.id === 't:' + (k + 1) ? ' selected' : ''}>測試員 ${k + 1}</option>`).join('');
  const botCounts = Array.from({ length: TEST_BOT_LAST - TEST_BOT_FIRST + 1 }, (_, k) => `<option value="${k + 1}">${k + 1} 位</option>`).join('');
  const botBox = hasRooms ? `<div class="box"><h2>4. 測試對手</h2><form method="post" action="/api/game/test/bot"><input name="code" inputmode="numeric" maxlength="6" placeholder="房號"><select name="count" aria-label="幾位">${botCounts}</select><button>叫測試對手進來</button></form><p class="sub">先用測試員 1～10 自己坐進那一桌，再輸入房號。測試對手是測試員 11～20，會自己玩，金幣桌真的扣錢、分錢；你離開後它們也會離座。</p></div>` : '';
  const quick = [0, 50, 99, 1000, 10000, 100000].map((c) => `<form method="post" action="/api/game/test/coins"><input type="hidden" name="coins" value="${c}"><button>${c.toLocaleString('en-US')}</button></form>`).join('');
  const html = `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>測試入口</title>
<style>body{font:16px/1.6 system-ui,'Microsoft JhengHei',sans-serif;background:#F3EFE6;color:#25231F;margin:0;padding:20px}main{max-width:520px;margin:auto}h1{font-size:22px;margin:0 0 4px}.sub{color:#645F55;margin:0 0 16px}.box{background:#fff;border:2px solid #C9C2B2;border-radius:10px;padding:14px 16px;margin:0 0 14px}.box h2{font-size:16px;margin:0 0 10px}form{display:inline-flex;gap:8px;margin:0 8px 8px 0;flex-wrap:wrap}button,select,input{font:inherit;min-height:42px;padding:0 14px;border-radius:8px;border:2px solid #25231F;background:#fff}button{background:#25231F;color:#fff;cursor:pointer}input{width:9em}.msg{background:#E3F1E0;border:2px solid #4E8A44;border-radius:8px;padding:8px 12px;margin:0 0 14px}.who{font-weight:700}a{color:#2F5D8C}</style></head>
<body><main><h1>測試入口</h1><p class="sub">只有預覽站＋測試資料庫才打得開；這裡的金幣和正式玩家完全分開。</p>${note}
<div class="box"><h2>目前</h2><p class="who">${who}</p><a href="/">回到遊戲</a></div>
<div class="box"><h2>1. 登入測試帳號</h2><form method="post" action="/api/game/test/login"><select name="tester">${opts}</select><button>登入</button></form><p class="sub">兩個瀏覽器（或一個用無痕視窗）選不同號碼，就能一起開金幣局。</p></div>
<div class="box"><h2>2. 設定金幣</h2>${quick}<form method="post" action="/api/game/test/coins"><input name="coins" inputmode="numeric" placeholder="自己輸入"><button>設定</button></form></div>
<div class="box"><h2>3. 重來</h2><form method="post" action="/api/game/test/reset"><button>救濟金、免費改名恢復</button></form><form method="post" action="/api/game/test/reset"><input type="hidden" name="items" value="1"><button>連買過的東西一起清掉</button></form></div>
${botBox}</main></body></html>`;
  return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'" } });
}

const log = (db, id, delta, balance, reason, now) =>
  db.prepare('INSERT INTO coin_log (player_id, delta, balance, reason, at) VALUES (?1, ?2, ?3, ?4, ?5)').bind(id, delta, balance, reason, now).run();

const HOLD_ELIGIBILITY_MS = 48 * 60 * 60 * 1000;

async function reliefWalletQuery(db) {
  const { results } = await db.prepare(`
    SELECT name FROM sqlite_schema WHERE type = 'table'
      AND name IN ('chess_ledger', 'werewolf_ledger', 'avalon_ledger', 'poker_holdings', 'liar_dice_holds', 'liar_dice_closures', 'wallet_hold_leases')
  `).all();
  const tables = new Set(results.map((row) => row.name));
  const hasLeases = tables.has('wallet_hold_leases');
  const recent = (game, id, fallback = 'NULL') => hasLeases
    ? `AND COALESCE((SELECT l.touched_at FROM wallet_hold_leases l WHERE l.game = '${game}' AND l.hold_id = ${id}), ${fallback}) > ?2`
    : '';
  const amounts = [];
  for (const ledger of ['chess_ledger', 'werewolf_ledger', 'avalon_ledger']) {
    if (!tables.has(ledger)) continue;
    amounts.push(`COALESCE((SELECT SUM(-e.delta) FROM ${ledger} e
      WHERE e.player_id = p.id AND e.action_type = 'entry'
        AND NOT EXISTS (SELECT 1 FROM ${ledger} f WHERE f.match_id = e.match_id AND
          (f.action_type = 'settled' OR (f.player_id = e.player_id AND f.action_type IN ('refund', 'payout'))))
        AND EXISTS (SELECT 1 FROM ${ledger} b WHERE b.match_id = e.match_id
          AND b.action_type IN ('holding', 'settling'))
        ${recent(ledger.slice(0, -7), 'e.match_id', 'e.at')}
      ), 0)`);
  }
  if (tables.has('liar_dice_holds') && tables.has('liar_dice_closures')) {
    amounts.push(`COALESCE((SELECT SUM(h.amount) FROM liar_dice_holds h
      WHERE h.player_id = p.id AND NOT EXISTS
        (SELECT 1 FROM liar_dice_closures c WHERE c.round_id = h.round_id)
        ${recent('dice', 'h.round_id')}), 0)`);
  }
  const busy = tables.has('poker_holdings')
    ? `EXISTS (SELECT 1 FROM poker_holdings h WHERE h.player_id = p.id AND h.closed = 0 AND h.in_hand = 1 ${recent('poker', 'h.holding_id')})`
    : '0';
  if (tables.has('poker_holdings')) {
    amounts.push(`COALESCE((SELECT SUM(h.amount) FROM poker_holdings h WHERE h.player_id = p.id AND h.closed = 0 ${recent('poker', 'h.holding_id')}), 0)`);
  }
  return `SELECT p.*, ${amounts.join(' + ') || '0'} AS held_coins, ${busy} AS holdings_busy
    FROM players p WHERE p.id = ?1 AND ?2 IS NOT NULL`;
}

async function reliefView(db, player, now) {
  if (player.coins >= RELIEF_BELOW || player.relief_day) return view(player, now);
  const query = await reliefWalletQuery(db);
  const holdings = await db.prepare(query).bind(player.id, now - HOLD_ELIGIBILITY_MS).first();
  return view({ ...player, ...holdings }, now);
}

export const COIN_PAUSE_MESSAGE = '金幣桌維護中，暫停開新局';
export const COIN_ROUND_OPEN_SQL = "EXISTS (SELECT 1 FROM game_controls WHERE name = 'pause_coin_rounds' AND enabled = 0)";

export async function coinRoundControl(db) {
  try {
    const row = await db?.prepare("SELECT enabled FROM game_controls WHERE name = 'pause_coin_rounds'").first();
    if (row?.enabled === 0 || row?.enabled === 1) return { ready: true, paused: row.enabled === 1 };
  } catch { /* 無法確認許可時，只有金幣新局停下 */ }
  return { ready: false, paused: true };
}

export async function coinRoundsPaused(db) {
  return (await coinRoundControl(db)).paused;
}

// ---------- 遊戲區總開關（2026-12-23 主意大師）----------
// 關掉時四款遊戲和聊天大廳都不能用；登入、金幣、禮包、商店照常。開關由聊天大廳伺服器寫（newformula-chat 的 setZone），
// 沒有這一列＝開放。讀不到時當作開放，免得資料庫一時不通就把大家擋在外面
export const ZONE_CLOSED_MESSAGE = '遊戲區目前關閉中';
export async function zoneClosed(db) {
  try {
    const row = await db?.prepare("SELECT enabled FROM game_controls WHERE name = 'zone_closed'").first();
    return row?.enabled === 1;
  } catch { return false; }
}

export async function handleGame(request, env, path, now = Date.now()) {
  const url = new URL(request.url), method = request.method;
  const clientId = String(env.GOOGLE_CLIENT_ID || CLIENT_ID).trim();
  const ready = Boolean(env.GAME_DB && clientId);
  const db = env.GAME_DB;
  if (path === 'coin-maintenance' && method === 'GET') {
    const status = await coinRoundControl(db);
    return json(status, status.ready ? 200 : 503);
  }

  if (method === 'POST') {
    // 只接受從自己網站送出的要求
    const origin = request.headers.get('Origin');
    if (origin && origin !== url.origin) return json({ error: 'origin' }, 403);
    const fetchSite = request.headers.get('Sec-Fetch-Site');
    if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') return json({ error: 'origin' }, 403);
  }

  // 公開讀取大頭貼（透過隨機公開代號，不含任何玩家編號；官網與四款遊戲皆同源提供）
  const avMatch = path.match(/^avatar\/([0-9a-f]{12,32})$/);
  if (avMatch && method === 'GET') {
    if (!db) return new Response(null, { status: 404 });

    const row = await db.prepare('SELECT mime, data, version FROM player_avatars WHERE slug = ?1').bind(avMatch[1]).first().catch(() => null);
    if (!row || !row.data) return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
    const bytes = toBytes(row.data);
    const mime = sniffAvatarMime(bytes);
    if (!mime) return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } });
    const version = url.searchParams.get('v');
    return new Response(bytes, {
      status: 200,
      headers: {
        'Content-Type': mime,
        'Cache-Control': version === String(row.version) ? 'public, max-age=31536000, immutable' : 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'Cross-Origin-Resource-Policy': 'same-origin',
      },
    });
  }

  if (path === 'me' && method === 'GET') {
    if (!ready) return json({ ready: false, logged: false });
    const p = await currentPlayer(request, env, now);
    if (!p) return json({ ready: true, logged: false });
    // 有回來就自動延長：剩不到 30 天時，重新算 60 天
    const cookies = [];
    if (p.session_expires - now < RENEW_DAYS * 864e5) {
      const token = readCookie(request, COOKIE);
      await db.prepare('UPDATE sessions SET expires_at = ?1 WHERE token_hash = ?2').bind(now + SESSION_DAYS * 864e5, await sha(token)).run();
      cookies.push(sessionCookie(token, SESSION_DAYS * 86400));
    }
    return json({ ready: true, logged: true, ...await reliefView(db, p, now) }, 200, cookies);
  }
  if (!ready) return json({ error: 'not-ready' }, 503);

  // 測試入口：預覽站＋測試資料庫才有，其餘一律當作不存在
  if (path.startsWith('test/')) {
    if (!(await testModeOn(env))) return json({ error: 'not-found' }, 404);
    // 按鈕頁送來的是表單，主控台送來的是 JSON；表單做完就回到按鈕頁
    const viaForm = /application\/x-www-form-urlencoded/i.test(request.headers.get('Content-Type') || '');
    const body = method !== 'POST' ? {} : viaForm ? Object.fromEntries(await request.formData().catch(() => new FormData())) : await request.json().catch(() => ({}));
    const fresh = async (id) => reliefView(db, { ...(await db.prepare('SELECT * FROM players WHERE id = ?1').bind(id).first()), ...((await readPlayerLevel(db, id)) || {}) }, now);
    const reply = (msg, data, status = 200, cookies = []) => (viaForm ? go('/api/game/test/panel?msg=' + msg, cookies) : json(data, status, cookies));
    // 按鈕頁：測試員點按鈕就能登入、設定金幣、重來（不用打指令）
    if (path === 'test/panel' && method === 'GET') {
      const tp = await currentPlayer(request, env, now);
      return testPanel(tp, url.searchParams.get('msg'), Boolean(env.ROOMS));
    }
    // 登入測試帳號：{ tester: 1～20 }，沒有就建一個（和新玩家一樣送 1,000 金幣）
    if (path === 'test/login' && method === 'POST') {
      const n = Math.trunc(Number(body.tester ?? 1));
      const id = 't:' + n;
      if (!TEST_ACCOUNT.test(id)) return reply('bad-tester', { error: 'invalid-tester' }, 400);
      const created = await db.prepare('INSERT INTO players (id, name, coins, created_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(id) DO NOTHING RETURNING id')
        .bind(id, '測試員' + n, START, now).first();
      if (created) await log(db, id, START, START, 'start', now);
      const token = await startSession(db, id, now);
      return reply('login-ok', { ok: true, test: true, ...(await fresh(id)) }, 200, [sessionCookie(token, SESSION_DAYS * 86400)]);
    }
    const tp = await currentPlayer(request, env, now);
    if (!tp || !TEST_ACCOUNT.test(tp.id)) return reply('need-login', { error: 'need-test-login' }, 401);
    // 把金幣設成指定數字：{ coins: 0～10,000,000 }
    if (path === 'test/coins' && method === 'POST') {
      const coins = Number(String(body.coins ?? '').replaceAll(',', ''));
      if (!Number.isInteger(coins) || coins < 0 || coins > TEST_COINS_MAX) return reply('bad-coins', { error: 'invalid-coins' }, 400);
      await db.prepare('UPDATE players SET coins = ?1 WHERE id = ?2').bind(coins, tp.id).run();
      await log(db, tp.id, coins - Number(tp.coins || 0), coins, 'test-set', now);
      return reply('coins-ok', { ok: true, ...(await fresh(tp.id)) });
    }
    // 叫測試對手：{ code: 房號, count: 幾位 }。只有遊戲網站有房間（官網沒有）；房間那邊會再確認一次是預覽站＋測試資料庫
    if (path === 'test/bot' && method === 'POST') {
      const code = roomOf(String(body.code ?? '').trim());
      if (!code || !env.ROOMS) return reply('bot-bad-code', { error: 'invalid-code' }, 400);
      const count = Math.max(1, Math.min(TEST_BOT_LAST - TEST_BOT_FIRST + 1, Math.trunc(Number(body.count)) || 1));
      const bots = [];
      for (let n = TEST_BOT_FIRST; n <= TEST_BOT_LAST; n++) {
        const id = 't:' + n;
        const created = await db.prepare('INSERT INTO players (id, name, coins, created_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(id) DO NOTHING RETURNING id')
          .bind(id, '測試員' + n, START, now).first();
        if (created) await log(db, id, START, START, 'start', now);
        const row = await db.prepare('SELECT name, coins FROM players WHERE id = ?1').bind(id).first();
        if (Number(row?.coins || 0) < TEST_BOT_COINS) {
          await db.prepare('UPDATE players SET coins = ?1 WHERE id = ?2').bind(TEST_BOT_COINS, id).run();
          await log(db, id, TEST_BOT_COINS - Number(row?.coins || 0), TEST_BOT_COINS, 'test-set', now);
        }
        // 測試對手輪流戴不同的名牌、登場動畫、稱號，測試站才看得到每個人的進場效果（2026-12-21）
        const k = (n - TEST_BOT_FIRST) % TEST_BOT_LOOKS.nameplate.length;
        bots.push({ accountId: id, name: String(row?.name || '測試員' + n), nameplate: TEST_BOT_LOOKS.nameplate[k], entrance: TEST_BOT_LOOKS.entrance[k], title: TEST_BOT_LOOKS.title[k] });
      }
      const res = await env.ROOMS.get(env.ROOMS.idFromName(code))
        .fetch('https://room.internal/test-bot', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ bots, count }) })
        .then((r) => r.json()).catch(() => ({ error: 'none' }));
      const key = res?.ok ? 'bot-ok' : ({ 'no-room': 'bot-no-room', 'no-human': 'bot-no-human', playing: 'bot-playing', full: 'bot-full' })[res?.error] || 'bot-none';
      return reply(key, { ok: Boolean(res?.ok), added: res?.added || 0, error: res?.ok ? undefined : res?.error || 'none' }, res?.ok ? 200 : 409);
    }
    // 重來一次：救濟金、免費改名恢復成沒用過；{ items: true } 連買過的東西和穿戴也清掉
    if (path === 'test/reset' && method === 'POST') {
      await db.prepare('UPDATE players SET relief_day = NULL, name_changed_at = NULL WHERE id = ?1').bind(tp.id).run();
      try {
        await db.prepare('UPDATE player_shop SET free_rename_used = 0, rename_cards = 0, updated_at = ?2 WHERE player_id = ?1').bind(tp.id, now).run();
        if (body.items) {
          await db.prepare('DELETE FROM player_items WHERE player_id = ?1').bind(tp.id).run();
          await db.prepare('UPDATE player_shop SET eq_nameplate = NULL, eq_entrance = NULL, eq_title = NULL WHERE player_id = ?1').bind(tp.id).run();
        }
      } catch { /* 還沒有商店的版本沒有這些表 */ }
      return reply(body.items ? 'reset-all-ok' : 'reset-ok', { ok: true, ...(await fresh(tp.id)) });
    }
    return json({ error: 'not-found' }, 404);
  }

  // 1. 按「登入」：記下這次的暗號，跳到 Google
  if (path === 'auth/start' && method === 'GET') {
    const state = randomHex(16), nonce = randomHex(16);
    const q = new URLSearchParams({ client_id: clientId, redirect_uri: url.origin + '/login', response_type: 'id_token', scope: 'openid profile', nonce, state, prompt: 'select_account' });
    const h = new Headers({ Location: ((isLocal(url) && env.GOOGLE_AUTH_URL) || GOOGLE_AUTH) + '?' + q, 'Cache-Control': 'no-store' });
    h.append('Set-Cookie', `${OAUTH}=${state}.${nonce}; Path=/api/game; Max-Age=600; HttpOnly; Secure; SameSite=Lax`);
    // 從遊戲來登入的：登入完要帶通行證回到那個遊戲（和房號）
    const next = url.searchParams.get('next') || '';
    h.append('Set-Cookie', gameTarget(next, url, env)
      ? `${NEXT}=${next}~${roomOf(url.searchParams.get('r'))}${url.searchParams.get('own') === '1' ? '~1' : ''}; Path=/api/game; Max-Age=600; HttpOnly; Secure; SameSite=Lax`
      : clearNext);
    return new Response(null, { status: 302, headers: h });
  }

  // 帶著登入進遊戲：已登入就發通行證跳過去；還沒登入就先登入，登完再跳過去
  if (path === 'pass' && method === 'GET') {
    const key = url.searchParams.get('to') || '', room = roomOf(url.searchParams.get('r')), own = url.searchParams.get('own') === '1';
    const target = gameTarget(key, url, env);
    if (!target) return go('/#games');
    const p = await currentPlayer(request, env, now);
    if (!p) return go('/api/game/auth/start?' + new URLSearchParams({ next: key, r: room, ...(own && { own: 1 }) }));
    if (PLAY.includes(key) && !own) return go(`/play/${key}/${room ? '?r=' + room : ''}`);
    const ticket = randomHex(32);
    await db.batch([
      db.prepare('DELETE FROM tickets WHERE expires_at < ?1').bind(now),
      db.prepare('INSERT INTO tickets (token_hash, player_id, expires_at) VALUES (?1, ?2, ?3)').bind(await sha(ticket), p.id, now + TICKET_MS),
    ]);
    return go(target + '/api/game/ticket?' + new URLSearchParams(room ? { t: ticket, r: room } : { t: ticket }));
  }

  // 遊戲收到通行證：換成自己網站的登入狀態（通行證用過就作廢）
  if (path === 'ticket' && method === 'GET') {
    const t = url.searchParams.get('t') || '', room = roomOf(url.searchParams.get('r'));
    const back = '/' + (room ? '?r=' + room : '');
    if (!/^[0-9a-f]{64}$/.test(t)) return go(back);
    const row = await db.prepare('DELETE FROM tickets WHERE token_hash = ?1 RETURNING player_id, expires_at').bind(await sha(t)).first();
    if (!row || row.expires_at <= now) return go(back);
    const token = await startSession(db, row.player_id, now);
    return go(back, [sessionCookie(token, SESSION_DAYS * 86400)]);
  }

  // 2. Google 帶著身分證明回到 /login（login.html），網頁再送來這裡
  if (path === 'login' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const m = readCookie(request, OAUTH).match(/^([0-9a-f]{32})\.([0-9a-f]{32})$/);
    if (!m || body.state !== m[1] || typeof body.id_token !== 'string') return json({ error: 'state' }, 400, [clearOauth]);
    let claims;
    try {
      claims = await verifyGoogleIdToken(body.id_token, { clientId, nonce: m[2], now, certsUrl: (isLocal(url) && env.GOOGLE_CERTS_URL) || GOOGLE_CERTS });
    } catch {
      return json({ error: 'token' }, 401, [clearOauth]);
    }
    const id = 'g:' + claims.sub;
    const known = await db.prepare('SELECT 1 AS y FROM players WHERE id = ?1').bind(id).first();
    const created = known ? null : await db.prepare('INSERT INTO players (id, name, coins, created_at) VALUES (?1, ?2, ?3, ?4) ON CONFLICT(id) DO NOTHING RETURNING id')
      .bind(id, await firstFreeName(db, cleanName(claims.given_name || claims.name), id), START, now).first();
    if (created) await log(db, id, START, START, 'start', now);
    const token = await startSession(db, id, now);
    const full = await loadFullPlayer(db, id);
    // 從遊戲來登入的，登完直接帶通行證回去
    const [nextKey = '', nextRoom = '', nextOwn = ''] = readCookie(request, NEXT).split('~');
    const next = gameTarget(nextKey, url, env)
      ? '/api/game/pass?' + new URLSearchParams({ to: nextKey, ...(roomOf(nextRoom) && { r: nextRoom }), ...(nextOwn === '1' && { own: 1 }) })
      : '';
    return json({ isNew: Boolean(created), next, ...view(full, now) }, 200, [clearOauth, clearNext, sessionCookie(token, SESSION_DAYS * 86400)]);
  }

  if (path === 'logout' && method === 'POST') {
    const token = readCookie(request, COOKIE);
    if (/^[0-9a-f]{64}$/.test(token)) await db.prepare('DELETE FROM sessions WHERE token_hash = ?1').bind(await sha(token)).run();
    return json({ ok: true }, 200, [sessionCookie('', 0)]);
  }

  const p = await currentPlayer(request, env, now);
  if (!p) return json({ error: 'login' }, 401);
  const today = twDay(now);

  // 聊天大廳：chat/enter 進大廳用（一次性）；chat/peek 看最新兩句、在遊戲裡等別人找（7 天）
  if (method === 'POST' && (path === 'chat/enter' || path === 'chat/peek')) return json(await issueChatPass(db, path === 'chat/enter' ? 'chat' : 'chat-peek', p.id, now));

  // 上傳大頭貼：只收 WebP / JPEG、上限 60KB，直接覆蓋舊照片並遞增版本號
  if (path === 'avatar' && method === 'POST') {
    if (!originForUpload(request, url)) return json({ error: 'origin' }, 403);
    let raw;
    try { raw = await readAvatarBody(request); } catch { return json({ error: 'bad-body' }, 400); }
    if (!raw) return json({ error: 'too-large' }, 413);
    if (!raw.length) return json({ error: 'empty' }, 400);
    const mime = sniffAvatarMime(raw);
    const bytes = mime === 'image/webp' ? cleanWebp(raw) : mime === 'image/jpeg' ? cleanJpeg(raw) : null;
    if (!bytes) return json({ error: 'invalid-image' }, 400);

    const profile = p.avatar_slug ? p : await ensurePlayerLevel(db, p.id, now).catch(() => null);
    if (!profile?.avatar_slug) return json({ error: 'not-ready' }, 503);
    const [saved] = await db.batch([
      db.prepare(
        `INSERT INTO player_avatars (player_id, slug, mime, data, version, updated_at)
         SELECT player_id, avatar_slug, ?2, ?3, avatar_v + 1, ?4 FROM player_levels WHERE player_id = ?1
         ON CONFLICT(player_id) DO UPDATE SET
           mime = excluded.mime,
           data = excluded.data,
           version = MAX(player_avatars.version, excluded.version - 1) + 1,
           updated_at = excluded.updated_at
         RETURNING version`
      ).bind(p.id, mime, bytes, now),
      db.prepare(
        'UPDATE player_levels SET avatar_v = (SELECT version FROM player_avatars WHERE player_id = ?1) WHERE player_id = ?1'
      ).bind(p.id),
    ]);
    const version = saved.results[0]?.version;
    if (!version) return json({ error: 'not-ready' }, 503);
    return json({ ok: true, ...view({ ...p, ...profile, avatar_v: version }, now) });
  }

  // 每日禮包：一天一次，接著上次領到的那一天（單一 db.batch 原子加金幣＋寫 coin_log）
  if (path === 'gift' && method === 'POST') {
    const pos = ((p.gift_pos % 7) + 7) % 7, amount = GIFTS[pos];
    if (p.gift_day === today) return json({ error: 'claimed', ...view(p, now) }, 409);
    const [updated] = await db.batch([
      db.prepare('UPDATE players SET coins = coins + ?1, gift_pos = (?4 + 1) % 7, gift_count = gift_count + 1, gift_day = ?2 WHERE id = ?3 AND gift_pos = ?5 AND (gift_day IS NULL OR gift_day <> ?2) RETURNING *')
        .bind(amount, today, p.id, pos, p.gift_pos),
      db.prepare(`INSERT INTO coin_log (player_id, delta, balance, reason, at)
        SELECT id, ?1, coins, ?2, ?3 FROM players WHERE id = ?4 AND changes() = 1 AND gift_day = ?5`)
        .bind(amount, 'gift-day' + (pos + 1), now, p.id, today),
    ]);
    const row = updated.results[0];
    if (!row) return json({ error: 'claimed' }, 409);
    return json({ amount, day: pos + 1, ...view({ ...p, ...row }, now) });
  }

  // 救濟金：每個帳號一輩子只能領一次（商店規則 12/16）；桌上籌碼和已押底注也算進去（12/18）
  if (path === 'relief' && method === 'POST') {
    const wallet = await reliefWalletQuery(db);
    const [receipt, updated] = await db.batch([
      db.prepare(`INSERT INTO coin_log (player_id, delta, balance, reason, at)
        SELECT id, ?3 - coins - held_coins, ?3 - held_coins, 'relief', ?4 FROM (${wallet})
        WHERE holdings_busy = 0 AND coins + held_coins < ?5 AND relief_day IS NULL
        RETURNING delta`).bind(p.id, now - HOLD_ELIGIBILITY_MS, RELIEF_TO, now, RELIEF_BELOW),
      db.prepare(`UPDATE players SET coins = (SELECT balance FROM coin_log WHERE id = last_insert_rowid()),
        relief_day = ?2 WHERE id = ?1 AND changes() = 1
        AND EXISTS (SELECT 1 FROM coin_log WHERE id = last_insert_rowid() AND player_id = ?1 AND reason = 'relief')
        RETURNING *`).bind(p.id, today),
    ]);
    const row = updated.results[0];
    if (!row) return json({ error: 'not-available', ...await reliefView(db, p, now) }, 409);
    return json({ amount: receipt.results[0].delta, ...view({ ...p, ...row }, now) });
  }

  // 修改所有遊戲共用名稱：第一次改名免費，之後有改名卡先用卡、沒有就付 5,000 金幣（無 7 天限制；空白、同名、不合格皆不扣卡也不算免費次數）
  if (path === 'rename' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const check = validateRenameInput(body.name);
    if (!check.ok) {
      return json({ error: check.error, ...view(p, now) }, 400);
    }
    const nextName = check.name;
    // 付金幣改名（2026-12-22 主意大師：不用先去商店買改名卡）：網頁要送 pay＝價格和 orderId，兩個都對才會扣錢
    const renamePrice = SHOP_ITEM_BY_ID[RENAME_CARD_ID].price;
    const payOrder = body.pay === renamePrice && /^[\w:-]{6,80}$/.test(String(body.orderId || '')) ? String(body.orderId) : '';
    if (nextName === p.name) {
      // 上次其實改成功、只是回應斷掉：同一個 orderId 重送當作成功，不再扣
      const done = payOrder && await db.prepare('SELECT 1 AS ok FROM shop_orders WHERE player_id = ?1 AND order_id = ?2').bind(p.id, payOrder).first().catch(() => null);
      if (done) return json({ ok: true, idempotent: true, usedFree: false, usedCard: false, paid: renamePrice, ...view(p, now) });
      return json({ error: 'same', ...view(p, now) }, 400);
    }
    if (await nameTaken(db, nextName, p.id)) return json({ error: 'taken', ...view(p, now) }, 409);
    // 上面剛查過，寫入時還是可能被別人搶先一步：那次寫入會整筆退回，再查一次就知道原因
    const lostRace = async (fresh) => (await nameTaken(db, nextName, p.id).catch(() => false)) && json({ error: 'taken', ...view(fresh, now) }, 409);

    // 名字上限改成 6 個字以前取的長名字：這次免費，不用免費次數也不用改名卡（不動 name_changed_at）
    if ([...String(p.name || '')].length > NAME_MAX) {
      const row = await db.prepare(`UPDATE players SET name = ?1 WHERE id = ?2 AND length(name) > ?3 AND NOT ${usedByOther('?1', '?2')} RETURNING *`)
        .bind(nextName, p.id, NAME_MAX).first();
      if (row) return json({ ok: true, usedFree: false, usedCard: false, shortened: true, ...view({ ...p, ...row }, now) });
      Object.assign(p, (await loadFullPlayer(db, p.id)) || {});
      const lost = await lostRace(p);
      if (lost) return lost;
    }

    const freeUsed = Boolean(Number(p.free_rename_used) || Number(p.name_changed_at));
    if (!freeUsed) {
      try {
        await db.batch([
          db.prepare(
            'INSERT OR IGNORE INTO player_shop (player_id, rename_cards, free_rename_used, updated_at) VALUES (?1, 0, 0, ?2)'
          ).bind(p.id, now),
          db.prepare(
            `UPDATE player_shop
             SET free_rename_used = CASE WHEN free_rename_used = 0 THEN 1 ELSE NULL END,
                 updated_at = ?2
             WHERE player_id = ?1`
          ).bind(p.id, now),
          db.prepare(
            `UPDATE players SET name = ${nameOrNull('?1', '?3')}, name_changed_at = ?2 WHERE id = ?3 AND name_changed_at IS NULL`
          ).bind(nextName, now, p.id),
        ]);
        const fresh = await loadFullPlayer(db, p.id);
        return json({ ok: true, usedFree: true, usedCard: false, ...view(fresh || { ...p, name: nextName, name_changed_at: now, free_rename_used: 1 }, now) });
      } catch (err) {
        if (isNoTableError(err)) return json({ error: 'not-ready', ...view(p, now) }, 503);
        const fresh = (await loadFullPlayer(db, p.id)) || p;
        const lost = await lostRace(fresh);
        if (lost) return lost;
        if (!isNotNullError(err)) return json({ error: 'failed', ...view(fresh, now) }, 500);
        // 若另一個分頁剛用掉免費次數，落入下方檢查改名卡；若另一分頁已改成同一個名字，不再誤燒卡或扣錢
        Object.assign(p, fresh);
        if (nextName === p.name) return json({ error: 'same', ...view(p, now) }, 400);
      }
    }

    if ((Number(p.rename_cards) || 0) < 1) {
      if (!payOrder) return json({ error: 'need-rename-card', ...view(p, now) }, 402);
      if (p.coins < renamePrice) return json({ error: 'insufficient-coins', ...view(p, now) }, 402);
      try {
        await db.batch([
          db.prepare(
            'INSERT OR IGNORE INTO player_shop (player_id, rename_cards, free_rename_used, updated_at) VALUES (?1, 0, 1, ?2)'
          ).bind(p.id, now),
          // 金幣不夠或已改為相同名字時價格會變 NULL，整筆退回；orderId 重複也整筆退回
          db.prepare(
            `INSERT INTO shop_orders (order_id, player_id, item_id, price, at)
             VALUES (?1, ?2, ?3, (SELECT ?4 FROM players WHERE id = ?2 AND coins >= ?4 AND name <> ?6), ?5)`
          ).bind(payOrder, p.id, RENAME_CARD_ID, renamePrice, now, nextName),
          db.prepare(
            `UPDATE players SET name = ${nameOrNull('?1', '?4')}, name_changed_at = ?2, coins = coins - ?3 WHERE id = ?4`
          ).bind(nextName, now, renamePrice, p.id),
          db.prepare(
            `INSERT INTO coin_log (player_id, delta, balance, reason, at)
             SELECT id, ?1, coins, ?2, ?3 FROM players WHERE id = ?4`
          ).bind(-renamePrice, `shop:${RENAME_CARD_ID}:${payOrder}`, now, p.id),
        ]);
        const fresh = await loadFullPlayer(db, p.id);
        return json({ ok: true, usedFree: false, usedCard: false, paid: renamePrice, ...view(fresh, now) });
      } catch (err) {
        if (isNoTableError(err)) return json({ error: 'not-ready', ...view(p, now) }, 503);
        const fresh = (await loadFullPlayer(db, p.id)) || p;
        const lost = await lostRace(fresh);
        if (lost) return lost;
        if (isNotNullError(err)) {
          if (fresh.name === nextName) return json({ error: 'same', ...view(fresh, now) }, 400);
          return json({ error: 'insufficient-coins', ...view(fresh, now) }, 402);
        }
        if (isUniqueError(err) && fresh.name === nextName) return json({ ok: true, idempotent: true, usedFree: false, usedCard: false, paid: renamePrice, ...view(fresh, now) });
        return json({ error: 'failed', ...view(fresh, now) }, isUniqueError(err) ? 409 : 500);
      }
    }

    try {
      await db.batch([
        db.prepare(
          `UPDATE player_shop
           SET rename_cards = CASE WHEN rename_cards >= 1 AND EXISTS (SELECT 1 FROM players WHERE id = ?1 AND name <> ?3) THEN rename_cards - 1 ELSE NULL END,
               free_rename_used = 1,
               updated_at = ?2
           WHERE player_id = ?1`
        ).bind(p.id, now, nextName),
        db.prepare(
          `UPDATE players SET name = ${nameOrNull('?1', '?3')}, name_changed_at = ?2 WHERE id = ?3`
        ).bind(nextName, now, p.id),
      ]);
      const fresh = await loadFullPlayer(db, p.id);
      return json({ ok: true, usedFree: false, usedCard: true, ...view(fresh, now) });
    } catch (err) {
      const fresh = (await loadFullPlayer(db, p.id)) || p;
      const lost = await lostRace(fresh);
      if (lost) return lost;
      if (isNotNullError(err)) {
        if (fresh.name === nextName) return json({ error: 'same', ...view(fresh, now) }, 400);
        return json({ error: 'need-rename-card', ...view(fresh, now) }, 402);
      }
      if (isNoTableError(err)) return json({ error: 'not-ready', ...view(fresh, now) }, 503);
      return json({ error: 'failed', ...view(fresh, now) }, 500);
    }
  }

  // 商店購買：一次原子完成「檢查餘額與未擁有 ＋ 寫訂單防重 ＋ 扣錢 ＋ 給商品 ＋ 寫 coin_log」
  if (path === 'shop/buy' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const itemId = String(body.itemId || '').trim();
    const orderId = String(body.orderId || '').trim();
    const item = SHOP_ITEM_BY_ID[itemId];
    if (!item) return json({ error: 'invalid-item', ...view(p, now) }, 400);
    if (!/^[\w:-]{6,80}$/.test(orderId)) return json({ error: 'invalid-order', ...view(p, now) }, 400);

    try {
      const prevOrder = await db.prepare(
        'SELECT item_id, price FROM shop_orders WHERE player_id = ?1 AND order_id = ?2'
      ).bind(p.id, orderId).first();
      if (prevOrder) {
        if (prevOrder.item_id !== item.id) return json({ error: 'order-mismatch', ...view(p, now) }, 409);
        const fresh = (await loadFullPlayer(db, p.id)) || p;
        return json({ ok: true, idempotent: true, itemId: item.id, price: prevOrder.price, ...view(fresh, now) });
      }

      if (!item.stackable) {
        const ownedRow = await db.prepare(
          'SELECT 1 AS ok FROM player_items WHERE player_id = ?1 AND item_id = ?2'
        ).bind(p.id, item.id).first();
        if (ownedRow) {
          return json({ error: 'already-owned', itemId: item.id, ...view(p, now) }, 409);
        }
      }

      if (p.coins < item.price) {
        return json({ error: 'insufficient-coins', itemId: item.id, ...view(p, now) }, 402);
      }

      const initFreeUsed = p.name_changed_at ? 1 : 0;
      const stmts = [
        db.prepare(
          'INSERT OR IGNORE INTO player_shop (player_id, rename_cards, free_rename_used, updated_at) VALUES (?1, 0, ?2, ?3)'
        ).bind(p.id, initFreeUsed, now),
        db.prepare(
          `INSERT INTO shop_orders (order_id, player_id, item_id, price, at)
           VALUES (?1, ?2, ?3, (SELECT ?4 FROM players WHERE id = ?2 AND coins >= ?4), ?5)`
        ).bind(orderId, p.id, item.id, item.price, now),
      ];
      if (item.stackable) {
        stmts.push(
          db.prepare(
            'UPDATE player_shop SET rename_cards = rename_cards + 1, updated_at = ?2 WHERE player_id = ?1'
          ).bind(p.id, now),
        );
      } else {
        stmts.push(
          db.prepare(
            'INSERT INTO player_items (player_id, item_id, bought_at) VALUES (?1, ?2, ?3)'
          ).bind(p.id, item.id, now),
        );
      }
      stmts.push(
        db.prepare(
          'UPDATE players SET coins = coins - ?1 WHERE id = ?2'
        ).bind(item.price, p.id),
        db.prepare(
          `INSERT INTO coin_log (player_id, delta, balance, reason, at)
           SELECT id, ?1, coins, ?2, ?3 FROM players WHERE id = ?4`
        ).bind(-item.price, `shop:${item.id}:${orderId}`, now, p.id),
      );

      await db.batch(stmts);
      const fresh = (await loadFullPlayer(db, p.id)) || p;
      return json({ ok: true, idempotent: false, itemId: item.id, price: item.price, ...view(fresh, now) });
    } catch (err) {
      if (isNoTableError(err)) return json({ error: 'not-ready', ...view(p, now) }, 503);
      const fresh = (await loadFullPlayer(db, p.id)) || p;
      if (isNotNullError(err)) {
        return json({ error: 'insufficient-coins', itemId: item.id, ...view(fresh, now) }, 402);
      }
      if (isUniqueError(err)) {
        const sameOrder = await db.prepare(
          'SELECT item_id, price FROM shop_orders WHERE player_id = ?1 AND order_id = ?2'
        ).bind(p.id, orderId).first().catch(() => null);
        if (sameOrder) {
          if (sameOrder.item_id !== item.id) return json({ error: 'order-mismatch', ...view(fresh, now) }, 409);
          return json({ ok: true, idempotent: true, itemId: item.id, price: sameOrder.price, ...view(fresh, now) });
        }
        return json({ error: 'already-owned', itemId: item.id, ...view(fresh, now) }, 409);
      }
      return json({ error: 'failed', ...view(fresh, now) }, 500);
    }
  }

  // 我的收藏穿戴／卸下：同分類一次只戴一個，再點一次卸下換回預設，切換免費並存於伺服器
  if (path === 'shop/equip' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const category = String(body.category || '').trim();
    if (!EQUIP_CATEGORIES.includes(category)) {
      return json({ error: 'invalid-category', ...view(p, now) }, 400);
    }
    const rawId = String(body.itemId || '').trim();
    let nextId = '';
    if (rawId) {
      nextId = validEquippedId(category, rawId);
      if (!nextId) return json({ error: 'invalid-item', ...view(p, now) }, 400);
    }

    try {
      if (nextId) {
        const own = await db.prepare(
          'SELECT 1 AS ok FROM player_items WHERE player_id = ?1 AND item_id = ?2'
        ).bind(p.id, nextId).first();
        if (!own) return json({ error: 'not-owned', ...view(p, now) }, 403);
      }
      const col = category === 'nameplate' ? 'eq_nameplate' : category === 'entrance' ? 'eq_entrance' : 'eq_title';
      await db.batch([
        db.prepare(
          'INSERT OR IGNORE INTO player_shop (player_id, rename_cards, free_rename_used, updated_at) VALUES (?1, 0, ?2, ?3)'
        ).bind(p.id, p.name_changed_at ? 1 : 0, now),
        db.prepare(
          `UPDATE player_shop SET ${col} = ?2, updated_at = ?3 WHERE player_id = ?1`
        ).bind(p.id, nextId || null, now),
      ]);
      const fresh = (await loadFullPlayer(db, p.id)) || p;
      return json({ ok: true, category, itemId: nextId, ...view(fresh, now) });
    } catch (err) {
      if (isNoTableError(err)) return json({ error: 'not-ready', ...view(p, now) }, 503);
      return json({ error: 'failed', ...view(p, now) }, 500);
    }
  }

  return json({ error: 'not-found' }, 404);
}
