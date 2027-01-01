import { parseTools, mergeTool, formatSize, fileUrl } from './tools-core.js?v=55b0d31b';
import { ALL, HEAVY } from './font-chars.js?v=902a8255';
import { initAccount, accountMode, myAccount, playUrl, bindBackdropClose } from './account.js?v=293b8502';
import { guardBack } from './nf-ui.js?v=f53eae1a';
import { away, onAway } from './shop-audio.js?v=07f922b6';
import { initChat, chatMode, setManage } from './chat.js?v=39c56ca1';

const $ = (id) => document.getElementById(id);
const SVG = 'http://www.w3.org/2000/svg';
const phone = window.matchMedia('(max-width: 720px)');
const MAX_BALLS = 8, MIN_SLOTS = 8, NEW_DAYS = 14;
let tools = [], selected = -1, lastFocus = null; // selected 是 -1：沒有選工具，右邊顯示介紹
let pub = [], priv = [], games = [], mode = 'tools'; // 公開工具、私人軟體、遊戲區、目前分區
const listing = { tools: 'loading', games: 'loading' };
let baseTools = [], releaseInfo = {}, liveInfo = {};
let privateUnlocked = false, musicUnlocked = false; // 密碼解鎖狀態與隱藏音樂區權限

// 私人數據、大廳管理與音樂區：解鎖或管理員點按時才載入，一般訪客進首頁不下載
let statsMod = null, statsLoad = null;
function loadStatsMod() {
  if (statsMod) return Promise.resolve(statsMod);
  statsLoad ||= import('./private-stats.js?v=873636b6').then((m) => {
    statsMod = m;
    m.setStatsUnlocked(privateUnlocked);
    return m;
  }, (e) => { statsLoad = null; throw e; });
  return statsLoad;
}
function syncStatsUnlocked(unlocked) {
  const btn = $('stats-toggle');
  if (btn) btn.hidden = !unlocked;
  setManage(unlocked);
  if (statsMod) statsMod.setStatsUnlocked(unlocked);
  else if (unlocked) void loadStatsMod().catch(() => {});
  if (!unlocked) chatAdminMod?.setChatAdmin(false);
}
let chatAdminMod = null, chatAdminLoad = null;
function loadChatAdminMod() {
  if (chatAdminMod) return Promise.resolve(chatAdminMod);
  chatAdminLoad ||= import('./chat-admin.js?v=16d4ce07').then((m) => {
    chatAdminMod = m;
    return m;
  }, (e) => { chatAdminLoad = null; throw e; });
  return chatAdminLoad;
}
let musicMod = null, musicLoad = null;
let syncBack = () => {};
function loadMusicMod() {
  if (musicMod) return Promise.resolve(musicMod);
  musicLoad ||= import('./music.js?v=7cf9db5e').then((m) => {
    m.initMusic({
      onCount: (n) => { if ($('cnt-music')) $('cnt-music').textContent = pad(n); },
      onOpenMusic: () => switchMode('music'),
      onBackLayerChange: () => syncBack(),
      onAuthExpired: () => {
        const isMusicInUse = mode === 'music' || location.hash === '#music' || !$('mini-player').hidden;
        returnToMusic = isMusicInUse;
        remember(false);
        setPrivate([], false);
        if (isMusicInUse) {
          showDialog();
          $('unlock-err').textContent = '音樂區驗證已過期，請重新輸入密碼';
        }
      },
    });
    musicMod = m;
    m.setMusicUnlocked(musicUnlocked);
    m.setMusicActive(mode === 'music');
    return m;
  }, (e) => { musicLoad = null; throw e; });
  return musicLoad;
}
function syncMusicUnlocked(unlocked) {
  if (musicMod) musicMod.setMusicUnlocked(unlocked);
  else if (unlocked) void loadMusicMod().catch(() => {});
}
function syncMusicActive(active) {
  if (musicMod) musicMod.setMusicActive(active);
  else if (active && musicUnlocked) void loadMusicMod().catch(() => {});
}

// 標誌螢幕裡的像素扳手
const WRENCH = ['......##..', '.....##...', '.....##..#', '.....##.##', '.....#####', '....#####.', '...####...', '..###.....', '.###......', '.##.......'];
const wrench = $('wrench');
WRENCH.forEach((row, y) => [...row].forEach((c, x) => {
  if (c !== '#') return;
  const r = document.createElementNS(SVG, 'rect');
  r.setAttribute('x', 47.5 + x * 2.5); r.setAttribute('y', 61 + y * 2.5);
  r.setAttribute('width', 2.6); r.setAttribute('height', 2.6);
  wrench.append(r);
}));

function el(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}
// 名稱有「 - 」時，固定在「-」前面換行，不會斷在字中間
function setName(e, name) {
  const i = name.indexOf(' - ');
  if (i < 0) { e.textContent = name; return e; }
  e.replaceChildren(el('span', 'nm', name.slice(0, i)), ' ', el('span', 'nm', name.slice(i + 1)));
  return e;
}
function ballSvg(symbol, color, className) {
  const s = document.createElementNS(SVG, 'svg'), u = document.createElementNS(SVG, 'use');
  u.setAttribute('href', '#' + symbol);
  s.setAttribute('aria-hidden', 'true');
  if (className) s.setAttribute('class', className);
  if (color) s.style.color = color;
  s.append(u);
  return s;
}
const touchOnly = window.matchMedia('(hover: none)');
const fromHome = () => navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches; // 從主畫面的圖示打開的
// PC 下載（橘紅）、網頁版（藍）與遊戲（紫）的差別：圖示、文字、顏色都不同
const KIND = {
  '下載': { key: 'download', tag: 'PC 下載', long: 'PC 版', go: '下載 PC 版' },
  '網頁': { key: 'web', tag: '網頁版', long: '網頁版', go: '開啟網頁版' },
  '遊戲': { key: 'game', tag: '線上遊玩', long: '線上遊戲', go: '開始遊玩' },
};
const kindOf = (t) => KIND[t.type];
const pad = (n) => String(n).padStart(2, '0');
function isNew(date) {
  const age = (Date.now() - new Date(date + 'T00:00:00+08:00').getTime()) / 864e5;
  return age >= 0 && age < NEW_DAYS;
}

function drawCount() {
  const box = $('balls');
  box.replaceChildren();
  const many = tools.length > MAX_BALLS;
  const shown = many ? tools.slice(0, 1) : tools;
  shown.forEach((t, i) => {
    const b = el('button', 'ball');
    b.type = 'button';
    b.setAttribute('aria-label', t.name);
    b.title = t.name;
    b.style.setProperty('--i', i);
    b.append(ballSvg('ball', t.colorValue));
    b.onclick = () => select(i, true);
    b.onmouseenter = () => light(i, true);
    b.onmouseleave = () => light(i, false);
    box.append(b);
  });
  if (!many && tools.length < 6) for (let i = tools.length; i < 6; i++) {
    const s = el('span', 'ball');
    s.style.setProperty('--i', i);
    s.append(ballSvg('ball-empty'));
    box.append(s);
  }
  $('num').textContent = 'x' + pad(tools.length);
  $('count').setAttribute('aria-label', '已收納 ' + tools.length + (mode === 'games' ? ' 款遊戲' : ' 件工具'));
  $('count').setAttribute('role', 'group');
}

function drawRack() {
  const rack = $('rack');
  rack.replaceChildren();
  if (mode !== 'music' && !tools.length && listing[mode] !== 'ready') {
    const label = mode === 'games' ? '遊戲' : '工具';
    const failed = listing[mode] === 'error';
    const message = el('div', 'error', failed ? `${label}清單讀不到，請稍後重試。` : `正在讀取${label}清單…`);
    message.setAttribute('role', 'status');
    if (failed) {
      const retry = el('button', '', '重新讀取');
      retry.type = 'button';
      retry.onclick = () => loadListing(mode);
      message.append(el('br'), retry);
    }
    rack.append(message);
    return;
  }
  tools.forEach((t, i) => {
    const kind = kindOf(t);
    const b = el('button', 'slot kind-' + kind.key);
    b.type = 'button';
    b.id = 'slot-' + t.id;
    b.toggleAttribute('data-private-content', Boolean(t.private));
    b.setAttribute('aria-pressed', 'false');
    b.append(el('span', 'slot-no', pad(i + 1)), ballSvg('ball', t.colorValue, 'slot-ball'));
    const src = t.iconUrl || (t.icon ? 'icons/' + t.icon : '');
    if (src) { const img = el('img'); img.src = src; img.alt = ''; img.width = 72; img.height = 72; img.decoding = 'async'; b.append(img); }
    b.append(setName(el('span', 'slot-name'), t.name));
    const strip = el('span', 'slot-kind');
    strip.append(ballSvg('k-' + kind.key), el('span', '', kind.tag));
    b.append(strip);
    if (t.date && isNew(t.date)) b.append(el('span', 'slot-new', 'NEW'));
    if (t.private) { const lock = el('span', 'slot-lock'); lock.append(ballSvg('k-lock'), el('span', 'sr', '私人')); b.append(lock); }
    b.onclick = () => select(i, true);
    b.onmouseenter = () => light(i, true);
    b.onmouseleave = () => light(i, false);
    b.onkeydown = (e) => moveFocus(e, i);
    rack.append(b);
  });
  // 空格補滿到整排；手機一排 2 格、最少 2 排，電腦一排 4 格、最少 2 排
  const cols = phone.matches ? 2 : 4;
  const total = Math.max(cols * 2, Math.ceil(tools.length / cols) * cols);
  for (let i = tools.length; i < total; i++) { const s = el('div', 'slot-empty'); s.setAttribute('aria-hidden', 'true'); rack.append(s); }
  drawZone();
}

// 遊戲區關閉中（主意大師 2026-12-23 選 A）：遊戲卡片變灰、中間一個大叉叉，點不進去；登入、金幣、禮包、商店照常
let zoneClosed = false;
const ZONE_X = '<svg viewBox="0 0 120 120" aria-hidden="true"><g transform="rotate(45 60 60)" stroke="#211D18" stroke-width="5" stroke-linejoin="round"><path d="M46 6h28v40h40v28H74v40H46V74H6V46h40z" fill="#E0401C"/></g><g transform="rotate(45 60 60)"><path d="M50 10h8v40H50z M10 50h40v7H10z" fill="#FF7A55"/></g></svg>';
function drawZone() {
  const on = zoneClosed && mode === 'games' && tools.length > 0, rack = $('rack');
  rack.classList.toggle('shut', on);
  $('balls').inert = on;
  for (const e of rack.querySelectorAll('.slot')) e.inert = on;
  rack.querySelector('.zone-x')?.remove();
  if (!on) return;
  if (document.body.classList.contains('sheet-ready')) closeSheet(); else deselect();
  const sign = el('div', 'zone-x');
  sign.setAttribute('role', 'status');
  sign.style.gridRow = `1 / ${Math.ceil(tools.length / (phone.matches ? 2 : 4)) + 1}`;
  sign.innerHTML = ZONE_X + '<b>目前關閉中</b>';
  rack.append(sign);
}
document.addEventListener('nf-zone', (e) => { zoneClosed = e.detail; drawZone(); });

// 滑鼠移到球或格子上，兩邊一起亮
function light(i, on) {
  if (touchOnly.matches) return; // 手機沒有滑鼠，點過不要留下黑框
  $('balls').children[i]?.classList.toggle('lit', on && tools.length <= MAX_BALLS);
  $('rack').children[i]?.classList.toggle('lit', on);
}
// 方向鍵切換格子
function moveFocus(e, i) {
  const cols = getComputedStyle($('rack')).gridTemplateColumns.split(' ').length;
  const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols, ArrowUp: -cols }[e.key];
  if (!step) return;
  const next = i + step;
  if (next < 0 || next >= tools.length) return;
  e.preventDefault();
  $('rack').children[next].focus();
  if (!phone.matches) select(next, false);
}

function showPanel() {
  document.body.classList.toggle('has-tool', selected >= 0);
  if (selected >= 0) fillPanel(tools[selected]);
}
function fillPanel(t) {
  const panel = $('panel');
  panel.toggleAttribute('data-private-content', Boolean(t.private));
  const src = t.iconUrl || (t.icon ? 'icons/' + t.icon : '');
  $('p-icon').hidden = !src;
  if (src) $('p-icon').src = src;
  $('p-film').hidden = !t.film; panel.classList.toggle('has-film', Boolean(t.film)); // 宣傳短片：圖打開說明牌才抓，影片按了才抓
  if (t.film) { $('p-film-img').src = `promo/${t.film}.webp`; $('p-film-t').textContent = '看短片　' + (t.filmLen || ''); }
  const kind = kindOf(t);
  panel.classList.toggle('kind-web', kind.key === 'web');
  panel.classList.toggle('kind-download', kind.key === 'download');
  panel.classList.toggle('kind-game', kind.key === 'game');
  $('p-type').replaceChildren(ballSvg('k-' + kind.key), el('span', '', kind.long));
  setName($('p-name'), t.name);
  $('p-desc').textContent = t.desc || '';
  const spec = $('spec');
  spec.replaceChildren();
  [['適用', t.platform, ''], ['人數', t.players, ''], ['下載', t.private && '私人（需要密碼）', ''], ['版本', t.version, 'm'], ['大小', formatSize(t.size), 'm'], ['更新日期', t.date && t.date.replaceAll('-', '/'), 'm']].forEach(([k, v, c]) => {
    if (!v) return;
    const row = el('div');
    row.append(el('dt', '', k), el('dd', c, v));
    spec.append(row);
  });
  const go = $('go');
  if (t.url) {
    const play = playUrl(t);
    go.href = play || t.url;
    go.replaceChildren(ballSvg('k-' + kind.key), el('span', '', t.goLabel || kind.go));
    // 遊戲在手機、平板、從主畫面打開的：同一頁開，開新分頁會跑出上下條；電腦照樣開新分頁
    if ((t.type === '網頁' || t.type === '遊戲') && !(play && (touchOnly.matches || fromHome()))) go.target = '_blank'; else go.removeAttribute('target');
    go.rel = 'noopener';
  } else {
    go.removeAttribute('href');
    go.removeAttribute('target');
    go.textContent = '還沒開放下載';
  }
  const extra = $('go-extra');
  if (extra) {
    if (t.extraUrl) {
      extra.hidden = false;
      extra.href = t.extraUrl;
      extra.rel = 'noopener';
      const web = t.extraType === '網頁';
      if (web) extra.target = '_blank'; else extra.removeAttribute('target');
      extra.replaceChildren(ballSvg(t.extraIcon === '搖桿' ? 'k-gamepad' : web ? 'k-web' : 'k-download'), el('span', '', t.extraLabel || (web ? '打開網頁' : '下載檔案')));
    } else {
      extra.hidden = true;
      extra.removeAttribute('href');
      extra.removeAttribute('target');
    }
  }
  // 用手機或平板看 PC 軟體時，提醒不能安裝
  $('pc-note').hidden = !(kind.key === 'download' && (phone.matches || touchOnly.matches));
  // 下載的工具都附上「跳警告怎麼辦」說明（使用者 2026-12-18 選 A）
  $('dl-help').hidden = !(kind.key === 'download' && t.url);
  // 電腦版換內容時淡入；手機由說明牌自己滑出
  if (!phone.matches) for (const e of [panel.querySelector('.p-head'), $('p-desc'), spec]) e.animate?.([{ transform: 'translateY(6px)', opacity: 0.2 }, { transform: 'none', opacity: 1 }], { duration: 220, easing: 'ease' });
}

function select(i, byUser) {
  if (i >= 0 && zoneClosed && mode === 'games') return;
  selected = i;
  [...$('rack').children].forEach((c, j) => { if (c.matches('.slot')) c.setAttribute('aria-pressed', String(j === i)); });
  showPanel();
  if (!byUser) return;
  setHash('#' + tools[i].id);
  if (phone.matches) openSheet();
}

// 不選任何工具，回到介紹
function deselect() {
  if (selected < 0) return;
  select(-1, false);
  setHash(mode === 'games' ? '#games' : mode === 'music' ? '#music' : location.pathname + location.search, true);
}
let hashTimer = 0;
function setHash(url, immediate = false) {
  // 手機等動畫結束再改網址，滑動比較順
  clearTimeout(hashTimer);
  const run = () => { try { history.replaceState(history.state, '', url); } catch { /* 預覽環境不支援時略過 */ } };
  if (phone.matches && !immediate) hashTimer = setTimeout(run, 400); else run();
}

// 手機的說明牌：先把內容準備好（sheet-ready），下一格再滑出（sheet-open），動畫才不會卡
const sheetPanel = $('panel'), veil = $('veil'), SLIDE = 320;
const frame = () => new Promise((r) => requestAnimationFrame(r));
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
let sheetTurn = 0; // 每次開關加一，中途反悔時舊的動作就失效
function lockPage(on) {
  [$('top'), $('mode-bar'), $('player'), $('hg-bar'), $('ch-bar'), $('rack'), $('intro'), $('intro-games')].forEach((e) => { if (e) e.inert = on; });
  sheetPanel.inert = phone.matches && !on; // 手機關著時先放在畫面外備好，但不能操作
  if (on) { sheetPanel.setAttribute('role', 'dialog'); sheetPanel.setAttribute('aria-modal', 'true'); } else { sheetPanel.removeAttribute('role'); sheetPanel.removeAttribute('aria-modal'); }
}
async function openSheet() {
  const turn = ++sheetTurn;
  lastFocus = document.activeElement;
  document.body.classList.add('sheet-ready');
  sheetPanel.scrollTop = 0;
  lockPage(true);
  await Promise.race([Promise.resolve($('p-icon').decode?.()).catch(() => {}), pause(80)]);
  await frame();
  await frame();
  if (turn !== sheetTurn) return;
  document.body.classList.add('sheet-open');
  await pause(SLIDE);
  if (turn === sheetTurn) $('close').focus({ preventScroll: true });
}
function closeSheet() {
  if (!document.body.classList.contains('sheet-ready')) return;
  const turn = ++sheetTurn;
  document.body.classList.remove('sheet-open', 'dragging');
  sheetPanel.style.transform = '';
  lockPage(false);
  lastFocus?.focus?.({ preventScroll: true });
  deselect();
  setTimeout(() => { if (turn === sheetTurn) document.body.classList.remove('sheet-ready'); }, SLIDE);
}
$('close').onclick = closeSheet;
veil.onclick = closeSheet;

// 往下拉關閉說明牌；打開時後面的畫面不跟著動
let drag = null;
sheetPanel.addEventListener('touchstart', (e) => {
  const ok = phone.matches && e.touches.length === 1 && document.body.classList.contains('sheet-open');
  drag = ok ? { y: e.touches[0].clientY, dy: 0, lastY: e.touches[0].clientY, lastT: e.timeStamp, speed: 0, atTop: sheetPanel.scrollTop <= 0, scrolls: sheetPanel.scrollHeight > sheetPanel.clientHeight + 1, height: sheetPanel.clientHeight } : null;
}, { passive: true });
sheetPanel.addEventListener('touchmove', (e) => {
  if (!drag) return;
  const y = e.touches[0].clientY, dy = y - drag.y;
  // 內容可以捲動時，往上滑或還沒捲到頂，交給一般捲動
  if (!drag.on && drag.scrolls && (dy < 0 || !drag.atTop)) { drag = null; return; }
  if (e.cancelable) e.preventDefault();
  if (dy > 0 && e.timeStamp > drag.lastT) drag.speed = (y - drag.lastY) / (e.timeStamp - drag.lastT);
  drag.lastY = y; drag.lastT = e.timeStamp; drag.dy = Math.max(0, dy);
  if (!drag.on && drag.dy > 4) { drag.on = true; document.body.classList.add('dragging'); }
  if (drag.on && !drag.raf) drag.raf = requestAnimationFrame(() => { if (drag) { drag.raf = 0; sheetPanel.style.transform = 'translateY(' + drag.dy + 'px)'; } });
}, { passive: false });
function endDrag(e) {
  const d = drag;
  drag = null;
  if (!d?.on) return;
  cancelAnimationFrame(d.raf);
  const far = d.dy > Math.min(140, d.height * 0.3), flick = d.speed > 0.5 && d.dy > 30;
  if (e.type === 'touchend' && (far || flick)) { closeSheet(); return; }
  document.body.classList.remove('dragging');
  sheetPanel.style.transform = '';
}
sheetPanel.addEventListener('touchend', endDrag);
sheetPanel.addEventListener('touchcancel', endDrag);
veil.addEventListener('touchmove', (e) => { if (e.cancelable) e.preventDefault(); }, { passive: false });

// 宣傳短片：滿版播放、有聲音，播完停在片名。官網主機不能分段給影片，蘋果的瀏覽器要整支抓好才能播，其他的邊抓邊播
const film = $('film'), filmV = $('film-v'), filmSaved = new Map(), APPLE = navigator.vendor.startsWith('Apple');
let filmTurn = 0;
const filmPlay = () => filmV.play().then(() => { $('film-play').hidden = true; }, (e) => { if (e.name === 'NotAllowedError') { film.classList.remove('is-load'); $('film-play').hidden = false; } });
async function filmWhole(src, turn) {
  try {
    if (!filmSaved.has(src)) {
      const r = await fetch(src), all = Number(r.headers.get('content-length')) || 0, reader = r.body.getReader(), parts = []; let got = 0;
      if (!r.ok) throw new Error('短片 ' + r.status);
      for (;;) { const { done, value } = await reader.read(); if (turn !== filmTurn) { reader.cancel(); return; } if (done) break; parts.push(value); got += value.length; if (all) $('film-load').style.setProperty('--p', Math.min(100, got / all * 100) + '%'); }
      filmSaved.set(src, URL.createObjectURL(new Blob(parts, { type: 'video/mp4' })));
    }
    if (turn === filmTurn) { filmV.src = filmSaved.get(src); filmPlay(); }
  } catch { if (turn === filmTurn) film.close(); }
}
$('p-film').onclick = () => {
  const src = `promo/${tools[selected]?.film}.mp4`, turn = ++filmTurn;
  musicMod?.pauseMusic(); film.classList.add('is-load'); $('film-go').hidden = $('film-play').hidden = true; $('film-load').style.setProperty('--p', '0%');
  film.showModal();
  filmV.play().catch(() => {}); // 趁手指按下去這一刻先要到「可以出聲」，影片抓好才播得出來
  if (APPLE || filmSaved.has(src)) filmWhole(src, turn);
  else { filmV.onerror = () => { filmV.onerror = null; if (turn === filmTurn) filmWhole(src, turn); }; filmV.src = src; filmPlay(); }
};
filmV.onplaying = () => film.classList.remove('is-load');
filmV.onwaiting = () => film.classList.add('is-load');
filmV.onended = () => { $('film-go').hidden = false; };
filmV.onclick = $('film-play').onclick = () => { if (filmV.ended) return; if (filmV.paused) filmPlay(); else { filmV.pause(); $('film-play').hidden = false; } };
$('film-x').onclick = () => film.close();
$('film-go').onclick = () => { film.close(); $('go').click(); };
film.onclose = () => { filmTurn++; filmV.onerror = null; filmV.pause(); filmV.removeAttribute('src'); filmV.load(); };
onAway(() => { if (away() && film.open && !filmV.paused) { filmV.pause(); $('film-play').hidden = false; } }); // 手機鎖屏、切走就停

// 登入或登出後，換掉正在看的遊戲的「開始遊玩」連結
document.addEventListener('nf-account', () => { if (mode === 'games' && selected >= 0) fillPanel(tools[selected]); });

// 登入了、又是用手機或平板的瀏覽器打開的：教他加到主畫面，遊戲才會全螢幕（home-guide.js，只有這種人才下載）
const onPhone = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) || (touchOnly.matches && navigator.maxTouchPoints > 1);
const install = { ask: null }; // Android 的 Chrome 給的「一鍵安裝」，留給導覽用
let homeGuide = null;
if (onPhone && !fromHome()) {
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); install.ask = e; });
  document.addEventListener('nf-account', async () => {
    const logged = () => Boolean(myAccount()?.logged);
    if (!homeGuide && !logged()) return;
    homeGuide ||= (await import('./home-guide.js?v=6fa805cb')).homeGuide;
    homeGuide(logged(), install, askFonts);
  });
}

// 小人只在看得到的時候動
if ('IntersectionObserver' in window) for (const art of [$('art'), $('art-games')]) if (art) new IntersectionObserver(([e]) => art.classList.toggle('still', e.intersectionRatio < 0.5), { threshold: [0, 0.5] }).observe(art);

document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !document.querySelector('dialog[open]')) { closeSheet(); deselect(); } });
phone.addEventListener('change', () => { closeSheet(); drawRack(); if (phone.matches) deselect(); else showPanel(); lockPage(false); });
$('home').onclick = (e) => {
  e.preventDefault();
  closeSheet();
  if (mode !== 'tools') switchMode('tools', { updateHash: true });
  else deselect();
  window.scrollTo({ top: 0, behavior: 'smooth' });
};

// 點空白處取消選取；拖曳選字、捲動、點捲軸都不算
let down = null;
const isBlank = (e) => e.target instanceof Element && !e.target.closest('.slot, .panel, .music-zone, .mini-player, button, a, summary, dialog') && e.clientX < document.documentElement.clientWidth;
document.addEventListener('pointerdown', (e) => { down = e.button === 0 && isBlank(e) ? { x: e.clientX, y: e.clientY } : null; });
document.addEventListener('pointercancel', () => { down = null; });
document.addEventListener('pointerup', (e) => {
  if (down && !phone.matches && isBlank(e) && Math.hypot(e.clientX - down.x, e.clientY - down.y) < 10) deselect();
  down = null;
});

// 字型檔只帶用到的字；出現新字（改文字、新版更新內容）時再向 Google Fonts 補齊
const asked = new Set();
const PRIVATE_FONT_SEL = '#music-zone, #mini-player, #private-bar, [data-private-content], script, style, svg';
function collectPublicText(root) {
  let out = '';
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    if (node.nodeType === 3) { out += node.nodeValue; continue; }
    if (node.nodeType !== 1 || node.matches(PRIVATE_FONT_SEL)) continue;
    for (let c = node.lastChild; c; c = c.previousSibling) stack.push(c);
  }
  return out;
}
function loadMissingFonts() {
  const allItems = [...pub, ...games];
  const text = collectPublicText(document.body) + JSON.stringify(allItems);
  askFonts(text, allItems.map((t) => t.name).join('') + $('intro-title').textContent + ($('intro-games-title')?.textContent || ''));
}
function askFonts(text, heads) {
  const want = (t, have) => [...new Set(t)].filter((c) => c > '\u007f' && /\S/.test(c) && !have.includes(c));
  for (const [weights, chars] of [['400;500', want(text, ALL)], ['900', want(heads, HEAVY)]]) {
    const fresh = chars.filter((c) => !asked.has(weights + c)).slice(0, 400);
    if (!fresh.length) continue;
    fresh.forEach((c) => asked.add(weights + c));
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = 'https://fonts.googleapis.com/css2?family=Noto+Sans+TC:wght@' + weights + '&display=swap&text=' + encodeURIComponent(fresh.join(''));
    document.head.append(link);
  }
}

// 私人下載：輸入密碼後，私人軟體接在公開工具後面。是否解鎖由伺服器的 Cookie 決定，這裡只記「上次有解鎖」，免得每個人都多問一次
const FLAG = 'nf-private', dialog = $('unlock');
let returnToMusic = false;
let privateRevision = 0;
function remembered() { try { return localStorage.getItem(FLAG) === '1'; } catch { return false; } }
function remember(on) { try { if (on) localStorage.setItem(FLAG, '1'); else localStorage.removeItem(FLAG); } catch { /* 無痕模式 */ } }
async function privateApi(path, body) {
  try {
    const r = await fetch('/api/private/' + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' });
    return { status: r.status, data: await r.json().catch(() => ({})) };
  } catch { return { status: 0, data: {} }; }
}
// 遊戲區那一頁兩指、連點不放大（主意大師 2026-12-30）；工具箱、音樂區照舊可以放大看小字。在別頁放大了才切過來的，先讓他縮得回去再鎖
const noPinch = (e) => { if (e.cancelable && (e.type !== 'touchmove' || e.touches.length > 1)) e.preventDefault(); };
let zoomLocked = false;
function lockZoom() {
  const on = mode === 'games' && (window.visualViewport?.scale ?? 1) < 1.02;
  if (on === zoomLocked) return;
  zoomLocked = on;
  document.body.classList.toggle('no-zoom', on);
  for (const type of ['gesturestart', 'gesturechange', 'touchmove']) document[on ? 'addEventListener' : 'removeEventListener'](type, noPinch, { passive: false });
}
window.visualViewport?.addEventListener('resize', lockZoom);
function updateModeUI() {
  lockZoom();
  document.body.classList.toggle('is-games', mode === 'games');
  document.body.classList.toggle('is-music', mode === 'music');
  document.body.classList.toggle('has-music-tab', musicUnlocked);
  $('tab-tools')?.setAttribute('aria-selected', String(mode === 'tools'));
  $('tab-games')?.setAttribute('aria-selected', String(mode === 'games'));
  const privateBar = $('private-bar');
  if (privateBar) privateBar.hidden = !musicUnlocked;
  const tabMusic = $('tab-music');
  if (tabMusic) {
    tabMusic.hidden = !musicUnlocked;
    tabMusic.setAttribute('aria-selected', String(mode === 'music'));
  }
  $('rack')?.setAttribute('aria-label', mode === 'games' ? '遊戲欄位' : '工具欄位');
  if ($('cnt-tools')) $('cnt-tools').textContent = pad(pub.length + priv.length);
  if ($('cnt-games')) $('cnt-games').textContent = pad(games.length);
  accountMode(mode === 'games'); // 遊戲區的金幣、禮包、救濟金
  syncMusicActive(mode === 'music');
  chatMode(mode === 'games');
}
function switchMode(next, { keepId = '', updateHash = true } = {}) {
  const target = next === 'music' && musicUnlocked
    ? 'music'
    : next === 'games'
      ? 'games'
      : 'tools';
  closeSheet();
  mode = target;
  if (mode === 'music') {
    selected = -1;
    showPanel();
    updateModeUI();
    if (!document.body.classList.contains('sheet-ready')) lockPage(false);
    if (updateHash) setHash('#music', true);
    syncBack();
    return;
  }
  tools = mode === 'games' ? games : [...pub, ...priv];
  $('panel').hidden = !tools.length && listing[mode] !== 'ready';
  selected = -1;
  updateModeUI();
  redraw(keepId);
  if (!document.body.classList.contains('sheet-ready')) lockPage(false);
  if (updateHash && !keepId) setHash(mode === 'games' ? '#games' : location.pathname + location.search, true);
  syncBack();
}
$('tab-tools')?.addEventListener('click', () => switchMode('tools'));
$('tab-games')?.addEventListener('click', () => switchMode('games'));
$('tab-music')?.addEventListener('click', () => switchMode('music'));
$('mode-bar')?.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
    const visible = ['tools', 'games', 'music'].filter((m) => {
      const btn = $('tab-' + m);
      return btn && !btn.hidden;
    });
    if (visible.length < 2) return;
    e.preventDefault();
    const cur = Math.max(0, visible.indexOf(mode));
    const dir = e.key === 'ArrowRight' ? 1 : -1;
    const next = visible[(cur + dir + visible.length) % visible.length];
    switchMode(next);
    $('tab-' + next)?.focus();
  }
});

function setPrivate(list, fromLink, { unlocked = false, music = false } = {}) {
  privateRevision++;
  const ids = new Set(pub.map((t) => t.id));
  const keep = selected >= 0 ? tools[selected]?.id : location.hash.slice(1);
  priv = (Array.isArray(list) ? list : []).filter((t) => t && t.id && t.name && !ids.has(t.id)).map((t) => ({ ...t, type: t.type === '網頁' ? '網頁' : '下載', private: true }));
  privateUnlocked = Boolean(unlocked || priv.length > 0 || music);
  syncStatsUnlocked(privateUnlocked);
  musicUnlocked = Boolean(music);
  $('lock').classList.toggle('open', privateUnlocked);
  $('lock').querySelector('use').setAttribute('href', privateUnlocked ? '#k-unlock' : '#k-lock');
  syncMusicUnlocked(musicUnlocked);
  if (!musicUnlocked && mode === 'music') {
    tools = [...pub, ...priv];
    switchMode('tools', { updateHash: true });
    loadMissingFonts();
    return;
  }
  if (fromLink && keep === 'music' && musicUnlocked) {
    switchMode('music', { updateHash: false });
    loadMissingFonts();
    return;
  }
  const hitPriv = priv.some((t) => t.id === keep);
  if ((mode === 'games' || mode === 'music') && !(fromLink && hitPriv)) { updateModeUI(); loadMissingFonts(); return; }
  if (fromLink && hitPriv) mode = 'tools';
  tools = [...pub, ...priv];
  $('panel').hidden = !tools.length && listing.tools !== 'ready';
  updateModeUI();
  drawCount();
  drawRack();
  const i = tools.findIndex((t) => t.id === keep);
  select(i, false);
  // 網址指定的是私人軟體時，手機和公開工具一樣直接打開說明牌
  if (i >= 0 && fromLink && phone.matches) openSheet();
  loadMissingFonts();
}
async function loadPrivate() {
  if (!remembered()) return;
  const revision = privateRevision;
  const { status, data } = await privateApi('list');
  if (revision !== privateRevision) return;
  if (status === 200) setPrivate(data.tools, selected < 0, { unlocked: data.unlocked ?? true, music: Boolean(data.music) });
  else if (status === 401) { remember(false); syncStatsUnlocked(false); }
  else {
    const session = await privateApi('session');
    if (revision === privateRevision) syncStatsUnlocked(session.status === 200 && session.data.unlocked === true);
  }
}
const ERRORS = { 0: '連不上網站，請檢查網路後再試', 401: '密碼不對，請再試一次', 429: '打錯太多次了，請 10 分鐘後再試', 503: '私人下載還沒設定好' };
function showDialog() {
  const open = privateUnlocked;
  $('unlock-ask').hidden = open;
  $('unlock-done').hidden = !open;
  $('unlock-ok').textContent = open ? '鎖上' : '解鎖';
  $('unlock-cancel').textContent = open ? '關閉' : '取消';
  $('unlock-err').textContent = '';
  $('unlock-pw').value = '';
  $('unlock-ok').disabled = false;
  if (!dialog.open) dialog.showModal();
  if (!open) $('unlock-pw').focus();
}
$('lock').onclick = showDialog;
$('unlock-cancel').onclick = () => dialog.close();

// 下載說明視窗：點「下載時跳出警告？看這裡」打開；按「我知道了」、×、視窗外面或 Esc 關閉
const dlDlg = $('dl-dlg');
$('dl-help').onclick = () => dlDlg.showModal();
$('dl-x').onclick = $('dl-ok').onclick = () => dlDlg.close();
bindBackdropClose(dlDlg);
bindBackdropClose(dialog);
$('stats-toggle')?.addEventListener('click', () => {
  if ($('stats-toggle').hidden) return;
  void loadStatsMod().then((m) => m.toggleStatsPanel()).catch(() => {});
});
$('unlock-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('unlock-ok');
  if (btn.disabled) return;
  if (privateUnlocked) { // 已解鎖：鎖上
    btn.disabled = true;
    await privateApi('logout', {});
    remember(false);
    setPrivate([], false, { unlocked: false, music: false });
    dialog.close();
    return;
  }
  const password = $('unlock-pw').value;
  if (!password) { $('unlock-err').textContent = '請輸入密碼'; $('unlock-pw').focus(); return; }
  btn.disabled = true;
  btn.textContent = '確認中…';
  const { status, data } = await privateApi('login', { password });
  btn.disabled = false;
  btn.textContent = '解鎖';
  if (status === 200) {
    remember(true);
    setPrivate(data.tools, false, { unlocked: data.unlocked ?? true, music: Boolean(data.music) });
    dialog.close();
    if (returnToMusic && musicUnlocked) switchMode('music');
    returnToMusic = false;
    if (!priv.length) { $('unlock-err').textContent = ''; }
    return;
  }
  $('unlock-err').textContent = ERRORS[status] || '出了點問題，請稍後再試';
  $('unlock-pw').select();
});

async function getJson(path) {
  try {
    const response = await fetch(path, { signal: AbortSignal.timeout(10000) });
    return response.ok ? await response.json() : {};
  } catch { return {}; }
}

function applyToolMetadata() {
  pub = baseTools.map((tool) => {
    const entry = tool.file && !tool.url ? { ...tool, url: fileUrl(tool.file) } : tool;
    return mergeTool(mergeTool(entry, releaseInfo[tool.release]), liveInfo[tool.id]);
  });
  if (mode === 'tools' && pub.length) {
    tools = [...pub, ...priv];
    showPanel();
  }
  loadMissingFonts();
}

async function loadListing(section) {
  if (listing[section] === 'error') {
    listing[section] = 'loading';
    if (mode === section) drawRack();
  }
  try {
    const response = await fetch(section + '.txt', { signal: AbortSignal.timeout(10000) });
    if (!response.ok) throw new Error(String(response.status));
    const items = parseTools(await response.text());
    if (!items.length) throw new Error('empty');
    listing[section] = 'ready';
    if (section === 'games') games = items;
    else {
      baseTools = items;
      applyToolMetadata();
    }
  } catch {
    listing[section] = 'error';
  }
  const hash = location.hash.slice(1);
  const isGameLink = section === 'games' && mode === 'tools' && selected < 0 && games.some((game) => game.id === hash);
  if (mode === section || isGameLink) {
    switchMode(section, { keepId: hash === section ? '' : hash, updateHash: false });
  } else {
    updateModeUI();
  }
  loadMissingFonts();
}
function redraw(keepId) {
  drawCount();
  drawRack();
  const i = tools.findIndex((t) => t.id === keepId);
  select(i, i >= 0); // 網址沒有指定工具時，先顯示介紹
}
async function start() {
  // 所有清單同時讀，不用一個等一個
  initChat();
  const manageBtn = $('ch-manage');
  if (manageBtn) manageBtn.onclick = () => { void loadChatAdminMod().then((m) => m.openChatAdmin()).catch(() => {}); };
  initAccount();
  const hash = location.hash.slice(1);
  switchMode(hash === 'games' ? 'games' : 'tools', { updateHash: false });
  loadListing('games');
  loadListing('tools');
  getJson('releases.json').then((data) => { releaseInfo = data || {}; if (baseTools.length) applyToolMetadata(); });
  getJson('/api/live').then((data) => { liveInfo = data || {}; if (baseTools.length) applyToolMetadata(); });
  // 手機先載說明牌用的字型，第一次點開時可立即滑出。
  if (phone.matches) setTimeout(() => {
    if (selected < 0 && tools[0]) fillPanel(tools[0]);
    document.fonts?.load?.('500 16px "NF Mono"');
    document.body.classList.add('sheet-warm');
  }, 600);
  loadPrivate();
}
syncBack = guardBack([
  { open: () => Boolean(musicMod?.hasMusicBackLayer?.()), back: () => musicMod?.closeMusicBackLayer?.() },
  { open: () => phone.matches && document.body.classList.contains('sheet-open'), back: () => $('close').click() },
]);
window.addEventListener('hashchange', () => {
  const h = location.hash.slice(1);
  if (h === 'music' && musicUnlocked) switchMode('music', { updateHash: false });
  else if (h === 'games' || games.some((g) => g.id === h)) switchMode('games', { keepId: h === 'games' ? '' : h, updateHash: false });
  else switchMode('tools', { keepId: h, updateHash: false });
});
start();
window.nfUp = true; // 跑到這裡才算開得起來（heal.js 會看）
