const DAY = 86400000;
const GB = 1e9;
const GROUP_LIMIT = 1000;
const MISSING = null;

const sites = [
  ['newformula-toolbox', '官網', 'newformula.pages.dev'],
  ['werewolf', '狼人殺'], ['texas-holdem', '德州撲克'],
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
  for (const entry of entries) {
    const reply = await run([entry]);
    const field = reply?.data?.viewer?.accounts?.[0]?.[entry[0]];
    if (Array.isArray(field)) result[entry[0]] = field;
  }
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
  const recent = time(now - 2 * DAY);
  const daily = (dataset, selection) => group(dataset, today, end, selection);
  const storage = (dataset, selection) => group(dataset, recent, end, selection, 'orderBy: [datetimeHour_DESC]');

  const [traffic, r2, databases] = await Promise.all([
    analytics(env, fetcher, {
      workers: daily('workersInvocationsAdaptive', 'sum { requests errors }'),
      pages: daily('pagesFunctionsInvocationsAdaptiveGroups', 'sum { requests errors }'),
      views: daily('rumPageloadEventsAdaptiveGroups', 'dimensions { requestHost } count'),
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
  const siteViews = sites.map(({ id, label, host }) => {
    const previewHost = id === 'newformula-toolbox' ? 'private-stats-preview.newformula.pages.dev'
      : id + '-preview.gametime-library-f5948618.workers.dev';
    const observations = views?.filter((row) => row.dimensions?.requestHost === (preview ? previewHost : host));
    return { id, label, views: observations ? add(observations.map((row) => row.count)) : MISSING };
  });
  const errors = add([sumField(workers, 'errors'), sumField(pages, 'errors')]);
  const backendErrors = [workers, pages].some((rows) => sumField(rows, 'errors') > 0);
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
    r2Bytes: currentR2, errors, backendErrors, siteViews,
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
    quotas: biggest.map((repo, i) => quota(`${['最大的專案', '第二大'][i]}：${repoLabel(repo)}`, repo.size / 1048576, 1, 'GB')), // GitHub 給的單位是 KB
  };
}

// Firebase：遊戲時光管理器的資料庫。只用「監控檢視者」的鑰匙讀用量，看不到裡面的資料
const base64url = (data) => btoa(String.fromCharCode(...new Uint8Array(typeof data === 'string' ? new TextEncoder().encode(data) : data)))
  .replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');

async function googleToken(key, fetcher, now) {
  const iat = Math.floor(now / 1000);
  const claim = [{ alg: 'RS256', typ: 'JWT' }, { iss: key.client_email, scope: 'https://www.googleapis.com/auth/monitoring.read', aud: 'https://oauth2.googleapis.com/token', iat, exp: iat + 600 }]
    .map((part) => base64url(JSON.stringify(part))).join('.');
  const pem = Uint8Array.from(atob(key.private_key.replace(/-----[^-]+-----|\s/g, '')), (c) => c.charCodeAt(0));
  const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' };
  const signer = await crypto.subtle.importKey('pkcs8', pem, algorithm, false, ['sign']);
  const assertion = `${claim}.${base64url(await crypto.subtle.sign(algorithm, signer, new TextEncoder().encode(claim)))}`;
  const reply = await fetchJson(fetcher, 'https://oauth2.googleapis.com/token', {
    method: 'POST', body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
  });
  return typeof reply?.access_token === 'string' ? reply.access_token : MISSING;
}

async function firebase(env, fetcher, now) {
  if (!env.FIREBASE_STATS_KEY) return { connected: false, quotas: [] };
  let token = MISSING, project = '';
  try {
    const key = JSON.parse(env.FIREBASE_STATS_KEY);
    if (/^[a-z][a-z0-9-]{4,40}$/.test(key.project_id)) { project = key.project_id; token = await googleToken(key, fetcher, now); }
  } catch { /* 鑰匙壞掉就當作讀不到，不把內容寫進任何地方 */ }

  // Google 每隔一段時間才記一次，往回看夠久才拿得到最近一筆
  async function latest(metric, hours) {
    if (!token) return MISSING;
    const query = new URLSearchParams({ filter: `metric.type = "firebasedatabase.googleapis.com/${metric}"`, 'interval.startTime': time(now - hours * 3600000), 'interval.endTime': time(now), view: 'FULL' });
    const reply = await fetchJson(fetcher, `https://monitoring.googleapis.com/v3/projects/${project}/timeSeries?${query}`, { headers: { Authorization: `Bearer ${token}` } });
    const series = reply?.timeSeries;
    return Array.isArray(series) && series.length ? add(series.map((item) => number(Number(item.points?.[0]?.value?.int64Value ?? NaN)))) : MISSING;
  }
  const [connections, sent, stored] = await Promise.all([latest('network/active_connections', 2), latest('network/monthly_sent', 6), latest('storage/total_bytes', 72)]);
  return {
    connected: true,
    quotas: [quota('同時連線', connections, 100, '個'), quota('這個月下載量', toGB(sent), 10, 'GB'), quota('存放空間', toGB(stored), 1, 'GB')],
  };
}

// 最上面的燈：一個地方一格。state：ok 正常、near 快滿了、full 滿了、error 有錯誤、part 部分讀不到、missing 讀不到、off 還沒連接
function lamp(quotas, { error = false, incomplete = false } = {}) {
  const known = quotas.filter(({ used }) => used !== null);
  const highest = known.length ? Math.max(...known.map(({ used, limit }) => used / limit * 100)) : MISSING;
  const levels = quotas.map(({ used, limit }) => quotaLevel(used, limit));
  const state = levels.includes('red') ? 'full' : error ? 'error' : levels.includes('yellow') ? 'near'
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

export function makeStatsLoader({ fetcher = (...args) => fetch(...args), clock = Date.now } = {}) {
  let cached;
  return async (env, preview = false) => {
    const now = clock();
    const day = Math.floor(now / DAY);
    if (cached?.day === day && cached.preview === preview && cached.expires > now) return cached.value;
    const [cf, gh, fb] = await Promise.all([cloudflare(env, fetcher, now, preview), github(env, fetcher, now), firebase(env, fetcher, now)]);
    const { projects } = gh;
    // GitHub 帳務報表另需 Plan 讀取權限。這裡的金鑰只用來讀專案資訊與工作流程。
    const watched = [...cf.quotas, ...gh.quotas.map((item) => ({ ...item, label: `GitHub ${item.label}` })), ...fb.quotas.map((item) => ({ ...item, label: `Firebase ${item.label}` }))];
    const at = (level) => watched.filter(({ used, limit }) => quotaLevel(used, limit) === level).map(({ label }) => label);
    const red = at('red'), yellow = at('yellow');
    if (cf.backendErrors) red.push('今天有網站後台錯誤');
    const broken = [...projects.filter((project) => project.check === 'failed').map(({ label }) => label), ...gh.failed];
    for (const label of broken) red.push(`${label}的自動檢查沒過`);
    const cfMissing = cf.viewTotal === null || cf.r2Bytes === null || cf.errors === null;
    const ghMissing = projects.some((project) => project.updated === null || project.check === 'unavailable') || (gh.connected && gh.runs === null);
    const incomplete = watched.some((item) => item.used === null) || cfMissing || ghMissing;
    const ghLamp = lamp(gh.quotas, { error: broken.length > 0, incomplete: ghMissing });
    if (projects.every((project) => project.updated === null)) ghLamp.state = 'missing';
    const value = {
      updatedAt: clock(), resetHour: Number(sydneyHour.format((day + 1) * DAY)),
      summary: { level: red.length ? 'red' : yellow.length || incomplete ? 'yellow' : 'green', red, yellow, incomplete },
      lamps: {
        github: ghLamp, cloudflare: lamp(cf.quotas, { error: cf.backendErrors, incomplete: cfMissing }),
        firebase: fb.connected ? lamp(fb.quotas) : { state: 'off', highest: MISSING },
      },
      traffic: cf.viewTotal, r2Bytes: cf.r2Bytes, errors: cf.errors,
      quotas: cf.quotas, sites: cf.siteViews, firebase: fb,
      github: { projects, quotas: gh.quotas, runs: gh.runs, failed: gh.failed, connected: gh.connected },
    };
    cached = { day, preview, expires: value.updatedAt + 300000, value };
    return value;
  };
}
