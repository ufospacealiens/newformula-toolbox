import { chatUsage, flipZone, openChatAdmin, setChatAdmin } from './chat-admin.js?v=16d4ce07';
import { setCredit } from './api-credit.js?v=43c27adf';

const $ = (id) => document.getElementById(id);
const button = $('stats-toggle');
const panel = $('private-stats');
const content = $('stats-content');
const summary = $('stats-summary');
const age = $('stats-age');
const creditCard = $('stats-credit'); // 數字由 api-credit.js 每 5 秒更新，重畫時搬回同一格
const unavailable = '暫時讀不到';
const countFormat = new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 0 });
const smallFormat = new Intl.NumberFormat('zh-TW', { maximumFractionDigits: 2 });
const updateFormat = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Australia/Sydney', dateStyle: 'short', timeStyle: 'short' });
let pending;
let updatedAt;
let ageTimer;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function format(value, unit, showUnit = true) {
  if (value == null) return unavailable;
  const decimal = unit?.startsWith('GB');
  const amount = decimal && value > 0 && value < 0.01 ? '<0.01' : (decimal ? smallFormat : countFormat).format(value);
  return unit && showUnit ? `${amount} ${unit}` : amount;
}

const quotaNames = new Map([
  ['遊戲房間存放容量', ['遊戲房間：存放空間']],
  ['網站後台今天的請求', ['網站後台今天被呼叫幾次']],
  ['R2 本月標準容量（估算）', ['雲端檔案空間（本月平均）', 'R2']],
  ['R2 本月寫入（A 類）', ['雲端檔案：上傳、修改次數', 'R2 A 類']],
  ['R2 本月讀取（B 類）', ['雲端檔案：下載、讀取次數', 'R2 B 類']],
  ['D1 今天讀取', ['資料庫：今天查資料筆數', 'D1']],
  ['D1 今天寫入', ['資料庫：今天存資料筆數', 'D1']],
  ['D1 存放容量', ['資料庫：存放空間', 'D1']],
  ['遊戲房間今天的呼叫（分析值）', ['遊戲房間：今天的連線訊息數']],
  ['遊戲房間今天的運算用量', ['遊戲房間：今天的運算量']],
  ['遊戲房間今天讀取', ['遊戲房間：今天讀資料筆數']],
  ['遊戲房間今天寫入', ['遊戲房間：今天存資料筆數']],
]);
const plainName = (label) => quotaNames.get(label)?.[0] ?? label;

function barRow(label, used, limit, caption, palette) {
  const row = el('li', 'stats-row');
  const line = el('div', 'stats-line');
  const name = el('span', 'stats-label', plainName(label));
  const tag = quotaNames.get(label)?.[1];
  if (tag) name.append(el('small', 'stats-tag', '〔' + tag + '〕'));
  line.append(name, el('span', 'stats-value', caption));
  const track = el('div', used > 0 && palette === 'green' ? 'stats-track stats-used' : 'stats-track');
  track.setAttribute('aria-hidden', 'true');
  if (used != null) {
    const progress = el('progress', `stats-progress ${palette}`);
    progress.max = limit;
    progress.value = used;
    track.append(progress);
  }
  row.append(line, track);
  return row;
}

function quotaRow({ label, used, limit, unit }) {
  if (unit === '列') unit = '筆';
  const palette = used >= limit * 0.95 ? 'red' : used >= limit * 0.8 ? 'yellow' : 'green';
  return barRow(label, used, limit, `${format(used, unit, false)} / ${format(limit, unit)}`, palette);
}

// 最上面三個燈：一個地方一格，先看這裡就知道要不要往下滑
const lampWords = { ok: '✓ 正常', near: '⚠ 快滿了', full: '⚠ 滿了', tidy: '⚠ 該整理了', error: '⚠ 有錯誤', drops: '⚠ 常斷線', part: '部分讀不到', missing: '讀不到' };
function lampCard(name, { state, highest }, side = '') {
  const card = el('div', 'stats-card');
  card.dataset.state = state;
  const used = highest == null ? '' : highest > 0 && highest < 1 ? '用不到 1%' : `最高用到 ${Math.round(highest)}%`;
  const more = state === 'missing' ? '等一下再看' : side || used || (state === 'ok' ? '檢查都通過' : '往下看');
  card.append(el('dt', '', name), el('dd', '', lampWords[state]), el('dd', '', more));
  return card;
}

// GitHub 看的是單一專案有多大，不是容量快滿：不寫「用到幾 %」，只有超過建議大小才變黃
function sizeRow({ label, used, limit, unit }) {
  return barRow(label, used, limit, format(used, unit), used > limit ? 'yellow' : 'green');
}

// Firebase 不能自動讀，整格是一個按鈕，打開它自己的用量頁
function doorCard(name, url) {
  const card = el('div', 'stats-card stats-door');
  const link = el('a', '', '看用量 ›');
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener';
  const go = el('dd');
  go.append(link);
  card.append(el('dt', '', name), go, el('dd', '', '點開看'));
  return card;
}

function showSummary(message, level = '') {
  summary.dataset.level = level;
  summary.textContent = message;
}

function updateAge() {
  if (!updatedAt) { age.textContent = ''; return; }
  const minutes = Math.max(0, Math.floor((Date.now() - updatedAt) / 60000));
  age.textContent = minutes ? `${minutes} 分鐘前更新` : '剛剛更新';
}

// 聊天大廳自己用了多少（數字由聊天伺服器自己算，不會延遲）
function renderChat(use) {
  $('stats-chat').replaceChildren(...[
    ['今天的連線訊息數', use?.calls, 100000, '次'], ['今天存資料筆數', use?.rows, 100000, '筆'], ['存放空間', use ? use.bytes / 1e9 : null, 1, 'GB'],
  ].map(([label, used, limit, unit]) => quotaRow({ label, used, limit, unit })));
  $('stats-chat-note').textContent = use
    ? `今天聊了 ${format(use.messages)} 句，現在 ${format(use.online)} 人在線，留著 ${format(use.kept)} 句（滿 30 天自動刪）。前兩項和遊戲共用額度，已經算在上面的「遊戲房間」裡。`
    : `聊天大廳的用量${unavailable}。`;
}

// 遊戲區總開關（主意大師 2026-12-23）。關閉會讓所有人馬上斷線，所以要再按一次才算；開放按一次就好
const zoneSw = $('zone-sw'), zoneText = $('zone-sw-t');
let zone = null, zoneSure = 0, zoneBusy = false;
function drawZone(text = '') {
  const known = Boolean(zone), closed = Boolean(zone?.closed), late = zone?.left?.length || 0;
  zoneSw.disabled = !known || zoneBusy;
  zoneSw.classList.toggle('off', closed);
  zoneSw.setAttribute('aria-checked', String(known && !closed));
  zoneText.textContent = text || (!known ? unavailable : (closed ? '目前關閉中' : '開放中') + (late ? `，還有 ${late} 款沒通知到，會自動再試` : ''));
}
zoneSw.onclick = async () => {
  if (!zone || zoneBusy) return;
  const closed = !zone.closed;
  if (closed && Date.now() > zoneSure) {
    zoneSure = Date.now() + 4000;
    drawZone('再按一次就關閉');
    setTimeout(() => { if (!zoneBusy && Date.now() >= zoneSure) drawZone(); }, 4050);
    return;
  }
  zoneSure = 0;
  zoneBusy = true;
  drawZone(closed ? '關閉中…' : '開放中…');
  const done = await flipZone(closed);
  zoneBusy = false;
  if (done) zone = done;
  drawZone(done ? '' : '沒有成功，請再按一次');
};

function render(data, chat) {
  const { level, red, yellow, tidy, unstable, incomplete } = data.summary;
  const warnings = [red.length ? `需注意：${red.map(plainName).join('、')}` : '', yellow.length ? `接近上限：${yellow.map(plainName).join('、')}` : '', tidy.length ? `建議整理：GitHub 的${tidy.join('、')}` : '', unstable ? '今天連線中斷特別多' : '', incomplete ? '部分數據暫時讀不到' : ''].filter(Boolean);
  showSummary(warnings.join('。') || '一切正常，免費額度都還很夠', level);

  const { state } = data.lamps.github;
  const size = state === 'tidy' ? `${tidy.join('、')}有點大，還能上傳` : state === 'ok' && data.github.connected ? '專案大小都正常' : '';
  $('stats-lamps').replaceChildren(lampCard('GitHub', data.lamps.github, size), lampCard('Cloudflare', data.lamps.cloudflare), doorCard('Firebase', data.firebase));
  $('stats-firebase').href = data.firebase;
  $('stats-github').replaceChildren(...data.github.quotas.map(sizeRow));
  const { runs, failed } = data.github;
  $('stats-github-note').textContent = data.github.connected
    ? `這個月自動檢查 ${format(runs, '次')}，${failed.length ? `沒通過：${failed.join('、')}` : '最近一次都通過'}。橫條到底＝5 GB，是建議整理的大小，不是容量上限。每個專案各算各的。`
    : '最大的專案還看不到：GitHub 的鑰匙要多開放幾個專案。';

  const cards = [
    ['已註冊人數', data.registered, '人'], ['今天流量', data.traffic, '次瀏覽'], ['R2 容量', data.r2Bytes == null ? null : data.r2Bytes / 1e9, 'GB'],
    ['今天錯誤次數', data.errors, '次', data.drops ? `另有斷線 ${format(data.drops, '次')}` : ''], // 斷線不是程式壞掉，只列出來
  ];
  $('stats-cards').replaceChildren(...cards.map(([label, value, unit, side]) => {
    const card = el('div', 'stats-card');
    const metric = el('dd', value == null ? 'stats-unavailable' : '', format(value, unit, false));
    if (value != null) metric.append(el('span', 'stats-unit', ` ${unit}`));
    card.append(el('dt', '', label), metric);
    if (side) card.append(el('dd', 'stats-side', side));
    return card;
  }), creditCard);
  $('stats-quotas').replaceChildren(...data.quotas.filter((item) => !item.group).map(quotaRow));
  for (const group of ['d1', 'rooms']) {
    const rows = data.quotas.filter((item) => item.group === group);
    $(`stats-${group}-group`).hidden = !rows.length;
    $(`stats-${group}-quotas`).replaceChildren(...rows.map(quotaRow));
  }
  $('stats-reset').textContent = `每天雪梨時間上午 ${data.resetHour} 點歸零（UTC 00:00，僅每日項目）。`;
  const most = Math.max(1, ...data.sites.map((site) => site.views ?? 0));
  $('stats-sites').replaceChildren(...data.sites.map(({ label, views }) => barRow(label, views, most, format(views, '次'), 'blue')));
  $('stats-projects').replaceChildren(...data.github.projects.map(({ label, updated, check }) => {
    const state = { passed: '✓ 檢查通過', failed: '⚠ 檢查沒過', other: '⚠ 檢查未完成或略過', unavailable: `⚠ ${unavailable}` };
    const row = el('li', 'stats-project');
    row.append(el('span', 'stats-label', label));
    if (check !== 'none') row.append(el('span', check === 'passed' ? 'stats-pass' : 'stats-warn', state[check]));
    row.append(el('small', 'stats-note', updated ? `${updateFormat.format(new Date(updated))} 更新（雪梨）` : `最後更新 ${unavailable}`));
    return row;
  }));
  renderChat(chat);
  zone = chat?.zone || null;
  drawZone();
  zoneSw.hidden = false;
  content.hidden = false;
  setCredit(true, () => setStatsUnlocked(false));
  updatedAt = data.updatedAt;
  updateAge();
  ageTimer = setInterval(updateAge, 30000);
}

function setOpen(open) {
  button.setAttribute('aria-expanded', String(open));
  panel.hidden = !open;
}

function clear() {
  setCredit(false);
  pending?.abort();
  pending = undefined;
  clearInterval(ageTimer);
  updatedAt = undefined;
  updateAge();
  showSummary('');
  content.hidden = zoneSw.hidden = true;
  $('stats-firebase').removeAttribute('href');
  zone = null;
  for (const id of ['stats-lamps', 'stats-github', 'stats-github-note', 'stats-cards', 'stats-quotas', 'stats-d1-quotas', 'stats-rooms-quotas', 'stats-reset', 'stats-chat', 'stats-chat-note', 'stats-sites', 'stats-projects']) $(id).replaceChildren();
}

export function setStatsUnlocked(unlocked) {
  if (!button) return;
  button.hidden = !unlocked;
  setChatAdmin(unlocked);
  if (!unlocked) { setOpen(false); clear(); }
}

$('stats-chat-admin').onclick = openChatAdmin;
export async function toggleStatsPanel() {
  if (!button || button.hidden) return;
  if (!panel.hidden) { setOpen(false); clear(); return; }
  setOpen(true);
  showSummary('正在讀取數據…');
  const request = new AbortController();
  const timer = setTimeout(() => request.abort(), 15000);
  pending = request;
  try {
    const [response, chat] = await Promise.all([
      fetch('/api/private/stats', { cache: 'no-store', signal: request.signal }),
      chatUsage(request.signal),
    ]);
    if (pending !== request) return;
    if (response.status === 401) { setStatsUnlocked(false); return; }
    if (!response.ok) throw new Error();
    const data = await response.json();
    if (pending === request) render(data, chat);
  } catch {
    if (pending === request) showSummary(`數據${unavailable}，請收起後再打開。`, 'red');
  } finally {
    clearTimeout(timer);
  }
}
