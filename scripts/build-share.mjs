// 分享到 IG、LINE 時的縮圖 public/share.png（1200×630）：左邊名字，右邊裝著遊戲的工具箱（主意大師 2026-12-30 選 C）
//   node scripts/build-share.mjs
// 圖示和字型都拿官網現成的。新遊戲要放進箱子就改 GAMES 再跑一次，並把 index.html 的 share.png?v= 加一（IG 會記住舊圖）
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const pub = fileURLToPath(new URL('../public/', import.meta.url));
const data = (file, type) => `data:${type};base64,${fs.readFileSync(pub + file).toString('base64')}`;
// 圖示、中心 x、中心 y、寬、轉幾度、上下層、要不要切成圓的（有些圖示外圈不是全透明）
const GAMES = [
  ['texas-holdem-chip', 780, 218, 160, -10, 2, true], ['werewolf', 1050, 218, 160, 10, 2, true], ['avalon', 915, 168, 200, 0, 2],
  ['chinese-chess', 826, 334, 156, -8, 4, true], ['liar-dice-cup', 992, 322, 172, 5, 4],
];
const WRENCH = ['......##..', '.....##...', '.....##..#', '.....##.##', '.....#####', '....#####.', '...####...', '..###.....', '.###......', '.##.......'];
const wrench = WRENCH.flatMap((row, y) => [...row].map((c, x) => (c === '#' ? `<rect x="${47.5 + x * 2.5}" y="${61.3 + y * 2.5}" width="2.5" height="2.5" stroke="#2B3A1C" stroke-width=".35"/>` : ''))).join('');
const back = '<path d="M4 60V15A13 13 0 0 1 17 2h86a13 13 0 0 1 13 13v45z" fill="#25231F"/><path d="M8 56V15a9 9 0 0 1 9-9h86a9 9 0 0 1 9 9v41z" fill="#C93A10"/><rect x="15" y="13" width="90" height="40" rx="5" fill="#8F2A08"/>';
const front = `<path d="M4 47h112v40a13 13 0 0 1-13 13H17A13 13 0 0 1 4 87z" fill="#25231F"/><path d="M8 52h104v35a9 9 0 0 1-9 9H17a9 9 0 0 1-9-9z" fill="#FFFDF6"/><rect x="41" y="56" width="38" height="36" rx="5" fill="#25231F"/><rect x="45" y="59.5" width="30" height="29" rx="2" fill="#B9C98C"/><g fill="#2B3A1C">${wrench}</g><rect x="14" y="71" width="22" height="8" rx="2" fill="#25231F"/><rect x="21" y="64" width="8" height="22" rx="2" fill="#25231F"/><circle cx="88" cy="82" r="6" fill="#C93A10"/><circle cx="101" cy="70" r="6" fill="#2F5D8C"/>`;
const box = (inner, z) => `<svg viewBox="0 0 120 104" style="left:676px;top:178px;width:478px;z-index:${z}">${inner}</svg>`;
const games = GAMES.map(([name, x, y, w, turn, z, round]) => `<div style="left:${x - w / 2}px;top:${y - w / 2}px;width:${w}px;transform:rotate(${turn}deg);z-index:${z};filter:drop-shadow(0 5px 0 rgba(37,35,31,.28))"><img src="${data(`icons/${name}.webp`, 'image/webp')}" style="display:block;width:100%;${round ? 'clip-path:circle(49%)' : ''}"></div>`).join('');
const rays = Array.from({ length: 12 }, (_, i) => { const at = (deg) => `${910 + 1500 * Math.cos(deg * Math.PI / 180)} ${420 + 1500 * Math.sin(deg * Math.PI / 180)}`; return `<path d="M910 420L${at(i * 30 + 7.5)}L${at(i * 30 + 22.5)}z" fill="#EEEADF"/>`; }).join('');
const font = fs.readdirSync(pub + 'fonts').find((f) => f.startsWith('sans-900.'));

const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
await page.setContent(`<!doctype html><meta charset="utf-8"><style>@font-face{font-family:S;font-weight:900;src:url(${data(`fonts/${font}`, 'font/woff2')}) format('woff2')}body{margin:0;overflow:hidden;background:#E8E4DA;color:#25231F}body>*{position:absolute}h1{left:62px;top:0;height:630px;margin:0;display:flex;align-items:center;font:900 132px/1.16 S;letter-spacing:1px;white-space:nowrap}b{color:#C93A10}</style>
<svg viewBox="0 0 1200 630" style="inset:0;width:1200px">${rays}</svg><h1><span>新配方的<br><b>工具箱</b></span></h1>${box(back, 1)}${games}${box(front, 5)}`);
await page.evaluate(() => Promise.all([document.fonts.ready, ...[...document.images].map((i) => i.decode())]));
await page.screenshot({ path: pub + 'share.png' });
await browser.close();
console.log('public/share.png', Math.round(fs.statSync(pub + 'share.png').size / 1024) + ' KB');
