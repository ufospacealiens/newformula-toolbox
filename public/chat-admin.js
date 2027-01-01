// 大廳管理＋聊天用量。要先用私人區密碼解鎖，通行證由伺服器檢查過才發，光改網頁打不開。
import { CHAT_HOST, CHAT_GAMES, LIVE, btn, clock, el, face, howLong, post, setManage, zoneShut } from './chat.js?v=39c56ca1';

const $ = (id) => document.getElementById(id);
const dlg = $('ch-admin'), box = $('ch-admin-in'), fmt = new Intl.NumberFormat('zh-TW');
let ws = null, turn = 0, view = null, skew = 0, log = null, more = false, openAt = 0;
let asking = 0, sure = '', found = null; // 正在處理誰、等著再按一次確定的動作、用名字找到的人
// 找人那一格不跟著畫面重畫，打字才不會被新訊息打斷
const top = el('div', 'ch-part'), finder = el('form', 'ch-box'), hit = el('div', 'ch-part'), rest = el('div', 'ch-part');

const enter = () => post('/api/private/chat');
const send = (data) => { if (ws?.readyState === 1) ws.send(JSON.stringify(data)); else draw('連線斷了，請關掉再打開一次'); };
const when = (t) => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()} ${clock(t)}`; };
const textOf = (m) => (m.r ? `〔揪團〕${CHAT_GAMES[m.r.g]?.name || ''}・${m.r.o}` : m.x || '（已過期清掉）');

// 大頭貼、名字改了救不回來：按一次先問，再按一次才做
function fix(who, hasPhoto) {
  const div = el('div', 'ch-acts');
  for (const [type, text, again] of [['noav', '拿掉大頭貼', '確定拿掉'], ['noname', '重設名字', '確定重設']]) {
    const key = type + (who.u || who.s), b = btn(sure === key ? 'ch-act bad' : 'ch-act', sure === key ? again : text, () => {
      if (sure !== key) { sure = key; draw(); return; }
      sure = '';
      send({ type, ...who });
    });
    if (type === 'noav' && !hasPhoto) { b.disabled = true; b.textContent = '沒放大頭貼'; }
    div.append(b);
  }
  return div;
}
function acts(m, { ok = false, del = true } = {}) {
  const { s } = m, box = el('div', 'ch-part'), div = el('div', 'ch-acts');
  if (ok) div.append(btn('ch-act', '沒問題', () => send({ type: 'ok', s })));
  if (del) div.append(btn('ch-act', '刪訊息', () => send({ type: 'del', s })));
  const who = btn(asking === s ? 'ch-act on' : 'ch-act', '處理這個人', () => { asking = asking === s ? 0 : s; sure = ''; draw(); });
  who.setAttribute('aria-expanded', String(asking === s));
  div.append(who);
  box.append(div);
  if (asking === s) {
    const mute = el('div', 'ch-acts');
    mute.append(...[['禁言 1 天', 1], ['7 天', 7], ['一直', 0]].map(([text, days]) => btn('ch-act bad', text, () => { asking = openAt = 0; send({ type: 'mute', s, days }); })));
    box.append(el('hr', 'ch-hr'), fix({ s }, Boolean(m.avv)), mute);
  }
  return box;
}
// 大頭貼＋名字，後面接說明
function person(m, ...lines) {
  const div = el('div', 'ch-person'), mid = el('div');
  mid.append(...lines);
  div.append(face(m), mid);
  return div;
}
function draw(error = '') {
  if (!dlg.open) return;
  finder.hidden = !view;
  if (!view) { top.replaceChildren(el('p', 'ch-empty', error || '連線中…')); hit.replaceChildren(); rest.replaceChildren(); return; }
  const tiles = el('dl', 'ch-tiles');
  for (const [name, n] of [['在線', view.n], ['今天訊息', view.today], ['待處理', view.cases.length]]) {
    const d = el('div');
    d.append(el('dt', '', name), el('dd', '', fmt.format(n)));
    tiles.append(d);
  }
  const cases = view.cases.map((c) => {
    const b = el('section', 'ch-box'), p = el('p');
    p.append(el('b', '', c.n), `「${c.x}」`);
    b.append(person(c, p, el('p', 'ch-why', `${c.count} 人檢舉${c.status === 'hidden' ? '，已先藏起來' : ''}`)), acts(c, { ok: true }));
    return b;
  });
  if (!cases.length) cases.push(el('p', 'ch-empty', '沒有要處理的檢舉'));

  hit.replaceChildren(...(!found ? [] : found.p ? [person(found.p, el('b', '', found.p.n), fix({ u: found.p.u }, Boolean(found.p.avv)))] : [el('p', 'ch-empty', '沒有這個名字')]));

  // 官方認證標誌：只能給自己現在登入的帳號
  const mark = el('section', 'ch-box'), line = el('div', 'ch-row');
  mark.append(el('h3', '', '官方認證標誌'), line);
  if (!view.me) line.append(el('span', '', '先登入你的遊戲帳號，再打開這一頁'));
  else line.append(el('span', '', view.me.on ? `${view.me.n}　名字旁邊有盾牌` : `現在登入的帳號：${view.me.n}`), btn('ch-act', view.me.on ? '拿掉' : '這是我', () => send({ type: 'boss', on: view.me.on ? 0 : 1 })));

  const muted = el('section', 'ch-box');
  muted.append(el('h3', '', '禁言中'));
  const now = Date.now() + skew;
  for (const m of view.muted.filter((x) => x.until > now)) {
    const r = el('div', 'ch-row'), left = m.until - now;
    r.append(el('span', '', `${m.n}　${left > 366 * 86400e3 ? '一直' : left < 3600e3 ? `還有 ${Math.ceil(left / 60e3)} 分鐘` : `還有 ${howLong(left)}`}`), btn('ch-act', '解除', () => send({ type: 'unmute', u: m.u })));
    muted.append(r);
  }
  if (muted.children.length === 1) muted.append(el('p', 'ch-empty', '沒有人被禁言'));

  const past = el('section', 'ch-box');
  past.append(el('h3', '', '聊天紀錄'));
  if (!log) past.append(btn('ch-act', `看紀錄（保留 ${view.keep} 天）`, () => send({ type: 'log' })));
  else {
    const ul = el('ul', 'ch-log');
    for (const m of log.toReversed()) { // 新的在上面
      const li = el('li'), line = btn(m.del || m.hid ? 'ch-line gone' : 'ch-line', null, () => { asking = 0; sure = ''; openAt = openAt === m.s ? 0 : m.s; draw(); });
      line.append(el('time', '', when(m.t)), el('b', '', m.n), textOf(m));
      li.append(line);
      if (openAt === m.s && (m.x || m.r)) li.append(person(m, el('b', '', m.n)), acts(m, { ok: Boolean(m.hid && !m.del), del: !m.del }));
      ul.append(li);
    }
    past.append(log.length ? ul : el('p', 'ch-empty', '還沒有人講過話'));
    if (more) past.append(btn('ch-act', '再往前看', () => send({ type: 'log', before: log[0].s })));
  }
  const y = dlg.scrollTop;
  top.replaceChildren(...(error ? [el('p', 'ch-why', error)] : []), tiles, ...cases);
  rest.replaceChildren(mark, muted, past);
  dlg.scrollTop = y;
}

const ON = {
  admin(d) { view = d; skew = d.now - Date.now(); },
  online(d) { if (view) view.n = d.n; },
  person(d) { found = d; sure = ''; },
  // 名字、大頭貼處理完：畫面上這個人的全部一起換
  face({ type, u, ...now }) { for (const m of [...(log || []), ...(found?.p ? [found.p] : [])]) if (m.u === u) Object.assign(m, now); },
  did(d) { return d.ok ? '' : '沒有成功，再試一次'; },
  msg({ m }) { if (view) view.today++; log?.push(m); },
  mark(d) { const m = log?.find((x) => x.s === d.s); if (m) { m.hid = d.hid; m.del = d.del; } },
  log(d) { log = d.before && log ? [...d.list, ...log] : d.list; more = d.more; },
};
export async function openChatAdmin() {
  if (dlg.open) return;
  const mine = ++turn;
  view = log = null;
  asking = openAt = 0;
  sure = '';
  found = null;
  finder.reset();
  box.replaceChildren(top, finder, rest);
  dlg.showModal();
  draw();
  const { status, data } = await enter();
  if (mine !== turn) return;
  if (status !== 200) { draw(status === 401 ? '請先按頁尾的鎖頭輸入密碼' : '連不上，請關掉再打開一次'); return; }
  const s = ws = new WebSocket(`wss://${CHAT_HOST}/ws?as=admin&t=${data.t}`);
  s.onmessage = (e) => {
    if (s !== ws || e.data === 'pong') return;
    const d = JSON.parse(e.data);
    draw(ON[d.type]?.(d) || '');
  };
  s.onclose = () => { if (s === ws) { ws = null; draw('連線斷了，請關掉再打開一次'); } };
}
// 今天的用量（數據面板用）；讀不到或逾時回傳 null
export async function chatUsage(signal) {
  if (!LIVE) return null;
  const { status, data } = await enter();
  if (status !== 200 || signal?.aborted) return null;
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 8000);
  const onAbort = () => ac.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const r = await fetch(`https://${CHAT_HOST}/usage?t=${data.t}`, { cache: 'no-store', signal: ac.signal });
    return r.ok ? await r.json() : null;
  } catch { return null; } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}
// 關閉、重新開放遊戲區；成功回傳現在的狀態，沒成功回傳 null（什麼都沒變）
export async function flipZone(closed) {
  if (!LIVE) return null;
  const { status, data } = await enter();
  if (status !== 200) return null;
  try {
    const r = await fetch(`https://${CHAT_HOST}/zone?t=${data.t}`, { method: 'POST', body: JSON.stringify({ closed }) });
    const zone = r.ok ? await r.json() : null;
    if (zone) zoneShut(zone.closed);
    return zone;
  } catch { return null; }
}
export function setChatAdmin(on) {
  setManage(on);
  if (!on && dlg.open) dlg.close();
}
{
  const name = el('input', 'ch-in'), row = el('div', 'ch-row');
  Object.assign(name, { type: 'text', maxLength: 6, autocomplete: 'off', placeholder: '輸入名字' });
  name.setAttribute('aria-label', '要找的名字');
  const go = btn('ch-act', '找');
  go.type = 'submit';
  row.append(name, go);
  finder.append(el('h3', '', '找人'), row, hit);
  finder.onsubmit = (e) => { e.preventDefault(); if (name.value.trim()) send({ type: 'find', n: name.value }); };
}
$('ch-admin-x').onclick = () => dlg.close();
dlg.addEventListener('close', () => { turn++; const s = ws; ws = null; try { s?.close(1000); } catch { /* 已關 */ } view = log = found = null; box.replaceChildren(); });
