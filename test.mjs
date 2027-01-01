// 執行：node test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseTools, readManifest, readReleases, mergeTool, compareVersions, formatSize, onlyListed } from './public/tools-core.js';
import { onRequestGet } from './functions/api/live.js';
import { onRequest as privateApi } from './functions/api/private/[[path]].js';
import { sha } from './lib/private-auth.js';
import { handlePlay } from './lib/play.js';
import { handleMusic, parseFilenameMeta, diffMusicLibrary, clearMusicCaches } from './lib/music-server.js';
import { streamDirect } from './lib/music-direct.js';
import { videoIdInTags, videoIdOf } from './public/music-mv.js';
import { analyzeAudioPCM, computeBeatmatchPlan, buildSmartShuffleOrder } from './public/music-engine.js';
import { runLevelAvatarTests } from './test/level-avatar.mjs';
import { runPrivateStatsTests } from './test/private-stats.mjs';
import { runApiCreditTests } from './test/api-credit.mjs';
import { runShopTests } from './test/shop.mjs';

const text = fs.readFileSync(new URL('./public/tools.txt', import.meta.url), 'utf8');
const tools = parseTools(text);
assert.deepEqual(tools.map((t) => t.id), ['trip-planner', 'game-time', 'stock', 'm3u8', 'typeless', 'gofile']);
// 私人軟體不能出現在公開的地方。名單不寫在這裡（這個檔案是公開的），測試時從 Cloudflare R2 私人空間的 tools.txt 讀；
// 軟體改成公開時，把它那段從私人 tools.txt 搬到公開的 tools.txt，這裡就自動放行。
// 讀不到（GitHub 自動更新、沒登入 Cloudflare、沒網路）只提醒、不擋。
{
  const { spawnSync } = await import('node:child_process');
  const got = spawnSync('npx --no-install wrangler r2 object get newformula-private/tools.txt --remote --pipe', { encoding: 'utf8', timeout: 90e3, shell: true });
  const secret = got.status === 0 ? parseTools(got.stdout || '') : [];
  if (!secret.length) console.log('提醒：這次沒讀到私人清單，沒檢查私人軟體名稱有沒有寫進公開檔案。');
  const read = (f) => fs.readFileSync(new URL(f, import.meta.url), 'utf8');
  const shown = new Set([...tools, ...parseTools(read('./public/games.txt'))].map((t) => t.id));
  const released = Object.keys(JSON.parse(read('./public/releases.json')));
  const files = ['README.md', ...fs.readdirSync(new URL('./public/', import.meta.url)).filter((f) => /\.(txt|html|json|js)$/.test(f)).map((f) => 'public/' + f)];
  for (const t of secret) {
    assert.ok(!shown.has(t.id) && !released.includes(t.id), `私人軟體（代號 ${t.id}）出現在公開清單或公開下載`);
    for (const f of files) assert.ok(!t.name || !read('./' + f).includes(t.name), `私人軟體（代號 ${t.id}）的名稱寫進了公開的 ${f}`);
  }
}
const gameTime = tools.find((t) => t.id === 'game-time'); // 排第幾個會變，用代號找
assert.equal(gameTime.source.startsWith('https://'), true);
assert.equal(new Set(tools.map((t) => t.colorValue)).size, tools.length);
for (const t of tools) assert.ok(fs.existsSync(new URL('./public/icons/' + t.icon, import.meta.url)), t.icon);

// 遊戲區清單檢查
const gamesText = fs.readFileSync(new URL('./public/games.txt', import.meta.url), 'utf8');
const games = parseTools(gamesText);
assert.deepEqual(games.map((g) => g.id).sort(), ['avalon', 'chinese-chess', 'liar-dice', 'texas-holdem', 'werewolf']);
const born = [...gamesText.matchAll(/^上線日期：(\d{4}-\d{2}-\d{2})\s*$/gm)].map((m) => m[1]); // 新的遊戲排最前面（主意大師 2026-12-29）
assert.equal(born.length, games.length, '每款遊戲都要寫上線日期');
assert.deepEqual(born, [...born].sort().reverse(), '新的遊戲要排在最前面');
for (const g of games) assert.ok(fs.existsSync(new URL('./public/icons/' + g.icon, import.meta.url)), g.icon);
assert.equal(games[0].type, '遊戲');
assert.equal(games[0].url.startsWith('https://'), true);
assert.ok(fs.existsSync(new URL('./public/icons/' + games[0].icon, import.meta.url)), games[0].icon);

// 手動編輯容易發生的狀況
const messy = parseTools('﻿# 說明\r\n代號: A-1\r\n名稱: 甲\r\n網址：javascript:alert(1)\r\n圖示：../x.png\r\n代號：b\r\n名稱：乙\r\n類型：網頁\r\n不認得：x\r\n\r\n代號：b\r\n名稱：重複\r\n\r\n代號：有中文\r\n名稱：壞代號\r\n\r\n名稱：沒有代號');
assert.deepEqual(messy.map((t) => [t.id, t.type, t.url, t.icon]), [['a-1', '下載', '', ''], ['b', '網頁', '', '']]);
assert.deepEqual(parseTools(''), []);

// 線上更新清單
const src = 'https://files.test/updates/latest.json';
const good = readManifest({ version: '6.3.0', downloadUrl: 'https://files.test/a.exe', fileSize: 100, releaseNotes: '版本 6.3.0：第一點；第二點；' }, src, 'Mon, 23 Nov 2026 17:30:00 GMT');
assert.deepEqual(good, { version: '6.3.0', url: 'https://files.test/a.exe', size: 100, date: '2026-11-24', notes: ['第一點', '第二點'] });
assert.equal(readManifest({ version: '6.3.0', downloadUrl: 'https://evil.test/a.exe' }, src), null);
assert.equal(readManifest({ version: '6.3.0', downloadUrl: 'http://files.test/a.exe' }, src), null);
assert.equal(readManifest({ version: '<b>', downloadUrl: 'https://files.test/a.exe' }, src), null);
assert.equal(readManifest(null, src), null);

// GitHub 發布
const rel = (tag, name, extra = {}) => ({ tag_name: tag, body: '- 修正\n- 新增', published_at: '2026-11-20T00:00:00Z', assets: [{ name, size: 5, browser_download_url: 'https://github.com/x/' + name }], ...extra });
const r = readReleases([rel('demo-1.9.0', 'a.exe'), rel('demo-1.10.0', 'b.exe'), rel('tool-1.3.0', 'm.exe'), rel('tool-2.0.0', 'draft.exe', { draft: true }), rel('demo-9.0.0', 'readme.txt'), rel('v1.0', 'z.exe')]);
assert.deepEqual([r.demo.version, r.demo.url, r.tool.version, Object.keys(r).length], ['1.10.0', 'https://github.com/x/b.exe', '1.3.0', 2]);
assert.deepEqual(r.tool.notes, ['修正', '新增']);
assert.deepEqual(readReleases({ message: 'Not Found' }), {});
// 公開清單上沒有的下載區（例如誤放到 GitHub 的私人軟體）不寫進 releases.json
assert.deepEqual(Object.keys(onlyListed(r, [{ release: 'demo' }, { id: 'x' }])), ['demo']);
assert.deepEqual(onlyListed(r, []), {});
assert.deepEqual(Object.keys(onlyListed(readReleases([rel('m3u8-1.1.0', 'a.exe'), rel('typeless-2.1.0', 'b.exe'), rel('secret-1.0.0', 'c.exe')]), tools)).sort(), ['m3u8']);
assert.ok(compareVersions('1.10', '1.9') > 0 && compareVersions('2.0', '2.0.0') === 0);
assert.equal(mergeTool(gameTime, undefined), gameTime);
assert.deepEqual([mergeTool(gameTime, r.tool).url, mergeTool(gameTime, { version: '9.9', size: null }).size], ['https://github.com/x/m.exe', 152470735]);
assert.equal(formatSize(152374808), '145 MB');
assert.equal(formatSize(89600), '88 KB');
const typelessTool = tools.find((t) => t.id === 'typeless');
// 主下載按鈕的版號要跟「版本」欄一致（不把版號寫死在測試裡，換版不用改測試）
assert.equal(typelessTool.goLabel, '下載二代進階版（v' + typelessTool.version.split('（')[0] + '）');
assert.equal(typelessTool.extraLabel, '下載一代原版（v1.0.1）');
assert.equal(typelessTool.extraUrl.startsWith('https://'), true);
assert.equal(typelessTool.desc.includes('\n'), true);
// 第二顆按鈕：沒寫類型是下載；寫「網頁」才當網頁開
assert.equal(typelessTool.extraType, '下載');
const [webExtra] = parseTools('代號：a\n名稱：A\n附加網址：https://share.test/u/1\n附加下載：看作者的遊戲收藏\n附加類型：網頁');
assert.deepEqual([webExtra.extraUrl, webExtra.extraLabel, webExtra.extraType], ['https://share.test/u/1', '看作者的遊戲收藏', '網頁']);
assert.equal(parseTools('代號：a\n名稱：A\n附加類型：亂寫')[0].extraType, '下載');
const gameTimeTool = tools.find((t) => t.id === 'game-time');
assert.deepEqual([gameTimeTool.extraLabel, gameTimeTool.extraType, gameTimeTool.extraIcon, gameTimeTool.extraUrl.startsWith('https://gametime-share-')], ['看作者的遊戲收藏', '網頁', '搖桿', true]);
assert.equal(typelessTool.extraIcon, '');
assert.ok(fs.readFileSync(new URL('./public/index.html', import.meta.url), 'utf8').includes('<symbol id="k-gamepad"'));

// Cloudflare Function：來源正常、壞掉、逾時都不能讓網站壞掉
const run = async (impl) => {
  const saved = globalThis.fetch; globalThis.fetch = impl;
  try { return await (await onRequestGet({ request: new Request('https://site.test/api/live'), env: { ASSETS: { fetch: async () => new Response(text) } } })).json(); } finally { globalThis.fetch = saved; }
};
const host = new URL(gameTime.source).origin;
const ok = await run(async () => new Response('﻿' + JSON.stringify({ version: '7.0.0', downloadUrl: host + '/r/7.exe', fileSize: 9 })));
assert.deepEqual([ok['game-time'].version, ok['game-time'].url], ['7.0.0', host + '/r/7.exe']);
assert.deepEqual(await run(async () => new Response('not json')), {});
assert.deepEqual(await run(async () => new Response('', { status: 500 })), {});
assert.deepEqual(await run(async () => { throw new Error('timeout'); }), {});
// 私人下載：沒密碼看不到清單、拿不到檔案；檔案只給清單上有的
const store = new Map([['tools.txt', '代號：tool\n名稱：測試軟體\n檔案：tool/a.exe\n\n代號：x\n名稱：壞路徑\n檔案：../secret\n\n代號：y\n名稱：最上層\n檔案：b.exe\n\n代號：combo\n名稱：雙功能工具\n類型：網頁\n圖示：combo/icon.webp\n網址：https://demo.test/\n附加檔案：combo/pkg.epub\n附加下載：下載離線版'],['tool/a.exe', 'EXE'], ['b.exe', 'B'], ['combo/pkg.epub', 'EPUBDATA'], ['combo/icon.webp', 'WEBP'], ['other.exe', 'NO']]);
const bucket = { get: async (k) => store.has(k) ? { body: store.get(k), size: store.get(k).length, text: async () => store.get(k) } : null, head: async (k) => store.has(k) ? { size: store.get(k).length } : null };
const env = { PRIVATE: bucket, PRIVATE_PASSWORD: 'correct horse' };
const call = (path, init = {}, e = env) => privateApi({ request: new Request('https://site.test/api/private/' + path, init), env: e, params: { path: path.split('/') } });
const post = (path, body, headers = {}, e = env) => call(path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) }, e);
assert.equal((await call('list', {}, {})).status, 503);
assert.equal((await call('list')).status, 401);
assert.equal((await call('file/tool/a.exe')).status, 401);
assert.equal((await call('file/combo/pkg.epub')).status, 401);
assert.equal((await call('icon/combo/icon.webp')).status, 401);
assert.equal((await post('login', { password: 'wrong' })).status, 401);
assert.equal((await post('login', { password: 'correct horse' }, { Origin: 'https://evil.test' })).status, 403);
const login = await post('login', { password: 'correct horse' });
assert.equal(login.status, 200);
const cookie = login.headers.get('Set-Cookie');
assert.match(cookie, /HttpOnly; Secure; SameSite=Strict/);
const listed = (await login.json()).tools;
assert.deepEqual(listed.map((t) => [t.id, t.url, t.extraUrl || '', t.extraLabel || '', t.size]), [['tool', '/api/private/file/tool/a.exe', '', '', 3], ['x', '', '', '', null], ['y', '/api/private/file/b.exe', '', '', 1], ['combo', 'https://demo.test/', '/api/private/file/combo/pkg.epub', '下載離線版', 8]]);
const auth = { headers: { Cookie: cookie.split(';')[0] } };
assert.equal((await call('list', auth)).status, 200);
const file = await call('file/tool/a.exe', auth);
assert.deepEqual([file.status, await file.text(), file.headers.get('Content-Disposition').startsWith('attachment')], [200, 'EXE', true]);
const extraFileRes = await call('file/combo/pkg.epub', auth);
assert.deepEqual([extraFileRes.status, await extraFileRes.text()], [200, 'EPUBDATA']);
const iconRes = await call('icon/combo/icon.webp', auth);
assert.deepEqual([iconRes.status, iconRes.headers.get('Content-Type'), await iconRes.text()], [200, 'image/webp', 'WEBP']);
assert.equal(listed.find((t) => t.id === 'combo').iconUrl, '/api/private/icon/combo/icon.webp');
assert.equal((await call('file/other.exe', auth)).status, 404);
assert.equal((await call('list', { headers: { Cookie: cookie.split(';')[0].replace(/.$/, (c) => c === '0' ? '1' : '0') } })).status, 401);
assert.equal((await call('list', auth, { ...env, PRIVATE_PASSWORD: 'new password' })).status, 401); // 換密碼，舊的全部失效
for (let i = 0; i < 5; i++) await post('login', { password: 'x' + i }, { 'CF-Connecting-IP': '9.9.9.9' });
assert.equal((await post('login', { password: 'correct horse' }, { 'CF-Connecting-IP': '9.9.9.9' })).status, 429);
// 設定或輸入時多了換行、空白，或用了全形數字，都要能解鎖
assert.equal((await post('login', { password: '１２３４' }, { 'CF-Connecting-IP': '8.8.8.8' }, { ...env, PRIVATE_PASSWORD: '1234\n' })).status, 200);
assert.equal((await post('login', { password: ' 1234 ' }, { 'CF-Connecting-IP': '8.8.8.8' }, { ...env, PRIVATE_PASSWORD: '1234' })).status, 200);
assert.equal((await post('login', { password: '1235' }, { 'CF-Connecting-IP': '8.8.8.8' }, { ...env, PRIVATE_PASSWORD: '1234' })).status, 401);
// 公開時檔案不用搬：寫進公開清單的檔案，不用密碼就能下載；私人的還是要密碼
const publishedFileName = 'IDM-XDM 遊戲專用網盤下載器.exe';
const pubEnv = { ...env, ASSETS: { fetch: async () => new Response(`代號：b\n名稱：已公開\n檔案：b.exe\n舊檔案：old-b.exe\n舊檔案：previous-b.exe\n下載檔名：${publishedFileName}`) } };
const pubFile = await call('file/b.exe', {}, pubEnv);
assert.deepEqual([pubFile.status, await pubFile.text()], [200, 'B']);
assert.equal(pubFile.headers.get('Content-Disposition'), `attachment; filename="b.exe"; filename*=UTF-8''${encodeURIComponent(publishedFileName)}`);
for (const path of ['file/old-b.exe', 'file/previous-b.exe']) {
  const oldPublicUrl = await call(path, {}, pubEnv);
  assert.deepEqual([oldPublicUrl.status, oldPublicUrl.headers.get('Location')], [302, '/api/private/file/b.exe']);
}
assert.equal((await call('file/old-b.exe', {}, env)).status, 401);
assert.equal((await call('file/tool/a.exe', {}, pubEnv)).status, 401);
assert.equal((await call('file/other.exe', {}, pubEnv)).status, 401);
const liveFile = await (await onRequestGet({ request: new Request('https://site.test/api/live'), env: pubEnv })).json();
assert.deepEqual(liveFile.b, { url: '/api/private/file/b.exe', size: 1 });
// 說明牌不顯示更新內容（使用者決定），不要加回
for (const f of ['index.html', 'app.js']) assert.doesNotMatch(fs.readFileSync(new URL('./public/' + f, import.meta.url), 'utf8'), /這一版更新了什麼|notes-list/, f);
// 官網本體穩定與隱私防呆：訪客不預載私人模組、私密／個人區塊標 data-private-content、彈窗不露捲軸且防 iOS 頂欄閃黑
{
  const htmlSrc = fs.readFileSync(new URL('./public/index.html', import.meta.url), 'utf8');
  const cssSrc = fs.readFileSync(new URL('./public/styles.css', import.meta.url), 'utf8');
  for (const privFile of ['chat-admin.js', 'api-credit.js', 'private-stats.js', 'music.js', 'music-engine.js', 'music-mv.js']) {
    assert.doesNotMatch(htmlSrc, new RegExp(`(?:href|src)="[^"]*${privFile.replace('.', '\\.')}`), `index.html 不可預載私人模組：${privFile}`);
  }
  for (const id of ['player', 'acct-dlg', 'rename-dlg', 'private-stats']) {
    assert.match(htmlSrc, new RegExp(`<[^>]+id="${id}"[^>]*data-private-content`), `#${id} 必須標記 data-private-content`);
  }
  assert.match(cssSrc, /\.gdlg\s*\{[^}]*scrollbar-width:\s*none/, '.gdlg 須隱藏瀏覽器捲軸');
  assert.match(cssSrc, /\.gdlg::-webkit-scrollbar\s*\{\s*display:\s*none;\s*\}/, '.gdlg 須隱藏 WebKit 捲軸');
  for (const sel of ['.mz-sheet-veil', '.nf-shop-dlg::backdrop', '.nf-lvlup::backdrop', '.nf-me::backdrop']) {
    assert.ok(cssSrc.includes(sel), `iOS 頂欄防閃黑規則漏了 ${sel}`);
  }
  const headersSrc = fs.readFileSync(new URL('./public/_headers', import.meta.url), 'utf8');
  assert.match(headersSrc, /\/login\r?\n\s*!\s*Cache-Control\r?\n\s*Cache-Control:\s*no-store/, '/login 必須設定 Cache-Control: no-store');
  const loginHtmlSrc = fs.readFileSync(new URL('./public/login.html', import.meta.url), 'utf8');
  for (const asset of ['styles.css', 'login.css', 'login.js']) {
    assert.match(loginHtmlSrc, new RegExp(`${asset.replace('.', '\\.')}\\?v=[0-9a-f]{8}`), `login.html 的 ${asset} 須帶版本代碼`);
  }
  const nfUiSrc = fs.readFileSync(new URL('./public/nf-ui.js', import.meta.url), 'utf8');
  assert.match(nfUiSrc, /if\s*\(\s*shopState\.buying\s*&&\s*!force\s*\)/, 'nf-ui.js 購買處理中不可被手動關窗');
}
// ---------- 遊戲區帳號：用電腦內建的 SQLite 假裝 Cloudflare D1，用自己產生的鑰匙假裝 Google ----------
const { DatabaseSync } = await import('node:sqlite');
const { handleGame, GIFTS, twDay, cleanName, PLAY } = await import('./lib/game-server.js');
const sql = new DatabaseSync(':memory:');
sql.exec(fs.readFileSync(new URL('./schema/game.sql', import.meta.url), 'utf8'));
const stmt = (q, args = []) => ({
  bind: (...a) => stmt(q, a),
  first: async () => sql.prepare(q).get(...args) ?? null,
  all: async () => ({ results: sql.prepare(q).all(...args) }),
  run: async () => ({ meta: { changes: sql.prepare(q).run(...args).changes } }),
  execute: () => {
    const statement = sql.prepare(q);
    if (statement.columns().length) return { results: statement.all(...args) };
    return { results: [], meta: { changes: statement.run(...args).changes } };
  },
});
const GAME_DB = {
  prepare: (q) => stmt(q),
  batch: async (list) => {
    sql.exec('BEGIN');
    try {
      const results = list.map((s) => s.execute());
      sql.exec('COMMIT');
      return results;
    } catch (error) {
      sql.exec('ROLLBACK');
      throw error;
    }
  },
};
const CID = 'test.apps.googleusercontent.com', SITE = 'https://newformula.pages.dev';
const genv = { GAME_DB, GOOGLE_CLIENT_ID: CID };
const keyPair = async () => crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const google = await keyPair(), stranger = await keyPair();
const jwk = { ...(await crypto.subtle.exportKey('jwk', google.publicKey)), kid: 'k1', alg: 'RS256', use: 'sig' };
const b64u = (x) => Buffer.from(x).toString('base64url');
const idToken = async (claims, key = google.privateKey) => {
  const h = b64u(JSON.stringify({ alg: 'RS256', kid: 'k1', typ: 'JWT' })), p = b64u(JSON.stringify(claims));
  return h + '.' + p + '.' + b64u(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, Buffer.from(h + '.' + p)));
};
const realFetch = globalThis.fetch;
globalThis.fetch = async (u) => (String(u) === 'https://www.googleapis.com/oauth2/v3/certs' ? new Response(JSON.stringify({ keys: [jwk] }), { headers: { 'Cache-Control': 'max-age=3600' } }) : realFetch(u));
let clock = Date.parse('2026-11-26T03:00:00Z'); // 台灣時間 11/26 早上 11 點
const day = () => { clock += 864e5; };
const g = (path, { method = 'GET', cookie = '', body, origin, e = genv } = {}) => {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  if (body) headers['Content-Type'] = 'application/json';
  if (origin) headers.Origin = origin;
  return handleGame(new Request(SITE + '/api/game/' + path, { method, headers, body: body && JSON.stringify(body) }), e, path.split('?')[0], clock);
};
const gpost = (path, opts = {}) => g(path, { method: 'POST', body: {}, ...opts });
const cookieOf = (res, name) => res.headers.getSetCookie().find((c) => c.startsWith(name + '='));
// 還沒設定好：不顯示登入，也不能用
assert.deepEqual(await (await g('me', { e: {} })).json(), { ready: false, logged: false });
assert.equal((await g('auth/start', { e: {} })).status, 503); // 沒綁資料庫
assert.deepEqual(await (await g('me')).json(), { ready: true, logged: false });
// 1. 跳到 Google：只要名字，不要 email；回到 /login
async function start() {
  const res = await g('auth/start');
  assert.equal(res.status, 302);
  const to = new URL(res.headers.get('Location'));
  assert.equal(to.origin + to.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  assert.deepEqual([to.searchParams.get('client_id'), to.searchParams.get('redirect_uri'), to.searchParams.get('scope'), to.searchParams.get('response_type')], [CID, SITE + '/login', 'openid profile', 'id_token']);
  const c = cookieOf(res, 'nf_oauth');
  assert.match(c, /HttpOnly; Secure; SameSite=Lax/);
  return { state: to.searchParams.get('state'), nonce: to.searchParams.get('nonce'), cookie: c.split(';')[0] };
}
const claims = (s, extra = {}) => ({ iss: 'https://accounts.google.com', aud: CID, sub: '1234567890', given_name: '<小明>', exp: clock / 1000 + 3600, iat: clock / 1000, nonce: s.nonce, ...extra });
const glogin = async (s, token) => gpost('login', { cookie: s.cookie, body: { id_token: token, state: s.state } });
let s = await start();
assert.equal((await gpost('login', { cookie: s.cookie, body: { id_token: await idToken(claims(s)), state: 'f'.repeat(32) } })).status, 400); // 暗號不對
assert.equal((await gpost('login', { body: { id_token: await idToken(claims(s)), state: s.state } })).status, 400); // 沒有從自己網站開始登入
assert.equal((await glogin(s, await idToken(claims(s, { aud: 'other' })))).status, 401); // 給別的網站的證明
assert.equal((await glogin(s, await idToken(claims(s, { nonce: 'x' })))).status, 401); // 被偷來重送的證明
assert.equal((await glogin(s, await idToken(claims(s, { exp: clock / 1000 - 3600 })))).status, 401); // 過期
assert.equal((await glogin(s, await idToken(claims(s), stranger.privateKey))).status, 401); // 不是 Google 簽的
assert.equal((await glogin(s, await idToken(claims(s, { iss: 'https://evil.test' })))).status, 401);
assert.equal((await glogin(s, 'not.a.token')).status, 401);
// 2. 第一次登入：送 1,000 金幣
let res = await glogin(s, await idToken(claims(s)));
assert.equal(res.status, 200);
let me = await res.json();
assert.deepEqual([me.isNew, me.coins, me.name, me.gift.pos, me.gift.claimed, me.relief.available], [true, 1000, '小明', 0, false, false]);
assert.match(cookieOf(res, 'nf_game'), /^nf_game=[0-9a-f]{64}; Path=\/; Max-Age=\d+; HttpOnly; Secure; SameSite=Lax$/);
const who = cookieOf(res, 'nf_game').split(';')[0];
assert.equal(sql.prepare('SELECT COUNT(*) n FROM sessions').get().n, 1);
assert.doesNotMatch(JSON.stringify(sql.prepare('SELECT * FROM players').all()), /@|email/); // 不存 email
// 再登入一次：不會再送
s = await start();
me = await (await glogin(s, await idToken(claims(s)))).json();
assert.deepEqual([me.isNew, me.coins], [false, 1000]);
assert.equal((await g('me', { cookie: who })).status, 200);
assert.equal((await (await g('me', { cookie: who })).json()).logged, true);
assert.equal((await (await g('me', { cookie: 'nf_game=' + 'a'.repeat(64) })).json()).logged, false);
// 3. 每日禮包：一天一次；漏領不會重來；7 天一輪
assert.equal((await gpost('gift')).status, 401);
assert.equal((await gpost('gift', { cookie: who, origin: 'https://evil.test' })).status, 403);
const both = await Promise.all([gpost('gift', { cookie: who }), gpost('gift', { cookie: who })]); // 同時按兩次
assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
me = await (await g('me', { cookie: who })).json();
assert.deepEqual([me.coins, me.gift.pos, me.gift.claimed, me.gift.count], [1100, 1, true, 1]);
clock = Date.parse('2026-11-26T15:59:00Z'); // 台灣 23:59，還是同一天
assert.equal((await gpost('gift', { cookie: who })).status, 409);
clock = Date.parse('2026-11-26T16:00:00Z'); // 台灣半夜 12 點換日
assert.equal(twDay(clock), '2026-11-27');
day(); day(); // 隔了 3 天才回來
me = await (await gpost('gift', { cookie: who })).json();
assert.deepEqual([me.amount, me.day, me.coins], [150, 2, 1250]);
for (const want of GIFTS.slice(2)) { day(); me = await (await gpost('gift', { cookie: who })).json(); assert.equal(me.amount, want); }
assert.deepEqual([me.coins, me.gift.pos, me.gift.count, me.gift.claimed], [1250 + 200 + 250 + 300 + 400 + 1000, 0, 7, true]);
day();
assert.equal((await (await gpost('gift', { cookie: who })).json()).amount, 100); // 新的一輪
// 4. 救濟金：金幣夠的時候拿不到；不到 100 才有，補到 500，每個帳號一生只能領一次
assert.equal((await gpost('relief', { cookie: who })).status, 409);
const lose = (n) => { const p = sql.prepare("UPDATE players SET coins = coins - ? WHERE id = 'g:1234567890' RETURNING coins").get(n); sql.prepare("INSERT INTO coin_log (player_id, delta, balance, reason, at) VALUES ('g:1234567890', ?, ?, 'test-lose', 0)").run(-n, p.coins); };
lose(me.coins - 30 + 100);
me = await (await g('me', { cookie: who })).json();
assert.deepEqual([me.coins, me.relief.available, me.relief.used], [30, true, false]);
const reliefPlayer = sql.prepare('SELECT id FROM players WHERE name = ?').get(me.name).id;
sql.prepare("INSERT INTO poker_holdings (holding_id, player_id, amount) VALUES ('relief-test', ?, 80)").run(reliefPlayer);
const setLease = sql.prepare("INSERT OR REPLACE INTO wallet_hold_leases VALUES (?, 'relief-test', ?)");
setLease.run('poker', clock);
assert.equal((await (await g('me', { cookie: who })).json()).relief.available, false);
assert.equal((await gpost('relief', { cookie: who })).status, 409);
sql.prepare("DELETE FROM poker_holdings WHERE holding_id = 'relief-test'").run();
for (const table of ['chess_ledger', 'werewolf_ledger', 'avalon_ledger']) {
  sql.prepare(`INSERT INTO ${table} VALUES ('relief-test', ?, 'entry', -100, ?)`).run(reliefPlayer, clock);
  sql.prepare(`INSERT INTO ${table} VALUES ('relief-test', '', 'holding', 0, ?)`).run(clock);
  setLease.run(table.slice(0, -7), clock);
  assert.equal((await gpost('relief', { cookie: who })).status, 409);
  sql.prepare(`INSERT INTO ${table} VALUES ('relief-test', '', 'settled', 0, 1)`).run();
}
sql.prepare("INSERT INTO liar_dice_holds VALUES ('relief-test', ?, 100)").run(reliefPlayer);
setLease.run('dice', clock);
assert.equal((await gpost('relief', { cookie: who })).status, 409);
sql.prepare("INSERT INTO liar_dice_closures VALUES ('relief-test', NULL, NULL)").run();
// 房間遺失或長期未結算時，已過期的資料只失去救濟金判斷效力。
const expiredAt = clock - 48 * 60 * 60 * 1000;
sql.prepare("INSERT INTO poker_holdings VALUES ('relief-test', ?, 80, 1, 0)").run(reliefPlayer);
setLease.run('poker', expiredAt);
for (const [table, game] of [['chess_ledger', 'chess'], ['werewolf_ledger', 'werewolf'], ['avalon_ledger', 'avalon']]) {
  sql.prepare(`DELETE FROM ${table} WHERE match_id = 'relief-test' AND action_type = 'settled'`).run();
  setLease.run(game, expiredAt);
}
sql.prepare("DELETE FROM liar_dice_closures WHERE round_id = 'relief-test'").run();
setLease.run('dice', expiredAt);
assert.equal((await (await g('me', { cookie: who })).json()).relief.available, true);
assert.equal(sql.prepare("SELECT amount FROM poker_holdings WHERE holding_id = 'relief-test'").get().amount, 80);
const twice = await Promise.all([gpost('relief', { cookie: who }), gpost('relief', { cookie: who })]);
assert.deepEqual(twice.map((r) => r.status).sort(), [200, 409]);
me = await (await g('me', { cookie: who })).json();
assert.deepEqual([me.coins, me.relief.available, me.relief.used], [500, false, true]);
lose(500);
assert.equal((await gpost('relief', { cookie: who })).status, 409); // 已領過一次，永遠不再出現
day();
assert.equal((await gpost('relief', { cookie: who })).status, 409); // 隔天、以後也永遠不能再領
me = await (await g('me', { cookie: who })).json();
assert.deepEqual([me.coins, me.relief.available, me.relief.used], [0, false, true]);
// 金幣進出紀錄對得起來
const sum = sql.prepare("SELECT SUM(delta) s FROM coin_log WHERE player_id = 'g:1234567890'").get().s;
assert.equal(sum, me.coins);
// 5b. 修改共用名稱：第一次免費，之後要用改名卡，已拿掉 7 天限制；空白／同名／不合格不扣卡也不算免費次數
{
  assert.equal((await gpost('rename', { cookie: who, body: { name: '   ' } })).status, 400);
  assert.equal((await gpost('rename', { cookie: who, body: { name: '<壞名字>' } })).status, 400);
  // 太長的名字直接切成 6 個字（12/20 規則），見 5c
  assert.equal((await gpost('rename', { cookie: who, body: { name: me.name } })).status, 400);
  // 失敗後免費次數仍在
  const beforeRename = await (await g('me', { cookie: who })).json();
  assert.equal(beforeRename.rename.freeAvailable, true);
  const r1 = await gpost('rename', { cookie: who, body: { name: '新配方賭神' } });
  assert.equal(r1.status, 200);
  const d1 = await r1.json();
  assert.equal(d1.name, '新配方賭神');
  assert.equal(d1.usedFree, true);
  assert.equal(d1.rename.freeAvailable, false);
  assert.equal(d1.rename.canChange, false);
  // 沒有改名卡不能再改（即使過了 8 天也一樣要改名卡）
  assert.equal((await gpost('rename', { cookie: who, body: { name: '又想改名' } })).status, 402);
  clock += 8 * 86400e3;
  assert.equal((await gpost('rename', { cookie: who, body: { name: '八天後沒卡' } })).status, 402);
  // 補給金幣買一張改名卡後，立刻可以改（無 7 天限制），改完扣一張卡
  sql.prepare("UPDATE players SET coins = coins + 6000 WHERE id = 'g:1234567890'").run();
  sql.prepare("INSERT INTO coin_log (player_id, delta, balance, reason, at) VALUES ('g:1234567890', 6000, 6000, 'test-topup', 0)").run();
  const buyCard = await gpost('shop/buy', { cookie: who, body: { itemId: 'rename_card', orderId: 'ord-rename-1' } });
  assert.equal(buyCard.status, 200);
  assert.equal((await buyCard.json()).shop.renameCards, 1);
  // 失敗改名不扣卡
  assert.equal((await gpost('rename', { cookie: who, body: { name: '新配方賭神' } })).status, 400);
  assert.equal((await (await g('me', { cookie: who })).json()).shop.renameCards, 1);
  // 成功改名扣一張卡（不需等 7 天，同一秒就能改）
  const r2 = await gpost('rename', { cookie: who, body: { name: '改名卡新名' } });
  assert.equal(r2.status, 200);
  const d2 = await r2.json();
  assert.equal(d2.name, '改名卡新名');
  assert.equal(d2.usedCard, true);
  assert.equal(d2.shop.renameCards, 0);
  assert.equal(d2.rename.canChange, false);
}
// 5b-2. 第一次登入：Google 上的名字有人用了就加數字；舊帳號再登入，名字不會變
{
  const names = [];
  for (const [sub, given_name] of [['901', '小明'], ['902', '小明'], ['903', '一二三四五六七'], ['904', '一二三四五六'], ['905', '官方客服'], ['906', '官方客服'], ['901', '改過的名字']]) {
    const s = await start(), r = await glogin(s, await idToken(claims(s, { sub, given_name })));
    names.push((await r.json()).name);
  }
  assert.deepEqual(names, ['小明', '小明2', '一二三四五六', '一二三四五2', '玩家', '玩家2', '小明']);
  sql.prepare("DELETE FROM players WHERE id LIKE 'g:90%'").run();
}
// 5b-3. 第一次登入先問名字（2026-12-24）：只有剛開好帳號的 30 分鐘內可以，不用掉「第一次免費改名」
{
  const { onRequest } = await import('./functions/api/game/[[path]].js');
  const { firstName } = await import('./lib/first-name.js');
  const writes = [], spyEnv = { ...genv, GAME_DB: { ...GAME_DB, prepare: (q) => { if (/UPDATE players/.test(q)) writes.push(q); return GAME_DB.prepare(q); } } };
  const ask = (cookie, name, { at = clock, origin, method = 'POST' } = {}) => firstName(new Request(SITE + '/api/game/first-name', {
    method, headers: { Cookie: cookie, ...(origin && { Origin: origin }) }, body: method === 'POST' ? JSON.stringify({ name }) : undefined,
  }), spyEnv, at);
  const join = async (sub, given_name) => {
    const s = await start(), r = await glogin(s, await idToken(claims(s, { sub, given_name })));
    return { cookie: cookieOf(r, 'nf_game').split(';')[0], ...(await r.json()) };
  };
  const nameNow = (sub) => sql.prepare('SELECT name, name_changed_at t, coins FROM players WHERE id = ?').get('g:' + sub);
  const a = await join('911', 'Christine'), b = await join('912', '小美');
  assert.deepEqual([a.isNew, a.name, a.coins, b.name], [true, 'Christ', 1000, '小美'], '英文名字切成 6 個字母，所以要先問');
  // 不行的：沒登入、別的網站送來的、空白、怪符號、管理員的字、別人用過的（大小寫和空格不算不同）
  assert.equal((await ask('', '阿克')).status, 401);
  assert.equal((await ask(a.cookie, '阿克', { origin: 'https://evil.test' })).status, 403);
  assert.equal((await ask(a.cookie, '', { method: 'GET' })).status, 405);
  for (const [name, error] of [['   ', 'empty'], ['<b>', 'invalid'], ['官方客服', 'reserved'], ['小 美', 'taken']]) assert.equal((await (await ask(a.cookie, name)).json()).error, error, name);
  assert.equal(nameNow('911').name, 'Christ', '不行的時候名字不能動');
  assert.equal(writes.length, 0, '別人用過的名字，一刻都不能寫進資料庫');
  // 可以的：改好了、金幣沒動、第一次免費改名還在
  assert.deepEqual(await (await ask(a.cookie, '克莉絲')).json(), { ok: true, name: '克莉絲' });
  assert.deepEqual({ ...nameNow('911') }, { name: '克莉絲', t: null, coins: 1000 });
  assert.equal((await (await g('me', { cookie: a.cookie })).json()).rename.freeAvailable, true, '第一次免費改名要留著');
  assert.equal((await ask(b.cookie, '小美')).status, 200, '不改也可以');
  // 用過免費改名、或帳號開超過 30 分鐘：走一般改名，不能從這裡一直免費換
  assert.equal((await gpost('rename', { cookie: b.cookie, body: { name: '小美美' } })).status, 200);
  assert.equal((await ask(b.cookie, '又換一個')).status, 409);
  assert.equal((await ask(a.cookie, '太晚了', { at: clock + 31 * 60e3 })).status, 409);
  assert.deepEqual([nameNow('911').name, nameNow('912').name], ['克莉絲', '小美美']);
  // 兩個人同一瞬間取一樣的：最後不能有兩個人同名
  const c = await join('913', 'Amy'), d = await join('914', 'Bob');
  await Promise.all([ask(c.cookie, '撞名'), ask(d.cookie, '撞名')]);
  assert.ok(sql.prepare("SELECT COUNT(*) n FROM players WHERE name = '撞名'").get().n <= 1, '不能有兩個人同名');
  // 網址真的有接上
  assert.equal((await onRequest({ request: new Request(SITE + '/api/game/first-name', { method: 'POST', body: '{}' }), env: genv, params: { path: ['first-name'] } })).status, 401);
  assert.equal((await (await onRequest({ request: new Request(SITE + '/api/game/me'), env: genv, params: { path: ['me'] } })).json()).logged, false, '其他網址照舊');
  sql.prepare("DELETE FROM players WHERE id LIKE 'g:91_'").run();
}
// 5c. 名字最多 6 個字（2026-12-20）：超過的切成 6 個；以前取的長名字免費改一次、不算改名次數
{
  clock += 60e3; // 時間往前走，改名若被記次數就抓得到
  const changedBefore = sql.prepare("SELECT name_changed_at t FROM players WHERE id = 'g:1234567890'").get().t;
  sql.prepare("UPDATE players SET name = '我是一個很長的名字' WHERE id = 'g:1234567890'").run();
  const m = await (await g('me', { cookie: who })).json();
  assert.deepEqual([m.rename.mustShorten, m.rename.canChange, m.rename.maxLen], [true, true, 6]);
  const r = await gpost('rename', { cookie: who, body: { name: 'AB 一二三四五' } });
  assert.equal(r.status, 200);
  const d = await r.json();
  assert.equal(d.name, 'AB 一二三');
  assert.deepEqual([d.rename.mustShorten, d.rename.canChange], [false, false]); // 免費次數用過、改名卡也用完了
  assert.equal(sql.prepare("SELECT name_changed_at t FROM players WHERE id = 'g:1234567890'").get().t, changedBefore);
  assert.equal((await gpost('rename', { cookie: who, body: { name: '再改一次' } })).status, 402);
}
// 6. 帳號只登一次：四款遊戲就在官網底下，直接過去；在別的網址的（揪旅、預覽站、以前加到主畫面的遊戲）才發通行證，1 分鐘、只能用一次；登入狀態有回來就延長
{
  const LIAR = 'https://liar-dice.gametime-library-f5948618.workers.dev';
  const atGame = (path) => handleGame(new Request(LIAR + '/api/game/' + path), genv, path.split('?')[0], clock);
  const loc = (r) => r.headers.get('Location');
  // 沒登入：先去登入，記住要回哪個遊戲、哪個房號
  assert.equal(loc(await g('pass?to=liar-dice&r=1234')), '/api/game/auth/start?next=liar-dice&r=1234');
  assert.equal(loc(await g('pass?to=evil&r=1234', { cookie: who })), '/#games'); // 不在名單上的網址不發
  // 已登入：直接到官網底下的遊戲，不用通行證
  assert.equal(loc(await g('pass?to=liar-dice&r=1234', { cookie: who })), '/play/liar-dice/?r=1234');
  assert.equal(loc(await g('pass?to=liar-dice', { cookie: who })), '/play/liar-dice/');
  assert.match(loc(await g('pass?to=trip-planner', { cookie: who })), /^https:\/\/jotrip\.pages\.dev\/api\/game\/ticket\?t=/); // 不在官網底下的照樣發
  assert.match(loc(await g('pass?to=werewolf-preview', { cookie: who })), /^https:\/\/werewolf-preview\./);
  // 從遊戲自己的網址來的（以前加到主畫面的圖示，own=1）：發通行證跳回去
  assert.equal(loc(await g('pass?to=liar-dice&r=1234&own=1')), '/api/game/auth/start?next=liar-dice&r=1234&own=1');
  const passRes = await g('pass?to=liar-dice&r=1234&own=1', { cookie: who });
  const to = new URL(loc(passRes));
  assert.equal(to.origin + to.pathname, LIAR + '/api/game/ticket');
  assert.equal(to.searchParams.get('r'), '1234');
  const t = to.searchParams.get('t');
  // 遊戲收下通行證：自己的登入狀態，同一個帳號、同一個錢包
  const got = await atGame('ticket?t=' + t + '&r=1234');
  assert.equal(loc(got), '/?r=1234');
  const gameCookie = cookieOf(got, 'nf_game').split(';')[0];
  const there = await (await handleGame(new Request(LIAR + '/api/game/me', { headers: { Cookie: gameCookie } }), genv, 'me', clock)).json();
  const here = await (await g('me', { cookie: who })).json();
  assert.deepEqual([there.logged, there.name, there.coins], [true, here.name, here.coins]);
  // 同一張通行證不能再用；過期的也不行
  assert.equal(cookieOf(await atGame('ticket?t=' + t), 'nf_game'), undefined);
  const t2 = new URL(loc(await g('pass?to=liar-dice&own=1', { cookie: who }))).searchParams.get('t');
  clock += 61e3;
  assert.equal(cookieOf(await atGame('ticket?t=' + t2), 'nf_game'), undefined);
  assert.equal(cookieOf(await atGame('ticket?t=bad'), 'nf_game'), undefined);
  // 從遊戲來登入：登完回應會告訴登入頁要帶通行證回去
  const s2 = await start();
  const nextCookie = cookieOf(await g('auth/start?next=liar-dice&r=5678'), 'nf_next').split(';')[0];
  assert.equal(nextCookie, 'nf_next=liar-dice~5678');
  const back = await (await gpost('login', { cookie: s2.cookie + '; ' + nextCookie, body: { id_token: await idToken(claims(s2)), state: s2.state } })).json();
  assert.equal(back.next, '/api/game/pass?to=liar-dice&r=5678');
  const s4 = await start(), ownCookie = cookieOf(await g('auth/start?next=liar-dice&r=5678&own=1'), 'nf_next').split(';')[0];
  assert.equal((await (await gpost('login', { cookie: s4.cookie + '; ' + ownCookie, body: { id_token: await idToken(claims(s4)), state: s4.state } })).json()).next, '/api/game/pass?to=liar-dice&r=5678&own=1');
  const s3 = await start();
  assert.equal((await (await glogin(s3, await idToken(claims(s3)))).json()).next, ''); // 一般登入不跳
  // 有回來就延長：剩不到 30 天時重新算 60 天；60 天都沒回來才要重新登入
  const fresh = cookieOf(await glogin(s2, await idToken(claims(s2))), 'nf_game');
  assert.ok(fresh);
  const keep = fresh.split(';')[0];
  clock += 20 * 864e5;
  assert.equal(cookieOf(await g('me', { cookie: keep }), 'nf_game'), undefined); // 還有 40 天，不用延長
  clock += 20 * 864e5;
  assert.match(cookieOf(await g('me', { cookie: keep }), 'nf_game'), /Max-Age=5184000/); // 剩 20 天，延長
  clock += 50 * 864e5; // 原本早就過期了，但延長過，還是登入中
  assert.equal((await (await g('me', { cookie: keep })).json()).logged, true);
  clock += 61 * 864e5;
  assert.equal((await (await g('me', { cookie: keep })).json()).logged, false);
}

// 6b. 四款遊戲在官網網址底下玩（/play/代號/）：這裡只轉接。別的網站不能冒用、私人區的登入不會帶過去、混進來的程式不會執行
{
  const SITE = 'https://newformula.pages.dev', LIAR = 'https://liar-dice.gametime-library-f5948618.workers.dev', key = 'a'.repeat(64), sent = [];
  const PAGE = `<!doctype html><html><head><meta name="apple-mobile-web-app-title" content="吹牛骰子"><link rel="manifest" href="/manifest.webmanifest"><link rel="apple-touch-icon" href="/icon.png"><script src="/nf-move.js?v=1"></script><title>吹牛骰子</title><link rel="stylesheet" href="styles.css?v=1"></head>
    <body><a href="https://newformula.pages.dev/#games" target="_blank" rel="noopener">遊戲區</a><a href="https://www.youtube.com/@x" target="_blank">頻道</a><img src="/assets/a.webp"><img src="data:image/png;base64,AA"><script type="module" src="app.js?v=2"></script><script type="module">1</script></body></html>`;
  const send = async (url, init) => { const r = init instanceof Request ? init : new Request(url, init); sent.push({ url, method: r.method, get: (n) => r.headers.get(n) }); return new URL(url).pathname === '/' ? new Response(PAGE) : Response.json({ ok: 1 }, { headers: { 'Set-Cookie': 'x=1' } }); };
  const play = (path, { origin, cookie, ...init } = {}, env = {}, at = SITE) => { sent.length = 0; const h = new Headers(init.headers); if (origin) h.set('Origin', origin); if (cookie) h.set('Cookie', cookie); return handlePlay(new Request(at + path, { ...init, headers: h }), env, send); };
  const loc = (r) => [r.status, r.headers.get('Location')];
  // 網址：少一條斜線補上、房號留著；沒有的遊戲回遊戲區；圖片指回遊戲自己的網址
  assert.deepEqual(loc(await play('/play/liar-dice?r=0101')), [302, '/play/liar-dice/?r=0101']);
  for (const bad of ['/play/', '/play/evil/', '/play/liar-dice-preview/', '/play/constructor/', '/play/trip-planner/']) assert.deepEqual(loc(await play(bad)), [302, '/#games'], bad);
  assert.deepEqual(loc(await play('/play/liar-dice/assets/a.webp?v=3')), [302, LIAR + '/assets/a.webp?v=3']);
  assert.equal(sent.length, 0);
  // 首頁：圖片、程式從遊戲的網址拿；加到主畫面是官網的圖示和名字；回官網的連結不開新分頁
  const page = await play('/play/liar-dice/?r=0101', { cookie: 'nf_game=' + key + '; __Host-nf-private=secret' }), html = await page.text(), csp = page.headers.get('Content-Security-Policy');
  assert.equal(sent[0].url, LIAR + '/');
  assert.equal(sent[0].get('Cookie'), null); // 拿首頁不用帶登入
  const nonce = csp.match(/'nonce-([0-9a-f]{32})'/)[1];
  assert.equal(html.match(/<script\b/g).length, html.match(new RegExp(`<script nonce="${nonce}"`, 'g')).length);
  for (const want of [`src="${LIAR}/app.js?v=2"`, `<script nonce="${nonce}" src="${LIAR}/nf-move.js?v=1">`, `href="${LIAR}/styles.css?v=1"`, `src="${LIAR}/assets/a.webp"`, 'src="data:image/png;base64,AA"', 'href="/site.webmanifest"', 'href="/apple-touch-icon.png"', 'content="新配方的工具箱"', '<a href="/#games" rel="noopener">', 'href="https://www.youtube.com/@x" target="_blank"', 'cloudflareinsights.com/beacon']) assert.ok(html.includes(want), want);
  for (const no of ['/manifest.webmanifest"', '/icon.png', 'content="吹牛骰子"']) assert.ok(!html.includes(no), no);
  assert.doesNotMatch(csp.match(/script-src[^;]*/)[0], /'unsafe-inline'|'unsafe-eval'|'self'/);
  assert.match(csp, /frame-ancestors 'none'/);
  assert.notEqual((await play('/play/liar-dice/')).headers.get('Content-Security-Policy').match(/'nonce-([0-9a-f]+)'/)[1], nonce); // 每次都換
  assert.ok(!(await (await play('/play/liar-dice/', {}, {}, 'https://test.newformula.pages.dev')).text()).includes('beacon')); // 預覽不算流量
  // 接口：只帶遊戲區的登入；遊戲回的 Cookie 不會寫到官網；帳號用官網自己的
  const api = await play('/play/liar-dice/api/room/1234/info?x=1', { cookie: `__Host-nf-private=secret; nf_game=${key}; nf_music=secret`, headers: { Authorization: 'Bearer x', Referer: SITE + '/play/liar-dice/?r=1' } });
  assert.deepEqual([api.status, api.headers.get('Set-Cookie'), api.headers.get('Cache-Control')], [200, null, 'no-store']);
  assert.deepEqual([sent[0].url, sent[0].get('Cookie'), sent[0].get('Origin'), sent[0].get('Authorization'), sent[0].get('Referer')], [LIAR + '/api/room/1234/info?x=1', 'nf_game=' + key, LIAR, null, null]);
  await play('/play/liar-dice/api/room/1234/info', { cookie: 'nf_game=bad; xnf_game=' + key });
  assert.equal(sent[0].get('Cookie'), null);
  assert.deepEqual([(await play('/play/liar-dice/api/game/me', { cookie: 'nf_game=' + key })).status, sent.length], [404, 0]);
  // 別的網站、沒寫來源的寫入和連線：一律擋下，不會送到遊戲那邊
  const body = '{}', ws = { headers: { Upgrade: 'websocket' } };
  for (const [name, init] of [['別的網站開桌', { method: 'POST', body, origin: 'https://evil.example' }], ['沒寫來源的開桌', { method: 'POST', body }], ['別的網站查房', { origin: 'https://evil.example' }], ['別的網站連線', { ...ws, origin: 'https://evil.example' }], ['沒寫來源的連線', ws], ['預覽站冒充', { method: 'POST', body, origin: 'https://test.newformula.pages.dev' }]]) assert.deepEqual([(await play('/play/liar-dice/api/new', init)).status, sent.length], [403, 0], name);
  assert.deepEqual([(await play('/play/liar-dice/api/new', { method: 'POST', body, origin: SITE })).status, sent[0].method], [200, 'POST']);
  assert.deepEqual([(await play('/play/liar-dice/api/room/1234/ws', { ...ws, origin: SITE })).status, sent[0].get('Origin')], [200, LIAR]);
  // 遊戲那邊連不上：有中文說明，不是空白頁
  const down = await handlePlay(new Request(SITE + '/play/werewolf/'), {}, async () => { throw new Error('down'); });
  assert.equal(down.status, 502);
  assert.match(await down.text(), /遊戲暫時連不上/);
  assert.equal((await handlePlay(new Request(SITE + '/play/werewolf/api/lobby'), {}, async () => { throw new Error('down'); })).status, 502);
  // 三個地方的名單要一樣：伺服器、網頁、遊戲清單
  assert.deepEqual([...PLAY].sort(), games.map((x) => x.id).sort());
  assert.deepEqual(JSON.parse(`[${fs.readFileSync(new URL('./public/account.js', import.meta.url), 'utf8').match(/PLAY_GAMES = new Set\(\[([^\]]+)\]/)[1].replaceAll("'", '"')}]`).sort(), [...PLAY].sort());
  for (const x of games) assert.equal(x.url, `${SITE}/play/${x.id}/`);
  // 真的網址有接上
  const { onRequest } = await import('./functions/play/[[path]].js');
  assert.deepEqual(loc(await onRequest({ request: new Request(SITE + '/play/nope/'), env: {} })), [302, '/#games']);
}

// 5. 登出：這個瀏覽器的登入失效
assert.match(cookieOf(await gpost('logout', { cookie: who }), 'nf_game'), /Max-Age=0/);
assert.equal((await (await g('me', { cookie: who })).json()).logged, false);
assert.deepEqual([cleanName(''), cleanName('  A\u0000b  c  '), cleanName('一二三四五六七八九十一二三四')], ['玩家', 'Ab c', '一二三四五六']);

// ---------- 第三格私人音樂區（密碼隱藏解鎖 ＋ pCloud 雲端通道） ----------
{
  clearMusicCaches();
  function catalogBucket(seed = {}) {
    const data = new Map(Object.entries(seed).map(([key, value]) => [key, { text: JSON.stringify(value), etag: 'seed' }]));
    const writes = [];
    const parses = [];
    let etagCount = 0;
    return {
      data, writes, parses, fail: () => false,
      async get(key) {
        const row = data.get(key);
        if (!row) return null;
        return {
          etag: row.etag,
          body: new Response(row.text).body,
          text: async () => { parses.push(key); return row.text; },
        };
      },
      async put(key, value, { onlyIf } = {}) {
        const before = data.get(key);
        if (onlyIf?.get?.('If-None-Match') === '*' && before) return null;
        if (onlyIf?.etagMatches && before?.etag !== onlyIf.etagMatches) return null;
        if (this.fail(key, value)) throw new Error('測試 R2 寫入失敗');
        const etag = String(++etagCount);
        data.set(key, { text: String(value), etag });
        writes.push(key);
        return { etag };
      },
      async delete(keys) { for (const key of keys) data.delete(key); },
    };
  }
  const mEnvBase = { ...env, PRIVATE: catalogBucket(), PCLOUD_TOKEN: 'tok_demo_123', PCLOUD_FOLDER: '/Music' };
  const mCall = (path, init = {}, e = mEnvBase) => handleMusic(new Request('https://site.test/api/music/' + path, init), e, path.split('?')[0]);

  // 沒解鎖外人完全無法存取任何音樂端點
  assert.equal((await mCall('status')).status, 401);
  assert.equal((await mCall('library')).status, 401);
  assert.equal((await mCall('stream/101')).status, 401);

  // 未另外設 MUSIC_PASSWORD 時，原本的私人密碼登入就會一起解鎖音樂區（Cookie Path=/api）
  const mLogin = await post('login', { password: 'correct horse' }, { 'CF-Connecting-IP': '7.7.7.7' }, mEnvBase);
  assert.equal(mLogin.status, 200);
  const mCookieHeader = mLogin.headers.get('Set-Cookie');
  assert.match(mCookieHeader, /Path=\/api;/);
  const mLoginJson = await mLogin.json();
  assert.equal(mLoginJson.music, true);
  assert.equal(mLoginJson.unlocked, true);
  const mAuth = { headers: { Cookie: mCookieHeader.split(';')[0] } };

  // 若另外設了 MUSIC_PASSWORD，則 PRIVATE_PASSWORD 不會開出音樂區，必須輸入 MUSIC_PASSWORD 才開
  const splitEnv = { ...mEnvBase, MUSIC_PASSWORD: 'music only secret' };
  const privOnlyLogin = await post('login', { password: 'correct horse' }, { 'CF-Connecting-IP': '7.7.7.8' }, splitEnv);
  const privOnlyCookie = privOnlyLogin.headers.get('Set-Cookie').split(';')[0];
  assert.equal((await privOnlyLogin.json()).music, false);
  assert.equal((await mCall('status', { headers: { Cookie: privOnlyCookie } }, splitEnv)).status, 401);
  const musicLogin = await post('login', { password: 'music only secret' }, { 'CF-Connecting-IP': '7.7.7.8' }, splitEnv);
  const musicCookie = musicLogin.headers.get('Set-Cookie').split(';')[0];
  assert.equal((await musicLogin.json()).music, true);
  assert.equal((await mCall('status', { headers: { Cookie: musicCookie } }, splitEnv)).status, 200);

  // 尚未設定 pCloud 憑證時，回傳 configured: false（讓前端顯示待接線與試聽模式）
  const unconf = await (await mCall('library', mAuth, env)).json();
  assert.deepEqual([unconf.configured, unconf.tracks.length], [false, 0]);

  // 檔名智慧解析
  assert.deepEqual(parseFilenameMeta('01 - 周杰倫 - 晴天.flac'), { artist: '周杰倫', title: '晴天' });
  assert.deepEqual(parseFilenameMeta('03. 夜曲.mp3'), { artist: '', title: '夜曲' });

  // 模擬 pCloud API：自動辨識 EU 區、遞迴掃描子資料夾、封面與 .lrc 歌詞配對、原檔 Range 串流代理、防 SSRF
  const mockTree = {
    result: 0,
    metadata: {
      folderid: 1, name: 'Music', isfolder: true,
      contents: [
        {
          folderid: 10, name: '華語精選', isfolder: true,
          contents: [
            { fileid: 101, name: '01 - 測試歌手 - 無損主打.flac', isfolder: false, category: 3, size: 123456, title: '無損主打', artist: '測試歌手', album: '精選輯', trackno: 1 },
            { fileid: 102, name: '01 - 測試歌手 - 無損主打.lrc', isfolder: false, size: 64 },
            { fileid: 103, name: 'cover.jpg', isfolder: false, size: 2048 },
          ],
        },
        { fileid: 201, name: '散曲.mp3', isfolder: false, category: 3, size: 54321, thumb: true },
      ],
    },
  };
  let linkCalls = 0;
  let listCalls = 0;
  let invalidRangeCalls = 0;
  globalThis.fetch = async (u, init = {}) => {
    const url = String(u);
    if (url.startsWith('https://api.pcloud.com/listfolder')) return new Response(JSON.stringify({ result: 2000, error: 'Wrong region' }));
    if (url.startsWith('https://eapi.pcloud.com/listfolder')) {
      listCalls++;
      return new Response(JSON.stringify(mockTree));
    }
    if (url.startsWith('https://eapi.pcloud.com/getfilelink')) {
      linkCalls++;
      const fid = new URL(url).searchParams.get('fileid');
      if (fid === '999') return new Response(JSON.stringify({ result: 0, hosts: ['evil.example.com'], path: '/x.mp3' }));
      return new Response(JSON.stringify({ result: 0, hosts: ['c88.pcloud.com'], path: `/dl/${fid}` }));
    }
    if (url === 'https://c88.pcloud.com/dl/101') {
      const range = init.headers?.Range || '';
      if (range === 'bytes=123457-') {
        invalidRangeCalls++;
        return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */123456' } });
      }
      if (range === 'bytes=0-3') {
        return new Response('fLaC', { status: 206, headers: { 'Content-Type': 'application/octet-stream', 'Content-Range': 'bytes 0-3/123456', 'Content-Length': '4' } });
      }
      return new Response('fLaCFULL', { status: 200, headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': '8' } });
    }
    if (url === 'https://c88.pcloud.com/dl/102') return new Response('[00:01.00]測試同步歌詞', { status: 200 });
    if (url === 'https://c88.pcloud.com/dl/103') return new Response('JPGDATA', { status: 200, headers: { 'Content-Type': 'image/jpeg' } });
    return new Response('not found', { status: 404 });
  };

  assert.equal((await mCall('library', mAuth)).status, 503); // 尚無快照，開頁不打 pCloud
  assert.equal((await mCall('cover/t-201', mAuth)).status, 503);
  assert.equal(listCalls, 0);
  const libRes = await mCall('library?refresh=1', mAuth);
  assert.equal(libRes.status, 200);
  const lib = await libRes.json();
  assert.deepEqual([lib.configured, lib.region, lib.tracks.length, lib.folders.length], [true, 'eu', 2, 2]);
  const flacTrack = lib.tracks.find((t) => t.id === '101');
  assert.deepEqual([flacTrack.title, flacTrack.artist, flacTrack.folder, flacTrack.ext, flacTrack.coverUrl, flacTrack.lyricsUrl], ['無損主打', '測試歌手', '華語精選', 'FLAC', '/api/music/cover/f-103', '/api/music/lyrics/102']);
  const mp3Track = lib.tracks.find((t) => t.id === '201');
  assert.equal(mp3Track.coverUrl, '/api/music/cover/t-201');

  // 原檔 Range 串流代理：自動補上正確 FLAC MIME、支援 206 進度條快轉、且快取直連不重複問 pCloud
  const r1 = await mCall('stream/101', { headers: { ...mAuth.headers, Range: 'bytes=0-3' } });
  assert.deepEqual([r1.status, r1.headers.get('Content-Type'), r1.headers.get('Content-Range'), await r1.text()], [206, 'audio/flac', 'bytes 0-3/123456', 'fLaC']);
  const r2 = await mCall('stream/101', mAuth);
  assert.deepEqual([r2.status, await r2.text(), linkCalls], [200, 'fLaCFULL', 1]); // 第二次命中快取，沒有重複呼叫 getfilelink

  const outsideRange = await mCall('stream/101', { headers: { ...mAuth.headers, Range: 'bytes=123457-' } });
  assert.deepEqual([outsideRange.status, outsideRange.headers.get('Content-Range'), invalidRangeCalls], [416, 'bytes */123456', 0]); // 範圍不對直接回答，不用問 pCloud

  // MV：哪首歌配哪支影片（先配好的原樣送出、自己換過的另外存、兩台同時改不互蓋）
  {
    assert.equal((await mCall('mv')).status, 401);
    await mEnvBase.PRIVATE.put('_music/mv/map.json', '{"歌|人":["abcdefghijk"]}');
    const first = await mCall('mv', mAuth);
    assert.deepEqual(await first.json(), { '歌|人': ['abcdefghijk'] });
    assert.equal((await mCall('mv', { headers: { ...mAuth.headers, 'If-None-Match': first.headers.get('ETag') } })).status, 304);
    assert.deepEqual(await (await mCall('mv/alt-3', mAuth)).json(), {});
    assert.equal((await mCall('mv/alt-16', mAuth)).status, 404);
    const save = (body, type = 'application/json') => mCall('mv', { method: 'POST', headers: { ...mAuth.headers, 'Content-Type': type }, body: JSON.stringify(body) });
    for (const bad of [{}, { key: '', id: 'abcdefghijk' }, { key: 'x', id: 'short' }, { key: 'x', id: 5 }, { key: 'x' }, { key: 'x'.repeat(401), id: '' }]) assert.equal((await save(bad)).status, 400);
    assert.equal((await save({ key: 'x', id: '' }, 'text/plain')).status, 400);
    assert.deepEqual((await Promise.all([save({ key: '甲|1', id: 'aaaaaaaaaaa' }), save({ key: '乙|2', id: '' }), save({ key: '__proto__', id: 'ccccccccccc' })])).map((r) => r.status), [200, 200, 200]);
    // 三筆同時存，誰先存完不一定：只比內容，不比順序
    assert.deepEqual(Object.entries(JSON.parse(await (await mCall('mv/mine', mAuth)).text())).sort(), [['__proto__', 'ccccccccccc'], ['乙|2', ''], ['甲|1', 'aaaaaaaaaaa']]);
    // 兩台裝置都讀到同一份舊資料才寫：後寫的要重讀，不可蓋掉先寫的
    const bucket = mEnvBase.PRIVATE, get = bucket.get;
    const waiting = [];
    bucket.get = async (...args) => {
      const object = await get.apply(bucket, args);
      if (String(args[0]).includes('/mine-') && waiting.length < 2) await new Promise((go) => { waiting.push(go); if (waiting.length === 2) waiting.forEach((f) => f()); });
      return object;
    };
    await Promise.all([save({ key: '丙|3', id: 'ddddddddddd' }), save({ key: '丁|4', id: 'eeeeeeeeeee' })]);
    bucket.get = get;
    const both = await (await mCall('mv/mine', mAuth)).json();
    assert.deepEqual([both['丙|3'], both['丁|4'], both['甲|1']], ['ddddddddddd', 'eeeeeeeeeee', 'aaaaaaaaaaa']);
    assert.equal((await save({ key: '甲|1', id: null })).status, 200);
    assert.equal('甲|1' in await (await mCall('mv/mine', mAuth)).json(), false);
    assert.deepEqual([videoIdOf('https://www.youtube.com/watch?list=x&v=abcdefghijk&t=3'), videoIdOf('https://youtu.be/abcdefghijk?si=1'), videoIdOf('https://www.youtube.com/shorts/abcdefghijk'), videoIdOf('abc'), videoIdOf('https://example.com/watch')],
      ['abcdefghijk', 'abcdefghijk', 'abcdefghijk', '', '']);
    const tag = 'Audio of https://www.youtube.com/watch?v=abcdefghijk';
    assert.deepEqual([videoIdInTags(new TextEncoder().encode('ID3' + tag + '\0')), videoIdInTags(new Uint8Array(new Uint16Array([...tag].map((c) => c.charCodeAt(0))).buffer)), videoIdInTags(new Uint8Array(9))], ['abcdefghijk', 'abcdefghijk', '']);
  }

  // 直接下載（zip 不壓縮、拆檔頭就是原檔）：分段正確、整首暫存、換主機、大小不符改走連結
  {
    const normalFetch = globalThis.fetch;
    const oldCaches = globalThis.caches;
    const kept = new Map();
    let puts = 0;
    clearMusicCaches(); // 不要沿用前面測試拿過的連結
    globalThis.caches = { default: {
      match: async (request) => {
        const hit = kept.get(request.url);
        if (!hit) return undefined;
        const m = /^bytes=(\d+)-(\d+)$/.exec(request.headers.get('Range') || '');
        return m ? new Response(hit.slice(+m[1], +m[2] + 1), { status: 206 }) : new Response(hit);
      },
      put: async (request, response) => { puts++; kept.set(request.url, new Uint8Array(await response.arrayBuffer())); },
    } };
    const zipOf = (data, name = '歌.flac') => {
      const file = new TextEncoder().encode(name);
      const u16 = (n) => [n & 255, n >> 8], u32 = (n) => [n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >>> 24) & 255];
      const local = [...u32(0x04034b50), ...u16(20), ...u16(0x808), ...u16(0), ...u32(0), ...u32(0), ...u32(0), ...u32(0), ...u16(file.length), ...u16(0), ...file];
      const after = [...u32(0x08074b50), ...u32(0), ...u32(data.length), ...u32(data.length)];
      const dirAt = local.length + data.length + after.length;
      const dir = [...u32(0x02014b50), ...u16(20), ...u16(20), ...u16(0x808), ...u16(0), ...u32(0), ...u32(0), ...u32(data.length), ...u32(data.length), ...u16(file.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(0), ...file];
      const end = [...u32(0x06054b50), ...u16(0), ...u16(0), ...u16(1), ...u16(1), ...u32(dir.length), ...u32(dirAt), ...u16(0)];
      const out = new Uint8Array(dirAt + dir.length + end.length);
      out.set(local); out.set(data, local.length); out.set(after, local.length + data.length); out.set(dir, dirAt); out.set(end, dirAt + dir.length);
      return out;
    };
    // 每次只給一小段，檔頭會被切成好幾塊，和真的網路一樣
    const zipResponse = (bytes, step = 7) => {
      let at = 0;
      return new Response(new ReadableStream({ pull(c) { if (at >= bytes.length) return c.close(); const to = Math.min(bytes.length, at + (at < 200 ? step : 20000)); c.enqueue(bytes.slice(at, to)); at = to; } }),
        { headers: { 'Content-Type': 'application/zip', 'Content-Length': String(bytes.length) } });
    };
    const song = Uint8Array.from({ length: 123456 }, (_, i) => (i * 31 + (i >> 8)) & 255);
    const same = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)) === 0;
    let asked = [], links = 0, answer = () => zipResponse(zipOf(song));
    globalThis.fetch = async (u) => {
      const url = new URL(u);
      if (url.pathname === '/getzip') { asked.push(url.hostname); return answer(url); }
      if (url.pathname === '/getfilelink') { links++; return new Response(JSON.stringify({ result: 0, hosts: ['c88.pcloud.com'], path: '/dl/101' })); }
      return normalFetch(u);
    };
    const jobs = [];
    const play = (range, headers = {}) => handleMusic(new Request('https://site.test/api/music/stream/101', { headers: { ...mAuth.headers, ...(range ? { Range: range } : {}), ...headers } }), mEnvBase, 'stream/101', Date.now(), (job) => jobs.push(job));
    try {
      const whole = await play('bytes=0-');
      assert.deepEqual([whole.status, whole.headers.get('Content-Range'), whole.headers.get('Content-Length'), whole.headers.get('Content-Type'), whole.headers.get('X-Music-Source')],
        [206, 'bytes 0-123455/123456', '123456', 'audio/flac', 'direct']);
      assert.ok(same(await whole.arrayBuffer(), song), '拆出來要和原檔一模一樣');
      await Promise.all(jobs);
      assert.deepEqual([asked, links, puts], [['eapi.pcloud.com'], 0, 1]);
      const middle = await play('bytes=100000-100099');
      assert.deepEqual([middle.headers.get('X-Music-Source'), middle.headers.get('Content-Range'), asked.length], ['cache', 'bytes 100000-100099/123456', 1], '重播和拉進度條用暫存的');
      assert.ok(same(await middle.arrayBuffer(), song.slice(100000, 100100)));

      kept.clear(); // 沒有暫存時從中間開始
      const tail = await play('bytes=-500');
      assert.equal(tail.headers.get('Content-Range'), 'bytes 122956-123455/123456');
      assert.ok(same(await tail.arrayBuffer(), song.slice(-500)));

      await Promise.all(jobs); kept.clear(); // 瀏覽器只讀一點就離開，整首還是要存好
      const left = await play('bytes=0-');
      await left.body.cancel();
      await Promise.all(jobs);
      assert.ok(same([...kept.values()][0].slice(0, song.length), song));

      // 同一首歌併發兩筆請求：合併成同一趟搬運，只向 pCloud 下載一次
      kept.clear(); asked = []; puts = 0;
      const slowZip = answer;
      answer = async () => { await new Promise((r) => setTimeout(r, 120)); return zipResponse(zipOf(song)); };
      const [firstReq, secondReq] = await Promise.all([play('bytes=0-999'), play('bytes=1000-1999')]);
      await Promise.all(jobs);
      assert.deepEqual([firstReq.status, secondReq.status, asked.length, puts], [206, 206, 1, 1], '同首歌併發應合併為一次下載');
      assert.ok(same(await firstReq.arrayBuffer(), song.slice(0, 1000)));
      assert.ok(same(await secondReq.arrayBuffer(), song.slice(1000, 2000)));
      answer = slowZip;

      // 暫存區壞掉：重新要一次、直接送，內容一樣要對
      kept.clear();
      const goodPut = globalThis.caches.default.put;
      globalThis.caches.default.put = async (request, response) => { await response.body.cancel(); throw new Error('put'); };
      const passed = await play('bytes=5000-99999');
      assert.deepEqual([passed.headers.get('X-Music-Source'), passed.headers.get('Content-Range'), links], ['pass', 'bytes 5000-99999/123456', 0]);
      assert.ok(same(await passed.arrayBuffer(), song.slice(5000, 100000)));
      globalThis.caches.default.put = goodPut;

      kept.clear(); asked = []; // 第一台主機壞掉，換第二台
      answer = (url) => (url.hostname === 'eapi.pcloud.com' ? new Response('busy', { status: 503 }) : zipResponse(zipOf(song)));
      assert.ok(same(await (await play('')).arrayBuffer(), song));
      assert.deepEqual([asked, links], [['eapi.pcloud.com', 'eapisyd1.pcloud.com'], 0]);
      await Promise.all(jobs);

      kept.clear(); // 檔案換過、大小和歌單不同：不可硬切，改走連結
      answer = () => zipResponse(zipOf(song.slice(0, 5000)));
      const changed = await play('');
      assert.deepEqual([changed.headers.get('X-Music-Source'), await changed.text(), links], ['link', 'fLaCFULL', 1]);
      answer = () => new Response(JSON.stringify({ result: 2009, error: 'File not found.' }), { headers: { 'Content-Type': 'application/json' } });
      assert.equal((await play('')).status, 404);

      const lyric = new TextEncoder().encode('[00:01.00]直接下載的歌詞');
      answer = () => zipResponse(zipOf(lyric, '歌.lrc'));
      assert.equal(await (await mCall('lyrics/102', mAuth)).text(), '[00:01.00]直接下載的歌詞');

      // 不知道總長度時不能暫存，直接送；從很後面開始聽也要對
      const big = new Uint8Array(25 * 1024 * 1024).map((_, i) => (i >> 12) & 255);
      answer = () => new Response(zipOf(big), { headers: { 'Content-Type': 'application/zip' } });
      puts = 0;
      const { res } = await streamDirect({ request: new Request('https://site.test/x', { headers: { Range: 'bytes=20000000-20000999' } }), cfg: { token: 't' }, lib: { provider: 'pcloud-token', region: 'us', cacheScope: 'x' }, item: { id: '7', size: big.length, mime: 'audio/flac' }, waitUntil: () => {} });
      assert.deepEqual([res.status, puts], [206, 0]);
      assert.ok(same(await res.arrayBuffer(), big.slice(20000000, 20001000)));
    } finally {
      globalThis.fetch = normalFetch;
      if (oldCaches === undefined) delete globalThis.caches; else globalThis.caches = oldCaches;
      clearMusicCaches();
    }
  }

  // pCloud 直連只認要連結的那個位址：被拒絕（410）要自動換新連結，成功的連結要記住，真的不行才回 502
  {
    const normalFetch = globalThis.fetch;
    const warn = console.warn;
    console.warn = () => {};
    let links = 0, files = 0, goodFrom = 4, apiResult = 0;
    globalThis.fetch = async (u) => {
      const url = String(u);
      if (url.startsWith('https://eapi.pcloud.com/getfilelink')) {
        links++;
        return new Response(JSON.stringify(apiResult ? { result: apiResult } : { result: 0, hosts: ['c88.pcloud.com'], path: `/n/${links}` }));
      }
      const n = Number(/^https:\/\/c88\.pcloud\.com\/n\/(\d+)$/.exec(url)?.[1]);
      if (!n) return new Response(JSON.stringify({ result: apiResult || 2000 }));
      files++;
      return n >= goodFrom ? new Response('GOOD', { status: 200 })
        : new Response('<b>This link was generated for another IP address 203.0.113.9. Try again</b>', { status: 410 });
    };
    try {
      clearMusicCaches();
      const ok = await mCall('stream/101', mAuth);
      assert.deepEqual([ok.status, await ok.text(), Number(ok.headers.get('X-Music-Retries')) >= 3], [200, 'GOOD', true]);
      assert.match(ok.headers.get('X-Music-Retry-Reason'), /^410 This link was generated for another IP address ~/);
      const usedLinks = links;
      assert.equal(await (await mCall('stream/101', mAuth)).text(), 'GOOD');
      assert.equal(links, usedLinks, '成功的連結要記住，不重複要');

      clearMusicCaches();
      goodFrom = Infinity; links = 0; files = 0;
      const bad = await mCall('stream/101', mAuth);
      const why = await bad.json();
      assert.deepEqual([bad.status, why.error, why.status, why.tries.length, links], [502, 'upstream', 410, 9, 9]);
      assert.match(why.tries[0].note, /another IP address/);
      assert.doesNotMatch(JSON.stringify(why), /203\.0\.113|pcloud\.com/, '失敗原因不可帶出位址或連結');

      // 同一條連結的兩台主機同時試：第一台拒絕、第二台通，不必重新要連結；沒用到的那台要取消
      clearMusicCaches();
      const hostFetch = globalThis.fetch;
      links = 0;
      let cancelled = 0;
      globalThis.fetch = async (u, init = {}) => {
        const url = String(u);
        if (url.startsWith('https://eapi.pcloud.com/getfilelink')) {
          links++;
          return new Response(JSON.stringify({ result: 0, hosts: ['p1.pcloud.com', 'p2.pcloud.com', 'p3.pcloud.com'], path: '/m' }));
        }
        if (url === 'https://p1.pcloud.com/m') return new Response('Invalid link', { status: 410 });
        if (url === 'https://p2.pcloud.com/m') return new Response('SECOND', { status: 200 });
        if (url === 'https://p3.pcloud.com/m') {
          return new Promise((resolve, reject) => init.signal.addEventListener('abort', () => { cancelled++; reject(new DOMException('x', 'AbortError')); }));
        }
        return new Response(JSON.stringify({ result: 2000 }));
      };
      const viaSecond = await mCall('stream/101', mAuth);
      assert.deepEqual([viaSecond.status, await viaSecond.text(), links, cancelled], [200, 'SECOND', 1, 1]);
      globalThis.fetch = hostFetch;
      clearMusicCaches();

      links = 0; apiResult = 2009;
      assert.equal((await mCall('stream/101', mAuth)).status, 404, '雲端已經沒有這個檔案');
    } finally {
      globalThis.fetch = normalFetch;
      console.warn = warn;
      clearMusicCaches();
    }
  }

  // 封面與歌詞代理（含分享連結模式的內嵌專輯封面 getpubthumb）
  const cov = await mCall('cover/f-103', mAuth);
  assert.deepEqual([cov.status, cov.headers.get('Content-Type'), await cov.text()], [200, 'image/jpeg', 'JPGDATA']);
  const lyr = await mCall('lyrics/102', mAuth);
  assert.deepEqual([lyr.status, await lyr.text()], [200, '[00:01.00]測試同步歌詞']);

  // 驗證 pcloud-public 模式抓 MP3 內嵌縮圖走 /getpubthumb 而非下載整首 MP3
  clearMusicCaches();
  const pubCodeEnv = { ...env, PRIVATE: mEnvBase.PRIVATE, PCLOUD_PUBLIC_CODE: 'pub_demo_code' };
  const savedFetch = globalThis.fetch;
  globalThis.fetch = async (u) => {
    const url = String(u);
    if (url.startsWith('https://api.pcloud.com/showpublink')) return new Response(JSON.stringify(mockTree));
    if (url.startsWith('https://api.pcloud.com/getpubthumb')) return new Response('PUBTHUMBJPG', { status: 200, headers: { 'Content-Type': 'image/jpeg' } });
    return new Response('not found', { status: 404 });
  };
  await mCall('library?refresh=1', mAuth, pubCodeEnv);
  const previousCaches = globalThis.caches;
  const coverCache = new Map();
  globalThis.caches = { default: {
    match: async (request) => coverCache.get(request.url)?.clone(),
    put: async (request, response) => { coverCache.set(request.url, response); },
  } };
  try {
    const pubThumb = await mCall('cover/t-201', mAuth, pubCodeEnv);
    assert.deepEqual([pubThumb.status, pubThumb.headers.get('Content-Type'), await pubThumb.text()], [200, 'image/jpeg', 'PUBTHUMBJPG']);
    const fromEdge = await mCall('cover/t-201', mAuth, pubCodeEnv);
    const browserPolicy = 'private, max-age=604800, immutable';
    assert.equal(pubThumb.headers.get('Cache-Control'), browserPolicy);
    assert.equal(fromEdge.headers.get('Cache-Control'), browserPolicy);
    assert.equal(await fromEdge.text(), 'PUBTHUMBJPG');
    assert.equal(coverCache.size, 1);
    assert.match([...coverCache.values()][0].headers.get('Cache-Control'), /^public/);
  } finally {
    if (previousCaches === undefined) delete globalThis.caches;
    else globalThis.caches = previousCaches;
  }
  globalThis.fetch = savedFetch;
  clearMusicCaches();
  await mCall('library', mAuth);

  // 白名單保護：不在音樂資料夾裡的 fileid 或壞 ID 一律擋掉
  assert.equal((await mCall('stream/999', mAuth)).status, 404);
  assert.equal((await mCall('stream/abc', mAuth)).status, 400);
  assert.equal((await mCall('cover/f-999', mAuth)).status, 404);
  assert.equal((await mCall('lyrics/999', mAuth)).status, 404);
  assert.equal(listCalls, 1); // 未知 ID 與冷啟動都不觸發整庫同步

  // 音樂庫備份異動比對（新增、移除、搬移資料夾、檔案更新）與 R2 快照紀錄
  const d = diffMusicLibrary(
    [
      { id: '1', name: 'a.mp3', title: '舊歌', artist: '甲', folder: '未分類', size: 1000, ext: 'MP3' },
      { id: '2', name: 'b.mp3', title: '會被刪', artist: '乙', folder: '流行', size: 2000, ext: 'MP3' },
    ],
    [
      { id: '1', name: 'a.mp3', title: '舊歌', artist: '甲', folder: '華語精選', size: 5000000, ext: 'FLAC' },
      { id: '3', name: 'c.mp3', title: '新加的歌', artist: '丙', folder: '新歌', size: 3000, ext: 'MP3' },
    ],
  );
  assert.deepEqual([d.added.map((x) => x.id), d.removed.map((x) => x.id), d.changed.map((x) => x.id)], [['3'], ['2'], ['1']]);
  assert.ok(d.changed[0].changes.some((s) => s.includes('搬移資料夾')));
  assert.ok(d.changed[0].changes.some((s) => s.includes('檔案更新')));

  // R2 寫入快照與異動紀錄：首次同步建立 init（舊歌不算 30 天新歌）、第二次新增的歌進 30 天新歌、滿 30 天自動到期移出
  clearMusicCaches();
  const rwBucket = catalogBucket();
  const logEnv = { ...mEnvBase, PRIVATE: rwBucket };
  const t0 = Date.now() - 32 * 864e5;
  const mCallAt = (path, nowMs) => handleMusic(new Request('https://site.test/api/music/' + path, mAuth), logEnv, path.split('?')[0], nowMs);
  const logRes1 = await (await mCallAt('library?refresh=1', t0)).json();
  assert.equal(logRes1.changelog.length, 0); // 首次建立起點乾淨歸 0，不佔更新紀錄
  assert.equal(logRes1.tracks.every((t) => t.addedAt === 0), true); // 初始基準不算新歌
  // 模擬第二次同步：移除 201、新增 301、將 101 改名
  mockTree.metadata.contents = [
    {
      folderid: 10, name: '華語精選', isfolder: true,
      contents: [
        { fileid: 101, name: '01 - 測試歌手 - 無損主打(重製版).flac', isfolder: false, category: 3, size: 234567, title: '無損主打(重製版)', artist: '測試歌手', album: '精選輯', trackno: 1 },
        { fileid: 301, name: '新歌測試.mp3', isfolder: false, category: 3, size: 4096, title: '新歌測試', artist: '新歌手' },
      ],
    },
  ];
  const logRes2 = await (await mCallAt('library?refresh=1', t0 + 3600e3)).json();
  assert.equal(logRes2.changelog.length, 1);
  assert.deepEqual([logRes2.changelog[0].type, logRes2.changelog[0].addedCount, logRes2.changelog[0].removedCount, logRes2.changelog[0].changedCount], ['diff', 1, 1, 1]);
  const addedTrack = logRes2.tracks.find((t) => t.id === '301');
  const oldTrack = logRes2.tracks.find((t) => t.id === '101');
  assert.deepEqual([addedTrack.addedAt, oldTrack.addedAt], [t0 + 3600e3, 0]);

  // 相同曲庫只更新檢查時間，零資料物件寫入。新歌有效期由前端依原始時間戳算。
  const headKey = rwBucket.writes.find((key) => key.endsWith('/current.json'));
  const generation = () => JSON.parse(rwBucket.data.get(headKey).text).current.version;
  const stableGeneration = generation();
  const dataWrites = rwBucket.writes.filter((key) => key !== headKey).length;
  const verifyAt = t0 + 31 * 864e5 + 7200e3;
  const unchanged = await mCallAt('library?refresh=1', verifyAt);
  assert.equal(unchanged.headers.get('X-Music-Checked-At'), String(verifyAt));
  assert.equal((await unchanged.json()).tracks.find((t) => t.id === '301').addedAt, addedTrack.addedAt);
  assert.equal(generation(), stableGeneration);
  assert.equal(rwBucket.writes.filter((key) => key !== headKey).length, dataWrites);

  // 任何一個索引部件寫入失敗，舊歌單、更新紀錄、索引一起保留。
  mockTree.metadata.contents.push({ fileid: 302, name: '同步中斷測試.mp3', isfolder: false, category: 3, size: 5000 });
  rwBucket.fail = (key) => key.endsWith('/index-2.json');
  const failed = await mCallAt('library?refresh=1', verifyAt + 1000);
  assert.equal(failed.headers.get('X-Music-Sync-State'), 'failed');
  assert.equal((await failed.json()).changelog.length, 1);
  assert.equal(generation(), stableGeneration);
  assert.equal((await mCallAt('stream/302', verifyAt + 1001)).status, 404);

  rwBucket.fail = () => false;
  const recovered = await (await mCallAt('library?refresh=1', verifyAt + 2000)).json();
  assert.equal(recovered.changelog.length, 2);
  assert.equal(recovered.changelog[0].added[0].id, '302');
  assert.notEqual(generation(), stableGeneration);

  // 已發佈的整份 JSON 直接由 R2 串流。冷啟動與大量快取落空完全不呼叫 pCloud。
  const fetchedBefore = listCalls;
  const writesBefore = rwBucket.writes.length;
  let upstreamCalls = 0;
  clearMusicCaches();
  try {
    globalThis.fetch = async () => { upstreamCalls++; return new Response(null, { status: 503 }); };
    rwBucket.parses.length = 0;
    const cold = await (await mCallAt('library', verifyAt + 3000)).json();
    assert.equal(cold.tracks.find((track) => track.id === '302').streamUrl, '/api/music/stream/302');
    assert.equal(cold.changelog.length, 2);
    assert.deepEqual(rwBucket.parses, [headKey]);
    const unavailable = await Promise.all(Array.from({ length: 72 }, (_, i) =>
      mCallAt('cover/f-' + (i + 9000), verifyAt + 4000)
    ));
    assert.ok(unavailable.every((r) => r.status === 404));
    assert.equal((await mCallAt('lyrics/9999', verifyAt + 4000)).status, 404);
    assert.equal((await mCallAt('stream/9999', verifyAt + 4000)).status, 404);
    assert.equal(upstreamCalls, 0);
    assert.equal(listCalls, fetchedBefore);
    assert.equal(rwBucket.writes.length, writesBefore);

    // 內容仍在但結構被移除時，回明確的暫時失敗，禁止重新抓 pCloud。
    const shardKey = headKey.replace('current.json', generation() + '/index-2.json');
    const shard = rwBucket.data.get(shardKey);
    rwBucket.data.delete(shardKey);
    assert.equal((await mCallAt('stream/302', verifyAt + 4001)).status, 503);
    rwBucket.data.set(shardKey, shard);
    assert.equal(upstreamCalls, 0);
  } finally {
    globalThis.fetch = savedFetch;
  }

  // 另一個執行個體已有同步工作時，用上一版回應，不能再向 pCloud 抓歌單。
  let started;
  let resume;
  const inProgress = new Promise((resolve) => { started = resolve; });
  const waiting = new Promise((resolve) => { resume = resolve; });
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('/listfolder')) { started(); await waiting; }
    return savedFetch(url, init);
  };
  const syncing = mCallAt('library?refresh=1', verifyAt + 5000);
  try {
    await inProgress;
    const concurrent = await mCallAt('library?refresh=1', verifyAt + 5001);
    assert.equal(concurrent.headers.get('X-Music-Sync-State'), 'busy');
    assert.equal((await concurrent.json()).changelog.length, 2);
    assert.equal(listCalls, fetchedBefore);
  } finally {
    resume();
    assert.equal((await syncing).status, 200);
    globalThis.fetch = savedFetch;
    clearMusicCaches();
  }
  assert.equal(listCalls, fetchedBefore + 1);

  // 舊版備份可直接讀，並可在下一次明確同步時保留原更新紀錄並遷移。
  const legacyKey = await sha('pcloud-token:tok_demo_123::/Music:');
  const legacy = catalogBucket({
    '_music/changelog.json': { entries: recovered.changelog, snapshot: { ...recovered, key: legacyKey } },
    '_music/index-cache.json': { key: legacyKey, region: 'eu', audio: [['101', { id: '101', mime: 'audio/flac' }]] },
  });
  const legacyEnv = { ...mEnvBase, PRIVATE: legacy };
  const legacyCalls = listCalls;
  const oldRead = await (await mCall('library', mAuth, legacyEnv)).json();
  assert.deepEqual(oldRead.changelog, recovered.changelog);
  assert.equal((await mCall('stream/101', mAuth, legacyEnv)).status, 200);
  assert.equal(listCalls, legacyCalls);
  assert.equal(legacy.writes.length, 0);
  const migrated = await (await mCall('library?refresh=1', mAuth, legacyEnv)).json();
  assert.deepEqual(migrated.changelog, recovered.changelog);
  assert.ok(legacy.writes.some((key) => key.includes('/catalog-v2/')));

  // ---------- 極致混音演算法與真隨機洗牌測試（music-engine.js） ----------
  // 1. 合成 120 BPM 帶 2.5 秒前奏空白、2.5 秒尾奏靜音的測試波形，驗證 Intro/Outro/BPM 偵測精準度
  const synthBeatPCM = (bpm, durSec = 24, introSilence = 2.5, tailSilence = 2.5, amp = 0.6) => {
    const sr = 11025;
    const pcm = new Float32Array(Math.floor(sr * durSec));
    const beatSec = 60 / bpm;
    for (let i = 0; i < pcm.length; i++) {
      const t = i / sr;
      if (t < introSilence || t > durSec - tailSilence) continue;
      const bpos = (t - introSilence) % beatSec;
      const kick = bpos < 0.14 ? Math.sin(2 * Math.PI * (90 * Math.exp(-bpos * 18) + 45) * bpos) * Math.exp(-bpos * 14) : 0;
      const pad = 0.25 * Math.sin(2 * Math.PI * 220 * t);
      pcm[i] = (kick * 0.9 + pad) * amp;
    }
    return { pcm, sr };
  };
  const s120 = synthBeatPCM(120, 24, 2.5, 2.5, 0.7);
  const info120 = analyzeAudioPCM(s120.pcm, s120.sr);
  assert.ok(Math.abs(info120.bpm - 120) <= 2.5, `120 BPM 偵測偏差過大：${info120.bpm}`);
  assert.ok(info120.introOffset >= 2.0 && info120.introOffset <= 2.6, `前奏空白跳過異常：${info120.introOffset}`);
  assert.ok(info120.outroStart <= 22.0 && info120.outroStart >= 18.0, `尾奏切出點異常：${info120.outroStart}`);

  const s126 = synthBeatPCM(126, 24, 1.8, 1.5, 0.3); // 較小聲、差 5% BPM
  const info126 = analyzeAudioPCM(s126.pcm, s126.sr);
  assert.ok(Math.abs(info126.bpm - 126) <= 2.5, `126 BPM 偵測偏差過大：${info126.bpm}`);
  assert.ok(info126.gainNorm > info120.gainNorm, '響度平衡應提高小聲曲目的增益');

  // 2. BPM 差在 ±10% 內（120 vs 126）應觸發 DJ 對拍鎖定；差太大（120 vs 85）則不硬拉速度
  const planMatch = computeBeatmatchPlan(info120, info126, { baseCrossfadeSec: 6, currentTime: 18 });
  assert.equal(planMatch.beatmatched, true);
  assert.ok(planMatch.startRate > 0.9 && planMatch.startRate < 1.0, `對拍倍率異常：${planMatch.startRate}`);
  assert.ok(planMatch.toStartSec >= 1.2, `應跳過下一首前奏空白：${planMatch.toStartSec}`);
  const planFar = computeBeatmatchPlan({ bpm: 120, bpmConfidence: 0.9, gainNorm: 1 }, { bpm: 85, bpmConfidence: 0.9, introOffset: 0, gainNorm: 1 }, { baseCrossfadeSec: 6 });
  assert.equal(planFar.beatmatched, false);
  assert.equal(planFar.startRate, 1);

  // 3. 真隨機洗牌袋：整輪零重複、防同歌手連莊、最近聽過的歌排到後半段
  const pool = [];
  for (let i = 0; i < 40; i++) {
    pool.push({ id: 't' + i, artist: '歌手' + (i % 8), folder: '資料夾' + (i % 4), title: '歌' + i });
  }
  const recent = ['t0', 't1', 't2', 't3', 't4', 't5'];
  const shuffled = buildSmartShuffleOrder(pool, { currentId: 't10', recentIds: recent });
  assert.equal(shuffled.length, 40);
  assert.equal(new Set(shuffled.map((x) => x.id)).size, 40); // 整輪零重複
  assert.equal(shuffled[0].id, 't10'); // 當前播的歌固定首位
  // 最近聽過的那 6 首應被排到後半段（不應擠在前 20 首）
  const recentInFirstHalf = shuffled.slice(1, 20).filter((x) => recent.includes(x.id)).length;
  assert.equal(recentInFirstHalf, 0);
  // 防同歌手連莊（相鄰同歌手次數應為 0）
  let sameArtistAdj = 0;
  for (let i = 1; i < shuffled.length; i++) {
    if (shuffled[i].artist === shuffled[i - 1].artist) sameArtistAdj++;
  }
  assert.equal(sameArtistAdj, 0);
}

// ---------- 測試入口：只有「TEST_MODE=on」加上「測試資料庫標記」兩道鎖都過才打得開 ----------
{
  const tenv = { ...genv, TEST_MODE: 'on' };
  assert.equal((await gpost('test/login', { body: { tester: 1 } })).status, 404, '正式站（沒有 TEST_MODE）不能有測試登入');
  assert.equal((await gpost('test/login', { body: { tester: 1 }, e: tenv })).status, 404, '正式資料庫（沒有測試標記）不能有測試登入');
  assert.equal((await gpost('test/coins', { body: { coins: 999 }, cookie: who, e: tenv })).status, 404);
  sql.exec("CREATE TABLE test_db_marker (name TEXT PRIMARY KEY); INSERT INTO test_db_marker VALUES ('newformula-game-test');");
  assert.equal((await gpost('test/login', { body: { tester: 1 } })).status, 404, '有標記但沒有 TEST_MODE 也不行');
  assert.equal((await gpost('test/login', { body: { tester: 21 }, e: tenv })).status, 400);
  const tr = await gpost('test/login', { body: { tester: 1 }, e: tenv });
  const tme = await tr.json();
  assert.deepEqual([tr.status, tme.name, tme.coins], [200, '測試員1', 1000]);
  const tc = cookieOf(tr, 'nf_game').split(';')[0];
  assert.equal((await gpost('test/coins', { body: { coins: 999 }, cookie: who, e: tenv })).status, 401, '真人帳號不能用測試金幣');
  assert.equal((await gpost('test/coins', { body: { coins: -1 }, cookie: tc, e: tenv })).status, 400);
  assert.equal((await gpost('test/coins', { body: { coins: 10_000_001 }, cookie: tc, e: tenv })).status, 400);
  assert.equal((await (await gpost('test/coins', { body: { coins: 50 }, cookie: tc, e: tenv })).json()).coins, 50);
  assert.equal((await (await g('me', { cookie: tc })).json()).relief.available, true);
  assert.equal((await (await gpost('relief', { cookie: tc })).json()).coins, 500);
  await gpost('test/coins', { body: { coins: 50 }, cookie: tc, e: tenv });
  assert.equal((await (await g('me', { cookie: tc })).json()).relief.available, false, '今天領過就不再出現');
  await gpost('test/reset', { cookie: tc, e: tenv });
  assert.equal((await (await g('me', { cookie: tc })).json()).relief.available, true, '重來後可以再測救濟金');
  assert.equal((await (await gpost('test/login', { body: { tester: 1 }, e: tenv })).json()).coins, 50, '再登入同一個測試帳號不會重送金幣');
  assert.ok(sql.prepare("SELECT COUNT(*) n FROM coin_log WHERE reason = 'test-set'").get().n >= 2, '測試金幣有寫進金幣紀錄');
  // 按鈕頁：給不能打指令的測試員用表單按
  const form = (path, body, cookie = '', e = tenv) => handleGame(new Request(SITE + '/api/game/' + path, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...(cookie ? { Cookie: cookie } : {}) }, body }), e, path, clock);
  const pageRes = await g('test/panel', { e: tenv });
  const pageHtml = await pageRes.text();
  assert.equal(pageRes.status, 200);
  assert.ok(pageHtml.includes('測試入口') && pageHtml.includes('action="/api/game/test/login"') && !pageHtml.includes('<script'), '按鈕頁只有表單、沒有程式');
  assert.match(pageRes.headers.get('Content-Security-Policy'), /default-src 'none'/);
  assert.equal((await g('test/panel', { e: genv })).status, 404, '正式站沒有按鈕頁');
  assert.ok(!(await (await g('test/panel?msg=<b>x</b>', { e: tenv })).text()).includes('<b>x</b>'), '網址上的字不會被印出來');
  const fl = await form('test/login', 'tester=2');
  assert.equal(fl.status, 302);
  assert.equal(fl.headers.get('Location'), '/api/game/test/panel?msg=login-ok');
  const fc = cookieOf(fl, 'nf_game').split(';')[0];
  assert.equal((await form('test/coins', 'coins=12%2C345', fc)).headers.get('Location'), '/api/game/test/panel?msg=coins-ok');
  assert.ok((await (await g('test/panel', { cookie: fc, e: tenv })).text()).includes('測試員2（t:2）・金幣 12,345'));
  assert.equal((await form('test/coins', 'coins=abc', fc)).headers.get('Location'), '/api/game/test/panel?msg=bad-coins');
  assert.equal((await form('test/coins', 'coins=5', who)).headers.get('Location'), '/api/game/test/panel?msg=need-login', '真人帳號用按鈕頁也不能設金幣');
  assert.equal((await form('test/reset', 'items=1', fc)).headers.get('Location'), '/api/game/test/panel?msg=reset-all-ok');
  assert.equal((await form('test/login', 'tester=2', '', genv)).status, 404, '正式站表單也打不開');
  sql.exec('DROP TABLE test_db_marker;');
  assert.equal((await gpost('test/coins', { body: { coins: 9 }, cookie: tc, e: tenv })).status, 404, '拿掉標記就關閉');
}

// ---------- 等級與大頭貼（門檻、上限、並發、突變、頭貼覆蓋與安全性） ----------
await runLevelAvatarTests();
await runPrivateStatsTests();
await runApiCreditTests();
await runShopTests();

globalThis.fetch = realFetch;
// 原有的下載檔發布工作只安裝 Node.js。所有本機測試仍須完整執行瀏覽器回歸。
let runBrowserTests = true;
if (process.env.GITHUB_ACTIONS === 'true' && process.env.GITHUB_WORKFLOW === '更新下載檔') {
  try {
    import.meta.resolve('playwright-core');
  } catch (error) {
    if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
    runBrowserTests = false;
    console.log('下載檔發布工作未安裝測試瀏覽器套件，本次只執行 Node 測試。');
  }
}
if (runBrowserTests) {
  const { default: testMusicBrowser } = await import('./test/music-browser.cjs');
  await testMusicBrowser();
  const { default: testLevelAvatarBrowser } = await import('./test/level-avatar-browser.cjs');
  await testLevelAvatarBrowser();
  const { default: testShopBrowser } = await import('./test/shop-browser.cjs');
  await testShopBrowser();
  await import('./test/private-stats-browser.mjs');
  await import('./test/download-help-browser.mjs');
  await import('./test/chat-browser.mjs');
  await import('./test/chat-game-browser.mjs');
  await import('./test/gift-browser.mjs');
  await import('./test/first-login-browser.mjs');
  await import('./test/no-copy-browser.mjs');
  await import('./test/back-browser.mjs');
  await import('./test/offline-browser.mjs');
  await import('./test/game-notice-browser.mjs');
  await import('./test/heal-browser.mjs');
  await import('./test/home-guide-browser.mjs');
}
console.log('PASS 私人下載、清單解析、手動編輯錯誤、線上更新清單、GitHub 發布、版本比較、來源故障、遊戲帳號、第三格私人音樂區');
