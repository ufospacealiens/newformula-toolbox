import assert from 'node:assert/strict';
import { createVerify, generateKeyPairSync } from 'node:crypto';
import { issueAuthCookie } from '../lib/private-auth.js';
import { makeStatsLoader, quotaLevel } from '../lib/private-stats.js';
import { makeStatsHandler } from '../functions/api/private/stats.js';
import { onRequestGet as session } from '../functions/api/private/session.js';

export const statsTestEnv = { PRIVATE_PASSWORD: 'browser-fixture-only', CF_ACCOUNT_ID: 'fixture-account', CF_ANALYTICS_TOKEN: 'fixture-cf', GITHUB_STATS_TOKEN: 'fixture-gh' };
// 每次現做一把假鑰匙，不存進檔案
const pair = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
export const statsFullEnv = { ...statsTestEnv, FIREBASE_STATS_KEY: JSON.stringify({ type: 'service_account', project_id: 'fixture-project', client_email: 'fixture@example.test', private_key: pair.privateKey, token_uri: 'https://elsewhere.example/' }) };
const extraRepos = [
  { name: 'fixture-repo-a', description: '素材備份｜測試用', private: true, size: 337306, pushed_at: '2026-12-01T01:00:00Z', default_branch: 'main' },
  { name: 'fixture-repo-b', description: 'PC 工具｜測試有聲書（原始碼）', private: true, size: 70349, pushed_at: '2026-12-01T00:00:00Z', default_branch: 'main' },
  { name: 'fixture-repo-c', description: null, private: true, size: 10, pushed_at: '2026-10-01T00:00:00Z', default_branch: 'main' },
];
const grouped = (values) => [{ sum: values }];
const bucket = (storageClass, sample, payloadSize) => ({ dimensions: { bucketName: 'fixture-bucket', storageClass, ...sample }, max: { payloadSize, metadataSize: 0 } });

export function statsFixture({ unavailable = [], errors = 0, failed = false, workerRequests = 81234, extra = false, extraFailed = false, download = 1.24e9 } = {}) {
  return async (url, options) => {
    if (url.startsWith('https://api.cloudflare.com/')) {
      const { query } = JSON.parse(options.body);
      const sizes = { max: { databaseSizeBytes: 250000000, storedBytes: 125000000 } };
      const plots = {
        workers: grouped({ requests: workerRequests, errors }), pages: grouped({ requests: 123, errors: 0 }),
        views: [['newformula.pages.dev', 645], ['werewolf', 329], ['texas-holdem', 257], ['liar-dice', 186], ['chinese-chess', 104],
          ['private-stats-preview.newformula.pages.dev', 2], ['werewolf-preview', 1], ['texas-holdem-preview', 3],
          ['liar-dice-preview', 4], ['chinese-chess-preview', 5], ['unrelated.example', 999]]
          .map(([host, count]) => ({ dimensions: { requestHost: host.includes('.') ? host : `${host}.gametime-library-f5948618.workers.dev` }, count })),
        r2Now: [bucket('Standard', { datetimeHour: '2026-12-02T00:00:00Z' }, 4.2e9), bucket('Standard', { datetimeHour: '2026-12-01T23:00:00Z' }, 9e9)],
        r2Daily: [bucket('Standard', { date: '2026-12-01' }, 3.8e9), bucket('Standard', { date: '2026-12-02' }, 4.2e9)],
        r2Ops: [['PutObject', 'Standard', 1582], ['GetObject', 'Standard', 167400], ['DeleteObject', 'Standard', 10], ['PutObject', 'InfrequentAccess', 12]]
          .map(([actionType, storageClass, requests]) => ({ dimensions: { actionType, storageClass }, sum: { requests } })),
        d1: grouped({ rowsRead: 190000, rowsWritten: 2150 }),
        d1Storage: [{ dimensions: { databaseId: 'fixture-db', datetimeHour: '2026-12-02T00:00:00Z' }, ...sizes }],
        objects: grouped({ requests: 12300 }), objectUsage: grouped({ duration: 244, rowsRead: 19600, rowsWritten: 3200 }),
        objectStorage: [{ dimensions: { namespaceId: 'fixture-namespace', datetimeHour: '2026-12-02T00:00:00Z' }, ...sizes }],
      };
      const requested = Object.fromEntries(Object.entries(plots).filter(([key]) => query.includes(`${key}:`) && !unavailable.includes(key)));
      return Response.json({ data: { viewer: { accounts: [requested] } } });
    }
    if (url === 'https://oauth2.googleapis.com/token') {
      const [head, claim, sign] = options.body.get('assertion').split('.');
      assert.ok(createVerify('RSA-SHA256').update(`${head}.${claim}`).verify(pair.publicKey, sign, 'base64url'));
      const said = JSON.parse(Buffer.from(claim, 'base64url'));
      assert.equal(said.scope, 'https://www.googleapis.com/auth/monitoring.read');
      return unavailable.includes('firebase') ? Response.json({ error: 'fixture-raw' }, { status: 401 }) : Response.json({ access_token: 'fixture-google' });
    }
    if (url.startsWith('https://monitoring.googleapis.com/v3/projects/fixture-project/timeSeries?')) {
      assert.equal(options.headers.Authorization, 'Bearer fixture-google');
      const metric = new URL(url).searchParams.get('filter').match(/firebasedatabase\.googleapis\.com\/([\w/]+)"$/)[1];
      if (unavailable.includes(metric)) return Response.json({});
      const newest = { 'network/active_connections': 3, 'network/monthly_sent': download, 'storage/total_bytes': 2e7 }[metric];
      return Response.json({ timeSeries: [{ points: [newest, 99e9].map((n) => ({ value: { int64Value: String(n) } })) }] });
    }
    const gh = new URL(url);
    if (gh.hostname !== 'api.github.com') throw new Error('Unexpected fixture host');
    if (unavailable.includes('github')) return Response.json({ privateRawField: 'fixture-raw' }, { status: 403 });
    if (gh.pathname === '/user/repos') return Response.json([
      ...['newformula-toolbox', 'werewolf', 'texas-holdem', 'liar-dice', 'chinese-chess'].map((name, i) => ({ name, size: 15000 - i, pushed_at: '2026-12-01T09:15:00Z', default_branch: 'main', node_id: 'fixture-repo' })),
      ...extra ? extraRepos : [],
    ]);
    assert.ok(gh.pathname.endsWith('/actions/runs'));
    assert.ok(!gh.pathname.includes('fixture-repo-c'), '這個月沒動過的專案不用問');
    if (extra && gh.pathname.includes('/fixture-repo-b/')) return Response.json({ total_count: 12, workflow_runs: [{ conclusion: extraFailed ? 'failure' : 'success', created_at: '2026-12-01T00:00:00Z' }] });
    if (!(failed || gh.pathname.includes('/newformula-toolbox/')) || gh.pathname.includes('/fixture-repo-')) return Response.json({ total_count: 0, workflow_runs: [] });
    return Response.json({ total_count: gh.searchParams.has('created') ? 12 : 400, workflow_runs: [{ conclusion: failed && gh.pathname.includes('/werewolf/') ? 'failure' : 'success', id: 'fixture-run', created_at: '2026-12-01T08:00:00Z' }] });
  };
}

export async function runPrivateStatsTests() {
  const start = Date.parse('2026-12-02T00:02:00Z');
  let now = start, calls = 0;
  const upstream = statsFixture();
  const load = makeStatsLoader({ clock: () => now, fetcher: (url, options) => {
    calls++;
    if (options.redirect !== 'manual') throw new TypeError('Pages does not support redirect: error on this compatibility date');
    return upstream(url, options);
  } });
  const handler = makeStatsHandler(load);
  const call = (cookie) => handler({ request: new Request('https://example.test/api/private/stats', { headers: { Cookie: cookie ?? '' } }), env: statsTestEnv });
  const cookie = (await issueAuthCookie(statsTestEnv, 'private')).split(';')[0];
  const guest = await call();
  assert.equal(guest.status, 401);
  assert.equal(guest.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(calls, 0);
  assert.equal((await call(`${cookie}a`)).status, 401);
  assert.equal(calls, 0);
  const restored = await session({ request: new Request('https://example.test/api/private/session', { headers: { Cookie: cookie } }), env: statsTestEnv });
  assert.deepEqual(await restored.json(), { unlocked: true });

  const own = await call(cookie);
  assert.equal(own.status, 200);
  assert.equal(own.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(own.headers.get('Vary'), 'Cookie');
  const body = await own.text();
  assert.doesNotMatch(body, /fixture-(?:cf|gh|account|bucket|db|namespace|raw|repo|run)/);
  const info = JSON.parse(body);
  assert.equal(info.traffic, 1521);
  assert.equal(info.r2Bytes, 4.2e9);
  assert.equal(info.errors, 0);
  assert.equal(info.quotas[0].used, 81357);
  assert.equal(info.quotas[1].used, 8 / 30);
  assert.equal(info.quotas[2].used, 1582);
  assert.equal(info.quotas[3].used, 167400);
  assert.equal(info.quotas[6].used, 0.25);
  assert.equal(info.resetHour, 11);
  assert.equal(Object.hasOwn(info.github, 'quota'), false);
  assert.equal(info.github.projects[0].check, 'passed');
  assert.equal(info.summary.level, 'yellow');
  assert.equal(info.summary.incomplete, false);
  assert.deepEqual(info.quotas.filter((item) => item.group === 'd1').map((item) => item.used), [190000, 2150, 0.25]);
  assert.equal(info.quotas.filter((item) => item.group === 'rooms').length, 5);
  const firstCalls = calls;
  now += 299999;
  assert.equal(await (await call(cookie)).text(), body);
  assert.equal((await call()).status, 401);
  assert.equal(calls, firstCalls);
  now += 1;
  assert.equal((await (await call(cookie)).json()).updatedAt, now);
  assert.equal(calls, 2 * firstCalls);

  const partial = await makeStatsLoader({ clock: () => start, fetcher: statsFixture({ unavailable: ['pages', 'r2Ops', 'views'], errors: 1, failed: true }) })(statsTestEnv);
  assert.equal(partial.traffic, null);
  assert.equal(partial.errors, null);
  assert.equal(partial.summary.level, 'red');
  assert.equal(partial.quotas[0].used, null);
  assert.equal(partial.quotas[2].used, null);
  assert.equal(partial.quotas[4].used, 190000);
  assert.equal(partial.github.projects[1].check, 'failed');

  const healthy = await makeStatsLoader({ clock: () => start, fetcher: statsFixture({ workerRequests: 100 }) })(statsTestEnv);
  assert.deepEqual(healthy.summary, { level: 'green', red: [], yellow: [], incomplete: false });
  assert.deepEqual(healthy.github.projects.map((p) => p.check), ['passed', 'none', 'none', 'none', 'none']);
  const envHandler = makeStatsHandler(makeStatsLoader({ clock: () => start, fetcher: statsFixture({ workerRequests: 100 }) }));
  const atHost = async (host) => (await envHandler({
    request: new Request('https://' + host + '/api/private/stats', { headers: { Cookie: cookie } }), env: statsTestEnv,
  })).json();
  const demo = await atHost('private-stats-preview.newformula.pages.dev');
  assert.deepEqual(demo.sites.map((site) => site.views), [2, 1, 3, 4, 5]);
  assert.equal(demo.traffic, 15);
  const production = await atHost('newformula.pages.dev');
  assert.deepEqual(production.sites.map((site) => site.views), [645, 329, 257, 186, 104]);
  assert.equal(production.traffic, 1521);
  const quiet = await makeStatsLoader({ clock: () => start, fetcher: async (...args) => {
    const res = await upstream(...args);
    const data = await res.json();
    const account = data.data?.viewer?.accounts?.[0];
    if (account?.views) account.views = account.views.slice(0, 1);
    return Response.json(data);
  } })(statsTestEnv);
  assert.deepEqual(quiet.sites.map((site) => site.views), [645, 0, 0, 0, 0]);
  assert.equal(quiet.traffic, 645);
  const githubUnavailable = await makeStatsLoader({ clock: () => start, fetcher: statsFixture({ workerRequests: 100, unavailable: ['github'] }) })(statsTestEnv);
  assert.equal(githubUnavailable.summary.level, 'yellow');
  assert.equal(githubUnavailable.summary.incomplete, true);

  // 還沒授權的兩個地方：寫「還沒連接」，不亂猜最大的專案，也不讓整頁變黃
  assert.deepEqual(healthy.lamps, { github: { state: 'ok', highest: null }, cloudflare: { state: 'ok', highest: healthy.lamps.cloudflare.highest }, firebase: { state: 'off', highest: null } });
  assert.deepEqual([healthy.github.connected, healthy.github.quotas, healthy.firebase], [false, [], { connected: false, quotas: [] }]);
  assert.equal(Math.round(healthy.lamps.cloudflare.highest), 12);

  // 三個地方都接好
  const three = (options, env = statsFullEnv) => makeStatsLoader({ clock: () => start, fetcher: statsFixture({ workerRequests: 100, extra: true, ...options }) })(env);
  const all = await three();
  assert.deepEqual(all.summary, { level: 'green', red: [], yellow: [], incomplete: false });
  assert.deepEqual(all.firebase.quotas.map(({ label, used, limit, unit }) => [label, used, limit, unit]), [['同時連線', 3, 100, '個'], ['這個月下載量', 1.24, 10, 'GB'], ['存放空間', 0.02, 1, 'GB']]);
  assert.deepEqual(all.github.quotas.map(({ label, used }) => [label, used.toFixed(2)]), [['最大的專案：素材備份', '0.32'], ['第二大：測試有聲書', '0.07']]);
  assert.equal(all.github.runs, 24);
  assert.deepEqual([all.lamps.github, all.lamps.firebase].map(({ state, highest }) => [state, Math.round(highest)]), [['ok', 32], ['ok', 12]]);
  assert.doesNotMatch(JSON.stringify(all), /fixture|PRIVATE KEY|example\.test/);

  const nearly = await three({ download: 8.6e9 });
  assert.deepEqual([nearly.summary.level, nearly.summary.yellow, nearly.lamps.firebase.state], ['yellow', ['Firebase 這個月下載量'], 'near']);
  assert.equal((await three({ download: 9.9e9 })).lamps.firebase.state, 'full');
  const down = await three({ unavailable: ['firebase'] });
  assert.deepEqual([down.summary.level, down.summary.incomplete, down.lamps.firebase.state, down.lamps.github.state], ['yellow', true, 'missing', 'ok']);
  const some = await three({ unavailable: ['storage/total_bytes'] });
  assert.deepEqual([some.firebase.quotas[2].used, some.lamps.firebase.state], [null, 'part']);
  const broken = await three({}, { ...statsFullEnv, FIREBASE_STATS_KEY: '{"project_id":"fixture-project","private_key":"壞掉"}' });
  assert.equal(broken.lamps.firebase.state, 'missing');
  const check = await three({ extraFailed: true });
  assert.deepEqual([check.summary.red, check.github.failed, check.lamps.github.state], [['測試有聲書的自動檢查沒過'], ['測試有聲書'], 'error']);
  assert.equal(githubUnavailable.lamps.github.state, 'missing');

  const restricted = await makeStatsLoader({ clock: () => start, fetcher: async (url, options) => {
    if (options.body?.includes('views:')) return Response.json({ errors: [{ message: 'forbidden fixture-raw' }] });
    return upstream(url, options);
  } })(statsTestEnv);
  assert.equal(restricted.quotas[0].used, 81357);
  assert.equal(restricted.traffic, null);

  const redirects = await makeStatsLoader({ clock: () => start, fetcher: async (url, options) => {
    assert.equal(options.redirect, 'manual');
    assert.match(url, /^https:\/\/(?:api\.cloudflare\.com|api\.github\.com)\//);
    if (url.startsWith('https://api.github.com/')) return Response.redirect('https://elsewhere.example/', 302);
    return upstream(url, options);
  } })(statsTestEnv);
  assert.equal(redirects.github.projects[0].check, 'unavailable');
  assert.equal(redirects.quotas[0].used, 81357);

  let rollover = Date.parse('2026-07-31T23:59:00Z');
  const missing = makeStatsLoader({ clock: () => rollover, fetcher: () => assert.fail('No credentials: no network call') });
  const winter = await missing({});
  assert.equal(winter.resetHour, 10);
  assert.equal(winter.quotas[0].used, null);
  assert.equal(winter.summary.incomplete, true);
  rollover += 60001;
  assert.equal((await missing({})).updatedAt, rollover);
  assert.deepEqual([quotaLevel(79, 100), quotaLevel(80, 100), quotaLevel(95, 100)], ['green', 'yellow', 'red']);
  console.log('PASS 私人數據授權、快取、缺資料降級、三個地方的燈、免費額度與雪梨歸零時間');
}
