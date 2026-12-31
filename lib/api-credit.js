// API 總額度：起始餘額＋新領的額度−每次呼叫的費用。扣款由字幕轉送站寫進同一張表，這裡只讀、加一筆、校正。
// 金額單位：十億分之一美元（US$1 = 1000000000），全部用整數。這個儲存庫是公開的，實際金額不要寫在這裡
import { checkOrigin, json, readAuth } from './private-auth.js';

const USD = 1e9, TWD_RATE = 33; // 每筆 NT$330 = US$10
const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };
const sydney = new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney' });
const today = (now) => sydney.format(now);
const isDay = (v) => typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v);

const SUM = 'SELECT COALESCE(SUM(remaining), 0) AS n FROM api_credits WHERE expires_on >= ?1';
// 校正：額度是從最早到期的開始用，所以從最晚到期的往回填滿，剩多少就落在最早那筆
const SET = `UPDATE api_credits SET remaining = s.fill FROM (
  SELECT id, MAX(0, MIN(amount, ?2 - after)) AS fill FROM (
    SELECT id, amount, COALESCE(SUM(amount) OVER (ORDER BY expires_on DESC, id DESC ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0) AS after
    FROM api_credits WHERE expires_on >= ?1)) AS s
WHERE s.id = api_credits.id AND (SELECT SUM(amount) FROM api_credits WHERE expires_on >= ?1) >= ?2`;

const balance = async (db, day) => (await db.prepare(SUM).bind(day).first()).n;

export function makeCreditHandler(clock = Date.now) {
  return async ({ request, env }) => {
    if (!(await readAuth(request, env)).ok) return json({ error: 'unauthorized' }, 401, headers);
    const db = env.GAME_DB, now = clock(), day = today(now);
    const reply = (n, more) => json({ usd: n / USD, ...more }, 200, headers);
    const bad = (error) => json({ error }, 400, headers);
    try {
      if (request.method === 'GET') return reply(await balance(db, day));
      if (request.method !== 'POST') return json({ error: 'method' }, 405, headers);
      if (!checkOrigin(request)) return json({ error: 'origin' }, 403, headers);
      const body = await request.json().catch(() => null);
      if (body?.action === 'add') {
        if (!/^[\w-]{8,64}$/.test(body.id || '')) return bad('id');
        if (!isDay(body.expires) || body.expires < day) return bad('expires');
        // 編號由頁面產生：連按兩下、斷線重送都只會加一筆
        await db.prepare('INSERT OR IGNORE INTO api_credits (id, amount, remaining, expires_on, created_at) VALUES (?, ?, ?, ?, ?)')
          .bind(body.id, 10 * USD, 10 * USD, body.expires, now).run();
        return reply(await balance(db, day));
      }
      if (body?.action === 'set') {
        const { amount, currency } = body;
        if (typeof amount !== 'number' || !(amount >= 0 && amount < 1e6) || !['USD', 'TWD'].includes(currency)) return bad('amount');
        const target = Math.round(amount * USD / (currency === 'TWD' ? TWD_RATE : 1));
        const before = await balance(db, day);
        const { meta } = await db.prepare(SET).bind(day, target).run();
        if (!meta.changes) return bad('too-much'); // 比登記過的額度加起來還多：要先加一筆
        return reply(await balance(db, day), { before: before / USD });
      }
      return bad('action');
    } catch (err) {
      console.error('api-credit', String(err?.message).slice(0, 120));
      return json({ error: 'unavailable' }, 503, headers);
    }
  };
}
