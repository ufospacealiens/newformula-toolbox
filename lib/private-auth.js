// 私人區驗證（私人下載與第三格音樂區共用）
// 預設只設 PRIVATE_PASSWORD：輸入後同時解鎖私人下載與第三格音樂區。
// 若另外設定 MUSIC_PASSWORD：輸入 PRIVATE_PASSWORD 只解鎖私人下載；輸入 MUSIC_PASSWORD 同時解鎖私人下載與第三格音樂區。
export const COOKIE = 'nf_private';
export const DAYS = 30;
const MAX_FAILS = 5;
const FAIL_WINDOW = 10 * 60e3;
const enc = new TextEncoder();
const fails = new Map();

export const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), {
  status,
  headers: {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  },
});

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
export const sha = async (text) => hex(await crypto.subtle.digest('SHA-256', enc.encode(text)));
export const norm = (s) => String(s).normalize('NFKC').trim();

export function same(a, b) {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

function secretFor(env, scope) {
  const priv = env.PRIVATE_PASSWORD || '';
  const mus = env.MUSIC_PASSWORD || '';
  if (scope === 'all' && mus) return `${priv}:${mus}`;
  return priv || mus;
}

export async function sign(secret, exp, scope = 'private') {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const payload = scope === 'all' ? `nf-private:all:${exp}` : `nf-private:${exp}`;
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(payload)));
}

export function buildCookie(value, maxAge = DAYS * 86400, path = '/api') {
  return `${COOKIE}=${value}; Path=${path}; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`;
}

export function clearCookies() {
  return [
    buildCookie('', 0, '/api'),
    buildCookie('', 0, '/api/private'),
  ];
}

// 解析並驗證請求中的 Cookie，回傳 { ok, privateAccess, musicAccess, scope, exp, needsUpgrade }
export async function readAuth(request, env, now = Date.now()) {
  const raw = request.headers.get('Cookie') || '';
  const hasPrivPw = Boolean(env.PRIVATE_PASSWORD);
  const hasMusicPw = Boolean(env.MUSIC_PASSWORD);
  if (!hasPrivPw && !hasMusicPw) return { ok: false, privateAccess: false, musicAccess: false };

  // 同時掃描全部同名 Cookie（舊瀏覽器可能同時帶著 Path=/api/private 與 Path=/api）
  const matches = [...raw.matchAll(new RegExp(`(?:^|;\\s*)${COOKIE}=(\\d{13})\\.(?:(all)\\.)?([0-9a-f]{64})(?=;|$)`, 'g'))];
  let best = { ok: false, privateAccess: false, musicAccess: false, scope: '', exp: '', legacyOnly: true };

  for (const m of matches) {
    const exp = m[1];
    const scope = m[2] === 'all' ? 'all' : 'private';
    const sig = m[3];
    if (Number(exp) < now) continue;

    if (scope === 'all' && hasMusicPw) {
      const expected = await sign(secretFor(env, 'all'), exp, 'all');
      if (same(sig, expected)) {
        return { ok: true, privateAccess: hasPrivPw, musicAccess: true, scope: 'all', exp };
      }
    } else if (scope === 'private' && hasPrivPw) {
      const expected = await sign(env.PRIVATE_PASSWORD, exp, 'private');
      if (same(sig, expected)) {
        best = {
          ok: true,
          privateAccess: true,
          musicAccess: !hasMusicPw, // 沒另外設 MUSIC_PASSWORD 時，私人密碼同時解鎖音樂區
          scope: 'private',
          exp,
        };
      }
    }
  }
  return best;
}

export async function issueAuthCookie(env, scope, now = Date.now()) {
  const exp = String(now + DAYS * 864e5);
  const secret = secretFor(env, scope);
  const sig = await sign(secret, exp, scope);
  const val = scope === 'all' ? `${exp}.all.${sig}` : `${exp}.${sig}`;
  return buildCookie(val, DAYS * 86400, '/api');
}

export async function verifyLogin(request, env, password, now = Date.now()) {
  const ip = request.headers.get('CF-Connecting-IP') || '?';
  const f = fails.get(ip);
  if (f && now - f.since < FAIL_WINDOW && f.count >= MAX_FAILS) {
    return { ok: false, status: 429, error: 'too-many' };
  }

  const input = typeof password === 'string' ? norm(password) : '';
  const inputHash = input ? await sha(input) : '';
  let matchedScope = '';

  if (input && env.MUSIC_PASSWORD && same(inputHash, await sha(norm(env.MUSIC_PASSWORD)))) {
    matchedScope = 'all';
  } else if (input && env.PRIVATE_PASSWORD && same(inputHash, await sha(norm(env.PRIVATE_PASSWORD)))) {
    matchedScope = 'private';
  }

  if (!matchedScope) {
    const g = f && now - f.since < FAIL_WINDOW ? f : { since: now, count: 0 };
    g.count++;
    fails.set(ip, g);
    await new Promise((r) => setTimeout(r, 800));
    return { ok: false, status: 401, error: 'wrong' };
  }

  fails.delete(ip);
  const cookie = await issueAuthCookie(env, matchedScope, now);
  const musicAccess = matchedScope === 'all' || !env.MUSIC_PASSWORD;
  const privateAccess = Boolean(env.PRIVATE_PASSWORD);
  return { ok: true, status: 200, cookie, scope: matchedScope, privateAccess, musicAccess };
}

export function checkOrigin(request) {
  const origin = request.headers.get('Origin');
  return !origin || origin === new URL(request.url).origin;
}
