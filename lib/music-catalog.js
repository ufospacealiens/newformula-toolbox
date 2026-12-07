import { json } from './private-auth.js';

const LEGACY_SNAPSHOT = '_music/snapshot.json';
const LEGACY_LOG = '_music/changelog.json';
const LEGACY_INDEX = '_music/index-cache.json';
const HEAD_TTL = 120_000; // 同步被執行環境中斷時，下一次仍可取回租約。
const SHARDS = '0123456789';
const jsonHeaders = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

export function catalogRoot(request, key) {
  const scope = new URL(request.url).hostname === 'newformula.pages.dev' ? 'production' : 'preview';
  return '_music/catalog-v2/' + scope + '/' + key;
}

function objectPath(root, version, name) {
  return root + '/' + version + '/' + name + '.json';
}

async function readJson(bucket, key) {
  const object = await bucket?.get(key);
  return object ? JSON.parse(await object.text()) : null;
}

export async function readCatalogHead(bucket, root) {
  const object = await bucket?.get(root + '/current.json');
  const data = object ? JSON.parse(await object.text()) : {};
  return { ...data, etag: object?.etag };
}

async function putJson(bucket, key, data, onlyIf) {
  return bucket.put(key, JSON.stringify(data), { httpMetadata: { contentType: jsonHeaders['Content-Type'] }, onlyIf });
}

async function setHead(bucket, root, value, etag) {
  return putJson(bucket, root + '/current.json', value, etag
    ? { etagMatches: etag }
    : new Headers({ 'If-None-Match': '*' }));
}

export async function readLegacyLibrary(bucket, key) {
  const log = await readJson(bucket, LEGACY_LOG).catch(() => null);
  const saved = log?.snapshot || await readJson(bucket, LEGACY_SNAPSHOT).catch(() => null);
  if (!Array.isArray(saved?.tracks)) return null;
  if (saved.key ? saved.key !== key : (await readJson(bucket, LEGACY_INDEX))?.key !== key) return null;
  return {
    configured: true,
    provider: saved.provider,
    region: saved.region,
    folderName: saved.folderName,
    cachedAt: saved.cachedAt || 0,
    lastSyncAt: saved.updatedAt || '',
    folders: saved.folders || [],
    stats: saved.stats,
    tracks: saved.tracks.map((track) => track.streamUrl ? track : { ...track, streamUrl: '/api/music/stream/' + track.id }),
    changelog: Array.isArray(log?.entries) ? log.entries : [],
  };
}

export async function readCatalogForSync(bucket, root, key, head) {
  return head.current
    ? readJson(bucket, objectPath(root, head.current.version, 'library'))
    : readLegacyLibrary(bucket, key);
}

export async function catalogResponse(bucket, root, key, head, syncState = '') {
  const headers = { ...jsonHeaders };
  if (syncState) headers['X-Music-Sync-State'] = syncState;
  if (head.checkedAt) headers['X-Music-Checked-At'] = String(head.checkedAt);
  if (head.current) {
    const object = await bucket.get(objectPath(root, head.current.version, 'library'));
    // R2 持有已產出的 JSON，直接送出串流。讀歌單不解析或重序列化每首歌。
    if (object) return new Response(object.body, { headers });
  } else {
    const legacy = await readLegacyLibrary(bucket, key);
    if (legacy) return json(legacy, 200, headers);
  }
  return null;
}

export async function lookupCatalogMedia(bucket, root, key, head, kind, id) {
  if (!head.current) {
    const index = await readJson(bucket, LEGACY_INDEX);
    if (index?.key !== key || !Array.isArray(index[kind])) return null;
    return { region: index.region, item: index[kind].find(([fileId]) => fileId === id)?.[1] };
  }
  const shard = await readJson(bucket, objectPath(root, head.current.version, 'index-' + id.at(-1)));
  if (!shard) return null;
  return { region: head.current.region, item: shard[kind]?.[id] };
}

async function deleteGeneration(bucket, root, version) {
  if (!version || !bucket.delete) return;
  const names = ['library', ...Array.from(SHARDS, (id) => 'index-' + id)];
  await bucket.delete(names.map((name) => objectPath(root, version, name))).catch(() => {});
}

async function putGeneration(bucket, root, version, { library, parsed }) {
  const shards = Array.from(SHARDS, () => ({ audio: {}, covers: {}, lyrics: {} }));
  for (const [kind, items] of [['audio', parsed.allowedAudio], ['covers', parsed.allowedCovers], ['lyrics', parsed.allowedLyrics]]) {
    for (const [id, item] of items) {
      const digit = Number(id.at(-1));
      if (Number.isInteger(digit)) shards[digit][kind][id] = item;
    }
  }
  // 依 R2 連線上限小批提交；任一物件失敗都不能發佈這一版。
  const objects = [['library', library], ...shards.map((data, i) => ['index-' + i, data])];
  for (let i = 0; i < objects.length; i += 5) {
    const results = await Promise.allSettled(objects.slice(i, i + 5).map(([name, data]) =>
      putJson(bucket, objectPath(root, version, name), data)
    ));
    if (results.some((result) => result.status === 'rejected' || result.value === null)) {
      throw new Error('catalog-write-failed');
    }
  }
}

export async function refreshCatalog(bucket, root, head, now, build) {
  if (head.lease?.until > now) return { head, state: 'busy' };
  const { current = null, previous = null, checkedAt = 0 } = head;
  const version = crypto.randomUUID();
  const lock = await setHead(bucket, root, { current, previous, checkedAt, lease: { version, until: now + HEAD_TTL } }, head.etag);
  if (!lock) return { head: await readCatalogHead(bucket, root), state: 'busy' };
  let staged = false;
  let committing = false;
  try {
    const next = await build();
    // 升級舊格式時必須寫入第一版。已發佈的資料沒變就只更新檢查時間。
    const publish = !current || next.changed;
    if (publish) {
      staged = true;
      await putGeneration(bucket, root, version, next);
    }
    const published = {
      current: publish ? { version, region: next.library.region } : current,
      previous: publish ? current?.version || null : previous,
      checkedAt: now,
    };
    committing = true;
    const committed = await setHead(bucket, root, published, lock.etag);
    if (!committed) return { head: await readCatalogHead(bucket, root), state: 'busy' };
    if (publish) await deleteGeneration(bucket, root, previous);
    return { head: published };
  } catch {
    // 保留前一版。若提交的回應遺失，重新讀指標，避免刪掉已成功發佈的物件。
    if (staged && !committing) await deleteGeneration(bucket, root, version);
    await setHead(bucket, root, { current, previous, checkedAt }, lock.etag).catch(() => {});
    const saved = await readCatalogHead(bucket, root).catch(() => head);
    return { head: saved, state: saved.current?.version === version ? '' : 'failed' };
  }
}
