// 導覽：登入了、又是用手機或平板的瀏覽器打開的人，教他把官網加到主畫面，遊戲才會全螢幕。
// 2026-12-25 主意大師：「因為你已經登入 Google 了，建議你使用主畫面的方式，這樣遊戲的體驗才是最佳的狀態」
// 只有這種人才下載這個檔（app.js 的 homeTip）。第一次自動打開一次；之後上面留一條細的，按 ✕ 收起來，帳號視窗裡隨時找得到。
// 選單的字照 Apple、Google 的說明頁（2026-12-26 查）：iPhone「分享 → 加入主畫面 → 加入」，Android「安裝並建立捷徑」（舊版「加到主畫面」）。
const KEY = 'nf-home-guide'; // seen＝自動打開過了；off＝按 ✕ 收起來了
const read = () => { try { return localStorage.getItem(KEY); } catch { return 'off'; } }; // 存不了東西的（無痕）就不要每次跳出來
const save = (v) => { try { localStorage.setItem(KEY, v); } catch { /* 無痕模式 */ } };
const android = /Android/i.test(navigator.userAgent);
const newer = Number(/Version\/(\d+)/.exec(navigator.userAgent)?.[1]) >= 26; // iPhone 新版 Safari：分享收在網址右邊的「⋯」裡

const PHONE = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="2" width="12" height="20" rx="2.600" fill="none" stroke="currentColor" stroke-width="2.200"/><path d="M12 7v6.500m0 0l-2.600-2.600m2.600 2.600l2.600-2.600" fill="none" stroke="currentColor" stroke-width="2.200" stroke-linecap="round" stroke-linejoin="round"/></svg>';
// ---------- 三個步驟的小圖（示意圖，不是截圖） ----------
const RED = '#C93A10', INK = '#25231F', LINE = '#D9D5CC';
const ring = (x, y, r = 19) => `<circle cx="${x}" cy="${y}" r="${r}" fill="none" stroke="${RED}" stroke-width="3.500"/>`;
const share = (x, y) => `<g transform="translate(${x - 9} ${y - 11})" fill="none" stroke="#2F5D8C" stroke-width="2.200" stroke-linecap="round" stroke-linejoin="round"><path d="M5 8H3.500A1.500 1.500 0 0 0 2 9.500v9A1.500 1.500 0 0 0 3.500 20h11a1.500 1.500 0 0 0 1.500-1.500v-9A1.500 1.500 0 0 0 14.500 8H13M9 13V1M5.500 4.500 9 1l3.500 3.500"/></g>`;
const dots = (x, y, down) => [-6, 0, 6].map((d) => `<circle cx="${x + (down ? 0 : d)}" cy="${y + (down ? d : 0)}" r="2.200" fill="${INK}"/>`).join('');
const text = (x, y, s, { size = 15, fill = INK, bold, mid, dim } = {}) => `<text x="${x}" y="${y}" font-size="${size}" fill="${fill}"${bold ? ' font-weight="900"' : ''}${mid ? ' text-anchor="middle"' : ''}${dim ? ' opacity=".65"' : ''}>${s}</text>`;
const pic = (inner, h = 84) => `<svg class="hg-pic" viewBox="0 0 320 ${h}" aria-hidden="true"><rect x="1" y="1" width="318" height="${h - 2}" rx="8" fill="#fff" stroke="${LINE}" stroke-width="2"/>${inner}</svg>`;
const site = (x, w, y) => `<rect x="${x}" y="${y}" width="${w}" height="36" rx="18" fill="#F1EFEA"/>${text(x + w / 2, y + 23, 'newformula.pages.dev', { size: 13, mid: 1, dim: 1 })}`;
const row = (y, s, on) => `${on ? `<rect x="14" y="${y - 24}" width="292" height="36" rx="8" fill="#FFF1EC" stroke="${RED}" stroke-width="3"/>` : ''}${text(28, y, s, on ? { bold: 1 } : { dim: 1 })}`;
const plus = (x, y) => `<g fill="none" stroke="${INK}" stroke-width="2" stroke-linecap="round"><rect x="${x - 9}" y="${y - 9}" width="18" height="18" rx="4.500"/><path d="M${x} ${y - 4.5}v9M${x - 4.5} ${y}h9"/></g>`;
const done = (label) => pic(`<clipPath id="hg-round"><rect x="22" y="17" width="50" height="50" rx="11"/></clipPath><image href="apple-touch-icon.png" x="22" y="17" width="50" height="50" clip-path="url(#hg-round)"/>${text(86, 48, '新配方的工具箱', { bold: 1 })}<rect x="232" y="24" width="70" height="36" rx="18" fill="${RED}"/>${text(267, 48, label, { bold: 1, mid: 1, fill: '#fff' })}`);
const STEPS = android ? [
  ['點右上角的「⋮」', '', pic(`${site(16, 238, 24)}${dots(284, 42, true)}${ring(284, 42)}`)],
  ['點「安裝並建立捷徑」', '有些手機寫「加到主畫面」', pic(`${row(30, '新增分頁')}${row(66, '安裝並建立捷徑', true)}${plus(286, 60)}`)],
  ['點「安裝」，以後從這個圖示打開', '', done('安裝')],
] : [
  newer
    ? ['點網址旁邊的「⋯」，再點「分享」', '看得到「分享」的話，直接點它', pic(`${site(16, 158, 24)}${dots(200, 42)}${ring(200, 42)}<path d="M228 42h14m0 0l-5-5m5 5l-5 5" fill="none" stroke="${RED}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>${share(270, 42)}${ring(270, 42)}`)]
    : ['點「分享」', '沒看到的話，先點一下網址', pic(`<path d="M46 32l-9 10 9 10M98 32l9 10-9 10" fill="none" stroke="#2F5D8C" stroke-width="2.600" stroke-linecap="round" stroke-linejoin="round"/>${share(160, 42)}${ring(160, 42)}<path d="M212 33h16v18h-16zM266 31h14v14h-14zM272 45v7h14v-14h-6" fill="none" stroke="#2F5D8C" stroke-width="2.200" stroke-linejoin="round"/>`)],
  ['往下滑，點「加入主畫面」', '', pic(`${row(30, '加入書籤')}${row(66, '加入主畫面', true)}${plus(286, 60)}`)],
  ['點「加入」，以後從這個圖示打開', '', done('加入')],
];

const make = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
const bar = make(`<section class="hg-bar" id="hg-bar" aria-label="加到主畫面" hidden><button class="hg-open" type="button" aria-haspopup="dialog">${PHONE}<b>加到主畫面</b><small>遊戲全螢幕，桌子更大</small><span class="hg-more">教我</span></button><button class="hg-x" type="button" aria-label="收起來">×</button></section>`);
const entry = make(`<button class="acct-gift hg-entry" type="button" aria-haspopup="dialog" hidden>${PHONE}<b>加到主畫面，遊戲全螢幕</b></button>`);
const dlg = make(`<dialog class="gdlg hg-dlg" id="hg-dlg" aria-labelledby="hg-title" tabindex="-1"></dialog>`);
let install = {}, on = false;

const page = (how, oneTap) => `<button class="gdlg-x" type="button" aria-label="關閉">×</button>${how ? `
    <h2 id="hg-title">${oneTap ? '按一下就好' : '三個步驟，只要設定一次'}</h2>
    ${oneTap ? '' : `<ol class="dl-steps">${STEPS.map(([say, alt, art], i) => `<li><p class="dl-say"><b>${i + 1}</b>${say}</p>${alt && `<p class="dl-alt">${alt}</p>`}${art}</li>`).join('')}</ol>`}
    <p class="gdlg-note">每一款遊戲都會全螢幕。第一次從圖示打開，可能要再登入一次，金幣和等級都在。</p>
    ${oneTap ? '<button class="dl-ok hg-one" type="button">加到主畫面</button>' : '<button class="dl-ok hg-ok" type="button">知道了</button>'}` : `
    <h2 id="hg-title">從主畫面打開，遊戲全螢幕</h2>
    <p class="hg-lead">因為你已經登入 Google 了，建議你從主畫面打開，這樣遊戲的體驗才是最佳狀態。</p>
    <div class="hg-two"><img src="guide-home.webp" width="680" height="662" alt=""><p>瀏覽器打開<small>上下被擋住</small></p><p>主畫面打開<small>桌子更大</small></p></div>
    <button class="dl-ok hg-how" type="button">教我怎麼做</button>`}`;
const WORDS = [bar.textContent, entry.textContent, page(false), page(true), page(true, true)].join('');

function show(how) {
  dlg.innerHTML = page(how, install.ask);
  dlg.querySelector('.gdlg-x').onclick = () => dlg.close();
  const tap = (sel, fn) => { const b = dlg.querySelector(sel); if (b) b.onclick = fn; };
  tap('.hg-how', () => { show(true); dlg.scrollTop = 0; });
  tap('.hg-ok', () => dlg.close());
  tap('.hg-one', async () => { const ask = install.ask; install.ask = null; try { await ask.prompt(); const { outcome } = await ask.userChoice; if (outcome === 'accepted') { save('off'); draw(); dlg.close(); return; } } catch { /* 瀏覽器不給裝，照步驟做 */ } show(true); });
  if (!dlg.open) { save(read() || 'seen'); dlg.showModal(); }
  dlg.focus({ preventScroll: true }); // 游標停在視窗上，✕ 才不會一打開就框紅線
}
function draw() { bar.hidden = !on || read() === 'off'; entry.hidden = !on; }

// 第一次：等見面禮、每日禮包、說明牌都關了，畫面安靜 1.5 秒，才自動打開
function first() {
  let quiet = 0;
  const timer = setInterval(() => {
    if (!on || read()) { clearInterval(timer); return; }
    const busy = document.hidden || document.querySelector('dialog[open]') || document.body.matches('.is-music, .sheet-ready') || document.activeElement?.matches('input, textarea');
    quiet = busy ? 0 : quiet + 1;
    if (quiet >= 4) { clearInterval(timer); show(false); }
  }, 400);
}

document.querySelector('.mode-row').after(bar);
document.getElementById('acct-gift').after(entry);
document.body.append(dlg);
bar.querySelector('.hg-open').onclick = () => show(false);
bar.querySelector('.hg-x').onclick = () => { save('off'); draw(); };
entry.onclick = () => { document.getElementById('acct-dlg').close(); show(false); };
{
  let downOut = false;
  const outside = (e) => {
    if (e.target !== dlg) return false;
    const r = dlg.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  dlg.addEventListener('pointerdown', (e) => { downOut = e.button === 0 && outside(e); });
  dlg.addEventListener('pointercancel', () => { downOut = false; });
  dlg.addEventListener('close', () => { downOut = false; });
  dlg.addEventListener('click', (e) => {
    const ok = downOut && outside(e);
    downOut = false;
    if (ok) dlg.close();
  });
}
window.addEventListener('appinstalled', () => { save('off'); draw(); });

/** logged＝登入了沒；asked＝{ ask }，Android 的 Chrome 給的「一鍵安裝」；fonts＝向 Google Fonts 補字（這裡才用到的字，不放進大家都要下載的字型檔） */
export function homeGuide(logged, asked, fonts) {
  if (logged && !on) fonts(WORDS, WORDS);
  on = logged; install = asked;
  draw();
  if (on && !read()) first();
}
