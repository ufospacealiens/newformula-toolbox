// 聊天視窗：官網和每一款遊戲同一份（正本在官網 public/nf-chat.js，改了要執行 node scripts/check-shared.mjs --sync）。一定要登入才能聊。
// 別人打的字一律用純文字放上去，不會變成連結或程式。幾秒幾句、禁言多久這些規則在伺服器那邊（私人儲存庫 newformula-chat）。
// 官網的小卡片在 chat.js；遊戲裡的圖示、「有人找你」、「輪到你」、狼人殺鎖定在各遊戲的 nf-chat-game.js。

// 揪團可以選的遊戲和金幣，要和 newformula-chat/src/rules.js 的 GAMES 一樣（test/chat.mjs 會對照）
const BETS = { 0: '不用金幣', 100: '底注 100', 500: '底注 500', 1000: '底注 1,000' };
export const CHAT_GAMES = {
  avalon: { name: '阿瓦隆', icon: 'avalon.webp', opts: { 0: '不用金幣', 100: '底注 100' } }, // 固定兩張桌
  'texas-holdem': { name: '德州撲克・21點', short: '德州・21點', icon: 'texas-holdem-chip.webp', opts: { 0: '不用金幣', 50: '盲注 25 / 50', 100: '盲注 50 / 100', 200: '盲注 100 / 200' } },
  'chinese-chess': { name: '決戰象棋', icon: 'chinese-chess.webp', opts: BETS },
  werewolf: { name: '狼人殺', icon: 'werewolf.webp', opts: BETS },
  'liar-dice': { name: '吹牛骰子', icon: 'liar-dice-cup.webp', opts: BETS },
};
const ROOM_STATE = { full: '滿了', play: '開打了', end: '散了' };
const WHY = {
  long: '一句最多 100 個字', fast: '講太快了，慢一點', same: '同一句話不要一直貼', url: '這裡不能貼網址',
  day: '今天大家聊太多了，明天再繼續', room: '房間沒開成，請再試一次', 'room-wait': '剛剛才揪過一團，等一下再揪',
};
const HIDE_KEY = 'nf-chat-hide', SIDE_KEY = 'nf-chat-side', PING_MS = 50e3, SHOW = 100;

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
export const saved = {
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

const MARKUP = (login) => `<div class="ch-main" id="ch-main">
    <header class="ch-top"><h2 id="ch-title">聊天大廳</h2><button class="ch-n" id="ch-n" type="button" title="看誰在線上" aria-expanded="false" aria-controls="ch-side" disabled><span></span><svg viewBox="0 0 12 12" aria-hidden="true"><path d="m4.200 2 4 4-4 4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg></button><span class="ch-top-r"><button class="ch-manage" id="ch-manage" type="button" hidden>管理<i id="ch-todo" hidden></i></button><button class="ch-x" id="ch-x" type="button" aria-label="關閉">×</button></span></header>
    <div class="ch-login" id="ch-login" hidden><p>要先登入才能聊天</p>${login}</div>
    <div class="ch-body" id="ch-body"><ul class="ch-list" id="ch-list" role="log" aria-label="聊天訊息" tabindex="-1"></ul><button class="ch-new" id="ch-new" type="button" hidden>有新訊息 ↓</button></div>
    <div class="ch-note" id="ch-note" role="status" hidden></div>
    <form class="ch-foot" id="ch-foot" novalidate><div class="ch-ats" id="ch-ats" role="listbox" aria-label="標記誰" hidden></div><button class="ch-go" id="ch-go" type="button">＋揪團</button><input class="ch-in" id="ch-in" type="text" maxlength="100" autocomplete="off" enterkeyhint="send" placeholder="說點什麼…" aria-label="說點什麼，打 @ 可以標記人" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="ch-ats"><button class="ch-send" id="ch-send" type="submit" aria-label="送出"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 11.500 21 3l-6 18-3.500-7.500z" fill="currentColor"/></svg></button></form>
    <div class="ch-shade" id="ch-shade" hidden></div>
    <div class="ch-sidebox"><ul class="ch-side" id="ch-side" aria-label="誰在線上"></ul></div>
  </div>
  <div class="ch-veil" id="ch-veil" hidden></div>
  <div class="ch-sheet" id="ch-sheet" role="group" hidden></div>`;

// 手機、平板、從主畫面打開的：在同一頁開，開新分頁會跑出上下條；電腦照樣開新分頁
const tab = (a) => { if (navigator.standalone === true || matchMedia('(hover: none), (display-mode: standalone)').matches) return; a.target = '_blank'; a.rel = 'noopener'; };

/**
 * root＝視窗在哪（官網是整個網頁，遊戲是獨立的一塊，樣式才不會互相影響）；host＝聊天伺服器，空的就是預覽，不連線；game＝從哪一款遊戲打開的
 * admin＝這裡有沒有大廳管理（只有官網有）；me()＝帳號；ui＝共用畫面小工具；icons＝遊戲圖示資料夾；login＝登入按鈕；room(r)＝加入房間的網址
 * onState()＝人數、紅點變了；onShut()＝遊戲區關了；onClose(最新兩句)；onOpen()；gap()＝鍵盤打開時上面要留多少
 */
export function createChat({ root = document, host, game = '', me: myAccount, ui, icons = '/icons/', login, room: roomUrl, admin = false, onState = () => {}, onOpen = () => {}, onClose = () => {}, onShut = () => {}, onLock, gap = () => 8 }) {
  const { applyNameplateEl, avatarUrlOf, colorIndexOf, firstCharOf } = ui;
  const $ = (id) => root.getElementById(id);
  const dlg = $('ch-dlg');
  dlg.innerHTML = MARKUP(login);
  const list = $('ch-list'), input = $('ch-in'), form = $('ch-foot'), sheet = $('ch-sheet');
  const touch = window.matchMedia('(pointer: coarse)');
  const logged = () => Boolean(myAccount()?.ready && myAccount().logged);
  // calls＝有人標記我、還沒進去看的 [誰, 第幾句]；boss＝這個帳號有官方認證標誌（檢舉件數只有他看得到）
  // hidden＝不看的人（大廳代號）。跟著帳號記在伺服器，這裡留一份是為了還沒連上時也知道
  const S = { online: null, calls: [], readTo: 0, boss: false, todo: 0, hidden: new Set() };
  const known = saved.get(HIDE_KEY);
  S.hidden = new Set(Array.isArray(known) ? known : Object.keys(known || {}));
  const keepHidden = () => { saved.set(HIDE_KEY, S.hidden.size ? [...S.hidden] : null); onState(); };
  function lamp() {
    $('ch-manage').hidden = !(admin && (S.unlocked || S.boss));
    $('ch-todo').hidden = !(S.boss && S.todo);
    $('ch-todo').textContent = S.todo;
    onState();
  }

  // ---------- 連線 ----------
  let ws = null, turn = 0, tries = 0, retryTimer, pingTimer, heardAt = 0, meU = '', skew = 0, until = 0, play = {};
  // 標題旁邊那一顆：連上了是「N 人在線」，按了看有誰；連線中、沒登入時只是字
  function showOnline(n) { if (Number.isFinite(n)) S.online = n; showState(`${S.online} 人在線`, logged()); }
  function showLost(text) { showState(text); $('ch-n').classList.toggle('off', true); }
  function showState(text, on = false) {
    const e = $('ch-n');
    e.hidden = !text;
    e.disabled = !on;
    e.classList.remove('off');
    e.firstChild.textContent = text;
  }

  // ---------- 誰在線上：電腦是視窗往右變寬，手機是從右邊滑出來（主意大師 2026-12-24 定案） ----------
  const side = $('ch-side'), small = window.matchMedia('(max-width: 720px)');
  const wasOpen = () => !small.matches && !touch.matches && Boolean(saved.get(SIDE_KEY)); // 電腦記得上次有沒有展開，手機每次從收起來開始
  let sideOn = false, sideTimer = 0, myGame = '';
  function showSide(on) {
    sideOn = on;
    dlg.classList.toggle('wide', on);
    $('ch-n').setAttribute('aria-expanded', String(on));
    $('ch-shade').hidden = !(on && small.matches);
    if (on) { drawSide(); freshSide(); }
  }
  function askWho() { if (send({ type: 'who' })) askedAt = Date.now(); }
  // 展開時才問伺服器有誰，最多 3 秒問一次；收著就完全不問
  function freshSide() {
    if (sideTimer) return;
    sideTimer = setTimeout(() => { sideTimer = 0; if (sideOn) askWho(); }, Math.max(0, askedAt + 3000 - Date.now()));
  }
  function drawSide() {
    if (!sideOn) return;
    const me = myAccount() || {}, had = new Map([...side.children].map((e) => [e.dataset.k, e])), top = side.scrollTop;
    const others = [...(folk || [])].sort((a, b) => a.n.localeCompare(b.n, 'zh-Hant'));
    side.replaceChildren(...[{ n: me.name || '', av: me.avatar?.slug, avv: me.avatar?.v, g: myGame }, ...others].map((p) => {
      const k = JSON.stringify([p.u, p.n, p.av, p.avv, p.g]);
      if (had.has(k)) return had.get(k); // 沒變的人不重畫，大頭貼才不會閃
      const li = el('li', 'ch-p'), text = el('span');
      li.dataset.k = k;
      text.append(el('b', '', p.n), ...(Object.hasOwn(CHAT_GAMES, p.g || '') ? [el('small', '', '正在玩' + (CHAT_GAMES[p.g].short || CHAT_GAMES[p.g].name))] : []));
      li.append(face(p), text);
      return li;
    }));
    side.scrollTop = top;
  }
  async function connect() {
    clearTimeout(retryTimer);
    const mine = ++turn;
    showLost(tries ? '重新連線中…' : '連線中…');
    const { status, data } = await post('/api/game/chat/enter');
    if (mine !== turn || !dlg.open) return;
    if (status === 401) { showLogin(true); return; }
    if (status !== 200) { retry(); return; }
    const s = ws = new WebSocket(`wss://${host}/ws?t=${data.t}${game && '&g=' + game}`);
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
    if (code === 4010) { dlg.close(); onShut(); return; } // 遊戲區關了，聊天也停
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
  let msgs = [], waiting = [], lastDay = '', pinned = true, roomId = '', callS = 0;
  const rows = new Map();
  const newId = () => crypto.randomUUID().slice(0, 18);
  const atEnd = () => list.scrollHeight - list.scrollTop - list.clientHeight < 60;
  const toEnd = () => { list.scrollTop = list.scrollHeight; pinned = true; if (!callS) $('ch-new').hidden = true; };
  const pill = (text) => { $('ch-new').textContent = text; $('ch-new').hidden = false; };
  const inView = (e) => { const a = e.getBoundingClientRect(), b = list.getBoundingClientRect(); return a.bottom > b.top + 10 && a.top < b.bottom - 10; };
  // 進來時，有人標記我的那句在上面看不到的地方：給一顆按鈕跳過去
  function showCall(s) {
    const li = rows.get(s);
    callS = li && !inView(li) ? s : 0;
    if (callS) pill('有人標記你 ↑');
  }

  function roomCard(r) {
    const g = CHAT_GAMES[r.g], open = r.st === 'open', box = el('div', open ? 'ch-room' : 'ch-room off');
    const img = el('img');
    img.src = icons + g.icon;
    img.alt = '';
    const mid = el('span');
    mid.append(el('b', '', g.name), el('small', '', r.st === 'end' ? r.o : `${r.n}／${r.m} 人・${r.o}`));
    const go = el(open ? 'a' : 'span', 'ch-join', open ? '加入' : ROOM_STATE[r.st]);
    if (open) { go.href = roomUrl(r); tab(go); go.setAttribute('aria-label', `加入${g.name}`); }
    box.append(img, mid, go);
    return box;
  }
  // 官方認證的盾牌：只有伺服器說的才會有，自己取名字或打字都弄不出來
  function shield() {
    const e = el('span', 'ch-ok');
    e.setAttribute('role', 'img');
    e.title = '官方認證';
    e.setAttribute('aria-label', '官方認證');
    e.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 .8 14 3v4.6c0 3.600-2.500 6.200-6 7.600-3.500-1.400-6-4-6-7.600V3z" fill="currentColor"/><path d="m5 7.900 2.200 2.200L11.200 6" fill="none" stroke="#fff" stroke-width="1.700" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    return e;
  }
  // 句子裡被標記的名字變色，其他照原樣（一律是純文字）
  function words(m) {
    const names = (m.at || []).map(([u, n]) => ({ u, k: '@' + n })).sort((a, b) => b.k.length - a.k.length), out = [];
    let rest = m.x;
    while (rest) {
      let i = -1, hit;
      for (const t of names) { const j = rest.indexOf(t.k); if (j >= 0 && (i < 0 || j < i)) { i = j; hit = t; } }
      if (i < 0) { out.push(rest); break; }
      out.push(rest.slice(0, i), el('span', hit.u === meU ? 'ch-at me' : 'ch-at', hit.k));
      rest = rest.slice(i + hit.k.length);
    }
    return out;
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
  // 名字旁邊的小圖示：他現在在哪一款遊戲
  function badge(e, g) {
    const on = Object.hasOwn(CHAT_GAMES, g || '') ? g : '';
    if ((e.dataset.g || '') === on && e.src) return;
    e.dataset.g = on;
    e.hidden = !on;
    if (on) { e.src = icons + CHAT_GAMES[on].icon; e.alt = e.title = '正在玩' + CHAT_GAMES[on].name; }
  }
  function badgeOf(u, g = play[u]) { const e = el('img', 'ch-g'); e.dataset.u = u; e.hidden = true; e.alt = ''; badge(e, g); return e; }
  function showPlay(now) { if (!now) return; play = now; for (const e of list.querySelectorAll('.ch-g')) badge(e, play[e.dataset.u]); }
  function row(m) {
    const li = el('li', 'ch-m'), body = el('div', 'ch-b'), head = el('p', 'ch-h'), name = el('b', '', m.n);
    applyNameplateEl(name, m.np, { pill: true });
    head.append(name, ...(m.ad ? [shield()] : []), badgeOf(m.u), el('small', '', `LV.${m.lv}`), el('time', '', clock(m.t)));
    const text = el('p', 'ch-t');
    if (!m.r) text.append(...words(m));
    body.append(head, m.r ? roomCard(m.r) : text);
    if (m.at?.some(([u]) => u === meU)) li.classList.add('call');
    li.append(face(m), body);
    if (m.s && m.u !== meU) {
      li.tabIndex = 0;
      li.onclick = (e) => { if (!e.target.closest('a') && (root.getSelection?.() || getSelection()).isCollapsed) openMenu(m); };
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
    const off = S.hidden.size;
    if (off) {
      const li = el('li', 'ch-hidden', `有 ${off} 個人的訊息你選擇不看`);
      li.append(btn('', '恢復', showAll));
      list.append(li);
    }
    const shown = msgs.filter((m) => !S.hidden.has(m.u));
    shown.forEach(put);
    if (!shown.length) list.append(el('li', 'ch-blank', '還沒有人講話，你先開個頭吧'));
    for (const w of waiting) list.append(w.li);
    if (stay) list.scrollTop = top; else toEnd();
  }
  function hide(u, on) { if (on) S.hidden.add(u); else S.hidden.delete(u); keepHidden(); send({ type: 'hide', u, ...(!on && { on: 0 }) }); drawList(); }
  function showAll() { S.hidden.clear(); keepHidden(); send({ type: 'hide', on: 0 }); note(''); drawList(); }
  // 不看的人以伺服器記的為準。以前只記在這個瀏覽器的，第一次連上時搬過去（一次送太多會被擋，分批送）
  function syncHidden(list) {
    if (!list) return;
    const mine = saved.get(HIDE_KEY), move = mine && !Array.isArray(mine) ? Object.keys(mine).filter((u) => !list.includes(u)) : [];
    for (let i = 0; i < move.length; i += 50) send({ type: 'hide', list: move.slice(i, i + 50) });
    S.hidden = new Set([...list, ...move]);
    keepHidden();
  }
  function dropWaiting(i) { if (i >= 0) waiting.splice(i, 1)[0].li.remove(); }

  const ON = {
    hello(d) {
      tries = 0;
      meU = d.u;
      skew = d.now - Date.now();
      msgs = d.list;
      S.boss = Boolean(d.boss);
      S.todo = d.todo || 0;
      S.calls = [];
      S.readTo = Math.max(S.readTo, msgs.at(-1)?.s || 0, ...(d.at || []));
      folk = null;
      play = d.play || {};
      syncHidden(d.hide);
      lamp();
      showOnline(d.n);
      showSide(sideOn || wasOpen());
      drawList();
      if (d.at) showCall(d.at.at(-1));
      setMute(d.until);
      for (const w of waiting) send({ type: 'say', x: w.x, id: w.id }); // 斷線時還沒送到的，重送（伺服器會認編號，不會貼兩次）
      if (roomId) { roomId = ''; sheetError('剛剛斷線了一下，請再按一次'); }
      if (!touch.matches && !until && sheet.hidden) input.focus();
    },
    online(d) { showOnline(d.n); showPlay(d.play); if (sideOn) freshSide(); },
    todo(d) { S.todo = d.n; lamp(); },
    boss(d) { S.boss = Boolean(d.on); S.todo = d.n; lamp(); },
    hide(d) { S.hidden = new Set(d.list); keepHidden(); drawList(); },
    // 狼人殺打到一半：不能看也不能講，打完再按一次就好
    lock() {
      if (!input.value && waiting.length) input.value = waiting[0].x;
      leave();
      msgs = [];
      waiting = [];
      roomId = '';
      closeSheet();
      showSide(false);
      list.replaceChildren();
      rows.clear();
      showLost('');
      if (onLock) onLock(); else note('打完這局才能看', { keep: true, label: '再試一次', act: () => { note(''); connect(); } });
    },
    who(d) { folk = d.list; myGame = d.g; drawAts(); drawSide(); },
    // 有人的名字或大頭貼被管理員處理了
    face({ type, u, ...now }) { for (const m of msgs) if (m.u === u) Object.assign(m, now); drawList(); if (sideOn) freshSide(); },
    msg({ m }) {
      if (msgs.some((x) => x.s === m.s)) return;
      if (!msgs.length || !list.querySelector('.ch-m')) list.querySelector('.ch-blank')?.remove();
      msgs.push(m);
      S.readTo = Math.max(S.readTo, m.s);
      const mine = m.u === meU, called = m.at?.some(([u]) => u === meU);
      if (mine) dropWaiting(waiting.findIndex((w) => w.x === m.x));
      if (S.hidden.has(m.u)) return;
      const keep = mine || atEnd();
      put(m);
      for (const w of waiting) list.append(w.li);
      if (!keep) { if (called || $('ch-new').hidden) { callS = 0; pill(called ? '有人標記你 ↓' : '有新訊息 ↓'); } return; }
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
    if (label && href) { const a = el('a', 'ch-join', label); a.href = href; tab(a); a.onclick = () => note(''); e.append(a); }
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
    backTo = root.activeElement;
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
    const title = el('h3', '', m.n);
    if (m.ad) title.append(shield(), el('small', '', '官方認證'));
    openSheet(title, ...say, btn('ch-big', '不看這個人的訊息', () => {
      closeSheet();
      hide(m.u, true);
      note(`看不到 ${m.n} 的訊息了`, { good: true, label: '恢復', act: () => { note(''); hide(m.u, false); } });
    }), btn('ch-big', '取消', closeSheet));
  }
  function pick(name, value, text, checked, img) {
    const label = el('label'), radio = el('input');
    Object.assign(radio, { type: 'radio', name, value, checked });
    if (img) { const i = el('img'); i.src = icons + img; i.alt = ''; label.append(i); }
    label.append(radio, el('span', '', text));
    return label;
  }
  function openRoomSheet() {
    let g = Object.keys(CHAT_GAMES)[0], o = 0;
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

  // ---------- 打 @ 標記線上的人 ----------
  let folk = null, askedAt = 0, picks = [], pickAt = 0;
  const ats = $('ch-ats');
  // 游標前面最後一個 @ 之後打了什麼（名字最多 6 個字）；不是在標記就回傳 null
  function atWord() {
    const before = input.value.slice(0, input.selectionStart ?? input.value.length), i = before.lastIndexOf('@');
    return i >= 0 && [...before.slice(i + 1)].length <= 6 ? { i, q: before.slice(i + 1).toLowerCase() } : null;
  }
  function closeAts() { ats.hidden = true; picks = []; input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); }
  // iPhone 手指一碰名單，輸入框會先失去焦點、鍵盤跟著收：手指還在名單上的時候，名單不關、不重畫，視窗也不變大小，不然放開時人已經不在手指下面，點不到（主意大師 2026-12-30）
  let picking = false, letGo = 0;
  function picked() { clearTimeout(letGo); picking = false; if (root.activeElement !== input) closeAts(); fit(); }
  ats.addEventListener('pointerdown', () => { clearTimeout(letGo); picking = true; });
  for (const type of ['pointerup', 'pointercancel']) dlg.addEventListener(type, () => { if (picking) { clearTimeout(letGo); letGo = setTimeout(picked, 450); } });
  ats.addEventListener('click', () => picked()); // 選好人（下面 choose）之後才輪到這裡
  function drawAts() {
    if (picking) return;
    const w = root.activeElement === input && !until ? atWord() : null;
    if (!w || !folk) { closeAts(); return; }
    const all = folk.filter((p) => !S.hidden.has(p.u));
    picks = all.filter((p) => p.n.toLowerCase().startsWith(w.q)).concat(all.filter((p) => p.n.toLowerCase().indexOf(w.q) > 0));
    if (!picks.length && (w.q || all.length)) { closeAts(); return; }
    pickAt = Math.max(0, Math.min(pickAt, picks.length - 1));
    ats.replaceChildren(...(picks.length ? picks.map((p, i) => {
      const b = btn('ch-who', null, () => choose(p));
      b.id = 'ch-who-' + i;
      b.tabIndex = -1;
      b.setAttribute('role', 'option');
      b.setAttribute('aria-selected', String(i === pickAt));
      b.append(face(p), el('b', '', p.n), ...(p.g ? [badgeOf(p.u, p.g), el('small', '', '正在玩')] : []));
      return b;
    }) : [el('p', 'ch-empty', '線上沒有其他人')]));
    ats.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    if (picks.length) { input.setAttribute('aria-activedescendant', 'ch-who-' + pickAt); ats.children[pickAt].scrollIntoView({ block: 'nearest' }); }
  }
  function onAt() {
    const w = atWord();
    if (!w) { closeAts(); return; }
    if (Date.now() - askedAt > 10e3 || !folk) askWho();
    drawAts();
  }
  function choose(p) {
    const w = atWord();
    if (!w) return;
    const end = input.selectionStart ?? input.value.length, head = `${input.value.slice(0, w.i)}@${p.n} `;
    input.value = (head + input.value.slice(end).trimStart()).slice(0, 100);
    closeAts();
    input.focus();
    input.setSelectionRange(head.length, head.length);
  }

  // ---------- 視窗 ----------
  function showLogin(on) {
    $('ch-login').hidden = !on;
    for (const id of ['ch-body', 'ch-foot']) $(id).hidden = on;
    if (on) { leave(); $('ch-n').hidden = true; showSide(false); }
  }
  function open() {
    if (dlg.open) return;
    showSide(Boolean(host) && logged() && wasOpen()); // 先決定寬度再打開，視窗才不會打開之後又跳一下
    dlg.showModal();
    onOpen();
    tries = 0;
    pinned = true;
    showLogin(!logged());
    if (!logged()) { if (S.online != null) showOnline(S.online); return; }
    if (!host) { showLost(''); note('這是預覽，聊天只有正式站能用', { keep: true }); return; }
    connect();
    pingTimer = setInterval(ping, PING_MS);
  }
  // 手機鍵盤打開時，把視窗縮進剩下看得到的範圍
  function fit() {
    if (picking) return;
    const v = window.visualViewport;
    const kb = dlg.open && touch.matches && root.activeElement === input && v.scale < 1.1 && window.innerHeight - v.height > 120;
    dlg.classList.toggle('kb', kb);
    if (kb) { dlg.style.setProperty('--kb-top', `${Math.round(v.offsetTop) + gap()}px`); dlg.style.setProperty('--kb-h', `${Math.round(v.height) - gap() - 8}px`); }
  }

    $('ch-x').onclick = () => dlg.close();
    // 按視窗外面關閉（從輸入框拖曳選字拖到外面不算）
    let downOut = false;
    dlg.addEventListener('pointerdown', (e) => { downOut = e.target === dlg; });
    dlg.addEventListener('click', (e) => { if (downOut && e.target === dlg) dlg.close(); });
    $('ch-veil').onclick = closeSheet;
    $('ch-n').onclick = () => { showSide(!sideOn); if (!small.matches && !touch.matches) saved.set(SIDE_KEY, sideOn && 1); };
    $('ch-shade').onclick = () => showSide(false);
    small.addEventListener('change', () => { if (dlg.open) showSide(Boolean(ws) && wasOpen()); });
    // 選單、手機的名單開著時，Esc 和手機的返回只關它們（keydown 先攔：瀏覽器連續收到 Esc 時會跳過 cancel 直接關掉整個視窗）
    const drawer = () => sideOn && small.matches;
    dlg.addEventListener('keydown', (e) => { if (e.key === 'Escape' && (!sheet.hidden || !ats.hidden || drawer())) { e.preventDefault(); if (drawer()) showSide(false); else if (ats.hidden) closeSheet(); else closeAts(); } });
    dlg.addEventListener('cancel', (e) => { if (e.target === dlg && (!sheet.hidden || !ats.hidden || drawer())) { e.preventDefault(); if (drawer()) showSide(false); closeAts(); closeSheet(); } });
    dlg.addEventListener('close', () => {
      leave();
      closeSheet();
      closeAts();
      showSide(false);
      callS = 0;
      const last = msgs.filter((m) => !m.r && Date.now() - m.t < 30 * 60e3 || m.r?.st === 'open').map((m) => ({ u: m.u, n: m.n, x: m.x || `揪人玩${CHAT_GAMES[m.r.g].name}` }));
      msgs = [];
      waiting = [];
      roomId = '';
      setMute(0);
      note('');
      list.replaceChildren();
      onClose(logged() && meU ? last : null);
    });
    list.addEventListener('scroll', () => {
      pinned = atEnd();
      if (callS ? inView(rows.get(callS) || list) : pinned) { callS = 0; $('ch-new').hidden = true; }
    }, { passive: true });
    new ResizeObserver(() => { if (pinned) toEnd(); }).observe(list);
    $('ch-new').onclick = () => {
      const li = rows.get(callS);
      callS = 0;
      if (li) { li.scrollIntoView({ block: 'center' }); $('ch-new').hidden = true; } else toEnd();
    };
    $('ch-go').onclick = openRoomSheet;
    input.addEventListener('keydown', (e) => {
      if (e.isComposing || e.keyCode === 229) { if (e.key === 'Enter') e.preventDefault(); return; } // 注音、拼音選字時按 Enter 是選字，不是送出
      if (ats.hidden || !picks.length) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); pickAt = (pickAt + (e.key === 'ArrowDown' ? 1 : -1) + picks.length) % picks.length; drawAts(); }
      else if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); choose(picks[pickAt]); }
    });
    input.addEventListener('input', () => { pickAt = 0; onAt(); });
    input.addEventListener('click', onAt);
    for (const e of [ats, $('ch-send')]) e.addEventListener('mousedown', (x) => x.preventDefault()); // 選人、按送出時手機鍵盤不要收起來（iPhone 只認 mousedown，擋 pointerdown 沒有用）
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const x = input.value.replace(/\s+/g, ' ').trim();
      if (!x || until) return;
      if (waiting.length >= 5) { note('前面幾句還沒送到，等一下'); return; }
      const w = { x, id: newId() }, me = myAccount();
      w.li = row({ n: me.name || '', u: meU, x, t: Date.now(), lv: me.level?.lv || 1, np: me.shop?.equipped?.nameplate, av: me.avatar?.slug, avv: me.avatar?.v, ad: S.boss });
      w.li.classList.add('wait');
      waiting.push(w);
      list.querySelector('.ch-blank')?.remove();
      list.append(w.li);
      toEnd();
      input.value = '';
      closeAts();
      send({ type: 'say', x, id: w.id }); // 斷線中就先留著，連上會自動送
    });
    window.visualViewport?.addEventListener('resize', fit);
    window.visualViewport?.addEventListener('scroll', fit);
    input.addEventListener('blur', () => setTimeout(() => { if (!picking && root.activeElement !== input) closeAts(); fit(); }, 100)); // 等一下再關：焦點可能比手指碰到名單更早掉
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      if (dlg.open && logged() && !ws && host) { tries = 0; connect(); } else ping();
    });

  return { S, dlg, open, close: () => dlg.close(), face, lamp, fit };
}
