// 測試共用：把隔壁四款遊戲放在官網網址底下打開，跟正式站一樣（2026-12-26）：
// 首頁經過真的轉接程式 lib/play.js（包括它的安全設定），圖片、聲音、程式從遊戲自己的網址拿；伺服器的回答由各測試自己給。
import fs from 'node:fs';
import path from 'node:path';
import { handlePlay } from '../lib/play.js';

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.txt': 'text/plain', '.json': 'application/json', '.webp': 'image/webp', '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.mp3': 'audio/mpeg' };
export const SITE = 'https://newformula.pages.dev';
export const homeOf = (key) => `https://${key}.gametime-library-f5948618.workers.dev`;
export const playOf = (key) => `${SITE}/play/${key}`;
export const CORS = { 'Access-Control-Allow-Origin': '*' };
/** 首頁和固定檔案都在這裡回答，回答了就回 true（/api/… 留給各測試）；change(html)＝把首頁改成別的內容 */
export async function serveGame(route, key, dir, change = (html) => html) {
  const u = new URL(route.request().url());
  if (u.href.startsWith(playOf(key) + '/') && u.pathname === `/play/${key}/`) {
    const res = await handlePlay(new Request(u), {}, async () => new Response(change(fs.readFileSync(path.join(dir, 'index.html'), 'utf8'))));
    await route.fulfill({ status: res.status, headers: Object.fromEntries(res.headers), body: await res.text() });
    return true;
  }
  if (u.origin !== homeOf(key) || u.pathname.startsWith('/api/')) return false;
  if (u.pathname === '/') { await route.fulfill({ contentType: 'text/html; charset=utf-8', headers: CORS, body: change(fs.readFileSync(path.join(dir, 'index.html'), 'utf8')) }); return true; } // 看有沒有新版
  const f = path.join(dir, decodeURIComponent(u.pathname));
  await route.fulfill(fs.existsSync(f) && fs.statSync(f).isFile() ? { body: fs.readFileSync(f), contentType: MIME[path.extname(f)] || 'application/octet-stream', headers: CORS } : { status: 404 });
  return true;
}
