// 私人下載與隱藏分區：輸入密碼後才看得到清單、下載得到檔案、以及顯示隱藏的第三格音樂區。
// Cloudflare 上要設定（正式版和預覽版都要）：
//   R2 儲存空間綁定，名稱 PRIVATE：放 tools.txt（格式和公開清單一樣，多一個「檔案」欄位）和軟體檔案
//   機密變數 PRIVATE_PASSWORD：密碼，只有使用者知道。換密碼後，所有人都要重新輸入
//   （選填）機密變數 MUSIC_PASSWORD：若想把音樂區密碼和私人下載分開時才需設定
// 要公開某個軟體時，檔案不用搬：把那一段移到公開的 tools.txt（保留「檔案」），就不需要密碼也能下載。
import { parseTools, fileUrl, iconUrl } from '../../../public/tools-core.js';
import { json, readAuth, verifyLogin, issueAuthCookie, clearCookies, checkOrigin } from '../../../lib/private-auth.js';

// 兩份清單：私人的放在 R2，公開的是網站上的 tools.txt
async function privateTools(env) {
  if (!env.PRIVATE) return [];
  const obj = await env.PRIVATE.get('tools.txt');
  return obj ? parseTools(await obj.text()) : [];
}
async function publicTools(request, env) {
  try {
    const res = await env.ASSETS.fetch(new URL('/tools.txt', request.url));
    return res.ok ? parseTools(await res.text()) : [];
  } catch { return []; }
}

// 私人清單給網頁用；大小沒填就用檔案實際大小
async function readList(env) {
  if (!env.PRIVATE) return [];
  return Promise.all((await privateTools(env)).map(async (t) => {
    const out = { id: t.id, name: t.name, desc: t.desc, type: t.type, platform: t.platform, colorValue: t.colorValue, icon: t.icon, version: t.version, size: t.size, date: t.date, url: t.url, extraLabel: t.extraLabel };
    if (t.file) {
      const head = await env.PRIVATE.head(t.file);
      out.url = head ? fileUrl(t.file) : '';
      if (head && !out.size) out.size = head.size;
    }
    if (t.extraFile) {
      const head = await env.PRIVATE.head(t.extraFile);
      out.extraUrl = head ? fileUrl(t.extraFile) : '';
      if (head && !out.size) out.size = head.size;
    }
    if (t.icon && t.icon.includes('/')) {
      out.iconUrl = iconUrl(t.icon);
    }
    return out;
  }));
}

function sendFile(obj, key, method, isPublic, downloadName) {
  const name = key.split('/').pop();
  return new Response(method === 'HEAD' ? null : obj.body, {
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(obj.size),
      'Content-Disposition': `attachment; filename="${name.replace(/[^\w.-]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(downloadName || name).replace(/'/g, '%27')}`,
      'Cache-Control': isPublic ? 'public, max-age=3600' : 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export async function onRequest({ request, env, params }) {
  const path = [].concat(params.path || []).join('/');
  const method = request.method;
  const hasAnyPassword = Boolean(env.PRIVATE_PASSWORD || env.MUSIC_PASSWORD);
  if (!hasAnyPassword || (!env.PRIVATE && !env.MUSIC_PASSWORD)) return json({ error: 'not-ready' }, 503);

  if (method === 'POST' && !checkOrigin(request)) {
    return json({ error: 'origin' }, 403);
  }

  if (path === 'login' && method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const res = await verifyLogin(request, env, body.password);
    if (!res.ok) return json({ error: res.error }, res.status);
    const tools = res.privateAccess ? await readList(env) : [];
    return json({ tools, unlocked: true, music: res.musicAccess }, 200, { 'Set-Cookie': res.cookie });
  }

  if (path === 'logout' && method === 'POST') {
    const headers = new Headers({
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    for (const c of clearCookies()) headers.append('Set-Cookie', c);
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
  }

  if (path.startsWith('icon/') && (method === 'GET' || method === 'HEAD')) {
    const key = path.slice(5);
    const auth = await readAuth(request, env);
    if (!auth.privateAccess || !env.PRIVATE) return json({ error: 'locked' }, 401);
    if (!(await privateTools(env)).some((t) => t.icon === key)) return json({ error: 'not-found' }, 404);
    const obj = method === 'HEAD' ? await env.PRIVATE.head(key) : await env.PRIVATE.get(key);
    if (!obj) return json({ error: 'not-found' }, 404);
    const ext = key.split('.').pop().toLowerCase();
    const ct = ext === 'webp' ? 'image/webp' : ext === 'png' ? 'image/png' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : 'application/octet-stream';
    return new Response(method === 'HEAD' ? null : obj.body, {
      headers: {
        'Content-Type': ct,
        'Content-Length': String(obj.size),
        'Cache-Control': 'private, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  }

  if (path.startsWith('file/') && (method === 'GET' || method === 'HEAD')) {
    const key = path.slice(5);
    if (!env.PRIVATE) return json({ error: 'not-found' }, 404);
    const hasKey = (list) => list.some((t) => t.file === key || t.extraFile === key);
    // 公開清單上的檔案誰都能下載；私人清單上的要先解鎖；兩份清單都沒有的一律不給
    const publicList = await publicTools(request, env);
    const publicMatch = publicList.find((t) => t.file === key || t.extraFile === key);
    const legacyMatch = !publicMatch && publicList.find((t) => t.file && t.legacyFiles.includes(key));
    if (legacyMatch) {
      return new Response(null, { status: 302, headers: { Location: fileUrl(legacyMatch.file), 'Cache-Control': 'no-store' } });
    }
    const isPublic = Boolean(publicMatch);
    if (!isPublic) {
      const auth = await readAuth(request, env);
      if (!auth.privateAccess) return json({ error: 'locked' }, 401);
      if (!hasKey(await privateTools(env))) return json({ error: 'not-found' }, 404);
    }
    const obj = method === 'HEAD' ? await env.PRIVATE.head(key) : await env.PRIVATE.get(key);
    return obj ? sendFile(obj, key, method, isPublic, publicMatch?.file === key ? publicMatch.downloadName : '') : json({ error: 'not-found' }, 404);
  }

  const auth = await readAuth(request, env);
  if (!auth.ok) return json({ error: 'locked' }, 401);
  if (path === 'list' && method === 'GET') {
    // 順便把舊版 Path=/api/private 的 Cookie 升級成 Path=/api，讓第三格音樂區無痛可用
    const upgraded = await issueAuthCookie(env, auth.scope);
    const tools = auth.privateAccess ? await readList(env) : [];
    return json({ tools, unlocked: true, music: auth.musicAccess }, 200, { 'Set-Cookie': upgraded });
  }
  return json({ error: 'not-found' }, 404);
}
