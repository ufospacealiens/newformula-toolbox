// 聊天大廳在官網的部分：遊戲區的小卡片（手機是一條細的）、一分鐘看一次有沒有人找。聊天視窗本身在 nf-chat.js（和四款遊戲共用）
import { myAccount } from './account.js?v=aa3dc00d';
import { applyNameplateEl, avatarUrlOf, colorIndexOf, firstCharOf } from './nf-ui.js?v=5a8b048f';
import { createChat, post, saved } from './nf-chat.js?v=743bf7d8';

export { CHAT_GAMES, btn, clock, el, howLong, post } from './nf-chat.js?v=743bf7d8';
export const CHAT_HOST = 'newformula-chat.gametime-library-f5948618.workers.dev';
export const LIVE = location.hostname === 'newformula.pages.dev'; // 大廳只接受正式站；預覽站看得到樣子，不連線
const PEEK_KEY = 'nf-chat-peek', PEEK_MS = 60e3;

const $ = (id) => document.getElementById(id);
const logged = () => Boolean(myAccount()?.ready && myAccount().logged);
let inGames = false;
const chat = createChat({
  host: LIVE ? CHAT_HOST : '', admin: true, me: myAccount, ui: { applyNameplateEl, avatarUrlOf, colorIndexOf, firstCharOf },
  login: '<a class="p-login" href="/api/game/auth/start"><svg class="coin" aria-hidden="true"><use href="#coin"/></svg><span class="p-login-txt">用 Google 登入<small>首次登入領 1,000 金幣</small></span></a>',
  room: (r) => '/api/game/pass?' + new URLSearchParams({ to: r.g, r: r.c }),
  onState: () => drawDots(),
  onShut: () => zoneShut(true),
  onClose(last) { if (last) drawCard(S.online, last); peekedAt = Date.now() - PEEK_MS + 5000; peek(); },
});
const { S, dlg } = chat;
export const { face } = chat;

let peekTimer, peekedAt = 0, misses = 0, shut = false;
// 遊戲區關閉中（管理員在「數據」按的）：聊天大廳也停用；遊戲卡片由 app.js 蓋上叉叉
export function zoneShut(on) {
  if (on === shut) return;
  shut = on;
  for (const id of ['ch-card', 'ch-bar']) { $(id).classList.toggle('shut', on); $(id).inert = on; }
  if (on) { if (dlg.open) dlg.close(); S.online = null; }
  drawCard(S.online);
  document.dispatchEvent(new CustomEvent('nf-zone', { detail: on }));
}
function drawCard(n, last = []) {
  if (shut) { n = S.online = null; last = []; }
  if (Number.isFinite(n)) S.online = n;
  const lines = last.filter((m) => !S.hidden.has(m.u)).slice(-2);
  const tip = shut ? '目前關閉中' : logged() || !S.online ? '進來留一句，找人一起玩' : '登入後就能一起聊';
  for (const [id, full] of [['ch-card-n', true], ['ch-bar-n', false]]) {
    const e = $(id);
    e.hidden = S.online == null;
    e.classList.toggle('zero', !S.online);
    e.textContent = !S.online ? '現在沒人' : full ? `${S.online} 人在線` : String(S.online);
  }
  $('ch-card-last').replaceChildren(...(lines.length ? lines : [{ x: tip }]).map((m) => { const p = document.createElement('p'); if (m.n) { const b = document.createElement('b'); b.textContent = m.n; p.append(b); } p.append(m.x); return p; }));
  $('ch-bar-last').textContent = lines.length ? `${lines.at(-1).n}：${lines.at(-1).x}` : tip;
}
function drawDots() {
  const called = S.calls.some(([u, s]) => s > S.readTo && !S.hidden.has(u));
  $('ch-card-dot').hidden = $('ch-bar-dot').hidden = !called;
  for (const id of ['ch-card-rep', 'ch-bar-rep']) { $(id).hidden = !(S.boss && S.todo); $(id).textContent = `檢舉 ${S.todo}`; }
}
// 輸入過私人區密碼（chat-admin.js 會來說）
export function setManage(on) { S.unlocked = on; chat.lamp(); }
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
      const got = await post('/api/game/chat/peek');
      key = got.data.t ? got.data : null;
      saved.set(PEEK_KEY, key);
    }
    const r = await fetch(`https://${CHAT_HOST}/peek${key ? '?k=' + key.t : ''}`, { cache: 'no-store' });
    if (!r.ok) throw new Error(String(r.status));
    const data = await r.json();
    misses = 0;
    if (key && !data.ok) saved.set(PEEK_KEY, null); // 鑰匙失效，下次重新拿
    zoneShut(Boolean(data.closed));
    if (dlg.open || shut) return;
    S.calls = data.at || [];
    S.boss = Boolean(data.boss);
    S.todo = data.todo || 0;
    drawCard(data.n, data.last);
    chat.lamp();
  } catch { // 讀不到就維持原樣，5 秒後再試；連續 3 次都不行，就照平常一分鐘看一次
    if (++misses > 3) return;
    peekedAt = 0;
    clearTimeout(peekTimer);
    peekTimer = setTimeout(peek, 5000);
  }
}
export function chatMode(on) { inGames = on; peek(); }

export function initChat() {
  $('ch-enter').onclick = $('ch-bar').onclick = chat.open;
  document.addEventListener('visibilitychange', () => { if (!document.hidden) peek(); });
  document.addEventListener('nf-account', () => {
    const me = myAccount();
    $('ch-card').hidden = $('ch-bar').hidden = !me?.ready;
    if (!me?.logged) { saved.set(PEEK_KEY, null); Object.assign(S, { calls: [], boss: false, todo: 0 }); }
    chat.lamp();
    drawCard(S.online);
    peekedAt = 0;
    peek();
  });
}
