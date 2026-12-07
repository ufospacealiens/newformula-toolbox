// 私人音樂庫雲端通道（透過 Cloudflare Pages Function 串接 pCloud）
// 全部端點皆需先通過私人區密碼解鎖（lib/private-auth.js），外人完全無法存取。
//
// Cloudflare Pages 環境變數設定（正式版與預覽版都要設）：
//   方式一（推薦，不扣分享流量額度）：
//     - 機密變數 PCLOUD_TOKEN：pCloud 存取權杖（access_token）
//     - 文字變數 PCLOUD_FOLDER（選填，預設 /Music）：音樂資料夾路徑或純數字資料夾 ID
//     - 文字變數 PCLOUD_REGION（選填）：us 或 eu（未填會自動偵測）
//   方式二（免申請開發者權杖的簡便接法）：
//     - 機密變數 PCLOUD_PUBLIC_CODE：pCloud 音樂資料夾分享連結的 code 代碼
//     - 文字變數 PCLOUD_REGION（選填）：us 或 eu（未填會自動偵測）

import { json, readAuth, sha } from './private-auth.js';
import {
  catalogRoot, catalogResponse, lookupCatalogMedia, readCatalogForSync, readCatalogHead, refreshCatalog,
} from './music-catalog.js';

const AUDIO_MIME = {
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  mp4: 'audio/mp4',
  m4b: 'audio/mp4',
  aac: 'audio/aac',
  flac: 'audio/flac',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/opus',
  webm: 'audio/webm',
  aiff: 'audio/aiff',
  aif: 'audio/aiff',
};

const IMAGE_MIME = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

const COVER_PRIORITY = ['cover', 'folder', 'front', 'album', 'artwork', 'thumb'];
const API_HOSTS = { us: 'https://api.pcloud.com', eu: 'https://eapi.pcloud.com' };
const SAFE_PCLOUD_HOST = /^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.pcloud\.com$/i;

const LINK_TTL = 10 * 60 * 1000; // 單曲直連快取 10 分鐘（拉進度條免重問 pCloud）
const MAX_LYRICS_BYTES = 512 * 1024;
const MAX_CHANGELOG = 30;
const MAX_ENTRY_ITEMS = 80;

function twTime(ms = Date.now()) {
  const d = new Date(ms + 8 * 3600e3);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}/${p(d.getUTCMonth() + 1)}/${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

function fmtBytes(n) {
  if (!n) return '0 KB';
  if (n >= 1024 ** 3) return (n / 1024 ** 3).toFixed(2) + ' GB';
  if (n >= 1024 ** 2) return (n / 1024 ** 2).toFixed(1) + ' MB';
  return Math.max(1, Math.round(n / 1024)) + ' KB';
}

function toSnapshotItem(t, addedAt = 0) {
  return {
    id: String(t.id),
    name: t.name || '',
    title: t.title || '',
    artist: t.artist || '',
    folder: t.folder || '未分類',
    size: Number(t.size) || 0,
    ext: t.ext || '',
    addedAt: Number(addedAt) > 0 ? Number(addedAt) : 0,
  };
}

// 比對兩次音樂庫快照，找出新增、移除與變動的歌曲
export function diffMusicLibrary(prevList, currList) {
  const prevMap = new Map((Array.isArray(prevList) ? prevList : []).map((t) => [String(t.id), t]));
  const currMap = new Map((Array.isArray(currList) ? currList : []).map((t) => [String(t.id), t]));
  const added = [];
  const removed = [];
  const changed = [];

  for (const [id, curr] of currMap) {
    const prev = prevMap.get(id);
    if (!prev) {
      added.push(toSnapshotItem(curr));
      continue;
    }
    const notes = [];
    const prevFolder = prev.folder || '未分類';
    const currFolder = curr.folder || '未分類';
    if (prevFolder !== currFolder) notes.push(`搬移資料夾：${prevFolder} → ${currFolder}`);
    if ((prev.title || '') !== (curr.title || '')) notes.push(`修改歌名：${prev.title || ''} → ${curr.title || ''}`);
    if ((prev.artist || '') !== (curr.artist || '')) notes.push(`修改歌手：${prev.artist || ''} → ${curr.artist || ''}`);
    if ((Number(prev.size) || 0) !== (Number(curr.size) || 0)) notes.push(`檔案更新：${fmtBytes(prev.size)} → ${fmtBytes(curr.size)}`);
    else if ((prev.name || '') !== (curr.name || '') && (prev.title || '') === (curr.title || '')) {
      notes.push(`更改檔名：${prev.name || ''} → ${curr.name || ''}`);
    }
    if (notes.length) changed.push({ ...toSnapshotItem(curr), changes: notes });
  }

  for (const [id, prev] of prevMap) {
    if (!currMap.has(id)) removed.push(toSnapshotItem(prev));
  }

  return { added, removed, changed };
}

const linkCache = new Map();
const linkInflight = new Map();

export function clearMusicCaches() {
  linkCache.clear();
  linkInflight.clear();
}

function extOf(name) {
  const i = String(name || '').lastIndexOf('.');
  return i > 0 ? name.slice(i + 1).toLowerCase() : '';
}

function stemOf(name) {
  const s = String(name || '');
  const i = s.lastIndexOf('.');
  return (i > 0 ? s.slice(0, i) : s).trim();
}

export function parseFilenameMeta(filename) {
  let base = stemOf(filename);
  // 去掉常見開頭編號，如 "01. "、"01 - "、"01_"
  base = base.replace(/^\d{1,3}\s*(?:[.\-_、]+|\s+(?=-))\s*/, '').trim();
  const dash = base.indexOf(' - ');
  if (dash > 0 && dash < base.length - 3) {
    return {
      artist: base.slice(0, dash).trim(),
      title: base.slice(dash + 3).trim(),
    };
  }
  return { artist: '', title: base || filename };
}

function pickFolderCover(images) {
  if (!images.length) return null;
  const rank = (img) => {
    const s = stemOf(img.name).toLowerCase();
    const idx = COVER_PRIORITY.indexOf(s);
    return idx >= 0 ? idx : COVER_PRIORITY.length;
  };
  return [...images].sort((a, b) => rank(a) - rank(b))[0];
}

function safeStr(v) {
  return typeof v === 'string' ? v.trim() : '';
}

// 遞迴解析 pCloud listfolder / showpublink 回傳的目錄樹
export function parsePCloudTree(rootMeta, rootLabel = '') {
  const tracks = [];
  const folderCounts = new Map();
  const allowedAudio = new Map();  // id -> { id, ext, mime, name, size }
  const allowedCovers = new Map(); // key ("f-<id>" | "t-<id>") -> { kind, id, ext, mime }
  const allowedLyrics = new Map(); // id -> { id, name }

  const topName = safeStr(rootMeta?.name) || rootLabel || '音樂庫';

  function walk(node, relParts, inheritedCover) {
    const contents = Array.isArray(node?.contents) ? node.contents : [];
    const images = [];
    const lyricsByStem = new Map();
    const audioFiles = [];
    const subFolders = [];

    for (const item of contents) {
      if (!item) continue;
      if (item.isfolder) {
        subFolders.push(item);
        continue;
      }
      const ext = extOf(item.name);
      if (IMAGE_MIME[ext] && item.fileid != null) {
        images.push(item);
      } else if (ext === 'lrc' && item.fileid != null) {
        lyricsByStem.set(stemOf(item.name).toLowerCase(), item);
      } else if ((AUDIO_MIME[ext] || item.category === 3) && item.fileid != null) {
        audioFiles.push(item);
      }
    }

    const folderCover = pickFolderCover(images) || inheritedCover;
    if (folderCover && folderCover.fileid != null) {
      const cid = String(folderCover.fileid);
      const cext = extOf(folderCover.name);
      allowedCovers.set('f-' + cid, { kind: 'file', id: cid, ext: cext, mime: IMAGE_MIME[cext] || 'image/jpeg' });
    }

    const folderPath = relParts.length ? relParts.join(' / ') : '未分類';
    const folderDisplay = relParts.length ? relParts[relParts.length - 1] : topName;

    for (const item of audioFiles) {
      const id = String(item.fileid);
      const ext = extOf(item.name);
      const mime = AUDIO_MIME[ext] || safeStr(item.contenttype) || 'audio/mpeg';
      const metaTitle = safeStr(item.title);
      const metaArtist = safeStr(item.artist);
      const fallback = metaTitle && metaArtist ? null : parseFilenameMeta(item.name);
      const title = metaTitle || fallback.title;
      const artist = metaArtist || fallback.artist || '未知歌手';
      const album = safeStr(item.album) || (relParts.length ? folderDisplay : '');
      const genre = safeStr(item.genre);
      const trackNo = Number.isFinite(Number(item.trackno)) && Number(item.trackno) > 0 ? Number(item.trackno) : 0;
      const size = Number(item.size) || 0;
      const duration = Number.isFinite(Number(item.length)) && Number(item.length) > 0 ? Number(item.length) : 0;

      let coverUrl = '';
      if (item.thumb) {
        allowedCovers.set('t-' + id, { kind: 'thumb', id, ext: 'jpg', mime: 'image/jpeg' });
        coverUrl = `/api/music/cover/t-${id}`;
      } else if (folderCover && folderCover.fileid != null) {
        coverUrl = `/api/music/cover/f-${folderCover.fileid}`;
      }

      const lrc = lyricsByStem.get(stemOf(item.name).toLowerCase());
      let lyricsUrl = '';
      if (lrc && lrc.fileid != null) {
        const lid = String(lrc.fileid);
        allowedLyrics.set(lid, { id: lid, name: lrc.name });
        lyricsUrl = `/api/music/lyrics/${lid}`;
      }

      allowedAudio.set(id, { id, ext, mime, name: item.name, size });
      folderCounts.set(folderPath, (folderCounts.get(folderPath) || 0) + 1);

      tracks.push({
        id,
        name: item.name,
        title,
        artist,
        album,
        genre,
        trackNo,
        folder: folderPath,
        size,
        duration,
        ext: (ext || 'audio').toUpperCase(),
        mime,
        modified: safeStr(item.modified || item.created),
        streamUrl: `/api/music/stream/${id}`,
        coverUrl,
        lyricsUrl,
      });
    }

    for (const sub of subFolders) {
      const name = safeStr(sub.name);
      if (!name || name.startsWith('.')) continue;
      walk(sub, [...relParts, name], folderCover);
    }
  }

  if (rootMeta) walk(rootMeta, [], null);

  // 歌名、資料夾與曲序由瀏覽器排序。同步器只整理欄位，不在每次刷新執行中文排序。
  const folders = Array.from(folderCounts, ([name, count]) => ({ name, count }));
  const totalSize = tracks.reduce((sum, t) => sum + (t.size || 0), 0);

  return {
    folderName: topName,
    tracks,
    folders,
    stats: { count: tracks.length, folders: folders.length, totalSize },
    allowedAudio,
    allowedCovers,
    allowedLyrics,
  };
}

function getConfig(env) {
  const token = safeStr(env.PCLOUD_TOKEN);
  const publicCode = safeStr(env.PCLOUD_PUBLIC_CODE);
  const folder = safeStr(env.PCLOUD_FOLDER) || '/Music';
  const regionPref = safeStr(env.PCLOUD_REGION).toLowerCase();
  const region = regionPref === 'eu' || regionPref === 'us' ? regionPref : '';
  const provider = token ? 'pcloud-token' : publicCode ? 'pcloud-public' : 'none';
  return { token, publicCode, folder, region, provider };
}

async function pcloudJson(region, endpoint, params) {
  const host = API_HOSTS[region] || API_HOSTS.us;
  const u = new URL(endpoint, host);
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, String(v));
  }
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await new Promise((r) => setTimeout(r, attempt === 1 ? 300 : 750));
    try {
      const res = await fetch(u.toString(), { headers: { Accept: 'application/json' } });
      if (res.status === 429 || res.status >= 500) {
        lastErr = Object.assign(new Error(`pcloud-http-${res.status}`), { status: res.status });
        continue;
      }
      if (!res.ok) throw Object.assign(new Error(`pcloud-http-${res.status}`), { status: res.status });
      const data = await res.json();
      if ([4000, 5000].includes(Number(data?.result)) && attempt < 2) {
        lastErr = new Error(`pcloud-busy-${data.result}`);
        continue;
      }
      return data;
    } catch (err) {
      lastErr = err;
      if (attempt === 2) throw err;
    }
  }
  throw lastErr || new Error('pcloud-failed');
}

// 呼叫 pCloud API，未指定區域時自動在 US 與 EU 之間辨識
async function callPCloud(cfg, endpoint, params, preferredRegion = '') {
  const order = cfg.region
    ? [cfg.region]
    : preferredRegion === 'eu'
      ? ['eu', 'us']
      : ['us', 'eu'];

  let lastData = null;
  for (const region of order) {
    const data = await pcloudJson(region, endpoint, params);
    lastData = { region, data };
    if (data && data.result === 0) return { region, data };
    // 常見跨區錯誤碼（無效憑證 / 找不到連結），自動試另一區
    const retryable = [1000, 2000, 2005, 2009, 7002].includes(Number(data?.result));
    if (!retryable) return { region, data };
  }
  return lastData;
}

function buildDirectUrls(data) {
  const hosts = Array.isArray(data?.hosts) ? data.hosts : [];
  const p = safeStr(data?.path);
  if (!hosts.length || !p || !p.startsWith('/')) return [];
  const urls = [];
  for (const rawHost of hosts) {
    const host = safeStr(rawHost);
    if (SAFE_PCLOUD_HOST.test(host)) urls.push(`https://${host}${p}`);
  }
  return urls;
}

const TRACK_FIELDS = [
  'name', 'title', 'artist', 'album', 'genre', 'trackNo', 'folder', 'size', 'duration',
  'ext', 'mime', 'modified', 'streamUrl', 'coverUrl', 'lyricsUrl',
];

async function buildCatalog(cfg, previous, now) {
  let res;
  if (cfg.provider === 'pcloud-token') {
    const params = { access_token: cfg.token, recursive: 1 };
    if (/^\d+$/.test(cfg.folder)) params.folderid = cfg.folder;
    else params.path = cfg.folder.startsWith('/') ? cfg.folder : '/' + cfg.folder;
    res = await callPCloud(cfg, '/listfolder', params, previous?.region);
  } else {
    res = await callPCloud(cfg, '/showpublink', { code: cfg.publicCode }, previous?.region);
  }
  if (res?.data?.result !== 0 || !res.data.metadata) throw new Error('pcloud-library-unavailable');

  const parsed = parsePCloudTree(res.data.metadata, cfg.folder);
  const before = previous?.tracks || [];
  const byId = new Map(before.map((t) => [t.id, t]));
  let changed = !previous || parsed.tracks.length !== before.length
    || previous.folderName !== parsed.folderName || previous.region !== res.region;
  for (const track of parsed.tracks) {
    const old = byId.get(track.id);
    track.addedAt = old ? Number(old.addedAt) || 0 : previous ? now : 0;
    if (!changed && (!old || TRACK_FIELDS.some((field) => old[field] !== track[field]))) changed = true;
  }

  const at = twTime(now);
  let changelog = previous?.changelog || [];
  if (previous && changed) {
    const { added, removed, changed: edits } = diffMusicLibrary(before, parsed.tracks);
    if (added.length || removed.length || edits.length) {
      changelog = [{
        id: 'log-' + now,
        type: 'diff',
        at,
        total: parsed.stats.count,
        totalSize: parsed.stats.totalSize,
        addedCount: added.length,
        removedCount: removed.length,
        changedCount: edits.length,
        added: added.slice(0, MAX_ENTRY_ITEMS),
        removed: removed.slice(0, MAX_ENTRY_ITEMS),
        changed: edits.slice(0, MAX_ENTRY_ITEMS),
      }, ...changelog].slice(0, MAX_CHANGELOG);
    }
  }

  const library = {
    configured: true,
    provider: cfg.provider,
    region: res.region,
    folderName: parsed.folderName,
    cachedAt: now,
    lastSyncAt: at,
    tracks: parsed.tracks,
    folders: parsed.folders,
    stats: parsed.stats,
    changelog,
  };
  return { changed, library, parsed };
}

async function handleLibrary(request, env, cfg, root, key, now) {
  if (cfg.provider === 'none') {
    return json({ configured: false, provider: 'none', folderName: cfg.folder, tracks: [], folders: [], changelog: [] });
  }
  try {
    const bucket = env.PRIVATE;
    if (!bucket) return json({ configured: true, error: 'catalog-unavailable', message: '音樂庫暫時無法讀取' }, 503);
    let head = await readCatalogHead(bucket, root);
    let state = '';
    if (new URL(request.url).searchParams.get('refresh') === '1') {
      ({ head, state } = await refreshCatalog(bucket, root, head, now, async () => {
        const previous = await readCatalogForSync(bucket, root, key, head);
        if (head.current && !previous) throw new Error('catalog-unavailable');
        return buildCatalog(cfg, previous, now);
      }));
    }
    const response = await catalogResponse(bucket, root, key, head, state);
    if (response) return response;
    const message = state === 'busy' ? '另一個分頁正在同步，請稍後重試。'
      : state === 'failed' ? '這次同步未完成，請稍後重新同步。'
      : '尚未讀到可用的歌單，請按重新同步。';
    return json({ configured: true, error: 'catalog-unavailable', message }, 503);
  } catch {
    return json({ configured: true, error: 'catalog-unavailable', message: '音樂庫暫時無法讀取，請稍後重新同步。' }, 503);
  }
}

async function resolveFileUrls(env, lib, fileId, { forceRefresh = false, now = Date.now() } = {}) {
  const cfg = getConfig(env);
  const cacheKey = `${lib.cacheScope}:${lib.region}:${fileId}`;
  const hit = linkCache.get(cacheKey);
  if (!forceRefresh && hit && hit.expires > now && hit.urls?.length) return hit.urls;
  const flightKey = `${cacheKey}:${forceRefresh ? '1' : '0'}`;
  if (linkInflight.has(flightKey)) return linkInflight.get(flightKey);

  const job = (async () => {
    let res;
    if (lib.provider === 'pcloud-token') {
      res = await callPCloud(cfg, '/getfilelink', { access_token: cfg.token, fileid: fileId }, lib.region);
    } else {
      res = await callPCloud(cfg, '/getpublinkdownload', { code: cfg.publicCode, fileid: fileId }, lib.region);
    }

    const urls = buildDirectUrls(res?.data);
    if (!urls.length) throw new Error('pcloud-no-direct-link');
    linkCache.set(cacheKey, { urls, expires: now + LINK_TTL });
    return urls;
  })();

  linkInflight.set(flightKey, job);
  try {
    return await job;
  } finally {
    linkInflight.delete(flightKey);
  }
}

async function fetchFromDirectUrls(urls, init = {}) {
  let lastRes = null;
  let lastErr = null;
  for (const directUrl of urls) {
    try {
      const res = await fetch(directUrl, init);
      if (res.ok || res.status === 416) return res;
      lastRes = res;
    } catch (err) {
      lastErr = err;
    }
  }
  if (lastRes) return lastRes;
  throw lastErr || new Error('pcloud-fetch-failed');
}

async function proxyStream(request, env, lib, item, now) {
  const method = request.method;
  const range = request.headers.get('Range');
  const headers = {};
  if (range) headers.Range = range;
  const fetchOnce = async (forceRefresh) => {
    const urls = await resolveFileUrls(env, lib, item.id, { forceRefresh, now });
    return fetchFromDirectUrls(urls, { method, headers });
  };

  let up;
  try { up = await fetchOnce(false); } catch { /* 換一組串流連結再試一次 */ }
  if (!up || (!up.ok && up.status !== 416)) {
    await new Promise((r) => setTimeout(r, 350));
    up = await fetchOnce(true);
  }
  if (up.status === 416) {
    const headers = { 'Cache-Control': 'private, no-transform' };
    const contentRange = up.headers.get('Content-Range');
    if (contentRange) headers['Content-Range'] = contentRange;
    await up.body?.cancel().catch(() => {});
    return new Response(null, { status: 416, headers });
  }
  if (!up.ok) {
    return json({ error: 'upstream', status: up.status }, 502);
  }

  const rawType = up.headers.get('Content-Type') || '';
  const ct = !rawType || rawType.includes('octet-stream') ? item.mime : rawType;
  const outHeaders = new Headers({
    'Content-Type': ct,
    'Accept-Ranges': up.headers.get('Accept-Ranges') || 'bytes',
    // 加上 no-transform 避免行動網路或代理壓縮破壞 iOS Safari 的 206 Byte Range 串流
    'Cache-Control': 'private, no-transform',
    'X-Content-Type-Options': 'nosniff',
  });
  for (const h of ['Content-Length', 'Content-Range', 'ETag', 'Last-Modified']) {
    const v = up.headers.get(h);
    if (v) outHeaders.set(h, v);
  }
  return new Response(method === 'HEAD' ? null : up.body, {
    status: up.status,
    headers: outHeaders,
  });
}

async function proxyCover(env, lib, cover, now) {
  const browserCacheControl = 'private, max-age=604800, immutable';
  // 驗證通過後優先讀 Cloudflare 邊緣快取，避免進音樂區時幾十張封面同時狂打 pCloud 拖垮播歌
  const edgeCache = globalThis.caches?.default || null;
  const cacheReq = edgeCache
    ? new Request(`https://cover-cache.internal/${lib.cacheScope}/${lib.region}/${cover.kind}-${cover.id}`)
    : null;
  if (edgeCache && cacheReq) {
    try {
      const hit = await edgeCache.match(cacheReq);
      if (hit) {
        const headers = new Headers(hit.headers);
        headers.set('Cache-Control', browserCacheControl);
        return new Response(hit.body, { status: hit.status, headers });
      }
    } catch { /* 略過 */ }
  }

  const cfg = getConfig(env);
  let up;
  if (cover.kind === 'thumb') {
    const host = API_HOSTS[lib.region] || API_HOSTS.us;
    if (lib.provider === 'pcloud-token') {
      const u = new URL('/getthumb', host);
      u.searchParams.set('access_token', cfg.token);
      u.searchParams.set('fileid', cover.id);
      u.searchParams.set('size', '300x300');
      u.searchParams.set('crop', '1');
      up = await fetch(u.toString());
    } else {
      const u = new URL('/getpubthumb', host);
      u.searchParams.set('code', cfg.publicCode);
      u.searchParams.set('fileid', cover.id);
      u.searchParams.set('size', '300x300');
      u.searchParams.set('crop', '1');
      up = await fetch(u.toString());
    }
  } else {
    const urls = await resolveFileUrls(env, lib, cover.id, { now });
    up = await fetchFromDirectUrls(urls);
  }
  const ct = up.headers.get('Content-Type') || '';
  if (!up.ok || (ct && !ct.startsWith('image/'))) return json({ error: 'cover-unavailable' }, 404);
  const res = new Response(up.body, {
    status: 200,
    headers: {
      'Content-Type': ct || cover.mime,
      'Cache-Control': browserCacheControl,
      'X-Content-Type-Options': 'nosniff',
    },
  });
  if (edgeCache && cacheReq) {
    try {
      const toCache = res.clone();
      const cacheHeaders = new Headers(toCache.headers);
      cacheHeaders.set('Cache-Control', 'public, max-age=604800');
      await edgeCache.put(cacheReq, new Response(toCache.body, { status: 200, headers: cacheHeaders }));
    } catch { /* 快取失敗不影響回應 */ }
  }
  return res;
}

async function proxyLyrics(env, lib, item, now) {
  const urls = await resolveFileUrls(env, lib, item.id, { now });
  const up = await fetchFromDirectUrls(urls);
  if (!up.ok) return json({ error: 'lyrics-unavailable' }, 404);
  const len = Number(up.headers.get('Content-Length') || 0);
  if (len > MAX_LYRICS_BYTES) return json({ error: 'lyrics-too-large' }, 413);
  const text = await up.text();
  return new Response(text.slice(0, MAX_LYRICS_BYTES), {
    status: 200,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'private, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export async function handleMusic(request, env, path, now = Date.now()) {
  const method = request.method;
  const auth = await readAuth(request, env, now);
  if (!auth.musicAccess) return json({ error: 'locked' }, 401);

  const cfg = getConfig(env);

  if (path === 'status' && method === 'GET') {
    return json({
      ready: true,
      configured: cfg.provider !== 'none',
      provider: cfg.provider,
      folder: cfg.folder,
      region: cfg.region || 'auto',
    });
  }

  const key = cfg.provider === 'none' ? '' : await sha(
    [cfg.provider, cfg.token, cfg.publicCode, cfg.folder, cfg.region].join(':')
  );
  const root = catalogRoot(request, key);
  if (path === 'library' && method === 'GET') {
    return handleLibrary(request, env, cfg, root, key, now);
  }

  const route = /^(stream|cover|lyrics)\/(.+)$/.exec(path);
  if (route && (method === 'GET' || (method === 'HEAD' && route[1] === 'stream'))) {
    const [, type, id] = route;
    if (!(type === 'cover' ? /^[ft]-\d+$/.test(id) : /^\d+$/.test(id))) {
      return json({ error: 'bad-id' }, 400);
    }
    if (!key) return json({ error: 'not-configured' }, 503);

    let result;
    try {
      const head = await readCatalogHead(env.PRIVATE, root);
      const kind = type === 'stream' ? 'audio' : type === 'cover' ? 'covers' : 'lyrics';
      result = await lookupCatalogMedia(env.PRIVATE, root, key, head, kind, id);
    } catch { /* 暫時無法讀取索引 */ }
    if (!result) return json({ error: 'index-unavailable' }, 503);
    if (!result.item) return json({ error: 'not-found' }, 404);

    const lib = { provider: cfg.provider, region: result.region || cfg.region || 'us', cacheScope: root };
    try {
      if (type === 'stream') return await proxyStream(request, env, lib, result.item, now);
      if (type === 'cover') return await proxyCover(env, lib, result.item, now);
      return await proxyLyrics(env, lib, result.item, now);
    } catch {
      return json({ error: type + '-failed' }, 502);
    }
  }

  return json({ error: 'not-found' }, 404);
}
