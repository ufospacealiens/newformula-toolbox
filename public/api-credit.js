// 數據頁的「API 總額度」：數字由電腦的 Chrome 外掛去 Google 帳單頁抓。打開數據頁、數字舊了就自己去抓；按「校正」馬上抓
const EVERY = 60000, STALE = 5 * 60000, GIVE_UP = 70000;
const money = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const $ = (id) => document.getElementById(id);
const value = $('credit-value'), when = $('credit-when'), button = $('credit-refresh');
let on = false, timer, wait, turn = 0, at = 0, busy = false, trouble = '', locked = () => {};

// 往下捨：寧可少寫一點點，也不要寫得比實際多
export const creditText = (usd) => 'US$' + money.format(Math.floor(usd * 100 + 1e-6) / 100);
export function agoText(ms) {
  const minutes = Math.max(0, Math.floor(ms / 60000));
  return minutes < 1 ? '剛剛抓的' : minutes < 60 ? `${minutes} 分鐘前抓的` : minutes < 1440 ? `${Math.floor(minutes / 60)} 小時前抓的` : `${Math.floor(minutes / 1440)} 天前抓的`;
}
const words = { 'google-login': 'Google 沒登入，抓不到', 'site-login': '請重新解鎖再按一次', 'not-found': '帳單頁讀不到，還是上次的', reload: '請重新整理這一頁再按', none: '要用電腦的 Chrome 按' };
const hasTool = () => document.documentElement.dataset.creditTool === 'on';

function draw() {
  button.disabled = busy;
  button.textContent = busy ? '抓取中…' : '校正';
  when.textContent = [trouble, at ? agoText(Date.now() - at) : ''].filter(Boolean).join('，');
}

async function load() {
  clearTimeout(timer);
  if (!on || document.hidden) return;
  const mine = ++turn;
  let data = null, status = 0;
  try {
    const response = await fetch('/api/private/credit', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
    status = response.status;
    if (response.ok) data = await response.json();
  } catch { /* 顯示暫時讀不到 */ }
  if (mine !== turn || !on) return; // 等的時候頁面收起來了，或已經有更新的一次
  if (status === 401) { locked(); return; }
  at = data?.at || 0;
  value.textContent = data ? creditText(data.usd) : '暫時讀不到';
  value.classList.toggle('stats-unavailable', !data);
  draw();
  timer = setTimeout(load, EVERY);
}

function done(result) {
  if (!busy) return;
  clearTimeout(wait);
  busy = false;
  trouble = result?.ok ? '' : words[result?.reason] || '沒抓到，還是上次的';
  draw();
  if (result?.ok) load();
}

function refresh() {
  if (busy || !on) return;
  if (!hasTool()) { trouble = words.none; draw(); return; }
  busy = true;
  trouble = '';
  draw();
  wait = setTimeout(done, GIVE_UP);
  postMessage('credit-refresh', location.origin);
}

export async function setCredit(open, onLocked) {
  if (!value || on === open) return;
  if (onLocked) locked = onLocked;
  on = open;
  turn++;
  clearTimeout(timer);
  clearTimeout(wait);
  busy = false;
  at = 0;
  trouble = '';
  value.textContent = open ? '讀取中…' : '';
  draw();
  if (!open) return;
  await load();
  if (on && hasTool() && Date.now() - at > STALE) refresh();
}

if (value) {
  button.addEventListener('click', refresh);
  document.addEventListener('visibilitychange', load);
  addEventListener('message', (event) => {
    if (event.source === window && event.origin === location.origin && event.data?.creditResult) done(event.data.creditResult);
  });
}
