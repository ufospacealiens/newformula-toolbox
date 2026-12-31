// API 總額度：主意大師電腦的 Chrome 外掛讀 Google 帳單頁，把每筆可用額度送來；這裡存最新一份，頁面只看合計。
// Google 沒有開放直接讀餘額（2027-01-01 查過）。金額單位：十億分之一美元，全部用整數。這個儲存庫是公開的，實際金額不要寫在這裡
import { json, readAuth } from './private-auth.js';

export const TOOL_ORIGIN = 'chrome-extension://egffamopdfjmoajahdcbgllacdodalaj'; // 外掛的固定代號，不是秘密；還是要登入才能寫
const USD = 1e9, TWD_RATE = 33; // Google 給的每筆 NT$330 = US$10
const headers = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };
const sydney = new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Sydney' });
const isDay = (v) => typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(v).toISOString().startsWith(v);
const isMoney = (v) => typeof v === 'number' && v >= 0 && v < 1e6;
const nano = (twd) => Math.round(twd * USD / TWD_RATE);

async function balance(db, now) {
  const row = await db.prepare('SELECT COALESCE(SUM(CASE WHEN expires_on >= ? THEN remaining END), 0) AS n, MAX(created_at) AS at FROM api_credits').bind(sydney.format(now)).first();
  return json(row.at === null ? { error: 'empty' } : { usd: row.n / USD, at: row.at }, row.at === null ? 503 : 200, headers);
}

export function makeCreditHandler(clock = Date.now) {
  return async ({ request, env }) => {
    if (!(await readAuth(request, env)).ok) return json({ error: 'unauthorized' }, 401, headers);
    const db = env.GAME_DB, now = clock();
    try {
      if (request.method === 'GET') return await balance(db, now);
      if (request.method !== 'POST') return json({ error: 'method' }, 405, headers);
      if (request.headers.get('Origin') !== TOOL_ORIGIN) return json({ error: 'origin' }, 403, headers);
      const body = await request.json().catch(() => null), credits = body?.credits;
      if (body?.action !== 'sync' || !Array.isArray(credits) || !credits.length || credits.length > 50
        || !credits.every((c) => c && isDay(c.expires) && isMoney(c.amount) && c.amount > 0 && isMoney(c.remaining) && c.remaining <= c.amount)) return json({ error: 'credits' }, 400, headers);
      // 整份換新，在同一個交易裡：新領的會出現、用掉的會變少，寫到一半失敗就維持上一份
      await db.batch([db.prepare('DELETE FROM api_credits'), ...credits.map((c, i) => db.prepare('INSERT INTO api_credits (id, amount, remaining, expires_on, created_at) VALUES (?, ?, ?, ?, ?)')
        .bind(`${c.expires}#${i}`, nano(c.amount), nano(c.remaining), c.expires, now))]);
      return await balance(db, now);
    } catch (err) {
      console.error('api-credit', String(err?.message).slice(0, 120));
      return json({ error: 'unavailable' }, 503, headers);
    }
  };
}
