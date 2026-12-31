// 數據頁的「API 總額度」：只顯示一個數字。頁面看得到時每 5 秒讀一次，切走就停；讀不到不寫 0
const DIGITS = 2, EVERY = 5000;
const money = new Intl.NumberFormat('en-US', { minimumFractionDigits: DIGITS, maximumFractionDigits: DIGITS });
const value = document.getElementById('credit-value');
let on = false, timer, turn = 0, locked = () => {};

// 往下捨：寧可少寫一點點，也不要寫得比實際多
export const creditText = (usd) => 'US$' + money.format(Math.floor(usd * 10 ** DIGITS + 1e-6) / 10 ** DIGITS);

async function tick() {
  clearTimeout(timer);
  if (!on || document.hidden) return;
  const mine = ++turn;
  let usd = null, status = 0;
  try {
    const response = await fetch('/api/private/credit', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
    status = response.status;
    if (response.ok) usd = (await response.json()).usd;
  } catch { /* 顯示暫時讀不到 */ }
  if (mine !== turn || !on) return; // 等的時候頁面收起來了，或已經有更新的一次
  if (status === 401) { locked(); return; }
  value.textContent = usd == null ? '暫時讀不到' : creditText(usd);
  value.classList.toggle('stats-unavailable', usd == null);
  timer = setTimeout(tick, EVERY);
}

export function setCredit(open, onLocked) {
  if (!value || on === open) return;
  if (onLocked) locked = onLocked;
  on = open;
  turn++;
  clearTimeout(timer);
  value.textContent = open ? '讀取中…' : '';
  if (open) tick();
}
if (value) document.addEventListener('visibilitychange', tick);
