// 音樂區「直接下載」：請 pCloud 的查詢主機把檔案包成 zip 直接傳回來（/getzip、/getpubzip）。
//
// 為什麼不用播放連結：連結只認「來要連結的那個網路位址」。Cloudflare 對每台主機用的位址不同，
// 查詢主機和檔案主機永遠是兩台，能不能通全看運氣（2026-12-23 實測，拒絕多的時候重試十幾次都不行）。
// 直接下載只跟一台主機說話，沒有這個問題。zip 沒有壓縮，拆掉最前面的檔頭就是原檔。

const HOSTS = {
  us: ['api.pcloud.com', 'apisyd1.pcloud.com'],
  eu: ['eapi.pcloud.com', 'eapisyd1.pcloud.com'],
};
const HEDGE_MS = 1500;          // 第一台這麼久沒回應，就同時問第二台
const HEADER_TIMEOUT_MS = 8000; // 只限制「等到開始傳檔」
const CACHE_MAX_BYTES = 24 * 1024 * 1024; // 這麼大以內的歌整首暫存在 Cloudflare（要先放進記憶體，不能太大）
const READ_BYTES = 128 * 1024;
const CACHE_SECONDS = 30 * 86400;
const LOCAL_HEADER = 0x04034b50;
const CENTRAL_HEADER = 0x02014b50;
const END_RECORD = 0x06054b50;

const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
const fail = (note, code = 0) => Object.assign(new Error(note), { note, code });

function concat(a, b) {
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

// 讀取器：Cloudflare 一般讀法每次只給 4KB，一首歌要讀上千次很花運算；能指定大小時每次至少讀 64KB
function openReader(body) {
  let reader;
  try { reader = body.getReader({ mode: 'byob' }); } catch { return body.getReader(); }
  let first = true;
  return {
    cancel: () => reader.cancel(),
    async read() {
      const buffer = new Uint8Array(READ_BYTES);
      const got = first || !reader.readAtLeast ? await reader.read(buffer) : await reader.readAtLeast(READ_BYTES / 2, buffer);
      first = false;
      return got.value?.length ? { done: false, value: got.value } : { done: got.done, value: new Uint8Array(0) };
    },
  };
}

// 解析 Range：回 { start, end, partial }，超出範圍回 null
export function parseRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header || '').trim());
  if (!m || (!m[1] && !m[2])) return { start: 0, end: size - 1, partial: false };
  let start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(size - 1, Number(m[2])) : size - 1;
  if (start >= size || start > end) return null;
  return { start, end, partial: true };
}

// 向一台主機要檔案，拆掉 zip 檔頭，回 { reader, rest }；rest 是已經讀到的第一段原檔內容
async function openAt(host, params, size, attempt) {
  const url = new URL(params.path, 'https://' + host);
  for (const [k, v] of Object.entries(params.query)) url.searchParams.set(k, v);
  const timer = setTimeout(() => attempt.abort(), HEADER_TIMEOUT_MS);
  let reader = null;
  try {
    const res = await fetch(url.toString(), { signal: attempt.signal });
    if (!res.ok) { await res.body?.cancel().catch(() => {}); throw fail('http-' + res.status); }
    if (/json/i.test(res.headers.get('Content-Type') || '')) {
      const data = await res.json().catch(() => null);
      throw fail('pcloud-' + (data?.result ?? 'unknown'), Number(data?.result) || 0);
    }
    reader = openReader(res.body);
    let head = new Uint8Array(0);
    let dataAt = 0;
    while (!dataAt || head.length < dataAt) {
      const { done, value } = await reader.read();
      if (done) throw fail('zip-short');
      head = concat(head, value);
      if (!dataAt && head.length >= 30) {
        const v = view(head);
        if (v.getUint32(0, true) !== LOCAL_HEADER) {
          let code = 0;
          try { code = Number(JSON.parse(new TextDecoder().decode(head)).result) || 0; } catch { /* 不是 pCloud 的錯誤訊息 */ }
          throw fail(code ? 'pcloud-' + code : 'not-zip', code);
        }
        if (v.getUint16(8, true) !== 0) throw fail('zip-compressed');
        dataAt = 30 + v.getUint16(26, true) + v.getUint16(28, true);
      }
    }
    // 檔案換過、大小和歌單記的不同時不要硬切，改走連結那條路
    const total = Number(res.headers.get('Content-Length') || 0);
    if (size && total && (total < size + dataAt || total > size + 3 * dataAt + 400)) throw fail('size-changed');
    return { reader, rest: head.subarray(dataAt), dataAt, head };
  } catch (err) {
    await reader?.cancel().catch(() => {});
    throw err?.note ? err : fail(attempt.signal.aborted ? 'timeout' : 'fetch-failed');
  } finally {
    clearTimeout(timer);
  }
}

function zipRequest(cfg, provider, id) {
  return provider === 'pcloud-token'
    ? { path: '/getzip', query: { access_token: cfg.token, fileids: id, filename: 'a.zip' } }
    : { path: '/getpubzip', query: { code: cfg.publicCode, fileids: id, filename: 'a.zip' } };
}

// 先問離使用者近的主機；失敗或太慢就同時問另一台，誰先開始傳就用誰
async function openZip(cfg, lib, id, size, country) {
  const pair = HOSTS[lib.region] || HOSTS.us;
  const hosts = country === 'AU' || country === 'NZ' ? [pair[1], pair[0]] : pair;
  const params = zipRequest(cfg, lib.provider, id);
  const attempts = hosts.map(() => new AbortController());
  let won = false;
  const run = async (i) => {
    const opened = await openAt(hosts[i], params, size, attempts[i]);
    if (won) {
      await opened.reader.cancel().catch(() => {});
      throw fail('late');
    }
    won = true;
    attempts.forEach((other, j) => { if (j !== i) other.abort(); });
    return opened;
  };
  const first = run(0);
  first.catch(() => {});
  const second = (async () => {
    let timer = 0;
    const slow = new Promise((resolve) => { timer = setTimeout(resolve, HEDGE_MS); });
    const outcome = await Promise.race([first.then(() => 'ok', (err) => err), slow]);
    clearTimeout(timer);
    if (outcome === 'ok') throw fail('late');
    if (outcome?.code) throw outcome; // pCloud 明確說不行，換主機也一樣
    return run(1);
  })();
  try {
    return await Promise.any([first, second]);
  } catch (err) {
    const errors = err?.errors || [err];
    throw errors.find((e) => e?.code) || errors[0];
  }
}

// 固定長度的輸出：手機要看到 Content-Length 才肯拉進度條
function outputOf(length) {
  const pipe = typeof FixedLengthStream === 'function' ? new FixedLengthStream(length) : new TransformStream();
  return { readable: pipe.readable, writer: pipe.writable.getWriter() };
}

// 一邊讀進記憶體、一邊送給瀏覽器。瀏覽器讀得慢或中途離開，都不影響把整首存進暫存區
function sendAndKeep(opened, size, range, onWhole) {
  const all = new Uint8Array(size);
  let filled = 0;
  let ended = false;
  let wake = () => {};
  let more = new Promise((resolve) => { wake = resolve; });
  const notify = () => { const go = wake; more = new Promise((resolve) => { wake = resolve; }); go(); };
  const keep = (async () => {
    try {
      let chunk = opened.rest;
      while (filled < size) {
        const part = chunk.length > size - filled ? chunk.subarray(0, size - filled) : chunk;
        all.set(part, filled);
        filled += part.length;
        notify();
        if (filled >= size) break;
        const { done, value } = await opened.reader.read();
        if (done) break;
        chunk = value;
      }
    } finally {
      ended = true;
      notify();
      opened.reader.cancel().catch(() => {});
    }
    if (filled === size) await onWhole(all);
  })();
  const { readable, writer } = outputOf(range.end - range.start + 1);
  (async () => {
    let at = range.start;
    while (at <= range.end) {
      if (filled <= at) {
        if (ended) throw fail('upstream-cut');
        await more;
        continue;
      }
      const to = Math.min(filled, range.end + 1);
      await writer.write(all.subarray(at, to));
      at = to;
    }
    await writer.close();
  })().catch((err) => writer.abort(err).catch(() => {}));
  return { body: readable, keep };
}

// 很大的檔案：不暫存，讀多少送多少；從中間開始聽就先略過前面
function sendOnly(opened, range) {
  const { readable, writer } = outputOf(range.end - range.start + 1);
  (async () => {
    let at = 0;
    let chunk = opened.rest;
    while (at <= range.end) {
      const from = Math.max(0, range.start - at);
      const to = Math.min(chunk.length, range.end + 1 - at);
      if (to > from) await writer.write(chunk.subarray(from, to));
      at += chunk.length;
      if (at > range.end) break;
      const { done, value } = await opened.reader.read();
      if (done) throw fail('upstream-cut');
      chunk = value;
    }
    await writer.close();
  })().catch((err) => writer.abort(err).catch(() => {})).finally(() => opened.reader.cancel().catch(() => {}));
  return readable;
}

const cacheRequest = (lib, item, range) => new Request(
  `https://music-cache.internal/${lib.cacheScope}/${lib.region}/${item.id}-${item.size}`,
  range?.partial ? { headers: { Range: `bytes=${range.start}-${range.end}` } } : undefined,
);

async function readCache(lib, item, range) {
  try {
    const hit = await globalThis.caches?.default?.match(cacheRequest(lib, item, range));
    if (!hit) return null;
    if (hit.status === (range.partial ? 206 : 200)) return hit;
    await hit.body?.cancel();
  } catch { /* 暫存讀不到就重新下載 */ }
  return null;
}

// 播放一首歌。回 { res }；沒辦法直接下載時回 { note, code }，由呼叫端改走連結
export async function streamDirect({ request, cfg, lib, item, waitUntil }) {
  const size = item.size;
  const range = parseRange(request.headers.get('Range'), size);
  if (!range) {
    return { res: new Response(null, { status: 416, headers: { 'Cache-Control': 'private, no-transform', 'Content-Range': `bytes */${size}` } }) };
  }
  const headers = {
    'Content-Type': item.mime,
    'Accept-Ranges': 'bytes',
    // no-transform：避免行動網路或代理壓縮，破壞 iOS Safari 的分段播放
    'Cache-Control': 'private, no-transform',
    'X-Content-Type-Options': 'nosniff',
    'Content-Length': String(range.end - range.start + 1),
    ETag: `"${item.id}-${size}"`,
  };
  if (range.partial) headers['Content-Range'] = `bytes ${range.start}-${range.end}/${size}`;
  const reply = (body, source) => ({
    res: new Response(body, { status: range.partial ? 206 : 200, headers: { ...headers, 'X-Music-Source': source } }),
  });

  const hit = await readCache(lib, item, range);
  if (hit) return reply(hit.body, 'cache');

  let opened;
  try {
    opened = await openZip(cfg, lib, item.id, size, request.cf?.country);
  } catch (err) {
    return { note: err?.note || 'direct-failed', code: err?.code || 0 };
  }
  const cache = globalThis.caches?.default;
  if (!cache || size > CACHE_MAX_BYTES) return reply(sendOnly(opened, range), 'direct');
  const { body, keep } = sendAndKeep(opened, size, range, (bytes) => cache.put(cacheRequest(lib, item), new Response(bytes, {
    headers: { 'Content-Type': item.mime, 'Content-Length': String(size), 'Cache-Control': `public, max-age=${CACHE_SECONDS}`, ETag: headers.ETag },
  })));
  waitUntil(keep.catch(() => {})); // 暫存失敗不影響播放
  return reply(body, 'direct');
}

// 小檔案（封面、歌詞）：整個讀完再拆，大小看 zip 最後面的目錄。失敗回 null
export async function readSmallFile({ cfg, lib, id, country, maxBytes }) {
  try {
    const opened = await openZip(cfg, lib, id, 0, country);
    let all = opened.head;
    for (;;) {
      const { done, value } = await opened.reader.read();
      if (done) break;
      all = concat(all, value);
      if (all.length > maxBytes + 2000) { await opened.reader.cancel().catch(() => {}); return null; }
    }
    const v = view(all);
    let end = all.length - 22;
    while (end >= 0 && v.getUint32(end, true) !== END_RECORD) end--;
    const dir = end >= 0 ? v.getUint32(end + 16, true) : -1;
    if (dir < 0 || dir + 24 > all.length || v.getUint32(dir, true) !== CENTRAL_HEADER) return null;
    const size = v.getUint32(dir + 20, true);
    return opened.dataAt + size <= dir ? all.slice(opened.dataAt, opened.dataAt + size) : null;
  } catch {
    return null;
  }
}
