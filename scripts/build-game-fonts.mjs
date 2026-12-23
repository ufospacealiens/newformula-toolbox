// 象棋、德州、狼人殺只帶用到的字（2026-12-23）：以前每次要跟 Google 拿 800～1,100 KB 的中文字型，現在一開始約 150 KB。
// 字型跟原本完全一樣（Noto Sans TC、Noto Serif TC），分成「挑桌子那一頁」和「其他畫面」兩份，用到才下載。
// 遊戲文字大改時執行：node scripts/build-game-fonts.mjs chinese-chess（不寫名字＝三款都做）
// 粗細只給固定幾種（跟以前一樣，600 會用 700、800 會用 900）；直接給一整段範圍，字會變細。
// 沒執行也沒關係：清單裡沒有的字（例如玩家名字）會自動向 Google 補。
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { chromium } from 'playwright-core';

const WORK = new URL('../../', import.meta.url);
const ua = { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36' };
const GAMES = {
  'chinese-chess': { serifIn: ['fx-capture.js'], serif: '帥仕相俥傌炮兵將士象車馬砲卒楚河漢界一二三四五六七八九進退平前中後勝負和棋紅黑獲認輸逾時絕殺困斃' },
  'texas-holdem': { serifIn: ['fx-hands.js'], serif: '皇家同花順四條葫蘆三兩對一高牌全下贏得底池勝' },
  werewolf: { serifIn: ['fx-cinema.js'], serif: '狼人勝利好陣營預言家女巫獵守衛白癡痴村民警長天黑亮請閉眼睜平安夜死亡出局投票第一二三四五六七八九十夜天', mono: true },
};
const SANS = [400, 500, 700, 900], SERIF = [700, 900];
// 一定要含空白：瀏覽器用「空白」所在的字型決定整行的高低，少了它數字會偏 1 點
const ascii = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).join('');
const strip = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/<!--[\s\S]*?-->/g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/ .*$/gm, '');
const chars = (s) => [...new Set([...s])].filter((c) => c > '\x7f' && !/[\p{Extended_Pictographic}\p{Cf}\p{Cc}\p{Z}\uFE0F]/u.test(c)).sort();
const less = (list, had) => { const s = new Set(had); return list.filter((c) => !s.has(c)); };
const hash = (d) => createHash('sha256').update(d).digest('hex').slice(0, 8);
const range = (list) => {
  const out = [];
  for (const n of list.map((c) => c.codePointAt(0)).sort((a, b) => a - b)) {
    const last = out.at(-1);
    if (last && last[1] === n - 1) last[1] = n; else out.push([n, n]);
  }
  return out.map(([a, b]) => 'U+' + a.toString(16) + (b > a ? '-' + b.toString(16) : '')).join(', ');
};

async function grab(family, list) {
  // 英文數字那份直接拿 Google 的整份英文（很小，位置跟以前一點不差）；中文才挑字
  const latin = family.startsWith('IBM');
  const sheet = await (await fetch(`https://fonts.googleapis.com/css2?family=${family}${latin ? '' : '&text=' + encodeURIComponent(list.join(''))}`, { headers: ua })).text();
  const urls = [...(latin ? sheet.split('/* latin */')[1] : sheet).matchAll(/url\(([^)]+)\)\s*format\('woff2'\)/g)].map((m) => m[1]);
  if (urls.length !== 1) throw new Error(`${family} ${list.length} 字，取得 ${urls.length} 個檔案（一次最多約 700 字）`);
  const data = Buffer.from(await (await fetch(urls[0], { headers: ua })).arrayBuffer());
  if (data.subarray(0, 4).toString() !== 'wOF2') throw new Error(family + ' 不是 woff2');
  return data;
}

// Google 的整份清單（每種粗細是同一個檔案）：展開成固定粗細，相同的排在一起，壓縮後最小
async function restCss() {
  const sheet = await (await fetch('https://fonts.googleapis.com/css2?family=Noto+Sans+TC:wght@400..900&family=Noto+Serif+TC:wght@700..900&display=swap', { headers: ua })).text();
  const faces = [...sheet.matchAll(/@font-face \{([\s\S]*?)\}/g)].map((m) => ({ family: m[1].match(/font-family: '([^']+)'/)[1], url: m[1].match(/url\(([^)]+)\)/)[1], range: m[1].match(/unicode-range: ([^;]+);/)[1] }));
  if (faces.length < 150) throw new Error('Google 的字型清單只有 ' + faces.length + ' 份');
  return '/* 由官網 scripts/build-game-fonts.mjs 產生，不要手改 */\n' + faces.flatMap((x) => (/Serif/.test(x.family) ? SERIF : SANS).map((w) => `@font-face{font-family:'${x.family}';font-display:swap;src:url(${x.url}) format('woff2');unicode-range:${x.range.replace(/, /g, ',')};font-weight:${w}}`)).join('\n') + '\n';
}

async function build(game, browser, googleRest) {
  const cfg = GAMES[game], pub = new URL(game + '/public/', WORK), src = new URL(game + '/src/', WORK);
  const read = (f, dir = pub) => fs.readFileSync(new URL(f, dir), 'utf8');
  const all = chars([...fs.readdirSync(pub).filter((f) => /\.(js|html|css)$/.test(f) && !/^fonts.*\.css$/.test(f)).map((f) => strip(read(f))), ...fs.readdirSync(src).filter((f) => f.endsWith('.js')).map((f) => strip(read(f, src)))].join(''));
  // 挑桌子那一頁真的看得到的字（預覽站，沒登入）
  const page = await (await browser.newContext({ viewport: { width: 390, height: 780 } })).newPage();
  await page.goto(`https://${game}-preview.gametime-library-f5948618.workers.dev/`, { waitUntil: 'load' });
  await page.waitForTimeout(2500);
  const seen = await page.evaluate(() => {
    const out = { sans: '', serif: '' }, walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) {
      const e = walk.currentNode.parentElement;
      if (/^(SCRIPT|STYLE|TEMPLATE)$/.test(e.tagName) || !e.getClientRects().length) continue;
      out[/Serif/.test(getComputedStyle(e).fontFamily.split(',')[0]) ? 'serif' : 'sans'] += walk.currentNode.data;
    }
    return out;
  });
  const core = chars(seen.sans + (strip(read('levels.js')).match(/name:\s*'([^']+)'/g) || []).join('') + '底注金幣商店登入才能坐桌觀戰人數號等待中對局進行已滿空位暱稱連線，。：・（）「」'), rest = less(all, core);
  const serif = chars(seen.serif), serifRest = less(chars(cfg.serif + cfg.serifIn.map((f) => strip(read(f))).join('')), serif);
  const jobs = [
    ['sans', 'Noto+Sans+TC:wght@400..900', 'Noto Sans TC', SANS, [...ascii, ...core], true],
    ['sans-more', 'Noto+Sans+TC:wght@400..900', 'Noto Sans TC', SANS, rest.slice(0, 650)],
    ['sans-more2', 'Noto+Sans+TC:wght@400..900', 'Noto Sans TC', SANS, rest.slice(650)],
    ['serif', 'Noto+Serif+TC:wght@700..900', 'Noto Serif TC', SERIF, [' ', ...serif], true],
    ['serif-more', 'Noto+Serif+TC:wght@700..900', 'Noto Serif TC', SERIF, serifRest],
    ...(cfg.mono ? [500, 600, 700].map((w) => ['mono-' + w, `IBM+Plex+Mono:wght@${w}`, 'IBM Plex Mono', [w], [...ascii]]) : []),
  ].filter((j) => j[4].length);
  const made = await Promise.all(jobs.map(async (j) => [...j, await grab(j[1], j[4])]));
  const dir = new URL('fonts/', pub);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir);
  const faces = [], preload = [];
  for (const [name, , family, weight, list, first, data] of made.map((m) => (m.length === 7 ? m : [...m.slice(0, 5), false, m[5]]))) {
    const file = `fonts/${name}.${hash(data)}.woff2`;
    fs.writeFileSync(new URL(file, pub), data);
    for (const w of weight) faces.push(`@font-face { font-family: '${family}'; font-weight: ${w}; font-display: swap; src: url(/${file}) format('woff2'); unicode-range: ${range(list)}; }`);
    if (first) preload.push(`<link rel="preload" as="font" type="font/woff2" crossorigin href="/${file}" />`);
    console.log(game, file, list.length + ' 字', Math.round(data.length / 1024) + ' KB');
  }
  const css = `/* 由官網 scripts/build-game-fonts.mjs 產生，不要手改 */\n${faces.join('\n')}\n`;
  fs.writeFileSync(new URL('fonts.css', pub), css);
  fs.writeFileSync(new URL('fonts-rest.css', pub), googleRest);
  const html = read('index.html'), a = '<!--FONTS-->', z = '<!--/FONTS-->', i = html.indexOf(a), j = html.indexOf(z);
  if (i < 0 || j < i) throw new Error(game + ' 的 index.html 找不到 ' + a);
  // fonts-rest.css 只用來補少見的字（檔案還是在 Google），放背景載，不擋畫面；一定要排在 fonts.css 前面，同一個字才會用自己帶的
  const block = [`<link rel="stylesheet" href="/fonts-rest.css?v=${hash(googleRest)}" media="print" onload="this.media='all'" />`, `<link rel="stylesheet" href="/fonts.css?v=${hash(css)}" />`, ...preload].map((x) => '  ' + x).join('\n');
  fs.writeFileSync(new URL('index.html', pub), html.slice(0, i + a.length) + '\n' + block + '\n  ' + html.slice(j));
}

const names = process.argv.slice(2);
const [browser, googleRest] = await Promise.all([chromium.launch({ channel: 'chrome' }), restCss()]);
try { await Promise.all((names.length ? names : Object.keys(GAMES)).map((g) => build(g, browser, googleRest))); } finally { await browser.close(); }
