// 只測這一格：node test/api-credit.mjs
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { issueAuthCookie } from '../lib/private-auth.js';
import { makeCreditHandler } from '../lib/api-credit.js';

export async function runApiCreditTests() {
  const sql = new DatabaseSync(':memory:');
  sql.exec('CREATE TABLE api_credits (id TEXT PRIMARY KEY, amount INTEGER NOT NULL CHECK (amount > 0), remaining INTEGER NOT NULL CHECK (remaining >= 0 AND remaining <= amount), expires_on TEXT NOT NULL, created_at INTEGER NOT NULL) WITHOUT ROWID');
  const put = sql.prepare('INSERT INTO api_credits VALUES (?, 10000000000, ?, ?, 0)');
  put.run('old', 5e9, '2027-03-09');
  put.run('near', 4e9, '2027-03-10');
  put.run('far', 1e10, '2027-06-01');
  const stmt = (q, args = []) => ({ bind: (...a) => stmt(q, a), first: async () => sql.prepare(q).get(...args), run: async () => ({ meta: { changes: sql.prepare(q).run(...args).changes } }) });
  const env = { PRIVATE_PASSWORD: 'credit-fixture-only', GAME_DB: { prepare: (q) => stmt(q) } };
  let now = Date.parse('2027-03-10T01:00:00Z'); // 雪梨 3/10 中午
  const cookie = (await issueAuthCookie(env, 'private', now)).split(';')[0];
  const handler = makeCreditHandler(() => now), site = 'https://newformula.pages.dev';
  const call = async (body, { headers = { Cookie: cookie }, use = env } = {}) => {
    const response = await handler({ env: use, request: new Request(`${site}/api/private/credit`, body
      ? { method: 'POST', headers: { Origin: site, ...headers }, body: JSON.stringify(body) } : { headers }) });
    return { status: response.status, cache: response.headers.get('Cache-Control'), ...(await response.json()) };
  };
  const left = () => sql.prepare('SELECT remaining FROM api_credits ORDER BY expires_on, id').all().map((r) => r.remaining / 1e9);

  // 沒登入：讀不到數字，也改不了
  assert.deepEqual(await call(null, { headers: {} }), { status: 401, cache: 'private, no-store', error: 'unauthorized' });
  const add = { action: 'add', id: 'fixture-add-1', expires: '2028-03-10' };
  assert.equal((await call(add, { headers: {} })).status, 401);
  assert.equal((await call(add, { headers: { Cookie: cookie, Origin: 'https://evil.example' } })).status, 403);
  assert.deepEqual(left(), [5, 4, 10]);

  assert.equal((await call()).usd, 14, '過期的不算，到期當天還算');
  assert.equal((await call(add)).usd, 24);
  assert.equal((await call(add)).usd, 24, '同一筆重送不會加兩次');
  assert.equal((await call({ ...add, id: 'fixture-add-2', expires: '2027-03-09' })).error, 'expires');
  assert.equal((await call({ ...add, id: 'fixture-add-2', expires: '2027-02-31' })).error, 'expires');

  // 校正：美金、台幣（33）；差額落在最早到期那筆；超過登記的總額不收
  let fixed = await call({ action: 'set', amount: 23.5, currency: 'USD' });
  assert.deepEqual([fixed.usd, fixed.before], [23.5, 24]);
  assert.deepEqual(left(), [5, 3.5, 10, 10]);
  fixed = await call({ action: 'set', amount: 495, currency: 'TWD' });
  assert.equal(fixed.usd, 15);
  assert.deepEqual(left(), [5, 0, 5, 10]);
  assert.equal((await call({ action: 'set', amount: 30.01, currency: 'USD' })).error, 'too-much');
  assert.equal((await call({ action: 'set', amount: '15', currency: 'USD' })).error, 'amount');
  assert.equal((await call({ action: 'set', amount: -1, currency: 'USD' })).error, 'amount');
  assert.deepEqual(left(), [5, 0, 5, 10], '被退回的校正不能動到餘額');

  now = Date.parse('2027-06-01T14:00:00Z'); // 雪梨 6/2 零點：第三筆到期
  assert.equal((await call()).usd, 10);
  // 資料庫壞掉：回讀不到，不回 0
  const { error: log } = console;
  console.error = () => {};
  try { assert.deepEqual(await call(null, { use: { ...env, GAME_DB: undefined } }), { status: 503, cache: 'private, no-store', error: 'unavailable' }); } finally { console.error = log; }
  console.log('PASS API 總額度：登入、加一筆、校正、到期');
}
if (import.meta.url === pathToFileURL(process.argv[1]).href) await runApiCreditTests();
