// 大廳管理＋聊天用量。要先用私人區密碼解鎖，通行證由伺服器檢查過才發，光改網頁打不開。
import { CHAT_HOST, CHAT_GAMES, LIVE, btn, clock, el, howLong, post } from './chat.js?v=19a48d20';

const $ = (id) => document.getElementById(id);
const dlg = $('ch-admin'), box = $('ch-admin-in'), fmt = new Intl.NumberFormat('zh-TW');
let ws = null, turn = 0, view = null, skew = 0, log = null, more = false, openAt = 0, asking = 0;

const enter = () => post('/api/private/chat');
const send = (data) => { if (ws?.readyState === 1) ws.send(JSON.stringify(data)); else draw('連線斷了，請關掉再打開一次'); };
const when = (t) => { const d = new Date(t); return `${d.getMonth() + 1}/${d.getDate()} ${clock(t)}`; };
const textOf = (m) => (m.r ? `〔揪團〕${CHAT_GAMES[m.r.g]?.name || ''}・${m.r.o}` : m.x || '（已過期清掉）');

// 禁言先問多久，再按一次才會生效
function acts(s, { ok = false, del = true } = {}) {
  const div = el('div', 'ch-acts');
  if (asking === s) {
    div.append(...[['1 天', 1], ['7 天', 7], ['一直', 0]].map(([text, days]) => btn('ch-act bad', text, () => { asking = openAt = 0; send({ type: 'mute', s, days }); })), btn('ch-act', '取消', () => { asking = 0; draw(); }));
    return div;
  }
  if (ok) div.append(btn('ch-act', '沒問題', () => send({ type: 'ok', s })));
  if (del) div.append(btn('ch-act', '刪訊息', () => send({ type: 'del', s })));
  div.append(btn('ch-act bad', '禁言', () => { asking = s; draw(); }));
  return div;
}
function draw(error = '') {
  if (!dlg.open) return;
  if (!view) { box.replaceChildren(el('p', 'ch-empty', error || '連線中…')); return; }
  const tiles = el('dl', 'ch-tiles');
  for (const [name, n] of [['在線', view.n], ['今天訊息', view.today], ['待處理', view.cases.length]]) {
    const d = el('div');
    d.append(el('dt', '', name), el('dd', '', fmt.format(n)));
    tiles.append(d);
  }
  const cases = view.cases.map((c) => {
    const b = el('section', 'ch-box'), p = el('p');
    p.append(el('b', '', c.n), `「${c.x}」`);
    b.append(p, el('p', 'ch-why', `${c.count} 人檢舉${c.status === 'hidden' ? '，已先藏起來' : ''}`), acts(c.s, { ok: true }));
    return b;
  });
  if (!cases.length) cases.push(el('p', 'ch-empty', '沒有要處理的檢舉'));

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
      const li = el('li'), line = btn(m.del || m.hid ? 'ch-line gone' : 'ch-line', null, () => { asking = 0; openAt = openAt === m.s ? 0 : m.s; draw(); });
      line.append(el('time', '', when(m.t)), el('b', '', m.n), textOf(m));
      li.append(line);
      if (openAt === m.s && (m.x || m.r)) li.append(acts(m.s, { ok: Boolean(m.hid && !m.del), del: !m.del }));
      ul.append(li);
    }
    past.append(log.length ? ul : el('p', 'ch-empty', '還沒有人講過話'));
    if (more) past.append(btn('ch-act', '再往前看', () => send({ type: 'log', before: log[0].s })));
  }
  const top = dlg.scrollTop;
  box.replaceChildren(...(error ? [el('p', 'ch-why', error)] : []), tiles, ...cases, muted, past);
  dlg.scrollTop = top;
}

const ON = {
  admin(d) { view = d; skew = d.now - Date.now(); },
  online(d) { if (view) view.n = d.n; },
  msg({ m }) { if (view) view.today++; log?.push(m); },
  mark(d) { const m = log?.find((x) => x.s === d.s); if (m) { m.hid = d.hid; m.del = d.del; } },
  log(d) { log = d.before && log ? [...d.list, ...log] : d.list; more = d.more; },
};
export async function openChatAdmin() {
  if (dlg.open) return;
  const mine = ++turn;
  view = log = null;
  asking = openAt = 0;
  dlg.showModal();
  draw();
  const { status, data } = await enter();
  if (mine !== turn) return;
  if (status !== 200) { draw(status === 401 ? '請先按頁尾的鎖頭輸入密碼' : '連不上，請關掉再打開一次'); return; }
  const s = ws = new WebSocket(`wss://${CHAT_HOST}/ws?as=admin&t=${data.t}`);
  s.onmessage = (e) => {
    if (s !== ws || e.data === 'pong') return;
    const d = JSON.parse(e.data);
    ON[d.type]?.(d);
    draw();
  };
  s.onclose = () => { if (s === ws) { ws = null; draw('連線斷了，請關掉再打開一次'); } };
}
// 今天的用量（數據面板用）；讀不到回傳 null
export async function chatUsage() {
  if (!LIVE) return null;
  const { status, data } = await enter();
  if (status !== 200) return null;
  try {
    const r = await fetch(`https://${CHAT_HOST}/usage?t=${data.t}`, { cache: 'no-store' });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}
export function setChatAdmin(on) {
  $('ch-manage').hidden = !on;
  if (!on && dlg.open) dlg.close();
}
$('ch-manage').onclick = openChatAdmin;
$('ch-admin-x').onclick = () => dlg.close();
dlg.addEventListener('close', () => { turn++; const s = ws; ws = null; try { s?.close(1000); } catch { /* 已關 */ } view = log = null; box.replaceChildren(); });
