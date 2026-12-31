import assert from 'node:assert/strict';
import { issueAuthCookie } from '../lib/private-auth.js';
import { makeStatsLoader, quotaLevel } from '../lib/private-stats.js';
import { makeStatsHandler } from '../functions/api/private/stats.js';
import { onRequestGet as session } from '../functions/api/private/session.js';

export const statsTestEnv = { PRIVATE_PASSWORD: 'browser-fixture-only', CF_ACCOUNT_ID: 'fixture-account', CF_ANALYTICS_TOKEN: 'fixture-cf', GITHUB_STATS_TOKEN: 'fixture-gh' };
export const statsFullEnv = { ...statsTestEnv, FIREBASE_USAGE_URL: 'https://console.firebase.google.com/project/test-only/usage' };
const extraRepos = [
  { name: 'fixture-repo-a', description: '素材備份｜測試用', private: true, size: 337306, pushed_at: '2026-12-01T01:00:00Z', default_branch: 'main' },
  { name: 'fixture-repo-b', description: 'PC 工具｜測試有聲書（原始碼）', private: true, size: 70349, pushed_at: '2026-12-01T00:00:00Z', default_branch: 'main' },
  { name: 'fixture-repo-c', description: null, private: true, size: 10, pushed_at: '2026-10-01T00:00:00Z', default_branch: 'main' },
];
const grouped = (values) => [{ sum: values }];
const invocation = ([scriptName, status, requests, errors = requests]) => ({ dimensions: { scriptName, status }, sum: { requests, errors } });
const bucket = (storageClass, sample, payloadSize) => ({ dimensions: { bucketName: 'fixture-bucket', storageClass, ...sample }, max: { payloadSize, metadataSize: 0 } });

export function statsFixture({ unavailable = [], errors = 0, failed = false, workerRequests = 81234, invocations = null, extra = false, extraFailed = false } = {}) {
  return async (url, options) => {
    if (url.startsWith('https://api.cloudflare.com/')) {
      const { query } = JSON.parse(options.body);
      const sizes = { max: { databaseSizeBytes: 250000000, storedBytes: 125000000 } };
      const plots = {
        workers: [...grouped({ requests: workerRequests, errors }), ...(invocations?.workers ?? []).map(invocation)],
        pages: [...grouped({ requests: 123, errors: 0 }), ...(invocations?.pages ?? []).map(invocation)],
        views: [['newformula.pages.dev', 645], ['avalon', 88], ['werewolf', 329], ['texas-holdem', 257], ['liar-dice', 186], ['chinese-chess', 104],
          ['private-stats-preview.newformula.pages.dev', 2], ['werewolf-preview', 1], ['avalon-preview', 6], ['texas-holdem-preview', 3],
          ['liar-dice-preview', 4], ['chinese-chess-preview', 5], ['unrelated.example', 999]]
          .map(([host, count]) => ({ dimensions: { requestHost: host.includes('.') ? host : `${host}.gametime-library-f5948618.workers.dev`, requestPath: '/' }, count }))
          // 在官網底下玩的算那款遊戲的（這裡從上面各扣掉一些，加起來還是一樣多）
          .concat([['/play/liar-dice/', 20], ['/play/werewolf/', 7], ['/play/not-a-game/', 3]].map(([requestPath, count]) => ({ dimensions: { requestHost: 'newformula.pages.dev', requestPath }, count })))
          .map((row) => ({ ...row, count: row.count - ({ 'newformula.pages.dev/': 3, 'liar-dice.gametime-library-f5948618.workers.dev/': 20, 'werewolf.gametime-library-f5948618.workers.dev/': 7 }[row.dimensions.requestHost + row.dimensions.requestPath] ?? 0) })),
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
    const gh = new URL(url);
    if (gh.hostname !== 'api.github.com') throw new Error('Unexpected fixture host');
    if (unavailable.includes('github')) return Response.json({ privateRawField: 'fixture-raw' }, { status: 403 });
    if (gh.pathname === '/user/repos') return Response.json([
      ...['newformula-toolbox', 'avalon', 'werewolf', 'texas-holdem', 'liar-dice', 'chinese-chess'].map((name, i) => ({ name, size: 15000 - i, pushed_at: '2026-12-01T09:15:00Z', default_branch: 'main', node_id: 'fixture-repo' })),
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
  assert.equal(info.registered, null, '資料庫讀不到就寫讀不到，不可以寫 0');
  assert.equal(info.traffic, 1609);
  assert.deepEqual(info.sites.map((site) => site.views), [645, 88, 329, 257, 186, 104], '在官網底下玩的算那款遊戲，不算官網');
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

  // 已註冊人數：用真的資料表算，只算有 Google 帳號的；回傳的資料裡不可以有名字和帳號編號；沒解鎖的人連問都不會問
  const { DatabaseSync } = await import('node:sqlite');
  const sql = new DatabaseSync(':memory:');
  sql.exec('CREATE TABLE players (id TEXT PRIMARY KEY, name TEXT NOT NULL)');
  for (const [id, name] of [['g:900001', '甲測試'], ['g:900002', '乙測試'], ['g:900003', '丙測試'], ['tb-1', '測試員']]) sql.prepare('INSERT INTO players VALUES (?, ?)').run(id, name);
  let asked = 0;
  const GAME_DB = { prepare: (text) => ({ first: async () => { asked++; return sql.prepare(text).get(); } }) };
  const members = makeStatsHandler(makeStatsLoader({ clock: () => start, fetcher: statsFixture() }));
  const ask = (Cookie) => members({ request: new Request('https://example.test/api/private/stats', { headers: { Cookie } }), env: { ...statsTestEnv, GAME_DB } });
  assert.equal((await ask('')).status, 401);
  assert.equal(asked, 0);
  const counted = await (await ask(cookie)).text();
  assert.equal(JSON.parse(counted).registered, 3);
  assert.doesNotMatch(counted, /g:9|90000[123]|[甲乙丙]測試/);
  await ask(cookie);
  assert.equal(asked, 1, '5 分鐘內重開不用再問資料庫');

  // 燈只在真的出事時變色：零星斷線照樣綠；斷線特別多黃；程式當掉、超過運算額度、沒看過的錯誤，一次就紅；預覽站不算
  const verdict = async (workers, pages = [], more = {}) => {
    const { summary, lamps, errors, drops } = await makeStatsLoader({ clock: () => start, fetcher: statsFixture({ workerRequests: 100, invocations: { workers, pages }, ...more }) })(statsTestEnv);
    return [summary.level, lamps.cloudflare.state, errors, drops];
  };
  const quietDay = ['site', 'success', 380, 0];
  for (const [name, wanted, ...rows] of [
    ['12/24 那天的 4 次斷線', ['green', 'ok', 0, 4], [], [quietDay, ['site', 'internalError', 2], ['trip', 'success', 17, 0], ['trip', 'internalError', 2], ['trip', 'clientDisconnected', 1, 0]]],
    ['還差一次', ['green', 'ok', 0, 19], [], [quietDay, ['site', 'internalError', 19]]],
    ['剛好 5%', ['yellow', 'drops', 0, 20], [], [quietDay, ['site', 'internalError', 20]]],
    ['次數多但比例很小', ['green', 'ok', 0, 40], [], [['site', 'success', 5000, 0], ['site', 'internalError', 40]]],
    ['小程式整個連不上，不會被別的程式蓋掉', ['yellow', 'drops', 0, 30], [['big', 'success', 9000, 0], ['small', 'internalError', 30]]],
    ['程式當掉', ['red', 'error', 1, 0], [quietDay, ['site', 'scriptThrewException', 1]]],
    ['超過運算額度', ['red', 'error', 1, 2], [], [quietDay, ['site', 'exceededResources', 1], ['site', 'internalError', 2]]],
    ['沒看過的錯誤', ['red', 'error', 1, 0], [['site', 'somethingNew', 1]]],
    ['預覽站', ['green', 'ok', 0, 0], [['game-preview', 'scriptThrewException', 9]], [['site-preview', 'exceededResources', 67], ['site-preview', 'internalError', 50]]],
  ]) assert.deepEqual(await verdict(...rows), wanted, name);
  // 額度照樣把預覽站算進去；快滿了比斷線優先；一半讀不到時，另一半的錯誤還是要紅
  assert.deepEqual(await verdict([['site', 'internalError', 6000]], [], { workerRequests: 80000 }), ['yellow', 'near', 0, 6000]);
  assert.deepEqual(await verdict([['game-preview', 'success', 96000, 0]]), ['red', 'full', 0, 0]);
  assert.deepEqual(await verdict([['site', 'scriptThrewException', 1]], [], { unavailable: ['pages'] }), ['red', 'error', null, null]);
  assert.deepEqual(await verdict([], [], { unavailable: ['pages'] }), ['yellow', 'part', null, null]);

  // 每一種每小時一筆、一次最多 1000 筆：遊戲房間到 100 種都還要讀得到，而且只算每一種最新的那一筆
  const many = (kinds) => async (url, options) => {
    const reply = await statsFixture({ workerRequests: 100 })(url, options);
    const query = options.body ? JSON.parse(options.body).query : '';
    if (!query.includes('objectStorage:')) return reply;
    const [, limit, from, to] = query.match(/objectStorage: \w+\(limit: (\d+), filter: { datetime_geq: "([^"]+)", datetime_leq: "([^"]+)"/);
    const rows = [], hour = 3600000;
    for (let t = Math.floor(Date.parse(to) / hour) * hour; t >= Date.parse(from); t -= hour) {
      for (let i = 0; i < kinds; i++) rows.push({ dimensions: { namespaceId: `kind-${i}`, datetimeHour: new Date(t).toISOString() }, max: { storedBytes: Date.parse(to) - t < hour ? 1e6 : 9e9 } });
    }
    const body = await reply.json();
    body.data.viewer.accounts[0].objectStorage = rows.slice(0, Number(limit));
    return Response.json(body);
  };
  for (const kinds of [29, 100]) {
    const { quotas, lamps } = await makeStatsLoader({ clock: () => start, fetcher: many(kinds) })(statsTestEnv);
    assert.equal(quotas.find(({ label }) => label === '遊戲房間存放容量').used, kinds / 1000, `${kinds} 種房間`);
    assert.equal(lamps.cloudflare.state, 'ok');
  }

  const partial = await makeStatsLoader({ clock: () => start, fetcher: statsFixture({ unavailable: ['pages', 'r2Ops', 'views'], errors: 1, failed: true }) })(statsTestEnv);
  assert.equal(partial.traffic, null);
  assert.equal(partial.errors, null);
  assert.equal(partial.summary.level, 'red');
  assert.equal(partial.quotas[0].used, null);
  assert.equal(partial.quotas[2].used, null);
  assert.equal(partial.quotas[4].used, 190000);
  assert.equal(partial.github.projects[2].check, 'failed');

  const healthy = await makeStatsLoader({ clock: () => start, fetcher: statsFixture({ workerRequests: 100 }) })(statsTestEnv);
  assert.deepEqual(healthy.summary, { level: 'green', red: [], yellow: [], tidy: [], unstable: false, incomplete: false });
  assert.deepEqual(healthy.github.projects.map((p) => p.check), ['passed', 'none', 'none', 'none', 'none', 'none']);
  const envHandler = makeStatsHandler(makeStatsLoader({ clock: () => start, fetcher: statsFixture({ workerRequests: 100 }) }));
  const atHost = async (host) => (await envHandler({
    request: new Request('https://' + host + '/api/private/stats', { headers: { Cookie: cookie } }), env: statsTestEnv,
  })).json();
  const demo = await atHost('private-stats-preview.newformula.pages.dev');
  assert.deepEqual(demo.sites.map((site) => site.views), [2, 6, 1, 3, 4, 5]);
  assert.equal(demo.traffic, 21);
  const production = await atHost('newformula.pages.dev');
  assert.deepEqual(production.sites.map((site) => site.views), [645, 88, 329, 257, 186, 104]);
  assert.equal(production.traffic, 1609);
  const quiet = await makeStatsLoader({ clock: () => start, fetcher: async (...args) => {
    const res = await upstream(...args);
    const data = await res.json();
    const account = data.data?.viewer?.accounts?.[0];
    if (account?.views) account.views = account.views.slice(0, 1);
    return Response.json(data);
  } })(statsTestEnv);
  assert.deepEqual(quiet.sites.map((site) => site.views), [642, 0, 0, 0, 0, 0]);
  assert.equal(quiet.traffic, 642);
  const githubUnavailable = await makeStatsLoader({ clock: () => start, fetcher: statsFixture({ workerRequests: 100, unavailable: ['github'] }) })(statsTestEnv);
  assert.equal(githubUnavailable.summary.level, 'yellow');
  assert.equal(githubUnavailable.summary.incomplete, true);

  // GitHub 鑰匙只開放五個專案時：不亂猜最大的專案，也不讓整頁變黃
  assert.deepEqual(healthy.lamps, { github: { state: 'ok', highest: null }, cloudflare: { state: 'ok', highest: healthy.lamps.cloudflare.highest } });
  assert.deepEqual([healthy.github.connected, healthy.github.quotas], [false, []]);
  // Firebase 只有一個連結：設定裡的網址要是 Firebase 官方的，不然就開首頁
  assert.equal(healthy.firebase, 'https://console.firebase.google.com/');
  assert.equal(Math.round(healthy.lamps.cloudflare.highest), 12);

  // 三個地方都接好
  const three = (options, env = statsFullEnv) => makeStatsLoader({ clock: () => start, fetcher: statsFixture({ workerRequests: 100, extra: true, ...options }) })(env);
  const all = await three();
  assert.deepEqual(all.summary, { level: 'green', red: [], yellow: [], tidy: [], unstable: false, incomplete: false });
  assert.equal(all.firebase, statsFullEnv.FIREBASE_USAGE_URL);
  assert.equal((await three({}, { ...statsFullEnv, FIREBASE_USAGE_URL: 'https://console.firebase.google.com.elsewhere.example/' })).firebase, 'https://console.firebase.google.com/');
  assert.deepEqual(all.github.quotas.map(({ label, used }) => [label, used.toFixed(2)]), [['素材備份（最大）', '0.32'], ['測試有聲書（第二大）', '0.07']]);
  assert.equal(all.github.runs, 24);
  assert.deepEqual(all.lamps.github, { state: 'ok', highest: null });
  // 單一專案大小只是建議：剛好 5 GB 還是綠，超過才提醒整理，再大也只會黃、不會紅；自動檢查沒過照樣優先紅
  const sized = (gb, more = {}) => makeStatsLoader({ clock: () => start, fetcher: async (url, options) => {
    const reply = await statsFixture({ workerRequests: 100, extra: true, ...more })(url, options);
    if (!url.includes('/user/repos')) return reply;
    const repos = await reply.json();
    repos.reduce((a, b) => (b.size > a.size ? b : a)).size = gb * 1048576;
    return Response.json(repos);
  } })(statsFullEnv);
  for (const [gb, level, state, tidy] of [[0.94, 'green', 'ok', []], [5, 'green', 'ok', []], [5.1, 'yellow', 'tidy', ['素材備份']], [50, 'yellow', 'tidy', ['素材備份']]]) {
    const { summary, lamps } = await sized(gb);
    assert.deepEqual([summary.level, lamps.github.state, summary.tidy, summary.red, summary.yellow, lamps.cloudflare.state], [level, state, tidy, [], [], 'ok'], `${gb} GB`);
  }
  assert.equal((await sized(9, { extraFailed: true })).lamps.github.state, 'error');
  assert.doesNotMatch(JSON.stringify(all), /fixture/);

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
