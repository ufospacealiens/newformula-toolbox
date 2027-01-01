const HOUR = 3600000, DAY = 24 * HOUR;
const GB = 1e9;
const GROUP_LIMIT = 1000;
const MISSING = null;

const sites = [
  ['newformula-toolbox', '官網', 'newformula.pages.dev'],
  ['avalon', '阿瓦隆'], ['werewolf', '狼人殺'], ['texas-holdem', '德州撲克・21點'],
  ['liar-dice', '吹牛骰子'], ['chinese-chess', '象棋'],
].map(([id, label, host]) => ({ id, label, host: host || `${id}.gametime-library-f5948618.workers.dev` }));

const classA = new Set(('ListBuckets PutBucket ListObjects ListObjectsV2 PutObject CopyObject CompleteMultipartUpload '
  + 'CreateMultipartUpload LifecycleStorageTierTransition ListMultipartUploads UploadPart UploadPartCopy ListParts '
  + 'PutBucketEncryption PutBucketCors PutBucketLifecycleConfiguration').toLowerCase().split(' '));
const classB = new Set(('HeadBucket HeadObject GetObject UsageSummary GetBucketEncryption GetBucketLocation '
  + 'GetBucketCors GetBucketLifecycleConfiguration').toLowerCase().split(' '));

const time = (ms) => new Date(ms).toISOString();
const number = (value) => Number.isFinite(value) && value >= 0 ? value : MISSING;
const add = (values) => values.some((value) => number(value) === null) ? MISSING : values.reduce((a, b) => a + b, 0);
const storageClass = (row) => String(row?.dimensions?.storageClass ?? '').toLowerCase().replace(/[^a-z]/g, '');
const knownClass = (row) => ['standard', 'infrequentaccess'].includes(storageClass(row));
const size = (row) => add([row.max?.payloadSize, row.max?.metadataSize]);

async function fetchJson(fetcher, url, options, graphql = false) {
  try {
    // Older Pages compatibility dates reject redirect: 'error' before issuing the request.
    // Keep redirects disabled to avoid forwarding the authorization header to another origin.
    const response = await fetcher(url, { ...options, redirect: 'manual', signal: AbortSignal.timeout(4500) });
    return response.ok || (graphql && response.status === 400) ? await response.json() : MISSING;
  } catch { return MISSING; }
}

async function analytics(env, fetcher, datasets) {
  if (!env.CF_ACCOUNT_ID || !env.CF_ANALYTICS_TOKEN) return {};

  async function run(entries) {
    const fields = entries.map(([name, expression]) => `${name}: ${expression}`).join('\n');
    const query = `query PrivateStats($account: string!) {
      viewer { accounts(filter: { accountTag: $account }) { ${fields} } }
    }`;
    return fetchJson(fetcher, 'https://api.cloudflare.com/client/v4/graphql', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.CF_ANALYTICS_TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables: { account: env.CF_ACCOUNT_ID } }),
    }, true);
  }

  const entries = Object.entries(datasets);
  const batch = await run(entries);
  const account = batch?.data?.viewer?.accounts?.[0];
  if (account) return account;
  // A schema or plan restriction can invalidate the whole query. Retry the fields separately.
  if (!batch?.errors?.length || entries.length === 1) return {};
  const result = {};
  await Promise.all(entries.map(async (entry) => {
    const reply = await run([entry]);
    const field = reply?.data?.viewer?.accounts?.[0]?.[entry[0]];
    if (Array.isArray(field)) result[entry[0]] = field;
  }));
  return result;
}

function group(dataset, from, to, selection, options = '') {
  return `${dataset}(limit: ${GROUP_LIMIT}, filter: { datetime_geq: "${from}", datetime_leq: "${to}" } ${options}) { ${selection} }`;
}

function groups(rows) {
  return Array.isArray(rows) && rows.length < GROUP_LIMIT && rows.every((row) => row && typeof row === 'object') ? rows : MISSING;
}

function sumField(rows, field) {
  return rows ? add(rows.map((row) => row.sum?.[field])) : MISSING;
}

// 今天的錯誤分兩種（2026-12-24 主意大師：以前一次斷線就變紅，太敏感）：
//   errors＝程式當掉、超過運算額度，一次就亮紅燈。沒看過的狀態也算這種，寧可多報。
//   drops＝internalError，Cloudflare 自己連線斷掉，不是程式的錯，平常就會有，只列次數。
// 斷線多到不正常才亮黃燈：同一個程式一天 20 次以上，而且占它 5% 以上（12/11～12/24 最多的一天是 2 次）。
// 名字結尾是 -preview 的是測試用的預覽站，朋友碰不到，不算。
const DROPS_MANY = 20, DROPS_SHARE = 0.05;
function failures(rows) {
  if (!rows) return { errors: MISSING, drops: MISSING, unstable: false };
  const live = rows.filter((row) => !String(row.dimensions?.scriptName ?? '').endsWith('-preview'));
  const dropped = (row) => row.dimensions?.status === 'internalError';
  const scripts = new Map();
  for (const row of live) {
    const one = scripts.get(row.dimensions?.scriptName) ?? { requests: 0, drops: 0 };
    one.requests += row.sum?.requests ?? 0;
    if (dropped(row)) one.drops += row.sum?.errors ?? 0;
    scripts.set(row.dimensions?.scriptName, one);
  }
  return {
    errors: sumField(live.filter((row) => !dropped(row)), 'errors'), drops: sumField(live.filter(dropped), 'errors'),
    unstable: [...scripts.values()].some(({ requests, drops }) => drops >= DROPS_MANY && drops >= requests * DROPS_SHARE),
  };
}

function latestTotal(rows, key, measure) {
  if (!rows?.length) return MISSING;
  const latest = new Map();
  for (const row of rows) {
    const id = key(row.dimensions);
    if (!id) return MISSING;
    if (!latest.has(id)) latest.set(id, measure(row));
  }
  return add([...latest.values()]);
}

function r2Operations(rows, actions) {
  if (!rows) return MISSING;
  const matching = rows.filter((row) => actions.has(String(row.dimensions?.actionType ?? '').toLowerCase()));
  if (matching.some((row) => !knownClass(row))) return MISSING;
  return sumField(matching.filter((row) => storageClass(row) === 'standard'), 'requests');
}

async function cloudflare(env, fetcher, now, preview) {
  const end = time(now);
  const dayStart = Math.floor(now / DAY) * DAY;
  const today = time(dayStart);
  const date = new Date(now);
  const monthStart = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
  const month = time(monthStart);
  // 存放容量只要最新一筆，但 Cloudflare 每小時、每一種都給一筆。拿兩天的話，遊戲房間 29 種就超過 1000 筆讀不到（2026-12-26）
  const recent = time(now - 6 * HOUR);
  const daily = (dataset, selection) => group(dataset, today, end, selection);
  const storage = (dataset, selection) => group(dataset, recent, end, selection, 'orderBy: [datetimeHour_DESC]');

  const [traffic, r2, databases] = await Promise.all([
    analytics(env, fetcher, {
      workers: daily('workersInvocationsAdaptive', 'dimensions { scriptName status } sum { requests errors }'),
      pages: daily('pagesFunctionsInvocationsAdaptiveGroups', 'dimensions { scriptName status } sum { requests errors }'),
      views: daily('rumPageloadEventsAdaptiveGroups', 'dimensions { requestHost requestPath } count'),
    }),
    analytics(env, fetcher, {
      r2Now: storage('r2StorageAdaptiveGroups', 'dimensions { bucketName storageClass datetimeHour } max { payloadSize metadataSize }'),
      r2Daily: group('r2StorageAdaptiveGroups', month, end, 'dimensions { bucketName storageClass date } max { payloadSize metadataSize }'),
      r2Ops: group('r2OperationsAdaptiveGroups', month, end, 'dimensions { actionType storageClass } sum { requests }'),
    }),
    analytics(env, fetcher, {
      d1: daily('d1AnalyticsAdaptiveGroups', 'sum { rowsRead rowsWritten }'),
      d1Storage: storage('d1StorageAdaptiveGroups', 'dimensions { databaseId datetimeHour } max { databaseSizeBytes }'),
      objects: daily('durableObjectsInvocationsAdaptiveGroups', 'sum { requests }'),
      objectUsage: daily('durableObjectsPeriodicGroups', 'sum { duration rowsRead rowsWritten }'),
      objectStorage: storage('durableObjectsSqlStorageGroups', 'dimensions { namespaceId datetimeHour } max { storedBytes }'),
    }),
  ]);

  const workers = groups(traffic.workers), pages = groups(traffic.pages), views = groups(traffic.views);
  // 遊戲放在官網網址底下（/play/代號/，2026-12-26）：這些算那款遊戲的，不算官網的
  const HOME = preview ? 'private-stats-preview.newformula.pages.dev' : 'newformula.pages.dev';
  const gameAt = (row) => row.dimensions?.requestHost === HOME ? sites.find(({ id }) => String(row.dimensions.requestPath ?? '').startsWith(`/play/${id}/`))?.id : undefined;
  const siteViews = sites.map(({ id, label, host }) => {
    const own = id === 'newformula-toolbox' ? HOME : preview ? id + '-preview.gametime-library-f5948618.workers.dev' : host;
    const observations = views?.filter((row) => { const game = gameAt(row); return game ? game === id : row.dimensions?.requestHost === own; });
    return { id, label, views: observations ? add(observations.map((row) => row.count)) : MISSING };
  });
  const failed = [failures(workers), failures(pages)];
  const errors = add(failed.map((part) => part.errors)), drops = add(failed.map((part) => part.drops));
  const backendErrors = failed.some((part) => part.errors > 0), unstable = failed.some((part) => part.unstable);
  const currentR2 = latestTotal(groups(r2.r2Now), (d) => d?.bucketName && `${d.bucketName}:${d.storageClass}`, size);
  const r2Daily = groups(r2.r2Daily);
  const standard = r2Daily?.filter((row) => storageClass(row) === 'standard');
  const daysSampled = new Set(standard?.map((row) => row.dimensions?.date));
  const elapsedDays = (dayStart - monthStart) / DAY;
  const monthBytes = standard?.length && !r2Daily.some((row) => !knownClass(row)) && daysSampled.size >= Math.max(1, elapsedDays)
    ? add(standard.map(size)) : MISSING;
  const ops = groups(r2.r2Ops), d1 = groups(databases.d1), objects = groups(databases.objects), usage = groups(databases.objectUsage);
  const d1Quotas = [
    quota('D1 今天讀取', sumField(d1, 'rowsRead'), 5000000, '列'),
    quota('D1 今天寫入', sumField(d1, 'rowsWritten'), 100000, '列'),
    quota('D1 存放容量', toGB(latestTotal(groups(databases.d1Storage), (d) => d?.databaseId, (row) => row.max?.databaseSizeBytes)), 5, 'GB'),
  ];
  const roomQuotas = [
    quota('遊戲房間今天的呼叫（分析值）', sumField(objects, 'requests'), 100000),
    quota('遊戲房間今天的運算用量', sumField(usage, 'duration'), 13000, 'GB・秒'),
    quota('遊戲房間今天讀取', sumField(usage, 'rowsRead'), 5000000, '列'),
    quota('遊戲房間今天寫入', sumField(usage, 'rowsWritten'), 100000, '列'),
    quota('遊戲房間存放容量', toGB(latestTotal(groups(databases.objectStorage), (d) => d?.namespaceId, (row) => row.max?.storedBytes)), 5, 'GB'),
  ];

  return {
    viewTotal: add(siteViews.map((site) => site.views)),
    r2Bytes: currentR2, errors, drops, backendErrors, unstable, siteViews,
    quotas: [
      quota('網站後台今天的請求', add([sumField(workers, 'requests'), sumField(pages, 'requests')]), 100000),
      quota('R2 本月標準容量（估算）', monthBytes === null ? MISSING : monthBytes / (30 * GB), 10, 'GB・月'),
      quota('R2 本月寫入（A 類）', r2Operations(ops, classA), 1000000),
      quota('R2 本月讀取（B 類）', r2Operations(ops, classB), 10000000),
      ...d1Quotas.map((item) => ({ ...item, group: 'd1' })),
      ...roomQuotas.map((item) => ({ ...item, group: 'rooms' })),
    ],
  };
}

const toGB = (bytes) => bytes === null ? MISSING : bytes / GB;
const timestamp = (value) => typeof value === 'string' && value.length <= 30 && Number.isFinite(Date.parse(value))
  ? time(Date.parse(value)) : MISSING;

const quota = (label, used, limit, unit = '次') => ({ label, used, limit, unit });

// GitHub 專案的中文名字：從 GitHub 上的說明現讀。這個儲存庫是公開的，私人專案的名字不可以寫在這裡
function repoLabel(repo) {
  const [first, second] = String(repo.description ?? '').split(/[｜：:（(。，]/).map((part) => part.trim());
  return (/^(PC 工具|網頁工具|網頁遊戲|私人展示)$/.test(first) && second || first || String(repo.name)).slice(0, 14);
}

async function github(env, fetcher, now) {
  const none = { projects: sites.map(({ id, label }) => ({ id, label, updated: MISSING, check: 'unavailable' })), quotas: [], runs: MISSING, failed: [], connected: false };
  if (!env.GITHUB_STATS_TOKEN) return none;
  const get = (path) => fetchJson(fetcher, `https://api.github.com/${path}`, {
    headers: {
      Authorization: `Bearer ${env.GITHUB_STATS_TOKEN}`, Accept: 'application/vnd.github+json',
      'User-Agent': 'Newformula-Private-Stats', 'X-GitHub-Api-Version': '2022-11-28',
    },
  });
  const all = await get('user/repos?affiliation=owner&sort=pushed&per_page=100');
  if (!Array.isArray(all)) return none;
  const runs = (repo, query) => get(`repos/ufospacealiens/${encodeURIComponent(repo.name)}/actions/runs?status=completed&per_page=1&${query}`);
  const bad = ['failure', 'timed_out', 'action_required', 'startup_failure'];
  const date = new Date(now), month = time(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1)).slice(0, 10);
  const counts = [], failed = [];

  const projects = await Promise.all(sites.map(async ({ id, label }) => {
    const repo = all.find((item) => item?.name === id);
    let check = 'unavailable';
    if (typeof repo?.default_branch === 'string' && repo.default_branch.length < 256) {
      const result = await runs(repo, `branch=${encodeURIComponent(repo.default_branch)}`);
      if (Array.isArray(result?.workflow_runs)) {
        const run = result.workflow_runs[0];
        if (!run) check = 'none';
        else if (run.conclusion === 'success') check = 'passed';
        else check = bad.includes(run.conclusion) ? 'failed' : 'other';
        // 這個月沒跑過就不用再問一次
        counts.push(!run || String(run.created_at) < month ? 0 : number((await runs(repo, `created=%3E%3D${month}`))?.total_count));
      }
    }
    return { id, label, updated: timestamp(repo?.pushed_at), check };
  }));

  // 鑰匙只開放那五個專案時，看不到真正最大的專案，寧可不寫，也不要寫錯
  const others = all.filter((item) => item && !sites.some(({ id }) => id === item.name));
  if (!others.length) return { ...none, projects };
  // 一次最多再問 15 個這個月動過的，免得超過 Cloudflare 一次能問的次數
  await Promise.all(others.filter((repo) => String(repo.pushed_at) >= month).slice(0, 15).map(async (repo) => {
    const result = await runs(repo, `created=%3E%3D${month}`);
    counts.push(number(result?.total_count));
    if (bad.includes(result?.workflow_runs?.[0]?.conclusion)) failed.push(repoLabel(repo));
  }));
  const biggest = all.filter((repo) => number(repo?.size) !== null).sort((a, b) => b.size - a.size).slice(0, 2);
  return {
    projects, connected: true, runs: add(counts), failed,
    // 5 GB 是 GitHub 強烈建議的單一專案大小，不是容量上限：超過只提醒整理（黃），不會變紅。GitHub 給的單位是 KB
    quotas: biggest.map((repo, i) => ({ ...quota(`${repoLabel(repo)}（${['最大', '第二大'][i]}）`, repo.size / 1048576, 5, 'GB'), name: repoLabel(repo) })),
  };
}

// Firebase：免費方案不讓別的網站自動讀用量（2026-12-24 實測，Google 要求先開付費），所以只給一個按鈕，打開它自己的用量頁。
// 網址裡有專案名稱，這個儲存庫是公開的，放在 Cloudflare 的設定裡，解鎖後才給
const FIREBASE = 'https://console.firebase.google.com/';
const firebaseUrl = (env) => String(env.FIREBASE_USAGE_URL ?? '').startsWith(FIREBASE) ? env.FIREBASE_USAGE_URL : FIREBASE;

// 最上面的燈：一個地方一格。state：ok 正常、near 快滿了、full 滿了、tidy 該整理了（只有 GitHub）、error 有錯誤、drops 斷線特別多、part 部分讀不到、missing 讀不到
function lamp(quotas, { error = false, unstable = false, incomplete = false } = {}) {
  const known = quotas.filter(({ used }) => used !== null);
  const highest = known.length ? Math.max(...known.map(({ used, limit }) => used / limit * 100)) : MISSING;
  const levels = quotas.map(({ used, limit }) => quotaLevel(used, limit));
  const state = levels.includes('red') ? 'full' : error ? 'error' : levels.includes('yellow') ? 'near' : unstable ? 'drops'
    : quotas.length && !known.length ? 'missing' : incomplete || levels.includes('missing') ? 'part' : 'ok';
  return { state, highest };
}

const sydneyHour = new Intl.DateTimeFormat('en-AU', { timeZone: 'Australia/Sydney', hour: 'numeric', hourCycle: 'h23' });

export function quotaLevel(used, limit) {
  if (used === null) return 'missing';
  if (used >= limit * 0.95) return 'red';
  if (used >= limit * 0.8) return 'yellow';
  return 'green';
}

// 已註冊人數：第一次用 Google 登入就會有一個帳號，之後再登入不會多算；訪客沒有帳號，不算。只拿總數，不拿名字和編號
async function registered(env) {
  try { return number((await env.GAME_DB.prepare("SELECT COUNT(*) AS n FROM players WHERE id LIKE 'g:%'").first())?.n); } catch { return MISSING; }
}

export function makeStatsLoader({ fetcher = (...args) => fetch(...args), clock = Date.now } = {}) {
  let cached;
  return async (env, preview = false) => {
    const now = clock();
    const day = Math.floor(now / DAY);
    if (cached?.day === day && cached.preview === preview && cached.expires > now) return cached.value;
    const [cf, gh, members] = await Promise.all([cloudflare(env, fetcher, now, preview), github(env, fetcher, now), registered(env)]);
    const { projects } = gh;
    // GitHub 帳務報表另需 Plan 讀取權限。這裡的金鑰只用來讀專案資訊與工作流程。
    const watched = cf.quotas;
    const tidy = gh.quotas.filter(({ used, limit }) => used > limit).map(({ name }) => name);
    const at = (level) => watched.filter(({ used, limit }) => quotaLevel(used, limit) === level).map(({ label }) => label);
    const red = at('red'), yellow = at('yellow');
    if (cf.backendErrors) red.push('今天有網站後台錯誤');
    const broken = [...projects.filter((project) => project.check === 'failed').map(({ label }) => label), ...gh.failed];
    for (const label of broken) red.push(`${label}的自動檢查沒過`);
    const cfMissing = cf.viewTotal === null || cf.r2Bytes === null || cf.errors === null;
    const ghMissing = projects.some((project) => project.updated === null || project.check === 'unavailable') || (gh.connected && gh.runs === null);
    const incomplete = watched.some((item) => item.used === null) || cfMissing || ghMissing;
    const ghLamp = lamp([], { error: broken.length > 0, incomplete: ghMissing });
    if (tidy.length && !broken.length) ghLamp.state = 'tidy';
    if (projects.every((project) => project.updated === null)) ghLamp.state = 'missing';
    const value = {
      updatedAt: clock(), resetHour: Number(sydneyHour.format((day + 1) * DAY)),
      summary: { level: red.length ? 'red' : yellow.length || tidy.length || cf.unstable || incomplete ? 'yellow' : 'green', red, yellow, tidy, unstable: cf.unstable, incomplete },
      lamps: { github: ghLamp, cloudflare: lamp(cf.quotas, { error: cf.backendErrors, unstable: cf.unstable, incomplete: cfMissing }) },
      registered: members, traffic: cf.viewTotal, r2Bytes: cf.r2Bytes, errors: cf.errors, drops: cf.drops,
      quotas: cf.quotas, sites: cf.siteViews, firebase: firebaseUrl(env),
      github: { projects, quotas: gh.quotas, runs: gh.runs, failed: gh.failed, connected: gh.connected },
    };
    cached = { day, preview, expires: value.updatedAt + 300000, value };
    return value;
  };
}
