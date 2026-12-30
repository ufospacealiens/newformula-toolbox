// 遊戲放在官網網址底下玩：newformula.pages.dev/play/代號/（2026-12-25 主意大師：「遊戲搬到官網地址底下 這個絕對要做」）
// 為什麼：手機把官網加到主畫面以後，只有同一個網址底下的頁面會全螢幕，跑到別的網址就會出現上下條。
// 這裡只負責轉接，沒有遊戲程式：
//   /play/代號/        → 拿那款遊戲自己的首頁，圖片、聲音、程式都指回遊戲的網址（固定檔案，不算 Cloudflare 用量）
//   /play/代號/api/…   → 轉給遊戲的伺服器（開桌、查房號、即時連線），Cookie 只帶遊戲區的登入，私人區的不會過去
//   /play/代號/其他    → 轉址到遊戲自己的網址，漏改網址的圖片也不會壞
// 登入、金幣、商店直接用官網的 /api/game/…，不經過這裡。哪些遊戲放在這裡：game-server.js 的 PLAY。
import { PLAY, gameTarget } from './game-server.js';

const SITE_HOST = 'newformula.pages.dev';
const BEACON = '6a6a3294ca174491abfe6099392680ae'; // 官網的 Cloudflare 流量統計代碼（本來就寫在每一頁上）
const OURS = '*.gametime-library-f5948618.workers.dev'; // 遊戲、聊天的伺服器
const LATE_CSS = "'sha256-MhtPZXr7+LpJUY5qtMutB+qWfQtMaPccfe7QXtCcEYc='"; // 首頁那一句 onload="this.media='all'"（備用字型晚點載）
// 加到主畫面時拿到的是官網的圖示和名字，不管從哪一款遊戲加都一樣，打開都是官網
const APP = '<link rel="manifest" href="/site.webmanifest"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><meta name="apple-mobile-web-app-title" content="新配方的工具箱">';

/** 把遊戲自己的首頁改成在官網底下能用的樣子。nf-move.js 要留著：剛發布時抓到新舊混在一起的程式，靠它重抓再開（2026-12-31 以前這裡會把它拿掉，在官網網址等於沒有） */
export function playPage(html, { home, nonce, count = false }) {
  return html
    .replace(/<link\b[^>]*\brel="(?:manifest|apple-touch-icon)"[^>]*>|<meta\b[^>]*\bname="apple-mobile-web-app-title"[^>]*>/gi, '')
    .replace(/<(?:link|script|img|source|audio|video|image)\b[^>]*>/gi, (tag) => tag.replace(/\b(src|href)="(?!#|\/\/|[a-z][a-z0-9+.-]*:)(?:\.?\/)?([^"]*)"/gi, `$1="${home}/$2"`))
    .replace(/<a\b[^>]*\bhref="https:\/\/newformula\.pages\.dev\/[^>]*>/gi, (tag) => tag.replace('https://newformula.pages.dev/', '/').replace(/ target="_blank"/i, ''))
    .replace(/<script\b/gi, `<script nonce="${nonce}"`)
    .replace(/<\/title>/i, `</title><link rel="preconnect" href="${home}" crossorigin>${APP}`)
    .replace(/<\/body>/i, (end) => (count ? `<script nonce="${nonce}" defer src="https://static.cloudflareinsights.com/beacon.min.js" data-cf-beacon='{"token": "${BEACON}"}'></script>` : '') + end);
}

/** 只准跑遊戲自己的程式：萬一有人把程式碼混進名字或聊天，瀏覽器也不會執行，碰不到官網其他地方 */
const policy = (url, home, nonce) => [
  "default-src 'none'",
  `script-src 'nonce-${nonce}' 'unsafe-hashes' ${LATE_CSS} ${home} https://static.cloudflareinsights.com`,
  `style-src 'self' 'unsafe-inline' ${home} https://fonts.googleapis.com`,
  `font-src 'self' data: ${home} https://fonts.gstatic.com`,
  `img-src 'self' data: blob: ${home}`,
  `media-src 'self' data: blob: ${home}`,
  `connect-src 'self' ${url.protocol === 'https:' ? 'wss' : 'ws'}://${url.host} data: blob: ${home} https://${OURS} wss://${OURS} https://cloudflareinsights.com`,
  "worker-src 'self' blob:", "manifest-src 'self'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
].join('; ');

const moved = (to) => new Response(null, { status: 302, headers: { Location: to, 'Cache-Control': 'no-store' } });
const json = (data, status) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
const sorry = () => new Response('<!doctype html><html lang="zh-Hant-TW"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>遊戲暫時連不上</title><body style="margin:0;min-height:100vh;display:grid;place-content:center;gap:16px;text-align:center;background:#E8E4DA;color:#25231F;font:700 18px/1.6 sans-serif"><p style="margin:0">遊戲暫時連不上，請再試一次</p><a href="/#games" style="color:inherit">回遊戲區</a></body></html>',
  { status: 502, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'" } });

async function page(url, home, send) {
  const res = await send(home + '/', { headers: { Accept: 'text/html' } }).catch(() => null);
  if (!res?.ok) return sorry();
  const nonce = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
  return new Response(playPage(await res.text(), { home, nonce, count: url.hostname === SITE_HOST }), {
    headers: {
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache',
      'Content-Security-Policy': policy(url, home, nonce),
      'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'strict-origin-when-cross-origin',
    },
  });
}

async function relay(request, url, home, path, send) {
  // 只接受從官網自己的頁面送來的。遊戲那邊看到的來源會變成它自己的，所以要在這裡先檢查
  const origin = request.headers.get('Origin'), live = request.headers.get('Upgrade')?.toLowerCase() === 'websocket';
  if (origin ? origin !== url.origin : live || !/^(GET|HEAD)$/.test(request.method)) return json({ error: 'origin' }, 403);
  const headers = new Headers(request.headers);
  for (const name of ['Cookie', 'Authorization', 'Host', 'Referer']) headers.delete(name);
  headers.set('Origin', home);
  const me = (request.headers.get('Cookie') || '').match(/(?:^|;\s*)nf_game=([0-9a-f]{64})(?:;|$)/)?.[1];
  if (me) headers.set('Cookie', 'nf_game=' + me);
  try {
    const res = await send(home + path + url.search, new Request(request, { headers, redirect: 'manual' }));
    if (res.webSocket) return res;
    return new Response(res.body, { status: res.status, headers: { 'Content-Type': res.headers.get('Content-Type') || 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
  } catch {
    return json({ error: '暫時連不上，請再試一次' }, 502);
  }
}

export async function handlePlay(request, env, send = fetch) {
  const url = new URL(request.url), [, key = '', path = ''] = /^\/play\/([^/]*)(\/.*)?$/.exec(url.pathname) || [];
  const home = PLAY.includes(key) ? gameTarget(key, url, env) : '';
  if (!home) return moved('/#games');
  if (!path) return moved(`/play/${key}/${url.search}`);
  if (path.startsWith('/api/game/')) return json({ error: 'not-found' }, 404); // 帳號用官網自己的
  if (path.startsWith('/api/')) return relay(request, url, home, path, send);
  if (path !== '/' && path !== '/index.html') return moved(home + path + url.search);
  return page(url, home, send);
}
