// 只測這一格：node test/api-credit.mjs
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { issueAuthCookie } from '../lib/private-auth.js';
import { TOOL_ORIGIN, makeCreditHandler } from '../lib/api-credit.js';

export async function runApiCreditTests() {
  const sql = new DatabaseSync(':memory:');
  sql.exec('CREATE TABLE api_credits (id TEXT PRIMARY KEY, amount INTEGER NOT NULL CHECK (amount > 0), remaining INTEGER NOT NULL CHECK (remaining >= 0 AND remaining <= amount), expires_on TEXT NOT NULL, created_at INTEGER NOT NULL) WITHOUT ROWID');
  const stmt = (q, args = []) => ({ q, args, bind: (...a) => stmt(q, a), first: async () => sql.prepare(q).get(...args) });
  const db = { fail: false, prepare: (q) => stmt(q), batch: async (list) => {
    sql.exec('BEGIN');
    try { list.forEach((s, i) => { if (db.fail && i) throw new Error('db down'); sql.prepare(s.q).run(...s.args); }); sql.exec('COMMIT'); } catch (err) { sql.exec('ROLLBACK'); throw err; }
  } };
  const env = { PRIVATE_PASSWORD: 'credit-fixture-only', GAME_DB: db };
  let now = Date.parse('2027-03-10T01:00:00Z');
  const cookie = (await issueAuthCookie(env, 'private', now)).split(';')[0];
  const handler = makeCreditHandler(() => now);
  const call = async (credits, { headers = { Cookie: cookie }, origin = TOOL_ORIGIN } = {}) => {
    const response = await handler({ env, request: new Request('https://newformula.pages.dev/api/private/credit', credits
      ? { method: 'POST', headers: { Origin: origin, ...headers }, body: JSON.stringify({ action: 'sync', credits }) } : { headers }) });
    return { status: response.status, ...(await response.json()) };
  };
  const first = [{ expires: '2027-03-10', remaining: 165, amount: 330 }, { expires: '2027-06-01', remaining: 330, amount: 330 }];
  const { error: log } = console;
  console.error = () => {};
  try {
    assert.equal((await call()).status, 503, '還沒抓過：讀不到，不是 0');
    assert.deepEqual(await call(null, { headers: {} }), { status: 401, error: 'unauthorized' });
    assert.equal((await call(first, { headers: {} })).status, 401);
    for (const origin of ['https://evil.example', 'https://newformula.pages.dev', 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa']) assert.equal((await call(first, { origin })).status, 403, '只有自己的外掛能寫');

    assert.deepEqual(await call(first), { status: 200, usd: 15, at: now });
    now += 60000;
    // 用掉一些、又多領一筆：整份換新，不是往上加
    assert.deepEqual(await call([{ ...first[0], remaining: 66 }, first[1], { expires: '2028-03-10', remaining: 330, amount: 330 }]), { status: 200, usd: 22, at: now });
    const kept = await call();
    for (const bad of [[], [{ ...first[0], remaining: 331 }], [{ ...first[0], expires: '2027-02-31' }], [{ ...first[0], remaining: '66' }], [null], Array(51).fill(first[0])]) assert.equal((await call(bad)).status, 400);
    db.fail = true;
    assert.equal((await call(first)).status, 503);
    db.fail = false;
    assert.deepEqual(await call(), kept, '寫到一半失敗，要維持上一份');
    now = Date.parse('2027-03-10T14:00:00Z'); // 雪梨 3/11 零點：第一筆到期，電腦沒開也要自己不算
    assert.equal((await call()).usd, 20);
  } finally { console.error = log; }
  console.log('PASS API 總額度：登入、只收自己的外掛、整份換新、到期');
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) await runApiCreditTests();
