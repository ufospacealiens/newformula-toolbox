// 檢查（或同步）官網與五款遊戲的共用檔案是否 100% 一模一樣（SHA-256 逐位元組比對）
// 用法：
//   檢查（有任何不同就報錯退出 code 1）：node scripts/check-shared.mjs
//   從正本同步至五款遊戲：node scripts/check-shared.mjs --sync
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TOOLBOX = path.resolve(__dirname, '..');
const WORK_ROOT = path.resolve(TOOLBOX, '..');
const GAMES = ['liar-dice', 'chinese-chess', 'texas-holdem', 'werewolf', 'avalon'];
const syncMode = process.argv.includes('--sync');

// 換行符號（Windows／Linux）不算不一樣：同一份內容從不同地方抓下來會不同，只看內容
const sha256 = (file) => createHash('sha256').update(/(\.(m?js|css|html|txt|json)|_headers)$/.test(file) ? fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n') : fs.readFileSync(file)).digest('hex');

const PUBLIC_SHARED_FILES = [
  'levels.js',
  'shop-items.js',
  'shop-audio.js',
  'shop-fx.js',
  'nf-bgm.js',
  'nf-ui.js',
  'nf-chat.js',
  'nf-chat.css',
  'level-frame.css',
  'shop-button.css',
  'shop.css',
  'awning.svg',
  'crown.svg',
  'laurel.svg',
  ...fs.readdirSync(path.join(TOOLBOX, 'public', 'shop-img')).sort().map((f) => `shop-img/${f}`),
  ...fs.readdirSync(path.join(TOOLBOX, 'public', 'shop-sfx')).sort().map((f) => `shop-sfx/${f}`),
];

const GAME4_SHARED_FILES = [
  'src/lobby.js',
  'src/tables.js',
  'public/hall.js',
  'public/nf-chat-game.js',
  'public/nf-chat-game.css',
  'public/nf-base.js', // 在哪個網址打開都能玩（新遊戲也用這份）
  'public/nf-move.js',
  'public/nf-smooth.js', // 手感：換頁淡過去、先畫好、等空檔（新遊戲也用這份，2026-12-26）
  'public/_headers', // 手機記住檔案多久
  'public/nf-tap.js', // 點擊聲：四款同一個、25%（主意大師 2026-12-25）
  'test-people.mjs',
  'test-nap.mjs',
  'test-table.mjs',
  'test-zone.mjs',
  // hall.css 各款有自己的版面微調（12/18 以後），不列入逐位元組比對
];

// 狼人殺是三張固定桌、沒有房主，這三支測試有自己的版本，不跟另外幾款比（同步時也不蓋掉，2026-12-30）
const OWN = { werewolf: new Set(['test-people.mjs', 'test-table.mjs', 'test-zone.mjs']) };

const errors = [];
let checkedPairs = 0;

function syncOrCheck(srcFile, dstFile, label) {
  if (!fs.existsSync(srcFile)) {
    errors.push(`缺少正本：${srcFile}`);
    return;
  }
  if (syncMode) {
    fs.mkdirSync(path.dirname(dstFile), { recursive: true });
    fs.copyFileSync(srcFile, dstFile);
  }
  if (!fs.existsSync(dstFile)) {
    errors.push(`缺少複本：${label} (${dstFile})`);
    return;
  }
  checkedPairs += 1;
  const h1 = sha256(srcFile);
  const h2 = sha256(dstFile);
  if (h1 !== h2) {
    errors.push(`內容不一致：${label}\n  正本 ${h1} (${srcFile})\n  複本 ${h2} (${dstFile})`);
  }
}

const presentGames = GAMES.filter((g) => fs.existsSync(path.join(WORK_ROOT, g, 'package.json')));
if (presentGames.length === 0) {
  console.log('提醒：單獨檢查官網目錄，未找到相鄰的遊戲目錄。');
  process.exit(0);
}
if (presentGames.length !== GAMES.length) {
  errors.push(`預期找到 ${GAMES.length} 款遊戲目錄，實際只找到：${presentGames.join(', ')}`);
}

// 開了「減少動態效果」的手機也要看得到特效（主意大師 2026-12-30：朋友的 iPhone 開了這個設定，翻牌整段不見）。
// 只有背景裝飾可以關，而且那一行要寫「裝飾可關：是什麼」
for (const root of [TOOLBOX, ...presentGames.map((g) => path.join(WORK_ROOT, g))]) {
  const dir = path.join(root, 'public');
  for (const f of fs.readdirSync(dir).filter((x) => /\.(js|css)$/.test(x))) fs.readFileSync(path.join(dir, f), 'utf8').split('\n').forEach((s, i) => {
    if (s.includes('prefers-reduced-motion') && !s.includes('裝飾可關')) errors.push(`${path.basename(root)}/public/${f}:${i + 1} 開了「減少動態效果」就不演：特效要照演；真的只是背景裝飾，才在那一行寫「裝飾可關」`);
  });
}

// 每一款都一定要有的（主意大師 2026-12-30：「假設以後有新增新遊戲，像這種東西就規定一定要有」；規定全文在 新遊戲怎麼接.md 第 0 節）
for (const g of presentGames) {
  const dir = path.join(WORK_ROOT, g, 'public'), own = fs.readdirSync(dir).filter((f) => f !== 'shop-audio.js' && f !== 'hall.js' && f !== 'nf-bgm.js'), read = (ext) => own.filter((f) => f.endsWith(ext)).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n'), js = read('.js');
  const srcDir = path.join(WORK_ROOT, g, 'src'), srcJs = fs.readdirSync(srcDir).filter((f) => f.endsWith('.js')).map((f) => fs.readFileSync(path.join(srcDir, f), 'utf8')).join('\n');
  if (!js.includes('gesturestart') || !read('.css').includes('touch-action: pan-x pan-y')) errors.push(`${g} 會被兩指或連點放大：樣式和程式都要擋（第 1 節「兩指、連點不放大」）`);
  if (!/\bonAway\(/.test(js) && !/\bcreatePlaylistBgm\(/.test(js)) errors.push(`${g} 鎖屏音樂不會停：會出聲的地方要用 shop-audio.js 的 onAway 或 nf-bgm.js（第 6 節）`);
  // 防破口 1：開局必須停掉登場動畫，且伺服器必須重置跨局 propCounts
  if (!/\bstopEntranceFx\s*\(/.test(js)) errors.push(`${g} 缺少開局停掉登場動畫：必須在開局時呼叫 stopEntranceFx()（商店規格）`);
  if (g === 'texas-holdem' && !/function onBjState[\s\S]{0,220}stopEntranceFx\s*\(/.test(js)) errors.push(`${g} 的 21 點開局（onBjState）漏掉 stopEntranceFx()`);
  if (!/(?:propCounts\s*=\s*\{\}|['"]propCounts['"]|delete\s+\w+\.propCounts)/.test(srcJs)) errors.push(`${g} 伺服器缺少跨局重置 propCounts，第二局會鎖死道具`);
  // 防破口 2：統一使用共用 BGM 狀態機（nf-bgm.js），禁止各款手寫散落 nf-shop-open BGM 控制
  if (!/\b(?:createBgmGate|createPlaylistBgm)\s*\(/.test(js)) errors.push(`${g} 尚未使用共用 BGM 狀態機 nf-bgm.js（請用 createBgmGate 或 createPlaylistBgm）`);
  // 防破口 3：有面對面安靜模式（setSilent / setTable）的遊戲必須同步呼叫 setShopFxSilent()
  if (/\bfunction\s+(?:setSilent|setTable)\s*\(/.test(js) && !/\bsetShopFxSilent\s*\(/.test(js)) errors.push(`${g} 的面對面安靜模式未呼叫 setShopFxSilent()，多機同桌會齊播道具／登場音效`);
  // 防破口 4：聊天大廳必須在帳號載入／變更後自動同步（nf-chat-game.js 監聽 nf-account＋遊戲端同步顯示）
  const appJs = fs.readFileSync(path.join(dir, 'app.js'), 'utf8');
  if (/\bmountGameChat\s*\(/.test(appJs) && !/chat\.show\(|gameChat\.show\(|syncChrome\(|dockChat\(/.test(appJs)) errors.push(`${g} 掛載了聊天大廳但未在帳號／畫面切換時同步顯示`);
  // 有人鎖屏、切走、斷線，別人看得到他的頭像變黑：自己要說（shareAway）、伺服器要轉（noteAway、markAway）、頭像要畫（markLost，或自己畫的頭像看 p.away）
  const room = fs.readFileSync(path.join(WORK_ROOT, g, 'src', 'room.js'), 'utf8'), miss = [!/\bshareAway\(\)/.test(js) && 'app.js 的 shareAway', !/\bmarkLost\(|\bp\.away\b/.test(js) && '頭像的 markLost', !/\bnoteAway\(/.test(room) && 'room.js 的 noteAway', !/\bmarkAway\(/.test(room) && 'room.js 的 markAway'].filter(Boolean);
  if (miss.length) errors.push(`${g} 有人鎖屏、斷線，別人看不到：少了 ${miss.join('、')}（第 6 節「有人暫時不在」）`);
  // 有開麥克風講話的遊戲才有 game-voice.js，沒有的不檢查
  const talk = path.join(dir, 'game-voice.js');
  if (fs.existsSync(talk) && !/\bonAway\([\s\S]*applyMic\(\)/.test(fs.readFileSync(talk, 'utf8'))) errors.push(`${g} 鎖屏麥克風不會關：game-voice.js 要用 onAway 關掉自己的麥克風和別人的聲音（第 6 節「語音」）`);
}
// 檢查官網正本的共用防線（nf-chat-game.js、shop-audio.js、nf-ui.js）
{
  const sa = fs.readFileSync(path.join(TOOLBOX, 'public', 'shop-audio.js'), 'utf8');
  const ui = fs.readFileSync(path.join(TOOLBOX, 'public', 'nf-ui.js'), 'utf8');
  if (!/export\s+function\s+setShopFxSilent/.test(sa) || !/isShopFxSilent/.test(ui)) errors.push('官網正本 shop-audio.js / nf-ui.js 缺少 setShopFxSilent / isShopFxSilent 防線');
  if (!/dispatchEvent\(\s*new\s+Event\(\s*['"]nf-account['"]/.test(ui)) errors.push('官網正本 nf-ui.js 的 noteMe / configureShop 未派發 nf-account 事件，遊戲頁聊天監聽會變成空殼');
  if (presentGames.includes('liar-dice')) {
    const cg = fs.readFileSync(path.join(WORK_ROOT, 'liar-dice', 'public', 'nf-chat-game.js'), 'utf8');
    if (!/addEventListener\(\s*['"]nf-account['"]/.test(cg)) errors.push('nf-chat-game.js 缺少 nf-account 監聽，大廳登入後可能漏接聊天提醒');
  }
}

for (const g of presentGames) {
  const gameRoot = path.join(WORK_ROOT, g);
  // 1. 帳號與商店伺服器正本 lib/game-server.js === src/account.js
  syncOrCheck(
    path.join(TOOLBOX, 'lib', 'game-server.js'),
    path.join(gameRoot, 'src', 'account.js'),
    `${g}/src/account.js`,
  );
  // 2. 共用前端程式、樣式、音效、圖片
  for (const rel of PUBLIC_SHARED_FILES) {
    syncOrCheck(
      path.join(TOOLBOX, 'public', rel),
      path.join(gameRoot, 'public', rel),
      `${g}/public/${rel}`,
    );
  }
  // 聊天視窗裡的遊戲小圖示（官網 icons/ → 遊戲 chat-img/）
  for (const f of ['liar-dice-cup.webp', 'werewolf.webp', 'chinese-chess.webp', 'texas-holdem-chip.webp', 'avalon.webp']) {
    syncOrCheck(path.join(TOOLBOX, 'public', 'icons', f), path.join(gameRoot, 'public', 'chat-img', f), `${g}/public/chat-img/${f}`);
  }
  // 版號一升，app.js 的戳記要跟著換（v0.14.0 → ?v=0140）：開著網頁的人靠它知道有新版（hall.js 的 watchVersion）
  const ver = JSON.parse(fs.readFileSync(path.join(gameRoot, 'package.json'), 'utf8')).version, home = fs.readFileSync(path.join(gameRoot, 'public', 'index.html'), 'utf8');
  if (!home.includes(`app.js?v=${ver.replaceAll('.', '')}"`)) errors.push(`${g}/public/index.html 的 app.js 戳記和版號 ${ver} 對不起來`);
  // 3. 確認舊的 shop-closed.css 已拿掉
  const legacyClosed = path.join(gameRoot, 'public', 'shop-closed.css');
  if (syncMode && fs.existsSync(legacyClosed)) fs.unlinkSync(legacyClosed);
  if (fs.existsSync(legacyClosed)) {
    errors.push(`${g}/public/shop-closed.css 舊整修中樣式尚未移除`);
  }
}

// 聊天大廳要自己算等級，用同一份等級表
if (fs.existsSync(path.join(WORK_ROOT, 'newformula-chat', 'package.json'))) {
  syncOrCheck(path.join(TOOLBOX, 'public', 'levels.js'), path.join(WORK_ROOT, 'newformula-chat', 'src', 'levels.js'), 'newformula-chat/src/levels.js');
}

// liar-dice 的 schema/game.sql 與官網同步
if (presentGames.includes('liar-dice')) {
  syncOrCheck(
    path.join(TOOLBOX, 'schema', 'game.sql'),
    path.join(WORK_ROOT, 'liar-dice', 'schema', 'game.sql'),
    'liar-dice/schema/game.sql',
  );
}

if (fs.existsSync(path.join(TOOLBOX, 'public', 'shop-closed.css'))) {
  errors.push('newformula-toolbox/public/shop-closed.css 舊整修中樣式尚未移除');
}

// 五款遊戲彼此共用的 hall / lobby / tables（以 liar-dice 為基準）
if (presentGames.includes('liar-dice')) {
  const baseGame = path.join(WORK_ROOT, 'liar-dice');
  for (const g of presentGames.filter((x) => x !== 'liar-dice')) {
    const gameRoot = path.join(WORK_ROOT, g);
    for (const rel of GAME4_SHARED_FILES.filter((f) => !OWN[g]?.has(f))) {
      syncOrCheck(
        path.join(baseGame, rel),
        path.join(gameRoot, rel),
        `${g}/${rel} (對照 liar-dice/${rel})`,
      );
    }
  }
}

if (errors.length > 0) {
  console.error('FAIL 共用檔案一致性檢查失敗：');
  for (const e of errors) console.error(' - ' + e);
  process.exit(1);
}

console.log(`PASS 官網和五款遊戲的共用檔案 100% 一致（共核對 ${checkedPairs} 組複本）`);
