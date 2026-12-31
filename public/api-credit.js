// 數據頁的「API 總額度」：頁面看得到時每 5 秒讀一次，切走就停；讀不到不寫 0
const $ = (id) => document.getElementById(id);
const DIGITS = 2, EVERY = 5000, URL_PATH = '/api/private/credit';
const money = new Intl.NumberFormat('en-US', { minimumFractionDigits: DIGITS, maximumFractionDigits: DIGITS });
const box = $('stats-credit'), value = $('credit-value'), note = $('credit-note');
const addForm = $('credit-add'), setForm = $('credit-set'), expires = $('credit-expires');
let on = false, timer, turn = 0, addId = '', locked = () => {};

// 往下捨：寧可少寫一點點，也不要寫得比實際多
export const creditText = (usd) => 'US$' + money.format(Math.floor(usd * 10 ** DIGITS + 1e-6) / 10 ** DIGITS);

function show(usd) {
  value.textContent = usd == null ? '暫時讀不到' : creditText(usd);
  value.classList.toggle('stats-unavailable', usd == null);
}

async function call(body) {
  const response = await fetch(URL_PATH, { cache: 'no-store', signal: AbortSignal.timeout(8000),
    ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
  if (response.status === 401) { locked(); throw new Error('locked'); }
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

async function tick() {
  clearTimeout(timer);
  if (!on || document.hidden) return;
  const mine = ++turn;
  let usd = null;
  try { usd = (await call()).usd; } catch { /* 顯示暫時讀不到 */ }
  if (mine !== turn || !on) return; // 等的時候已經有更新的數字，或頁面收起來了
  show(usd);
  timer = setTimeout(tick, EVERY);
}

export function setCredit(open, onLocked) {
  if (!box || on === open) return;
  if (onLocked) locked = onLocked;
  on = open;
  turn++;
  clearTimeout(timer);
  if (open) {
    value.textContent = '讀取中…';
    const next = new Date();
    next.setFullYear(next.getFullYear() + 1);
    expires.value = new Intl.DateTimeFormat('en-CA').format(next);
    tick();
  } else { value.textContent = note.textContent = ''; setForm.reset(); addForm.reset(); addId = ''; }
}

const words = { expires: '到期日要填今天以後的日期', amount: '金額要填數字', 'too-much': '比登記過的額度加起來還多，請先加一筆 US$10' };
async function submit(form, body, done) {
  const button = form.querySelector('button');
  button.disabled = true;
  note.textContent = '儲存中…';
  try {
    const data = await call(body);
    turn++; // 先前還在路上的舊數字不要蓋回來
    show(data.usd);
    note.textContent = done(data);
    form.closest('details').open = false;
    clearTimeout(timer);
    timer = setTimeout(tick, EVERY);
    return true;
  } catch (err) { note.textContent = words[err.message] || '沒有成功，請再按一次'; return false; } finally { button.disabled = false; }
}

addForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  addId ||= crypto.randomUUID(); // 沒成功再按一次用同一個編號，不會加兩筆
  if (await submit(addForm, { action: 'add', id: addId, expires: expires.value }, () => '已加 US$10')) addId = '';
});
setForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const amount = $('credit-amount'), number = Number(amount.value.replace(/,/g, ''));
  if (!amount.value.trim() || !Number.isFinite(number)) { note.textContent = words.amount; return; }
  if (await submit(setForm, { action: 'set', amount: number, currency: $('credit-currency').value }, ({ before, usd }) => {
    const gap = usd - before;
    return `已校正，和原本差 ${gap < 0 ? '−' : '+'}US$${Math.abs(gap).toFixed(4)}`;
  })) amount.value = '';
});
if (box) document.addEventListener('visibilitychange', tick);
