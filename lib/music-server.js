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

const LIBRARY_TTL = 10 * 60 * 1000; // 歌單樹記憶體快取 10 分鐘（按重新同步可立即刷新）
const LINK_TTL = 10 * 60 * 1000;    // 單曲直連快取 10 分鐘（拉進度條免重問 pCloud）
const MAX_LYRICS_BYTES = 512 * 1024;
const SNAPSHOT_KEY = '_music/snapshot.json';
const CHANGELOG_KEY = '_music/changelog.json';
const INDEX_KEY = '_music/index-cache.json';
const MAX_CHANGELOG = 30;
const MAX_ENTRY_ITEMS = 80;
export const NEW_TRACK_DAYS = 30;
const NEW_TRACK_MS = NEW_TRACK_DAYS * 864e5;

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
  const prevMap = new Map((Array.isArray(prevList) ? prevList : []).map((t) => [String(t.id), toSnapshotItem(t)]));
  const currMap = new Map((Array.isArray(currList) ? currList : []).map((t) => [String(t.id), toSnapshotItem(t)]));

  const added = [];
  const removed = [];
  const changed = [];

  for (const [id, curr] of currMap) {
    const prev = prevMap.get(id);
    if (!prev) {
      added.push(curr);
      continue;
    }
    const notes = [];
    if (prev.folder !== curr.folder) notes.push(`搬移資料夾：${prev.folder} → ${curr.folder}`);
    if (prev.title !== curr.title) notes.push(`修改歌名：${prev.title} → ${curr.title}`);
    if (prev.artist !== curr.artist) notes.push(`修改歌手：${prev.artist} → ${curr.artist}`);
    if (prev.size !== curr.size) notes.push(`檔案更新：${fmtBytes(prev.size)} → ${fmtBytes(curr.size)}`);
    else if (prev.name !== curr.name && prev.title === curr.title) notes.push(`更改檔名：${prev.name} → ${curr.name}`);
    if (notes.length) {
      changed.push({ ...curr, changes: notes });
    }
  }

  for (const [id, prev] of prevMap) {
    if (!currMap.has(id)) removed.push(prev);
  }

  return { added, removed, changed };
}

async function readR2Json(env, key) {
  if (!env.PRIVATE?.get) return null;
  try {
    const obj = await env.PRIVATE.get(key);
    return obj ? JSON.parse(await obj.text()) : null;
  } catch { return null; }
}

async function writeR2Json(env, key, data, onlyIf) {
  if (!env.PRIVATE?.put) return false;
  try {
    const result = await env.PRIVATE.put(key, JSON.stringify(data), {
      httpMetadata: { contentType: 'application/json; charset=utf-8' },
      onlyIf,
    });
    return result !== null;
  } catch { return false; }
}

async function syncBackupChangelog(env, parsed, { key, provider, region, now }) {
  const addedAtById = new Map();
  let entries = [];
  if (!env.PRIVATE?.get || !env.PRIVATE?.put) return { entries, addedAtById };
  const warning = '歌單已讀取，但更新紀錄未能儲存。請稍後重新同步。';
  let previous;
  let logObject;
  try {
    logObject = await env.PRIVATE.get(CHANGELOG_KEY);
    const log = logObject ? JSON.parse(await logObject.text()) : null;
    if (log?.snapshot?.key === key) {
      previous = log.snapshot;
      entries = Array.isArray(log.entries) ? log.entries : [];
    } else if (!log?.snapshot) {
      const legacy = await env.PRIVATE.get(SNAPSHOT_KEY);
      const snapshot = legacy ? JSON.parse(await legacy.text()) : null;
      if (!snapshot?.key || snapshot.key === key) {
        previous = snapshot;
        entries = Array.isArray(log?.entries) ? log.entries : [];
      }
    }
  } catch {
    return { entries, addedAtById, warning };
  }

  const previousTracks = Array.isArray(previous?.tracks) ? previous.tracks : null;
  const previousAdded = new Map((previousTracks || []).map((t) => [String(t.id), Number(t.addedAt) || 0]));
  const tracks = parsed.tracks.map((track) => {
    const stamp = previousAdded.get(String(track.id)) ?? (previousTracks ? now : 0);
    if (stamp > 0) addedAtById.set(String(track.id), stamp);
    return { ...track, addedAt: stamp };
  });
  if (previous?.cachedAt > now) return { entries, addedAtById };

  const { added, removed, changed } = previousTracks
    ? diffMusicLibrary(previousTracks, tracks)
    : { added: [], removed: [], changed: [] };
  const at = twTime(now);
  const nextEntries = added.length || removed.length || changed.length
    ? [{
      id: 'log-' + now,
      type: 'diff',
      at,
      total: parsed.stats.count,
      totalSize: parsed.stats.totalSize,
      addedCount: added.length,
      removedCount: removed.length,
      changedCount: changed.length,
      added: added.slice(0, MAX_ENTRY_ITEMS),
      removed: removed.slice(0, MAX_ENTRY_ITEMS),
      changed: changed.slice(0, MAX_ENTRY_ITEMS),
    }, ...entries].slice(0, MAX_CHANGELOG)
    : entries;

  if (previous?.key === key && JSON.stringify(previousTracks) === JSON.stringify(tracks)) {
    return { entries, addedAtById };
  }

  // 更新紀錄與比對基準在同一個物件提交。鏡像快照只能在此提交成功後更新。
  const snapshot = {
    key, provider, region, cachedAt: now, updatedAt: at,
    folderName: parsed.folderName, stats: parsed.stats, folders: parsed.folders, tracks,
  };
  const onlyIf = logObject?.etag
    ? { etagMatches: logObject.etag }
    : !logObject ? new Headers({ 'If-None-Match': '*' }) : undefined;
  const saved = await writeR2Json(env, CHANGELOG_KEY, { updatedAt: at, entries: nextEntries, snapshot }, onlyIf);
  if (!saved) return { entries, addedAtById, warning };
  await writeR2Json(env, SNAPSHOT_KEY, snapshot);
  return { entries: nextEntries, addedAtById };
}

let libraryCache = null; // { key, expires, value }
let indexCache = null;   // { key, expires, value }（僅供串流／封面／歌詞驗權，避免冷啟動狂打 pCloud showpublink）
const libraryInflight = new Map();
const indexInflight = new Map();
const linkCache = new Map(); // cacheKey -> { urls, expires }
const linkInflight = new Map();

export function clearMusicCaches() {
  libraryCache = null;
  indexCache = null;
  libraryInflight.clear();
  indexInflight.clear();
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
      const fallback = parseFilenameMeta(item.name);
      const title = safeStr(item.title) || fallback.title;
      const artist = safeStr(item.artist) || fallback.artist || '未知歌手';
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

  // 依照資料夾、音軌編號、歌名排序
  tracks.sort((a, b) => {
    if (a.folder !== b.folder) {
      if (a.folder === '未分類') return 1;
      if (b.folder === '未分類') return -1;
      return a.folder.localeCompare(b.folder, 'zh-Hant');
    }
    if (a.trackNo && b.trackNo && a.trackNo !== b.trackNo) return a.trackNo - b.trackNo;
    return a.title.localeCompare(b.title, 'zh-Hant', { numeric: true });
  });

  const folders = [...folderCounts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => {
      if (a.name === '未分類') return 1;
      if (b.name === '未分類') return -1;
      return a.name.localeCompare(b.name, 'zh-Hant');
    });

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

async function saveStreamIndex(env, key, value, now) {
  if (!env.PRIVATE?.put) return;
  try {
    await writeR2Json(env, INDEX_KEY, {
      key,
      updatedAt: now,
      provider: value.provider,
      region: value.region,
      audio: [...value.allowedAudio.entries()],
      covers: [...value.allowedCovers.entries()],
      lyrics: [...value.allowedLyrics.entries()],
    });
  } catch { /* 索引寫入失敗不影響主流程 */ }
}

async function loadStreamIndex(env, now = Date.now()) {
  const cfg = getConfig(env);
  if (cfg.provider === 'none') {
    return {
      configured: false,
      provider: 'none',
      region: cfg.region || 'auto',
      allowedAudio: new Map(),
      allowedCovers: new Map(),
      allowedLyrics: new Map(),
    };
  }
  const key = await sha(`${cfg.provider}:${cfg.token}:${cfg.publicCode}:${cfg.folder}:${cfg.region}`);
  if (libraryCache && libraryCache.key === key && libraryCache.expires > now) {
    return libraryCache.value;
  }
  if (indexCache && indexCache.key === key && indexCache.expires > now) {
    return indexCache.value;
  }
  if (indexInflight.has(key)) return indexInflight.get(key);

  const job = (async () => {
    const saved = await readR2Json(env, INDEX_KEY);
    if (saved && saved.key === key && Array.isArray(saved.audio)) {
      const value = {
        configured: true,
        provider: saved.provider || cfg.provider,
        region: saved.region || cfg.region || 'us',
        allowedAudio: new Map(saved.audio),
        allowedCovers: new Map(Array.isArray(saved.covers) ? saved.covers : []),
        allowedLyrics: new Map(Array.isArray(saved.lyrics) ? saved.lyrics : []),
      };
      indexCache = { key, expires: now + LIBRARY_TTL, value };
      return value;
    }
    return loadLibrary(env, { now });
  })();

  indexInflight.set(key, job);
  try {
    return await job;
  } finally {
    indexInflight.delete(key);
  }
}

async function loadLibrary(env, { refresh = false, now = Date.now() } = {}) {
  const cfg = getConfig(env);
  if (cfg.provider === 'none') {
    return {
      configured: false,
      provider: 'none',
      region: cfg.region || 'auto',
      folderName: cfg.folder,
      tracks: [],
      folders: [],
      stats: { count: 0, folders: 0, totalSize: 0 },
      allowedAudio: new Map(),
      allowedCovers: new Map(),
      allowedLyrics: new Map(),
    };
  }

  const key = await sha(`${cfg.provider}:${cfg.token}:${cfg.publicCode}:${cfg.folder}:${cfg.region}`);
  if (!refresh && libraryCache && libraryCache.key === key && libraryCache.expires > now) {
    return libraryCache.value;
  }
  if (libraryInflight.has(key)) return libraryInflight.get(key);

  const job = (async () => {
    let res;
    if (cfg.provider === 'pcloud-token') {
      const params = { access_token: cfg.token, recursive: 1 };
      if (/^\d+$/.test(cfg.folder)) params.folderid = cfg.folder;
      else params.path = cfg.folder.startsWith('/') ? cfg.folder : '/' + cfg.folder;
      res = await callPCloud(cfg, '/listfolder', params, libraryCache?.value?.region);
    } else {
      res = await callPCloud(cfg, '/showpublink', { code: cfg.publicCode }, libraryCache?.value?.region);
    }

    const data = res?.data;
    if (!data || data.result !== 0 || !data.metadata) {
      const code = data?.result ?? 'unknown';
      const msg = safeStr(data?.error) || '無法讀取 pCloud 資料夾';
      const err = new Error(`pCloud 錯誤（${code}）：${msg}`);
      err.pcloudCode = code;
      throw err;
    }

    const parsed = parsePCloudTree(data.metadata, cfg.folder);
    const { entries: changelog, addedAtById, warning } = await syncBackupChangelog(env, parsed, {
      key, provider: cfg.provider, region: res.region, now,
    });
    // 標註 30 天內新增的新歌（滿 30 天自動到期移出「最近新歌」，歌曲本身仍留在資料夾）
    for (const t of parsed.tracks) {
      const ts = addedAtById.get(String(t.id)) || 0;
      const remMs = ts > 0 ? NEW_TRACK_MS - (now - ts) : 0;
      t.addedAt = remMs > 0 ? ts : 0;
      t.newDaysLeft = remMs > 0 ? Math.max(1, Math.ceil(remMs / 864e5)) : 0;
    }
    const value = {
      configured: true,
      provider: cfg.provider,
      region: res.region,
      cachedAt: now,
      lastSyncAt: twTime(now),
      changelog,
      warning,
      ...parsed,
    };
    libraryCache = { key, expires: now + LIBRARY_TTL, value };
    indexCache = { key, expires: now + LIBRARY_TTL, value };
    await saveStreamIndex(env, key, value, now);
    return value;
  })();

  libraryInflight.set(key, job);
  try {
    return await job;
  } finally {
    libraryInflight.delete(key);
  }
}

async function readLastGoodLibrary(env, cfg, now) {
  const key = await sha(`${cfg.provider}:${cfg.token}:${cfg.publicCode}:${cfg.folder}:${cfg.region}`);
  if (libraryCache?.key === key) {
    const value = libraryCache.value;
    return { ...value, stale: true, warning: '', tracks: value.tracks.map((track) => staleTrack(track, now)) };
  }
  const log = await readR2Json(env, CHANGELOG_KEY);
  const saved = log?.snapshot || await readR2Json(env, SNAPSHOT_KEY);
  if (!Array.isArray(saved?.tracks)) return null;
  if (saved.key ? saved.key !== key : (await readR2Json(env, INDEX_KEY))?.key !== key) return null;

  const tracks = saved.tracks.map((track) => staleTrack({
    ...track, streamUrl: track.streamUrl || `/api/music/stream/${track.id}`,
  }, now));
  const counts = new Map();
  for (const track of tracks) counts.set(track.folder, (counts.get(track.folder) || 0) + 1);
  return {
    configured: true,
    stale: true,
    provider: saved.provider || cfg.provider,
    region: saved.region || cfg.region || 'auto',
    folderName: saved.folderName || cfg.folder,
    cachedAt: saved.cachedAt || 0,
    lastSyncAt: saved.updatedAt || '',
    folders: saved.folders || [...counts].map(([name, count]) => ({ name, count })),
    stats: saved.stats || { count: tracks.length, folders: counts.size, totalSize: tracks.reduce((n, track) => n + track.size, 0) },
    tracks,
    changelog: Array.isArray(log?.entries) ? log.entries : [],
  };
}

function staleTrack(track, now) {
  const age = now - (track.addedAt || 0);
  const newDaysLeft = Math.max(0, Math.ceil((NEW_TRACK_MS - age) / 864e5));
  return { ...track, addedAt: newDaysLeft ? track.addedAt : 0, newDaysLeft };
}

async function resolveFileUrls(env, lib, fileId, { forceRefresh = false, now = Date.now() } = {}) {
  const cfg = getConfig(env);
  const cacheKey = `${lib.provider}:${lib.region}:${fileId}`;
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
    ? new Request(`https://cover-cache.internal/${lib.provider}/${lib.region}/${cover.kind}-${cover.id}`)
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

  if (path === 'library' && method === 'GET') {
    const refresh = new URL(request.url).searchParams.get('refresh') === '1';
    try {
      const lib = await loadLibrary(env, { refresh, now }).catch(async (err) => {
        const transient = err.status === 429 || err.status >= 500
          || [4000, 5000].includes(Number(err.pcloudCode))
          || err.pcloudCode === 'unknown'
          || (!err.status && err.pcloudCode == null);
        const cached = transient ? await readLastGoodLibrary(env, cfg, now) : null;
        if (cached) return cached;
        throw err;
      });
      return json({
        configured: lib.configured,
        provider: lib.provider,
        region: lib.region,
        folderName: lib.folderName,
        cachedAt: lib.cachedAt ?? now,
        lastSyncAt: lib.lastSyncAt ?? twTime(now),
        stale: Boolean(lib.stale),
        warning: lib.warning || '',
        tracks: lib.tracks,
        folders: lib.folders,
        stats: lib.stats,
        changelog: lib.changelog || [],
      });
    } catch (err) {
      return json({
        configured: true,
        error: 'pcloud-error',
        message: err?.message || '讀取 pCloud 失敗',
      }, 502);
    }
  }

  if (path.startsWith('stream/') && (method === 'GET' || method === 'HEAD')) {
    const id = path.slice(7);
    if (!/^\d+$/.test(id)) return json({ error: 'bad-id' }, 400);
    try {
      let lib = await loadStreamIndex(env, now);
      if (!lib.configured) return json({ error: 'not-configured' }, 503);
      let item = lib.allowedAudio.get(id);
      if (!item) {
        lib = await loadLibrary(env, { refresh: true, now });
        item = lib.allowedAudio.get(id);
      }
      if (!item) return json({ error: 'not-found' }, 404);
      return await proxyStream(request, env, lib, item, now);
    } catch {
      return json({ error: 'stream-failed' }, 502);
    }
  }

  if (path.startsWith('cover/') && method === 'GET') {
    const key = path.slice(6);
    if (!/^[ft]-\d+$/.test(key)) return json({ error: 'bad-id' }, 400);
    try {
      let lib = await loadStreamIndex(env, now);
      if (!lib.configured) return json({ error: 'not-configured' }, 503);
      let cover = lib.allowedCovers.get(key);
      if (!cover) {
        lib = await loadLibrary(env, { refresh: true, now });
        cover = lib.allowedCovers.get(key);
      }
      if (!cover) return json({ error: 'not-found' }, 404);
      return await proxyCover(env, lib, cover, now);
    } catch {
      return json({ error: 'cover-failed' }, 502);
    }
  }

  if (path.startsWith('lyrics/') && method === 'GET') {
    const id = path.slice(7);
    if (!/^\d+$/.test(id)) return json({ error: 'bad-id' }, 400);
    try {
      let lib = await loadStreamIndex(env, now);
      if (!lib.configured) return json({ error: 'not-configured' }, 503);
      let item = lib.allowedLyrics.get(id);
      if (!item) {
        lib = await loadLibrary(env, { refresh: true, now });
        item = lib.allowedLyrics.get(id);
      }
      if (!item) return json({ error: 'not-found' }, 404);
      return await proxyLyrics(env, lib, item, now);
    } catch {
      return json({ error: 'lyrics-failed' }, 502);
    }
  }

  return json({ error: 'not-found' }, 404);
}
