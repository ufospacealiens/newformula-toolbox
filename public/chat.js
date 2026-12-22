// 聊天大廳：遊戲區的小卡片（手機是一條細的）＋聊天視窗。一定要登入才能聊。
// 別人打的字一律用純文字放上去，不會變成連結或程式。幾秒幾句、禁言多久這些規則在伺服器那邊（私人儲存庫 newformula-chat）。
import { myAccount } from './account.js?v=b574bf22';
import { applyNameplateEl, avatarUrlOf, colorIndexOf, firstCharOf } from './nf-ui.js?v=e06a2894';

export const CHAT_HOST = 'newformula-chat.gametime-library-f5948618.workers.dev';
export const LIVE = location.hostname === 'newformula.pages.dev'; // 大廳只接受正式站；預覽站看得到樣子，不連線
// 揪團可以選的遊戲和金幣，要和 newformula-chat/src/rules.js 的 GAMES 一樣（test/chat.mjs 會對照）
const BETS = { 0: '不用金幣', 100: '底注 100', 500: '底注 500', 1000: '底注 1,000' };
export const CHAT_GAMES = {
  'liar-dice': { name: '吹牛骰子', icon: 'liar-dice-cup.webp', opts: BETS },
  werewolf: { name: '狼人殺', icon: 'werewolf.webp', opts: BETS },
  'chinese-chess': { name: '決戰象棋', icon: 'chinese-chess.webp', opts: BETS },
  'texas-holdem': { name: '德州撲克', icon: 'texas-holdem-chip.webp', opts: { 0: '不用金幣', 50: '盲注 25 / 50', 100: '盲注 50 / 100', 200: '盲注 100 / 200' } },
};
const ROOM_STATE = { full: '滿了', play: '開打了', end: '散了' };
const WHY = {
  long: '一句最多 100 個字', fast: '講太快了，慢一點', same: '同一句話不要一直貼', url: '這裡不能貼網址',
  day: '今天大家聊太多了，明天再繼續', room: '房間沒開成，請再試一次', 'room-wait': '剛剛才揪過一團，等一下再揪',
};
const PEEK_KEY = 'nf-chat-peek', HIDE_KEY = 'nf-chat-hide', PEEK_MS = 60e3, PING_MS = 50e3, SHOW = 100;

const $ = (id) => document.getElementById(id);
export function el(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text != null) e.textContent = text;
  return e;
}
export function btn(className, text, onclick) {
  const b = el('button', className, text);
  b.type = 'button';
  b.onclick = onclick;
  return b;
}
export async function post(url) {
  try {
    const r = await fetch(url, { method: 'POST' });
    return { status: r.status, data: await r.json().catch(() => ({})) };
  } catch { return { status: 0, data: {} }; }
}
const saved = {
  get(key) { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } },
  set(key, value) { try { if (value) localStorage.setItem(key, JSON.stringify(value)); else localStorage.removeItem(key); } catch { /* 無痕模式 */ } },
};
const pad = (n) => String(n).padStart(2, '0');
export const clock = (t) => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const dayOf = (t) => new Date(t).toDateString();
function dayName(t) {
  if (dayOf(t) === dayOf(Date.now())) return '今天';
  if (dayOf(t) === dayOf(Date.now() - 86400e3)) return '昨天';
  return `${new Date(t).getMonth() + 1} 月 ${new Date(t).getDate()} 日`;
}
export function howLong(ms) {
  const s = Math.max(1, Math.ceil(ms / 1000));
  if (s < 3600) return `${pad(Math.floor(s / 60))}:${pad(s % 60)}`;
  const h = Math.floor(s / 3600);
  return h < 48 ? `${h} 小時 ${Math.floor((s % 3600) / 60)} 分` : `${Math.floor(h / 24)} 天`;
}

const dlg = $('ch-dlg'), list = $('ch-list'), input = $('ch-in'), form = $('ch-foot'), sheet = $('ch-sheet');
const touch = window.matchMedia('(pointer: coarse)');
const logged = () => Boolean(myAccount()?.ready && myAccount().logged);
let inGames = false, online = null;
let hidden = saved.get(HIDE_KEY) || {}; // 不看的人：大廳代號 → 名字

// ---------- 遊戲區的卡片 ----------
let peekTimer, peekedAt = 0, misses = 0;
function drawCard(n, last = []) {
  if (Number.isFinite(n)) online = n;
  const lines = last.filter((m) => !hidden[m.u]).slice(-2);
  const tip = logged() || !online ? '進來留一句，找人一起玩' : '登入後就能一起聊';
  for (const [id, full] of [['ch-card-n', true], ['ch-bar-n', false]]) {
    const e = $(id);
    e.hidden = online == null;
    e.classList.toggle('zero', !online);
    e.textContent = !online ? '現在沒人' : full ? `${online} 人在線` : String(online);
  }
  $('ch-card-last').replaceChildren(...(lines.length ? lines.map((m) => { const p = el('p'); p.append(el('b', '', m.n), m.x); return p; }) : [el('p', '', tip)]));
  $('ch-bar-last').textContent = lines.length ? `${lines.at(-1).n}：${lines.at(-1).x}` : tip;
}
async function peek() {
  clearTimeout(peekTimer);
  if (!LIVE || !inGames || document.hidden || !myAccount()?.ready) return;
  const wait = peekedAt + PEEK_MS - Date.now();
  if (dlg.open || wait > 0) { peekTimer = setTimeout(peek, Math.max(1000, wait)); return; }
  peekedAt = Date.now();
  peekTimer = setTimeout(peek, PEEK_MS);
  try {
    let key = logged() ? saved.get(PEEK_KEY) : null;
    if (logged() && !(key?.until > Date.now() + 60e3)) {
      const got = await post('/api/chat/peek');
      key = got.data.t ? got.data : null;
      saved.set(PEEK_KEY, key);
    }
    const r = await fetch(`https://${CHAT_HOST}/peek${key ? '?k=' + key.t : ''}`, { cache: 'no-store' });
    if (!r.ok) throw new Error(String(r.status));
    const data = await r.json();
    misses = 0;
    if (key && !data.ok) saved.set(PEEK_KEY, null); // 鑰匙失效，下次重新拿
    if (!dlg.open) drawCard(data.n, data.last);
  } catch { // 讀不到就維持原樣，5 秒後再試；連續 3 次都不行，就照平常一分鐘看一次
    if (++misses > 3) return;
    peekedAt = 0;
    clearTimeout(peekTimer);
    peekTimer = setTimeout(peek, 5000);
  }
}
export function chatMode(on) { inGames = on; peek(); }

// ---------- 連線 ----------
let ws = null, turn = 0, tries = 0, retryTimer, pingTimer, heardAt = 0, meU = '', skew = 0, until = 0;
function showOnline(n) {
  const e = $('ch-n');
  if (Number.isFinite(n)) online = n;
  e.classList.remove('off');
  e.textContent = `${online} 人在線`;
}
function showLost(text) { const e = $('ch-n'); e.classList.add('off'); e.textContent = text; }
async function connect() {
  clearTimeout(retryTimer);
  const mine = ++turn;
  showLost(tries ? '重新連線中…' : '連線中…');
  const { status, data } = await post('/api/chat/enter');
  if (mine !== turn || !dlg.open) return;
  if (status === 401) { showLogin(true); return; }
  if (status !== 200) { retry(); return; }
  const s = ws = new WebSocket(`wss://${CHAT_HOST}/ws?t=${data.t}`);
  const slow = setTimeout(() => { if (s === ws) lost(); }, 12e3);
  s.onmessage = (e) => {
    if (s !== ws) return;
    clearTimeout(slow);
    heardAt = Date.now();
    if (e.data === 'pong') return;
    let msg;
    try { msg = JSON.parse(e.data); } catch { return; }
    ON[msg.type]?.(msg);
  };
  s.onclose = (e) => { clearTimeout(slow); if (s === ws) lost(e.code); };
}
function lost(code) {
  const old = ws;
  ws = null;
  try { old?.close(); } catch { /* 已關 */ }
  if (!dlg.open) return;
  // 自己開太多分頁、送太快被斷線：不要一直自動連，讓人自己按
  if (code === 4001 || code === 4008) {
    showLost('已離線');
    note(code === 4001 ? '你在別的分頁開了大廳，這一頁先停下來' : '送太快了，先斷線一下', { keep: true, label: '重新連線', act: () => { note(''); connect(); } });
  } else retry();
}
function retry() {
  tries++;
  showLost('重新連線中…');
  clearTimeout(retryTimer);
  retryTimer = setTimeout(connect, Math.min(30e3, 1000 * 2 ** Math.min(tries, 5)) * (0.7 + Math.random() * 0.3));
}
function ping() {
  if (!ws || ws.readyState !== 1) return;
  if (Date.now() - heardAt > PING_MS * 1.5) { lost(); return; }
  ws.send('ping');
}
function send(data) {
  if (ws?.readyState !== 1) return false;
  ws.send(JSON.stringify(data));
  return true;
}
function leave() {
  turn++;
  clearTimeout(retryTimer);
  clearInterval(pingTimer);
  const s = ws;
  ws = null;
  try { s?.close(1000); } catch { /* 已關 */ }
}

// ---------- 訊息 ----------
let msgs = [], waiting = [], lastDay = '', pinned = true, roomId = '';
const rows = new Map();
const newId = () => crypto.randomUUID().slice(0, 18);
const atEnd = () => list.scrollHeight - list.scrollTop - list.clientHeight < 60;
const toEnd = () => { list.scrollTop = list.scrollHeight; pinned = true; $('ch-new').hidden = true; };

export const roomUrl = (r) => '/api/game/pass?' + new URLSearchParams({ to: r.g, r: r.c });
function roomCard(r) {
  const g = CHAT_GAMES[r.g], open = r.st === 'open', box = el('div', open ? 'ch-room' : 'ch-room off');
  const img = el('img');
  img.src = '/icons/' + g.icon;
  img.alt = '';
  const mid = el('span');
  mid.append(el('b', '', g.name), el('small', '', r.st === 'end' ? r.o : `${r.n}／${r.m} 人・${r.o}`));
  const go = el(open ? 'a' : 'span', 'ch-join', open ? '加入' : ROOM_STATE[r.st]);
  if (open) { go.href = roomUrl(r); go.target = '_blank'; go.rel = 'noopener'; go.setAttribute('aria-label', `加入${g.name}`); }
  box.append(img, mid, go);
  return box;
}
function face(m) {
  const e = el('span', `ch-av c${colorIndexOf(m.av || m.n)}`, firstCharOf(m.n)), url = avatarUrlOf(m.av, m.avv);
  e.setAttribute('aria-hidden', 'true');
  if (url) {
    const img = el('img');
    img.alt = '';
    img.decoding = 'async';
    img.onload = () => e.replaceChildren(img); // 照片讀不到就留著名字第一個字
    img.src = url;
  }
  return e;
}
function row(m) {
  const li = el('li', 'ch-m'), body = el('div', 'ch-b'), head = el('p', 'ch-h'), name = el('b', '', m.n);
  applyNameplateEl(name, m.np, { pill: true });
  head.append(name, el('small', '', `LV.${m.lv}`), el('time', '', clock(m.t)));
  body.append(head, m.r ? roomCard(m.r) : el('p', 'ch-t', m.x));
  li.append(face(m), body);
  if (m.s && m.u !== meU) {
    li.tabIndex = 0;
    li.onclick = (e) => { if (!e.target.closest('a') && getSelection().isCollapsed) openMenu(m); };
    li.onkeydown = (e) => { if (e.key === 'Enter' && e.target === li) { e.preventDefault(); openMenu(m); } };
  }
  return li;
}
function put(m) {
  const day = dayOf(m.t);
  if (day !== lastDay) { lastDay = day; list.append(el('li', 'ch-day', dayName(m.t))); }
  const li = row(m);
  rows.set(m.s, li);
  list.append(li);
}
function drawList() {
  const top = list.scrollTop, stay = !pinned;
  list.replaceChildren();
  rows.clear();
  lastDay = dayOf(Date.now());
  const off = Object.keys(hidden).length;
  if (off) {
    const li = el('li', 'ch-hidden', `有 ${off} 個人的訊息你選擇不看`);
    li.append(btn('', '恢復', showAll));
    list.append(li);
  }
  const shown = msgs.filter((m) => !hidden[m.u]);
  shown.forEach(put);
  if (!shown.length) list.append(el('li', 'ch-blank', '還沒有人講話，你先開個頭吧'));
  for (const w of waiting) list.append(w.li);
  if (stay) list.scrollTop = top; else toEnd();
}
function showAll() { hidden = {}; saved.set(HIDE_KEY, null); note(''); drawList(); }
function dropWaiting(i) { if (i >= 0) waiting.splice(i, 1)[0].li.remove(); }

const ON = {
  hello(d) {
    tries = 0;
    meU = d.u;
    skew = d.now - Date.now();
    msgs = d.list;
    showOnline(d.n);
    drawList();
    setMute(d.until);
    for (const w of waiting) send({ type: 'say', x: w.x, id: w.id }); // 斷線時還沒送到的，重送（伺服器會認編號，不會貼兩次）
    if (roomId) { roomId = ''; sheetError('剛剛斷線了一下，請再按一次'); }
    if (!touch.matches && !until && sheet.hidden) input.focus();
  },
  online(d) { showOnline(d.n); },
  msg({ m }) {
    if (msgs.some((x) => x.s === m.s)) return;
    if (!msgs.length || !list.querySelector('.ch-m')) list.querySelector('.ch-blank')?.remove();
    msgs.push(m);
    const mine = m.u === meU;
    if (mine) dropWaiting(waiting.findIndex((w) => w.x === m.x));
    if (hidden[m.u]) return;
    const keep = mine || atEnd();
    put(m);
    for (const w of waiting) list.append(w.li);
    if (!keep) { $('ch-new').hidden = false; return; }
    while (msgs.length > SHOW) { const old = msgs.shift(); rows.get(old.s)?.remove(); rows.delete(old.s); }
    toEnd();
  },
  sent(d) {
    dropWaiting(waiting.findIndex((w) => w.id === d.id));
    if (d.room && d.id === roomId) {
      roomId = '';
      closeSheet();
      note('房間開好了，先進去等人', { good: true, keep: true, label: '進房間', href: roomUrl(d.room) });
    }
  },
  no(d) {
    const i = waiting.findIndex((w) => w.id === d.id);
    if (i >= 0) { if (!input.value) input.value = waiting[i].x; dropWaiting(i); }
    const text = d.text || WHY[d.why] || '';
    if (d.id === roomId) { roomId = ''; if (d.why === 'muted') closeSheet(); else sheetError(text); }
    else if (text) note(text);
    if (d.why === 'muted') { skew = d.now - Date.now(); setMute(d.until); }
  },
  mute(d) { skew = d.now - Date.now(); setMute(d.until); },
  gone({ s }) { msgs = msgs.filter((m) => m.s !== s); rows.get(s)?.remove(); rows.delete(s); },
  back({ m }) { if (msgs.some((x) => x.s === m.s) || m.s < (msgs[0]?.s || 0)) return; msgs.push(m); msgs.sort((a, b) => a.s - b.s); drawList(); },
  room({ s, r }) {
    const m = msgs.find((x) => x.s === s);
    if (m) { m.r = r; rows.get(s)?.querySelector('.ch-room')?.replaceWith(roomCard(r)); }
  },
  reported(d) { note(d.why === 'many' ? '你檢舉太多次了，等一下再試' : '收到檢舉了，謝謝你', { good: d.why !== 'many' }); },
};

// ---------- 提示、禁言倒數 ----------
let noteTimer, muteTimer;
function note(text, { good = false, keep = false, label = '', act, href = '' } = {}) {
  if (until) return; // 禁言倒數優先
  clearTimeout(noteTimer);
  const e = $('ch-note');
  e.hidden = !text;
  if (!text) return;
  e.classList.toggle('good', good);
  e.replaceChildren(el('span', '', text));
  if (label && href) { const a = el('a', 'ch-join', label); a.href = href; a.target = '_blank'; a.rel = 'noopener'; a.onclick = () => note(''); e.append(a); }
  else if (label) e.append(btn('ch-join', label, act));
  if (!keep) noteTimer = setTimeout(() => note(''), 5000);
}
function setMute(at) {
  clearInterval(muteTimer);
  clearTimeout(noteTimer);
  const was = until;
  until = at || 0;
  const left = () => until - Date.now() - skew;
  const e = $('ch-note');
  if (until && left() > 0) {
    const b = el('b'), rest = el('span');
    const tick = () => {
      const ms = left();
      if (ms <= 0) { setMute(0); return; }
      b.textContent = ms > 3600e3 ? '你暫時不能在大廳講話' : '你講太快了，先休息一下';
      rest.textContent = ms > 366 * 86400e3 ? '有問題請到作者的 YouTube 頻道留言' : `${howLong(ms)}${ms < 3600e3 ? ' ' : ''}後可以繼續講話`;
    };
    const box = el('span');
    box.append(b, rest);
    e.classList.remove('good');
    e.replaceChildren(box);
    e.hidden = false;
    muteTimer = setInterval(tick, 1000);
    tick();
  } else { until = 0; if (was) e.hidden = true; }
  for (const x of form.elements) x.disabled = Boolean(until);
}

// ---------- 下面滑上來的選單 ----------
let backTo = null;
function openSheet(...nodes) {
  backTo = document.activeElement;
  sheet.replaceChildren(...nodes);
  sheet.hidden = $('ch-veil').hidden = false;
  $('ch-main').inert = true;
  sheet.querySelector('input:checked, button')?.focus({ preventScroll: true });
}
function closeSheet() {
  if (sheet.hidden) return;
  sheet.hidden = $('ch-veil').hidden = true;
  $('ch-main').inert = false;
  if (backTo?.isConnected) backTo.focus({ preventScroll: true });
}
function sheetError(text) {
  const e = sheet.querySelector('.ch-err'), go = sheet.querySelector('.main');
  if (!e) return;
  e.textContent = text;
  go.disabled = false;
  go.textContent = '開房並發到大廳';
}
function openMenu(m) {
  const say = m.x ? [el('blockquote', '', m.x), btn('ch-big bad', '檢舉這則訊息', () => { closeSheet(); if (!send({ type: 'report', s: m.s })) note('連線斷了，等一下再試'); })] : [];
  openSheet(el('h3', '', m.n), ...say, btn('ch-big', '不看這個人的訊息', () => {
    closeSheet();
    hidden[m.u] = m.n;
    saved.set(HIDE_KEY, hidden);
    drawList();
    note(`看不到 ${m.n} 的訊息了`, { good: true, label: '恢復', act: () => { delete hidden[m.u]; saved.set(HIDE_KEY, Object.keys(hidden).length ? hidden : null); note(''); drawList(); } });
  }), btn('ch-big', '取消', closeSheet));
}
function pick(name, value, text, checked, img) {
  const label = el('label'), radio = el('input');
  Object.assign(radio, { type: 'radio', name, value, checked });
  if (img) { const i = el('img'); i.src = '/icons/' + img; i.alt = ''; label.append(i); }
  label.append(radio, el('span', '', text));
  return label;
}
function openRoomSheet() {
  let g = 'liar-dice', o = 0;
  const games = el('fieldset', 'ch-games'), opts = el('fieldset', 'ch-opts'), err = el('p', 'ch-err');
  games.setAttribute('aria-label', '選遊戲');
  opts.setAttribute('aria-label', '要不要用金幣');
  err.setAttribute('role', 'alert');
  const drawOpts = () => { o = 0; opts.replaceChildren(...Object.entries(CHAT_GAMES[g].opts).map(([v, text]) => pick('ch-o', v, text, v === '0'))); };
  games.append(...Object.entries(CHAT_GAMES).map(([id, x]) => pick('ch-g', id, x.name, id === g, x.icon)));
  games.onchange = (e) => { g = e.target.value; drawOpts(); };
  opts.onchange = (e) => { o = Number(e.target.value); };
  drawOpts();
  const go = btn('ch-big main', '開房並發到大廳', () => {
    const id = newId();
    err.textContent = '';
    if (!send({ type: 'room', g, o, id })) { err.textContent = '連線斷了，等一下再試'; return; }
    roomId = id;
    go.disabled = true;
    go.textContent = '開房中…';
  });
  openSheet(el('h3', '', '想揪哪一款？'), games, opts, err, go);
}

// ---------- 視窗 ----------
function showLogin(on) {
  $('ch-login').hidden = !on;
  for (const id of ['ch-body', 'ch-foot']) $(id).hidden = on;
  if (on) { leave(); $('ch-n').textContent = ''; }
}
function open() {
  if (dlg.open) return;
  dlg.showModal();
  tries = 0;
  pinned = true;
  showLogin(!logged());
  if (!logged()) { if (online != null) showOnline(online); return; }
  if (!LIVE) { showLost(''); note('這是預覽，聊天只有正式站能用', { keep: true }); return; }
  connect();
  pingTimer = setInterval(ping, PING_MS);
}
// 手機鍵盤打開時，把視窗縮進剩下看得到的範圍
function fit() {
  const v = window.visualViewport;
  const kb = dlg.open && touch.matches && document.activeElement === input && v.scale < 1.1 && window.innerHeight - v.height > 120;
  dlg.classList.toggle('kb', kb);
  if (kb) { dlg.style.setProperty('--kb-top', `${Math.round(v.offsetTop) + 8}px`); dlg.style.setProperty('--kb-h', `${Math.round(v.height) - 16}px`); }
}

export function initChat() {
  if (!dlg) return;
  $('ch-enter').onclick = $('ch-bar').onclick = open;
  $('ch-x').onclick = () => dlg.close();
  // 按視窗外面關閉（從輸入框拖曳選字拖到外面不算）
  let downOut = false;
  dlg.addEventListener('pointerdown', (e) => { downOut = e.target === dlg; });
  dlg.addEventListener('click', (e) => { if (downOut && e.target === dlg) dlg.close(); });
  $('ch-veil').onclick = closeSheet;
  // 選單開著時，Esc 和手機的返回只關選單（keydown 先攔：瀏覽器連續收到 Esc 時會跳過 cancel 直接關掉整個視窗）
  dlg.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !sheet.hidden) { e.preventDefault(); closeSheet(); } });
  dlg.addEventListener('cancel', (e) => { if (e.target === dlg && !sheet.hidden) { e.preventDefault(); closeSheet(); } });
  dlg.addEventListener('close', () => {
    leave();
    closeSheet();
    const last = msgs.filter((m) => !m.r && Date.now() - m.t < 30 * 60e3 || m.r?.st === 'open').map((m) => ({ u: m.u, n: m.n, x: m.x || `揪人玩${CHAT_GAMES[m.r.g].name}` }));
    msgs = [];
    waiting = [];
    roomId = '';
    setMute(0);
    note('');
    list.replaceChildren();
    if (logged() && meU) drawCard(Math.max(0, online - 1), last); // 自己離開了，少算一個
    peekedAt = Date.now() - PEEK_MS + 5000;
    peek();
  });
  list.addEventListener('scroll', () => { pinned = atEnd(); if (pinned) $('ch-new').hidden = true; }, { passive: true });
  new ResizeObserver(() => { if (pinned) toEnd(); }).observe(list);
  $('ch-new').onclick = toEnd;
  $('ch-go').onclick = openRoomSheet;
  // 注音、拼音選字時按 Enter 是選字，不是送出
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.isComposing || e.keyCode === 229)) e.preventDefault(); });
  $('ch-send').addEventListener('pointerdown', (e) => e.preventDefault()); // 按送出時手機鍵盤不要收起來
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const x = input.value.replace(/\s+/g, ' ').trim();
    if (!x || until) return;
    if (waiting.length >= 5) { note('前面幾句還沒送到，等一下'); return; }
    const w = { x, id: newId() }, me = myAccount();
    w.li = row({ n: me.name || '', u: meU, x, t: Date.now(), lv: me.level?.lv || 1, np: me.shop?.equipped?.nameplate, av: me.avatar?.slug, avv: me.avatar?.v });
    w.li.classList.add('wait');
    waiting.push(w);
    list.querySelector('.ch-blank')?.remove();
    list.append(w.li);
    toEnd();
    input.value = '';
    send({ type: 'say', x, id: w.id }); // 斷線中就先留著，連上會自動送
  });
  window.visualViewport?.addEventListener('resize', fit);
  window.visualViewport?.addEventListener('scroll', fit);
  input.addEventListener('blur', () => setTimeout(fit, 100));
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    if (dlg.open && logged() && !ws) { tries = 0; connect(); } else ping();
    peek();
  });
  document.addEventListener('nf-account', () => {
    const me = myAccount();
    $('ch-card').hidden = $('ch-bar').hidden = !me?.ready;
    if (!me?.logged) saved.set(PEEK_KEY, null);
    drawCard(online);
    peekedAt = 0;
    peek();
  });
}
