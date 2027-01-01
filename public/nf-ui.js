// 官網與四款遊戲共用的等級籌碼框、共用商店與我的收藏視窗、名牌與稱號樣式、升級慶祝畫面
// 全程不用任何行內樣式（style="…"），符合官網嚴格 CSP 安全設定。
import { LEVELS, DAILY_CAP } from './levels.js?v=b82a6155';
import {
  RENAME_CARD_ID,
  SHOP_TABS,
  COLLECTION_TABS,
  SHOP_ITEMS,
  SHOP_ITEM_BY_ID,
  validEquippedId,
  titleTextOf,
  isNewShopItem,
  sortShopItems,
  SHOP_PAGE_SIZE,
} from './shop-items.js?v=79e2ffb8';
import { away, playShopSfx, unlockShopAudio, startShopBgm, stopShopBgm, stopShopSfx, isShopFxSilent, setShopFxSilent } from './shop-audio.js?v=07f922b6';
import { playStageEntrancePreview, warmShopAssets } from './shop-fx.js?v=6448b401';

export * from './shop-items.js?v=79e2ffb8';
export { playShopSfx, unlockShopAudio, setShopAudioDuck, setShopFxSilent, isShopFxSilent, getShopAudioDebugState } from './shop-audio.js?v=07f922b6';
export {
  preloadShopImage,
  warmShopAssets,
  enqueueEntranceFx,
  playStageEntrancePreview,
  playPropThrowFx,
  clearAllShopFx,
  stopEntranceFx,
  getActiveShopFxCount,
  openPropMenu,
  closePropMenu,
  startPropPick,
  stopPropPick,
  isPropPicking,
  propFabHtml,
} from './shop-fx.js?v=6448b401';

// ---------- 名字、稱號放不下時自動縮小字（主意大師 2026-12-21：不要「…」）----------
// 名字最多 6 個字；座位放不下就把字縮小（最小 8px），稱號同樣只縮不切。以 Web Animations 設字級，不用行內樣式。
const FIT_NAME_SEL = '.opp-name, .slot-name, .tok-name, .hall-name, .strip-name, .seat-name, .hb-nm-txt, .p-av-name';
const FIT_TITLE_SEL = '.nf-title-badge--seat';
const FIT_SEAT_SEL = '.opp-seat, .slot, .tok, .strip, .seat-card, [data-seat]';
const fitAnim = new WeakMap();
function setFitFont(el, px) {
  fitAnim.get(el)?.cancel();
  fitAnim.delete(el);
  if (!px) return;
  const kf = { fontSize: `${px}px` };
  const a = el.animate([kf, kf], { duration: 1, fill: 'forwards' });
  a.finish();
  fitAnim.set(el, a);
}
function shrinkTo(el, fullW, availW) {
  const cs = getComputedStyle(el);
  const pad = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
  const size = parseFloat(cs.fontSize) || 12;
  const text = Math.max(1, fullW - pad);
  const room = Math.max(1, availW - pad);
  if (text <= room + 0.5) return;
  setFitFont(el, Math.max(8, Math.floor((size * room / text) * 4) / 4 - 0.25));
}
export function fitNamesNow(root = document) {
  if (typeof document === 'undefined') return;
  for (const el of root.querySelectorAll(FIT_NAME_SEL)) {
    if (!el.isConnected || !el.offsetParent) continue;
    setFitFont(el, 0);
    el.classList.add('nf-fit');
    if (el.scrollWidth > el.clientWidth + 0.5) shrinkTo(el, el.scrollWidth, el.clientWidth);
  }
  for (const el of root.querySelectorAll(FIT_TITLE_SEL)) {
    if (!el.isConnected || !el.offsetParent) continue;
    setFitFont(el, 0);
    const seat = el.closest(FIT_SEAT_SEL), hall = el.closest('.hall-umeta'); // 挑桌子那頁：不能超過名字那一欄，不然會被金幣框蓋到
    const max = hall ? hall.clientWidth : Math.max(seat ? seat.getBoundingClientRect().width : 0, 76) + 6;
    const w = el.getBoundingClientRect().width;
    if (w > max) shrinkTo(el, w, max);
  }
}
let fitQueued = false;
function queueFit() {
  if (fitQueued) return;
  fitQueued = true;
  requestAnimationFrame(() => { fitQueued = false; fitNamesNow(); });
}
if (typeof document !== 'undefined' && typeof MutationObserver !== 'undefined') {
  const startFit = () => {
    new MutationObserver(queueFit).observe(document.body, { childList: true, subtree: true, characterData: true });
    window.addEventListener('resize', queueFit);
    document.fonts?.ready?.then(queueFit);
    document.fonts?.addEventListener?.('loadingdone', queueFit); // 字型比較晚到，名字會變寬，要再量一次
    queueFit();
  };
  if (document.body) startFit();
  else document.addEventListener('DOMContentLoaded', startFit, { once: true });
}

// ---------- 手機的返回鍵：一次只退一層（2026-12-23 主意大師同意）----------
// 以前按返回會直接離開網頁，坐在桌上的人 90 秒後就算離桌。現在有東西開著時先墊一層：聊天、小視窗先關，坐在桌上等於按「離開」。
// layers＝由上往下 { open()：開著嗎, back()：退掉它 }；彈出的 <dialog>（聊天、禮包、帳號…）這裡統一處理，商店自己會接。
function topDialog() {
  const list = [document, document.getElementById('nf-chat')?.shadowRoot].flatMap((r) => (r ? [...r.querySelectorAll('dialog[open]')] : []));
  return list.at(-1);
}
const dialogLayer = {
  open: () => Boolean(topDialog()),
  back() { const d = topDialog(); if (d.dispatchEvent(new Event('cancel', { cancelable: true }))) d.close(); }, // 跟按 Esc 一樣；動畫播到一半的不給關
};
export function guardBack(layers = []) {
  const all = [dialogLayer, ...layers], top = () => all.find((l) => l.open());
  let armed = Boolean(history.state?.nfBack), url = location.href, leaving = false, mute = 0;
  const put = (state) => { if (location.href !== url) mute = Date.now(); history.replaceState(state, '', url); };
  function sync() {
    if (leaving || history.state?.nfModal) return; // 正在退、或商店開著
    const busy = Boolean(top());
    if (busy && !armed) { armed = true; history.pushState({ nfBack: 1 }, '', location.href); }
    if (armed) url = location.href;
    if (!busy && armed) { armed = false; leaving = true; history.back(); setTimeout(() => { leaving = false; }, 1000); }
  }
  window.addEventListener('popstate', () => {
    if (leaving) { leaving = false; mute = Date.now(); put(null); sync(); return; }
    if (!armed || history.state?.nfBack) return; // 退掉的是商店那一層
    armed = false;
    mute = Date.now();
    put(null);
    top()?.back();
    sync();
  });
  // 墊的那一層網址可能不一樣（例如 #games 和 #liar-dice）：退一層不是要換頁
  window.addEventListener('hashchange', (ev) => { if (Date.now() - mute < 300) ev.stopImmediatePropagation(); });
  setInterval(sync, 250);
  return sync;
}

// ---------- LINE 裡面打開的網頁，Google 不給登入：請 LINE 改用手機原本的瀏覽器開（LINE 官方的做法） ----------
export const outsideLine = (href) => { const u = new URL(href, location.href); u.searchParams.set('openExternalBrowser', '1'); return u.toString(); };
if (typeof navigator !== 'undefined' && /\bLine\/\d/.test(navigator.userAgent) && !location.search.includes('openExternalBrowser=1')) location.replace(outsideLine(location.href));

// ---------- 連不上的時候：名字留著變淡、寫「連線中」，背景自己一直重試（2026-12-23 主意大師選 B） ----------
// 以前伺服器一出錯，已經登入的人會看到「用 Google 登入」，或整列不見，像是帳號沒了。
const LAST_ME = 'nf-last-me';
const link = { off: null, since: 0, timer: 0, again: null };
const linkWait = (ago) => (ago < 10e3 ? 3e3 : ago < 60e3 ? 5e3 : ago < 300e3 ? 20e3 : 60e3); // 斷越久問越慢，不要幫倒忙
export const LINKING_HTML = '<span class="nf-linking" role="status"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.6-5.9"/><path d="M20.5 3.5V8H16"/></svg>連線中</span>';
/** 連得上＝null；連不上＝上次在這台裝置看到的 { name, level, avatar, shop }，從來沒登入過就是空的 {} */
export const offlineMe = () => link.off;
/**
 * 每次問完「我是誰」都要說一聲。data＝伺服器的回答（出錯、沒網路就給 null），again()＝再問一次。連得上回 true。
 * shown＝畫面上已經有他了：第一次失敗先安靜再試一次（手機剛切回來，網路常常慢一兩秒），還是不行才變淡
 */
export function noteMe(data, again, shown) {
  clearTimeout(link.timer);
  if (data && typeof data.logged === 'boolean') {
    link.off = null; link.since = 0;
    try {
      if (data.logged) localStorage.setItem(LAST_ME, JSON.stringify({ name: data.name, level: data.level, avatar: data.avatar, shop: { equipped: data.shop?.equipped } }));
      else localStorage.removeItem(LAST_ME);
    } catch { /* 無痕模式 */ }
    // 通知共用元件（如聊天大廳 nf-chat-game.js）：用 microtask 確保呼叫端先寫好本地帳號變數再觸發
    if (typeof window !== 'undefined') queueMicrotask(() => window.dispatchEvent(new Event('nf-account')));
    return true;
  }
  link.again = again;
  const first = !link.since;
  link.since ||= Date.now();
  if (shown && first) { link.timer = setTimeout(knock, 1500); return false; }
  try { link.off = { ...JSON.parse(localStorage.getItem(LAST_ME)) }; } catch { link.off = {}; }
  link.timer = setTimeout(knock, linkWait(Date.now() - link.since));
  return false;
}
/** 帳號公開外觀與金幣摘要：供各遊戲切回分頁比對，資料真的有變才送 sync_shop 省用量 */
export function accountSyncSig(a) {
  if (!a?.logged) return '';
  const eq = a.shop?.equipped || {};
  return [a.name || '', a.avatar?.slug || '', a.avatar?.v || 0, eq.nameplate || '', eq.entrance || '', eq.title || '', Number.isFinite(a.coins) ? a.coins : ''].join('|');
}

function knock() {
  clearTimeout(link.timer);
  if (document.hidden) link.timer = setTimeout(knock, 3000); // 沒在看就不問
  else link.again?.();
}
/** 連不上時按了要登入才能用的東西：馬上再試一次，「連線中」跳一下。連得上就回 false，照原本的做 */
export function retryMe() {
  if (!link.off) return false;
  for (const e of document.querySelectorAll('.nf-linking')) e.animate?.([{ transform: 'scale(1)' }, { transform: 'scale(1.3)' }, { transform: 'scale(1)' }], { duration: 320 });
  knock();
  return true;
}
if (typeof window !== 'undefined') window.addEventListener('online', () => { if (link.off) knock(); });

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const fmt = (n) => Math.max(0, Math.round(Number(n) || 0)).toLocaleString('en-US');
const GEM_LEVELS = new Set([6, 8, 9, 10]);
const COIN_IMG = '/shop-img/prop-coin.webp';

/** 依公開代號（或名字）算出固定的 0～7 底色編號，每次開啟一致且不露出帳號編號 */
export function colorIndexOf(seed) {
  const s = String(seed || 'player');
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % 8;
}

export function firstCharOf(name) {
  const ch = [...String(name || '').trim()][0];
  return ch || '玩';
}

export function avatarUrlOf(avatarSlug, avatarV) {
  const slug = String(avatarSlug || '').trim();
  const v = Number(avatarV) || 0;
  if (!slug || v <= 0) return '';
  return `/api/game/avatar/${encodeURIComponent(slug)}?v=${v}`;
}

export function clampLv(lv) {
  const n = Math.floor(Number(lv) || 1);
  return Math.max(1, Math.min(LEVELS.length, n));
}

export function levelTitleOf(lv) {
  return LEVELS[clampLv(lv) - 1]?.name || LEVELS[0].name;
}

// ---------- 名牌底色與稱號共用渲染輔助 ----------
export function nameplateClassOf(nameplateId, { pill = false } = {}) {
  const id = validEquippedId('nameplate', nameplateId);
  if (!id) return '';
  const item = SHOP_ITEM_BY_ID[id];
  return ['nf-np', `nf-np--${id}`, item?.dynamic ? 'nf-np--dynamic' : '', pill ? 'nf-np-pill' : '']
    .filter(Boolean)
    .join(' ');
}

export function applyNameplateEl(el, nameplateId, { pill = false } = {}) {
  if (!el) return;
  for (const c of [...el.classList]) {
    if (c === 'nf-np' || c === 'nf-np-pill' || c.startsWith('nf-np--')) {
      el.classList.remove(c);
    }
  }
  const cls = nameplateClassOf(nameplateId, { pill });
  if (cls) {
    for (const c of cls.split(' ')) el.classList.add(c);
  }
}

export function displayTitleOf(titleId, lv = 1) {
  return titleTextOf(titleId) || levelTitleOf(lv);
}

export function titleBadgeHtml({ title = '', lv = 1, size = 'seat', showFallback = true } = {}) {
  const bought = titleTextOf(title);
  if (bought) {
    const mod = size === 'lg' ? ' nf-title-badge--lg' : size === 'seat' ? ' nf-title-badge--seat' : '';
    return `<span class="nf-title-badge${mod}">${esc(bought)}</span>`;
  }
  if (!showFallback) return '';
  const lvName = levelTitleOf(lv);
  if (size === 'lg') return `<span class="nf-shop-lv-default">${esc(lvName)}</span>`;
  return `<span class="nf-seat-lv-sub">${esc(lvName)}</span>`;
}

/**
 * 產生籌碼框 HTML（無行內樣式）。
 * small = true（--s < 60px）：只寫數字、不放寶石。
 */
export function chipFrameHtml({
  lv = 1,
  name = '',
  avatarSlug = '',
  avatarV = 0,
  avatarUrl = '',
  sizeClass = 'nf-s46',
  extraClass = '',
  small = true,
  fallbackSrc = '',
} = {}) {
  const n = clampLv(lv);
  const url = avatarUrl || avatarUrlOf(avatarSlug, avatarV) || fallbackSrc;
  const cIdx = colorIndexOf(avatarSlug || name);
  const ch = firstCharOf(name);
  const cls = ['nf-av', `lv${n}`, small ? 'nf-sm' : '', sizeClass, extraClass].filter(Boolean).join(' ');
  const inner = url
    ? `<img src="${esc(url)}" alt="" decoding="async" draggable="false">`
    : esc(ch);
  const gem = !small && GEM_LEVELS.has(n)
    ? '<span class="nf-gem" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span>'
    : '';
  const noText = small ? String(n) : `LV.${n}`;
  return `<span class="${cls}" data-lv="${n}"><span class="nf-ph nf-c${cIdx}" data-ch="${esc(ch)}">${inner}</span><span class="nf-ring" aria-hidden="true"></span>${gem}<span class="nf-no">${noText}</span></span>`;
}

/** 建立或就地更新籌碼框 DOM，若照片網址沒變不重創 <img>，避免閃爍與重複下載 */
export function syncChipFrameEl(host, opts = {}) {
  if (!host) return null;
  const n = clampLv(opts.lv);
  const small = opts.small !== undefined ? Boolean(opts.small) : true;
  const url = opts.avatarUrl || avatarUrlOf(opts.avatarSlug, opts.avatarV) || opts.fallbackSrc || '';
  const cIdx = colorIndexOf(opts.avatarSlug || opts.name);
  const ch = firstCharOf(opts.name);
  const cls = ['nf-av', `lv${n}`, small ? 'nf-sm' : '', opts.sizeClass || 'nf-s46', opts.extraClass || ''].filter(Boolean).join(' ');

  let av = host.classList?.contains('nf-av') ? host : host.querySelector(':scope > .nf-av');
  if (!av) {
    av = document.createElement('span');
    av.className = cls;
    const ph = document.createElement('span');
    ph.className = `nf-ph nf-c${cIdx}`;
    const ring = document.createElement('span');
    ring.className = 'nf-ring';
    ring.setAttribute('aria-hidden', 'true');
    const no = document.createElement('span');
    no.className = 'nf-no';
    av.append(ph, ring, no);
    if (!host.classList?.contains('nf-av')) host.replaceChildren(av);
  } else {
    av.className = cls;
  }

  const ph = av.querySelector(':scope > .nf-ph');
  ph.className = `nf-ph nf-c${cIdx}`;
  const curImg = ph.querySelector('img');
  if (url) {
    if (!curImg) {
      ph.textContent = '';
      const img = document.createElement('img');
      img.alt = '';
      img.decoding = 'async';
      img.draggable = false;
      img.src = url;
      img.addEventListener('error', () => {
        if (img.parentNode === ph) ph.textContent = ch;
      }, { once: true });
      ph.append(img);
    } else if (curImg.getAttribute('src') !== url) {
      curImg.src = url;
    }
  } else if (curImg || ph.textContent !== ch) {
    ph.textContent = ch;
  }

  const wantGem = !small && GEM_LEVELS.has(n);
  let gem = av.querySelector(':scope > .nf-gem');
  if (wantGem && !gem) {
    gem = document.createElement('span');
    gem.className = 'nf-gem';
    gem.setAttribute('aria-hidden', 'true');
    for (let i = 0; i < 8; i++) gem.append(document.createElement('i'));
    av.insertBefore(gem, av.querySelector(':scope > .nf-no'));
  } else if (!wantGem && gem) {
    gem.remove();
  }

  const no = av.querySelector(':scope > .nf-no');
  const noText = small ? String(n) : `LV.${n}`;
  if (no.textContent !== noText) no.textContent = noText;
  return av;
}

// ---------- 共用金幣商店與我的收藏視窗 ----------
const shopCfg = {
  loginHref: '',
  onAccountChange: null,
};

// ---------- 點自己的大頭貼：看等級和經驗（2026-12-29 主意大師：任何地方點都要有反應，不用出大廳才看得到） ----------
let meDlg = null, meOf = null;
/** get() 回傳自己的帳號；畫面上加 data-nf-me 的地方都點得開 */
export function enableMeCard(get) {
  if (!meOf && typeof document !== 'undefined') {
    const mine = (ev) => ev.target instanceof Element && ev.target.closest('[data-nf-me], [data-nf-prop-fab]')?.matches('[data-nf-me]'); // 自己旁邊的 🎯 是丟道具，不算
    document.addEventListener('click', (ev) => { if (mine(ev)) openMeCard(); });
    document.addEventListener('keydown', (ev) => { if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.matches?.('[data-nf-me]')) { ev.preventDefault(); openMeCard(); } });
  }
  meOf = get;
}
function openMeCard() {
  const me = meOf?.(), lv = me?.level || {}, no = clampLv(lv.lv || 1), row = LEVELS[no - 1], next = LEVELS[no]?.at ?? null, eq = me?.shop?.equipped || {};
  if (!me?.logged || !me.name) return;
  if (!meDlg?.isConnected) {
    meDlg = document.createElement('dialog');
    meDlg.className = 'nf-me';
    meDlg.addEventListener('click', () => meDlg.close());
    document.body.append(meDlg);
  }
  const n = (v) => Math.max(0, Number(v) || 0), num = (v) => n(v).toLocaleString('en-US'), safe = (s) => String(s).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`), pts = n(lv.points), cap = n(lv.dailyCap) || DAILY_CAP, day = Math.min(cap, n(lv.dailyPoints)), np = nameplateClassOf(eq.nameplate, { pill: true });
  meDlg.setAttribute('aria-label', `${me.name}，LV.${no} ${row.name}`);
  meDlg.innerHTML = `<button type="button" class="nf-me-x" aria-label="關閉">×</button>
    <div class="nf-me-top">${chipFrameHtml({ lv: no, name: me.name, avatarSlug: me.avatar?.slug || '', avatarV: me.avatar?.v || 0, sizeClass: 'nf-s96', small: false })}<div><b class="nf-me-name${np ? ` ${np}` : ''}">${safe(me.name)}</b>${titleBadgeHtml({ title: eq.title, lv: no, size: 'seat', showFallback: false })}<span class="nf-me-coin"><img src="${COIN_IMG}" alt="金幣">${num(me.coins)}</span></div></div>
    <div class="nf-me-row"><b>LV.${no} ${row.name}</b><span>${next === null ? num(pts) : `${num(pts)} / ${num(next)}`}</span></div>
    <progress max="100" value="${next === null ? 100 : Math.min(100, (pts - row.at) / (next - row.at) * 100)}" aria-label="升級進度"></progress>
    <div class="nf-me-row nf-me-day"><span>${next === null ? '已經最高級' : `再 ${num(next - pts)} 升級`}</span><span class="${day >= cap ? 'is-full' : ''}">${day >= cap ? '今天拿滿了' : `今天 +${day} / ${cap}`}</span></div>`;
  meDlg.showModal();
}

export function configureShop(opts = {}) {
  if (typeof opts.loginHref === 'string') shopCfg.loginHref = opts.loginHref;
  if (typeof opts.onAccountChange === 'function') shopCfg.onAccountChange = opts.onAccountChange;
}

function resolveLoginHref() {
  if (shopCfg.loginHref) return shopCfg.loginHref;
  if (typeof document !== 'undefined') {
    const a = document.getElementById('p-login') || document.querySelector('.hall-login a');
    if (a?.getAttribute('href') && a.getAttribute('href') !== '#') return a.getAttribute('href');
  }
  return '/api/game/auth/start';
}

function newOrderId() {
  const bytes = new Uint8Array(10);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `ord-${Date.now().toString(36)}-${hex}`;
}

let shopDlg = null;
let shopPushedHistory = false;
let shopToastTimer = 0;

const shopState = {
  acct: null,
  loading: false,
  mode: 'shop',        // 'shop' | 'collection'
  tab: 'nameplate',    // 'nameplate' | 'entrance' | 'title' | 'rename'
  preview: {
    nameplate: null,   // null 表示跟隨已穿戴
    title: null,
    entrance: null,
  },
  pendingOrder: null,  // { itemId, orderId }
  buying: false,
  equipping: false,
  page: 1,             // 商店分頁的第幾頁（一頁 6 個）
  bagCat: 'nameplate', // 我的收藏：上面三格選哪一格
  bagPage: 1,
};

// 一頁 6 個；超過才出現右上角「‹ 1/2 ›」和下面的圓點＋下一頁（2026-12-21 主意大師選 B）
function pageSlice(list, page) {
  const pages = Math.max(1, Math.ceil(list.length / SHOP_PAGE_SIZE));
  const p = Math.min(Math.max(1, page || 1), pages);
  return { p, pages, items: list.slice((p - 1) * SHOP_PAGE_SIZE, p * SHOP_PAGE_SIZE) };
}
function pagerTopHtml(p, pages) {
  if (pages <= 1) return '';
  return `<span class="nf-shop-pg"><button type="button" class="nf-shop-pg-btn" data-shop-page="${p - 1}" aria-label="上一頁"${p <= 1 ? ' disabled' : ''}>‹</button>`
    + `<span class="nf-shop-pg-no">${p} / ${pages}</span>`
    + `<button type="button" class="nf-shop-pg-btn" data-shop-page="${p + 1}" aria-label="下一頁"${p >= pages ? ' disabled' : ''}>›</button></span>`;
}
function pagerBottomHtml(p, pages) {
  if (pages <= 1) return '';
  const dots = Array.from({ length: pages }, (_, i) => `<i class="${i + 1 === p ? 'is-on' : ''}"></i>`).join('');
  const btn = p < pages
    ? `<button type="button" class="nf-shop-pg-next" data-shop-page="${p + 1}">下一頁 ›</button>`
    : `<button type="button" class="nf-shop-pg-next" data-shop-page="1">‹ 回第 1 頁</button>`;
  return `<div class="nf-shop-pg-foot"><span class="nf-shop-pg-dots" aria-hidden="true">${dots}</span>${btn}</div>`;
}
const newBadgeHtml = (it) => (isNewShopItem(it) ? '<span class="nf-shop-new">NEW</span>' : '');

function notifyAccountChanged(acct) {
  if (!acct) return;
  shopState.acct = acct;
  try { shopCfg.onAccountChange?.(acct); } catch { /* ignore */ }
  if (typeof document !== 'undefined') {
    document.dispatchEvent(new CustomEvent('nf-shop-account', { detail: acct }));
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event('nf-account'));
  }
}

function showShopToast(msg) {
  const el = shopDlg?.querySelector('#nf-shop-toast');
  if (!el) return;
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(shopToastTimer);
  shopToastTimer = setTimeout(() => {
    el.hidden = true;
    el.textContent = '';
  }, 2400);
}

const ENT_ICONS = {
  ent_carpet: '🎬',
  ent_firework: '🎆',
  ent_coinrain: '🪙',
  ent_cardspin: '🃏',
  ent_thunder: '⚡',
  ent_wealthgod: '🏮',
};

function renderItemVisualHtml(item, acct) {
  const playerName = acct?.name || '玩家';
  if (item.category === 'nameplate') {
    const cls = nameplateClassOf(item.id);
    return `<span class="nf-shop-np-demo ${cls}">${esc(playerName)}</span>`;
  }
  if (item.category === 'title') {
    return `<span class="nf-title-badge">${esc(item.name)}</span>`;
  }
  if (item.category === 'entrance') {
    const av = chipFrameHtml({
      lv: acct?.level?.lv || 1,
      name: playerName,
      avatarSlug: acct?.avatar?.slug || '',
      avatarV: acct?.avatar?.v || 0,
      sizeClass: 'nf-s38',
      small: true,
    });
    return `<span class="nf-shop-ent-thumb nf-shop-ent-thumb--${esc(item.id)}">${av}</span>`;
  }
  return '<span class="nf-shop-ticket">🏷️ 改名卡</span>';
}

function ensureShopDialog() {
  if (shopDlg && shopDlg.isConnected) return shopDlg;
  const dlg = document.createElement('dialog');
  dlg.className = 'nf-shop-dlg';
  dlg.id = 'nf-shop-dlg';
  dlg.setAttribute('aria-labelledby', 'nf-shop-sign');
  dlg.innerHTML =
    '<div class="nf-shop-top">'
    + '<button class="nf-shop-x" id="nf-shop-x" type="button" aria-label="關閉商店">✕</button>'
    + '<h2 class="nf-shop-sign" id="nf-shop-sign">商店<span class="nf-shop-sign-glow" data-t="商店" aria-hidden="true"></span></h2>'
    + '<span class="nf-shop-lcd" id="nf-shop-lcd" hidden><img src="/shop-img/prop-coin.webp" alt=""><span id="nf-shop-coins">0</span></span>'
    + '</div>'
    + '<div class="nf-shop-awn" aria-hidden="true"></div>'
    + '<div id="nf-shop-guest" class="nf-shop-guest-box" hidden>'
    + '<p>登入後才能逛商店</p>'
    + '<a id="nf-shop-login-link" class="nf-shop-login-btn" href="/api/game/auth/start">用 Google 登入</a>'
    + '</div>'
    + '<div id="nf-shop-stage" class="nf-shop-stage" hidden>'
    + '<div class="nf-shop-cone" aria-hidden="true"></div>'
    + '<div class="nf-shop-podium" aria-hidden="true"></div>'
    + '<button type="button" class="nf-shop-restore" id="nf-shop-restore" disabled>恢復</button>'
    + '<button type="button" class="nf-shop-bag-btn" id="nf-shop-bag-btn">我的收藏</button>'
    + '<div class="nf-shop-me">'
    + '<span id="nf-shop-av"></span>'
    + '<div class="nf-shop-me-np" id="nf-shop-me-np">玩家</div>'
    + '<div class="nf-shop-me-tt" id="nf-shop-me-tt"></div>'
    + '</div>'
    + '</div>'
    // 登場動畫放在整個商店最前面，屋簷、招牌、分頁都在它後面（2026-12-22 主意大師）
    + '<div class="nf-shop-stage-fx" id="nf-shop-stage-fx" aria-hidden="true"></div>'
    + '<div id="nf-shop-tabs" class="nf-shop-tabs" role="tablist" hidden></div>'
    + '<div id="nf-shop-cab" class="nf-shop-cab" hidden></div>'
    + '<div id="nf-shop-confirm" class="nf-shop-confirm" hidden>'
    + '<div class="nf-shop-confirm-box" role="alertdialog" aria-labelledby="nf-shop-c-title">'
    + '<h3 id="nf-shop-c-title">確認購買</h3>'
    + '<p class="nf-shop-confirm-item" id="nf-shop-c-item"></p>'
    + '<div class="nf-shop-confirm-price"><img src="/shop-img/prop-coin.webp" alt=""><span id="nf-shop-c-price">0</span></div>'
    + '<p class="nf-shop-confirm-note">買的東西永久擁有，買錯不能退喔</p>'
    + '<div class="nf-shop-confirm-btns">'
    + '<button type="button" class="nf-shop-c-no" id="nf-shop-c-no">取消</button>'
    + '<button type="button" class="nf-shop-c-yes" id="nf-shop-c-yes">確認購買</button>'
    + '</div>'
    + '</div>'
    + '</div>'
    // 買完馬上問要不要戴（主意大師 2026-12-22 選 A）；改名卡不能戴，不會跳這個
    + '<div id="nf-shop-got" class="nf-shop-confirm" hidden>'
    + '<div class="nf-shop-confirm-box" role="alertdialog" aria-labelledby="nf-shop-g-title">'
    + '<h3 id="nf-shop-g-title">買到了！</h3>'
    + '<div class="nf-shop-got-art" id="nf-shop-g-art"></div>'
    + '<p class="nf-shop-confirm-item" id="nf-shop-g-item"></p>'
    + '<div class="nf-shop-confirm-btns">'
    + '<button type="button" class="nf-shop-c-no" id="nf-shop-g-no">先不要</button>'
    + '<button type="button" class="nf-shop-c-yes" id="nf-shop-g-yes">直接戴上</button>'
    + '</div>'
    + '</div>'
    + '</div>'
    + '<div id="nf-shop-toast" class="nf-shop-toast" role="status" hidden></div>';

  document.body.append(dlg);

  const closeShop = (fromPopState = false, force = false) => {
    if (shopState.buying && !force) {
      showShopToast('購買處理中，請稍候');
      return;
    }
    closeGotBox();
    if (!shopState.buying) shopState.pendingOrder = null;
    const fxEl = dlg.querySelector('#nf-shop-stage-fx');
    if (fxEl) fxEl.replaceChildren();
    if (dlg.open) dlg.close();
    if (!fromPopState && shopPushedHistory && history.state?.nfModal === 'shop') {
      shopPushedHistory = false;
      try { history.back(); } catch { /* ignore */ }
    } else if (fromPopState) {
      shopPushedHistory = false;
    }
  };
  dlg._nfCloseShop = closeShop;

  // 商店專用點擊聲；登場動畫一點就有自己的聲音，不疊
  dlg.addEventListener('click', (ev) => {
    const hit = ev.target instanceof Element && ev.target.closest('button, a, [data-preview-item]');
    if (!hit) return;
    const id = hit.getAttribute('data-preview-item');
    if (id && SHOP_ITEM_BY_ID[id]?.category === 'entrance') return;
    void playShopSfx('shop-click');
  }, true);
  let shopDownOut = false;
  const shopOutside = (ev) => {
    if (ev.target !== dlg) return false;
    const r = dlg.getBoundingClientRect();
    return ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom;
  };
  dlg.addEventListener('pointerdown', (ev) => { shopDownOut = ev.button === 0 && shopOutside(ev); });
  dlg.addEventListener('pointercancel', () => { shopDownOut = false; });
  dlg.addEventListener('close', () => { shopDownOut = false; stopShopSfx('ent-'); stopShopBgm(); });
  dlg.querySelector('#nf-shop-x').addEventListener('click', () => closeShop(false));
  dlg.addEventListener('click', (ev) => {
    const ok = shopDownOut && shopOutside(ev);
    shopDownOut = false;
    if (ok) closeShop(false);
  });
  dlg.addEventListener('cancel', (ev) => {
    if (shopState.buying) {
      ev.preventDefault();
      showShopToast('購買處理中，請稍候');
      return;
    }
    if (!dlg.querySelector('#nf-shop-got').hidden) {
      ev.preventDefault();
      closeGotBox();
      return;
    }
    const cf = dlg.querySelector('#nf-shop-confirm');
    if (cf && !cf.hidden) {
      ev.preventDefault();
      shopState.pendingOrder = null;
      cf.hidden = true;
      return;
    }
    if (shopPushedHistory && history.state?.nfModal === 'shop') {
      shopPushedHistory = false;
      try { history.back(); } catch { /* ignore */ }
    }
  });
  window.addEventListener('popstate', () => {
    if (!dlg.open) return;
    if (shopState.buying) {
      try { history.pushState({ ...(history.state || {}), nfModal: 'shop' }, '', location.href); shopPushedHistory = true; } catch { /* ignore */ }
      showShopToast('購買處理中，請稍候');
      return;
    }
    closeShop(true);
  });

  // 切換「我的收藏」／「回商店」
  dlg.querySelector('#nf-shop-bag-btn').addEventListener('click', () => {
    shopState.mode = shopState.mode === 'collection' ? 'shop' : 'collection';
    shopState.preview = { nameplate: null, title: null, entrance: null };
    shopState.bagPage = 1;
    renderShopDialog();
  });

  // 分頁切換
  dlg.querySelector('#nf-shop-tabs').addEventListener('click', (ev) => {
    const btn = ev.target instanceof Element ? ev.target.closest('[data-shop-tab]') : null;
    if (!btn) return;
    shopState.tab = btn.getAttribute('data-shop-tab') || 'nameplate';
    shopState.mode = 'shop';
    shopState.page = 1;
    renderShopDialog();
  });

  // 商品區與我的收藏點擊委派
  dlg.querySelector('#nf-shop-cab').addEventListener('click', (ev) => {
    const target = ev.target instanceof Element ? ev.target : null;
    if (!target) return;

    const pageBtn = target.closest('[data-shop-page]');
    if (pageBtn) {
      if (pageBtn.disabled) return;
      const n = Number(pageBtn.getAttribute('data-shop-page')) || 1;
      if (shopState.mode === 'collection') shopState.bagPage = n; else shopState.page = n;
      renderShopDialog();
      dlg.querySelector('#nf-shop-cab').scrollTop = 0;
      return;
    }

    const slotBtn = target.closest('[data-bag-cat]');
    if (slotBtn) {
      shopState.bagCat = slotBtn.getAttribute('data-bag-cat') || 'nameplate';
      shopState.bagPage = 1;
      renderShopDialog();
      return;
    }

    const offBtn = target.closest('[data-bag-off]');
    if (offBtn) {
      const cat = offBtn.getAttribute('data-bag-off') || '';
      const cur = shopState.acct?.shop?.equipped?.[cat] || '';
      if (cur) void toggleEquipItem(cur);
      return;
    }

    const goBtn = target.closest('[data-bag-goto]');
    if (goBtn) {
      shopState.mode = 'shop';
      shopState.tab = goBtn.getAttribute('data-bag-goto') || 'nameplate';
      shopState.page = 1;
      renderShopDialog();
      return;
    }

    const equipCard = target.closest('[data-equip-item]');
    if (equipCard) {
      const itemId = equipCard.getAttribute('data-equip-item') || '';
      void toggleEquipItem(itemId);
      return;
    }

    const buyBtn = target.closest('[data-buy-item]');
    if (buyBtn) {
      ev.stopPropagation();
      const itemId = buyBtn.getAttribute('data-buy-item') || '';
      const item = SHOP_ITEM_BY_ID[itemId];
      if (!item) return;
      previewItemOnStage(item);
      openConfirmPurchase(item);
      return;
    }

    const card = target.closest('[data-preview-item]');
    if (card) {
      const itemId = card.getAttribute('data-preview-item') || '';
      const item = SHOP_ITEM_BY_ID[itemId];
      if (item) previewItemOnStage(item);
    }
  });

  dlg.querySelector('#nf-shop-restore').addEventListener('click', () => {
    shopState.preview = { nameplate: null, title: null, entrance: null };
    dlg.querySelector('#nf-shop-stage-fx').replaceChildren();
    stopShopSfx('ent-');
    renderShopDialog();
  });

  // 確認購買取消／送出
  dlg.querySelector('#nf-shop-c-no').addEventListener('click', () => {
    if (shopState.buying) return;
    shopState.pendingOrder = null;
    dlg.querySelector('#nf-shop-confirm').hidden = true;
  });
  dlg.querySelector('#nf-shop-confirm').addEventListener('click', (ev) => {
    if (ev.target === ev.currentTarget && !shopState.buying) {
      shopState.pendingOrder = null;
      ev.currentTarget.hidden = true;
    }
  });
  dlg.querySelector('#nf-shop-c-yes').addEventListener('click', () => {
    void confirmBuyNow();
  });
  dlg.querySelector('#nf-shop-g-no').addEventListener('click', closeGotBox);
  dlg.querySelector('#nf-shop-got').addEventListener('click', (ev) => {
    if (ev.target === ev.currentTarget) closeGotBox();
  });
  dlg.querySelector('#nf-shop-g-yes').addEventListener('click', () => {
    const itemId = shopState.gotItemId;
    closeGotBox();
    // 已經戴著就不要再切一次（toggle 會變成拿下）
    const item = SHOP_ITEM_BY_ID[itemId];
    if (item && shopState.acct?.shop?.equipped?.[item.category] !== itemId) void toggleEquipItem(itemId);
  });

  shopDlg = dlg;
  return dlg;
}

function playEntranceOnStage(itemId) {
  const fx = shopDlg.querySelector('#nf-shop-stage-fx');
  const f = fx.getBoundingClientRect(), s = shopDlg.querySelector('#nf-shop-stage').getBoundingClientRect();
  return playStageEntrancePreview(fx, itemId, { x: s.left - f.left + s.width / 2, y: s.top - f.top + s.height * 0.42 });
}

function previewItemOnStage(item) {
  if (!item || !shopDlg) return;
  unlockShopAudio();
  if (item.category === 'nameplate') {
    shopState.preview.nameplate = item.id;
    renderShopStage();
    highlightPreviewCard(item.id);
  } else if (item.category === 'title') {
    shopState.preview.title = item.id;
    renderShopStage();
    highlightPreviewCard(item.id);
  } else if (item.category === 'entrance') {
    shopState.preview.entrance = item.id;
    renderShopStage();
    highlightPreviewCard(item.id);
    void playEntranceOnStage(item.id);
  }
}

function highlightPreviewCard(itemId) {
  if (!shopDlg) return;
  shopDlg.querySelectorAll('.nf-shop-card').forEach((el) => {
    el.classList.toggle('is-previewing', el.getAttribute('data-preview-item') === itemId);
  });
}

function closeGotBox() {
  shopState.gotItemId = '';
  const box = shopDlg?.querySelector('#nf-shop-got');
  if (box) box.hidden = true;
}

function openGotBox(item) {
  shopState.gotItemId = item.id;
  shopDlg.querySelector('#nf-shop-g-art').innerHTML = renderItemVisualHtml(item, shopState.acct);
  shopDlg.querySelector('#nf-shop-g-item').textContent = item.category === 'title' ? '新稱號' : item.name;
  shopDlg.querySelector('#nf-shop-got').hidden = false;
  shopDlg.querySelector('#nf-shop-g-yes').focus({ preventScroll: true });
}

function openConfirmPurchase(item) {
  if (!shopDlg || !shopState.acct?.logged) return;
  const acct = shopState.acct;
  const owned = acct.shop?.owned || [];
  if (!item.stackable && owned.includes(item.id)) {
    showShopToast('已擁有');
    return;
  }
  shopState.pendingOrder = { itemId: item.id, orderId: newOrderId() };
  shopState.buying = false;
  shopDlg.querySelector('#nf-shop-c-item').textContent = item.name;
  shopDlg.querySelector('#nf-shop-c-price').textContent = fmt(item.price);
  const yesBtn = shopDlg.querySelector('#nf-shop-c-yes');
  yesBtn.disabled = false;
  yesBtn.textContent = '確認購買';
  shopDlg.querySelector('#nf-shop-confirm').hidden = false;
  yesBtn.focus({ preventScroll: true });
}

async function confirmBuyNow() {
  if (shopState.buying || !shopState.pendingOrder || !shopDlg) return;
  const { itemId, orderId } = shopState.pendingOrder;
  const item = SHOP_ITEM_BY_ID[itemId];
  if (!item) return;

  const yesBtn = shopDlg.querySelector('#nf-shop-c-yes');
  shopState.buying = true;
  yesBtn.disabled = true;
  yesBtn.textContent = '處理中…';

  try {
    const res = await fetch('/api/game/shop/buy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ itemId, orderId }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 200 && data.ok) {
      shopState.pendingOrder = null;
      shopState.buying = false;
      shopDlg.querySelector('#nf-shop-confirm').hidden = true;
      const merged = { ...shopState.acct, ...data, logged: true, ready: true };
      notifyAccountChanged(merged);
      if (shopDlg.open) {
        void playShopSfx('shop-buy');
        renderShopDialog();
        if (item.stackable) showShopToast(`已買到 1 張改名卡（共 ${merged.shop?.renameCards || 1} 張）`);
        else openGotBox(item);
      }
      return;
    }
    if (data.name) notifyAccountChanged({ ...shopState.acct, ...data, logged: true, ready: true });
    if (res.status === 402 || data.error === 'insufficient-coins') {
      shopState.pendingOrder = null;
      shopState.buying = false;
      shopDlg.querySelector('#nf-shop-confirm').hidden = true;
      renderShopDialog();
      showShopToast('金幣不夠');
      return;
    }
    if (res.status === 409 && data.error === 'already-owned') {
      shopState.pendingOrder = null;
      shopState.buying = false;
      shopDlg.querySelector('#nf-shop-confirm').hidden = true;
      renderShopDialog();
      showShopToast('已擁有');
      return;
    }
    if (res.status === 401) {
      shopState.pendingOrder = null;
      shopState.buying = false;
      shopState.acct = { ready: true, logged: false };
      shopDlg.querySelector('#nf-shop-confirm').hidden = true;
      renderShopDialog();
      return;
    }
    // 網路或暫時性錯誤：保留同一個 pendingOrder.orderId，玩家再按一次也不會重複扣款
    shopState.buying = false;
    yesBtn.disabled = false;
    yesBtn.textContent = '再試一次';
    showShopToast('連線不穩，再按一次不會重複扣款');
  } catch {
    shopState.buying = false;
    yesBtn.disabled = false;
    yesBtn.textContent = '再試一次';
    showShopToast('連不上網站，再按一次不會重複扣款');
  }
}

async function toggleEquipItem(itemId) {
  if (shopState.equipping || !shopState.acct?.logged) return;
  const item = SHOP_ITEM_BY_ID[itemId];
  if (!item) return;
  const curEq = shopState.acct.shop?.equipped?.[item.category] || '';
  const nextId = curEq === item.id ? '' : item.id;
  shopState.equipping = true;
  unlockShopAudio();
  try {
    const res = await fetch('/api/game/shop/equip', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ category: item.category, itemId: nextId }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 200 && data.ok) {
      shopState.preview = { nameplate: null, title: null, entrance: null };
      const merged = { ...shopState.acct, ...data, logged: true, ready: true };
      notifyAccountChanged(merged);
      renderShopDialog();
      if (nextId && item.category === 'entrance' && shopDlg) {
        void playEntranceOnStage(nextId);
      }
      showShopToast(nextId ? `已戴上「${item.name}」` : `已拿下「${item.name}」`);
    } else {
      showShopToast('切換失敗，請稍後再試');
    }
  } catch {
    showShopToast('連不上網站，請稍後再試');
  } finally {
    shopState.equipping = false;
  }
}

function renderShopStage() {
  if (!shopDlg || !shopState.acct?.logged) return;
  const acct = shopState.acct;
  const eq = acct.shop?.equipped || {};
  const npId = shopState.preview.nameplate !== null ? shopState.preview.nameplate : (eq.nameplate || '');
  const ttId = shopState.preview.title !== null ? shopState.preview.title : (eq.title || '');
  const lv = acct.level?.lv || 1;

  syncChipFrameEl(shopDlg.querySelector('#nf-shop-av'), {
    lv,
    name: acct.name,
    avatarSlug: acct.avatar?.slug || '',
    avatarV: acct.avatar?.v || 0,
    sizeClass: 'nf-s96',
    small: false,
  });

  const npEl = shopDlg.querySelector('#nf-shop-me-np');
  npEl.textContent = acct.name || '玩家';
  applyNameplateEl(npEl, npId);

  const ttEl = shopDlg.querySelector('#nf-shop-me-tt');
  ttEl.innerHTML = titleBadgeHtml({ title: ttId, lv, size: 'lg', showFallback: true });

  // 「恢復」：試戴過才能按，按了變回自己原本戴的樣子（2026-12-22 主意大師）；我的收藏點了就是真的換，不需要
  const restore = shopDlg.querySelector('#nf-shop-restore');
  restore.hidden = shopState.mode === 'collection';
  restore.disabled = Object.values(shopState.preview).every((v) => v === null);
}

function renderShopDialog() {
  if (!shopDlg) return;
  const acct = shopState.acct;
  const logged = Boolean(acct?.logged);

  const lcd = shopDlg.querySelector('#nf-shop-lcd');
  const guestBox = shopDlg.querySelector('#nf-shop-guest');
  const stage = shopDlg.querySelector('#nf-shop-stage');
  const tabs = shopDlg.querySelector('#nf-shop-tabs');
  const cab = shopDlg.querySelector('#nf-shop-cab');

  if (!logged) {
    lcd.hidden = true;
    stage.hidden = true;
    tabs.hidden = true;
    cab.hidden = true;
    guestBox.hidden = false;
    const loginLink = shopDlg.querySelector('#nf-shop-login-link');
    loginLink.setAttribute('href', resolveLoginHref());
    return;
  }

  guestBox.hidden = true;
  lcd.hidden = false;
  stage.hidden = false;
  cab.hidden = false;
  shopDlg.querySelector('#nf-shop-coins').textContent = fmt(acct.coins);

  const bagBtn = shopDlg.querySelector('#nf-shop-bag-btn');
  const inBag = shopState.mode === 'collection';
  bagBtn.textContent = inBag ? '← 回商店' : '我的收藏';
  bagBtn.classList.toggle('is-active', inBag);

  renderShopStage();

  const ownedSet = new Set(acct.shop?.owned || []);
  const equipped = acct.shop?.equipped || {};
  const renameCards = Math.max(0, Number(acct.shop?.renameCards) || 0);

  if (inBag) {
    // 我的收藏 B：上面三格看目前穿什麼（點一格切換），下面只列自己有的，一頁 6 個（2026-12-21 主意大師選 B）
    tabs.hidden = true;
    if (!COLLECTION_TABS.some((c) => c.id === shopState.bagCat)) shopState.bagCat = 'nameplate';
    const slotsHtml = COLLECTION_TABS.map((cat) => {
      const eqItem = SHOP_ITEM_BY_ID[equipped[cat.id] || ''];
      const pic = eqItem ? renderItemVisualHtml(eqItem, acct) : '<span class="nf-bag-slot-none">—</span>';
      const on = cat.id === shopState.bagCat;
      return `<button type="button" class="nf-bag-slot${on ? ' is-on' : ''}" data-bag-cat="${esc(cat.id)}" aria-pressed="${on}">`
        + `<span class="nf-bag-slot-pic">${pic}</span>`
        + `<span class="nf-bag-slot-cat">${esc(cat.label)}</span>`
        + `<small>${esc(eqItem ? eqItem.name : '沒有戴')}</small></button>`;
    }).join('');
    const cat = COLLECTION_TABS.find((c) => c.id === shopState.bagCat);
    const mine = sortShopItems(SHOP_ITEMS.filter((it) => it.category === cat.id && ownedSet.has(it.id)));
    let listHtml;
    if (!mine.length) {
      listHtml = `<div class="nf-bag-bar"><span>我的${esc(cat.label)}</span></div>`
        + `<div class="nf-bag-empty"><p>${esc(cat.emptyText)}</p>`
        + `<button type="button" class="nf-bag-go" data-bag-goto="${esc(cat.id)}">去商店看看</button></div>`;
    } else {
      const { p, pages, items } = pageSlice(mine, shopState.bagPage);
      shopState.bagPage = p;
      const cards = items.map((it) => {
        const isEq = equipped[it.category] === it.id;
        return `<div class="nf-shop-card${isEq ? ' is-previewing' : ''}" data-equip-item="${esc(it.id)}">`
          + newBadgeHtml(it)
          + `<div class="nf-shop-pic">${renderItemVisualHtml(it, acct)}</div>`
          + `<div class="nf-shop-nm">${esc(it.name)}</div>`
          + `<button type="button" class="nf-shop-buy-btn${isEq ? ' is-equipped' : ''}">${isEq ? '使用中' : '戴上'}</button>`
          + '</div>';
      }).join('');
      const offOn = !equipped[cat.id];
      const offCard = `<button type="button" class="nf-bag-off${offOn ? ' is-on' : ''}" data-bag-off="${esc(cat.id)}">不戴</button>`;
      listHtml = `<div class="nf-bag-bar"><span>我的${esc(cat.label)}（${mine.length} 款）</span>${pagerTopHtml(p, pages)}</div>`
        + `<div class="nf-shop-grid">${cards}${offCard}</div>`
        + pagerBottomHtml(p, pages);
    }
    cab.innerHTML =
      `<div class="nf-bag-bar"><span>目前穿戴</span>${renameCards ? `<span class="nf-bag-chip">改名卡 ${renameCards} 張</span>` : ''}</div>`
      + `<div class="nf-bag-slots">${slotsHtml}</div>`
      + listHtml;
    return;
  }

  tabs.hidden = false;
  tabs.innerHTML = SHOP_TABS.map((t) => {
    const on = t.id === shopState.tab;
    const hasNew = SHOP_ITEMS.some((it) => it.category === t.id && isNewShopItem(it));
    return `<button type="button" role="tab" class="nf-shop-tab${on ? ' is-on' : ''}" data-shop-tab="${esc(t.id)}" aria-selected="${on}">${esc(t.label)}${hasNew ? '<span class="nf-shop-tab-new">NEW</span>' : ''}</button>`;
  }).join('');

  const { p: page, pages, items } = pageSlice(sortShopItems(SHOP_ITEMS.filter((it) => it.category === shopState.tab)), shopState.page);
  shopState.page = page;
  const gridHtml = items.map((it) => {
    const isEq = equipped[it.category] === it.id;
    const isOwn = ownedSet.has(it.id);
    const previewId = shopState.preview[it.category];
    const cardCls = `nf-shop-card${previewId === it.id ? ' is-previewing' : ''}`;
    let btnHtml;
    if (isEq) {
      btnHtml = '<span class="nf-shop-buy-btn is-equipped">使用中</span>';
    } else if (isOwn) {
      btnHtml = '<span class="nf-shop-buy-btn is-owned">已擁有</span>';
    } else {
      btnHtml = `<button type="button" class="nf-shop-buy-btn" data-buy-item="${esc(it.id)}"><img src="${COIN_IMG}" alt="">${fmt(it.price)}</button>`;
    }
    const entHint = it.category === 'entrance' ? `${ENT_ICONS[it.id] || ''} ` : '';
    return `<div class="${cardCls}" data-preview-item="${esc(it.id)}">`
      + newBadgeHtml(it)
      + `<div class="nf-shop-pic">${renderItemVisualHtml(it, acct)}</div>`
      + `<div class="nf-shop-nm">${entHint}${esc(it.name)}</div>`
      + btnHtml
      + '</div>';
  }).join('');

  const topBar = pages > 1 ? `<div class="nf-bag-bar nf-shop-pgbar"><span>新品排前面</span>${pagerTopHtml(page, pages)}</div>` : '';
  cab.innerHTML = `${topBar}<div class="nf-shop-grid">${gridHtml}</div>${pagerBottomHtml(page, pages)}`;
}

async function fetchLatestShopAccount() {
  try {
    const res = await fetch('/api/game/me', { cache: 'no-store', credentials: 'include' });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export async function openShopModal(opts = {}) {
  if (!opts.account?.logged && retryMe()) return null;
  unlockShopAudio();
  warmShopAssets();
  const dlg = ensureShopDialog();
  if (opts.loginHref) shopCfg.loginHref = opts.loginHref;
  shopState.mode = opts.mode === 'collection' ? 'collection' : 'shop';
  if (opts.tab && SHOP_TABS.some((t) => t.id === opts.tab)) {
    shopState.tab = opts.tab;
  }
  shopState.preview = { nameplate: null, title: null, entrance: null };
  shopState.page = 1;
  shopState.bagPage = 1;
  if (!shopState.buying) {
    shopState.pendingOrder = null;
    dlg.querySelector('#nf-shop-confirm').hidden = true;
  }
  closeGotBox();

  if (opts.account) {
    shopState.acct = opts.account;
  }

  if (!dlg.open) {
    try {
      history.pushState({ ...(history.state || {}), nfModal: 'shop' }, '', location.href);
      shopPushedHistory = true;
    } catch {
      shopPushedHistory = false;
    }
    renderShopDialog();
    dlg.showModal();
    startShopBgm();
    dlg.querySelector('#nf-shop-x')?.focus({ preventScroll: true });
  } else {
    renderShopDialog();
  }

  const fresh = await fetchLatestShopAccount();
  if (fresh) {
    shopState.acct = fresh;
    if (fresh.logged) notifyAccountChanged(fresh);
    if (dlg.open) renderShopDialog();
  }
  return dlg;
}

// 相容舊函式呼叫名稱，直接開啟正式商店（原本的「整修中」視窗已完全移除）
export const openShopClosedModal = openShopModal;

let shopDelegated = false;
export function enableShopButtons() {
  if (shopDelegated || typeof document === 'undefined') return;
  shopDelegated = true;
  document.addEventListener('click', (ev) => {
    const btn = ev.target instanceof Element ? ev.target.closest('[data-nf-shop]') : null;
    if (!btn) return;
    const tab = btn.getAttribute('data-nf-shop-tab') || '';
    const mode = btn.getAttribute('data-nf-shop-mode') || 'shop';
    void openShopModal({ tab: tab || undefined, mode });
  });
}

/** 遊戲開局或強制離開時收掉商店視窗（避免房內開商店後音樂蓋過牌局） */
export function closeShopModal() {
  if (typeof document === 'undefined') return;
  const dlg = document.getElementById('nf-shop-dlg');
  if (!dlg || !dlg.open) return;
  if (typeof dlg._nfCloseShop === 'function') dlg._nfCloseShop(false, true);
  else try { dlg.close(); } catch { /* ignore */ }
}

// ---------- 升級慶祝音效與畫面 ----------
export function playLevelUpFanfare() {
  if (away() || isShopFxSilent()) return;
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    const out = ctx.createGain();
    out.gain.value = 0.28;
    out.connect(ctx.destination);
    const notes = [
      [523.25, 0.0, 0.14],
      [659.25, 0.11, 0.14],
      [783.99, 0.22, 0.16],
      [1046.5, 0.34, 0.55],
    ];
    for (const [freq, start, dur] of notes) {
      const t = ctx.currentTime + start;
      const osc = ctx.createOscillator();
      const g = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.28, t + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      osc.connect(g);
      g.connect(out);
      osc.start(t);
      osc.stop(t + dur + 0.04);
    }
    setTimeout(() => { try { ctx.close(); } catch { /* ignore */ } }, 1400);
  } catch { /* 無音效支援 */ }
}

let lvlupDlg = null;

export function closeLevelUpModal() {
  if (lvlupDlg && lvlupDlg.open) {
    try { lvlupDlg.close(); } catch { /* ignore */ }
  }
}

export function showLevelUpModal({ fromLv, toLv, name = '', avatarSlug = '', avatarV = 0, isMuted = null, playSound = null } = {}) {
  const oldN = clampLv(fromLv);
  const newN = clampLv(toLv);
  if (newN <= oldN) return Promise.resolve();

  if (!lvlupDlg || !lvlupDlg.isConnected) {
    const dlg = document.createElement('dialog');
    dlg.className = 'nf-lvlup';
    dlg.id = 'nf-lvlup-dlg';
    dlg.setAttribute('aria-labelledby', 'nf-lvlup-title');
    dlg.innerHTML =
      '<div class="nf-lvlup-rays" aria-hidden="true"></div>'
      + '<div class="nf-lvlup-in">'
      + '<p class="nf-lvlup-kicker">升級了！</p>'
      + '<div class="nf-lvlup-frame" id="nf-lvlup-frame"></div>'
      + '<h2 class="nf-lvlup-title" id="nf-lvlup-title"></h2>'
      + '<p class="nf-lvlup-sub" id="nf-lvlup-sub"></p>'
      + '<button class="nf-lvlup-ok" type="button">太好了</button>'
      + '</div>';
    document.body.append(dlg);
    lvlupDlg = dlg;
  }

  const dlg = lvlupDlg;
  const frameHost = dlg.querySelector('#nf-lvlup-frame');
  syncChipFrameEl(frameHost, {
    lv: newN,
    name,
    avatarSlug,
    avatarV,
    sizeClass: 'nf-s144',
    small: false,
  });
  dlg.querySelector('#nf-lvlup-title').textContent = levelTitleOf(newN);
  dlg.querySelector('#nf-lvlup-sub').textContent = `LV.${oldN} ${levelTitleOf(oldN)}  →  LV.${newN}`;

  const muted = typeof isMuted === 'function' ? Boolean(isMuted()) : false;
  if (!muted) {
    if (typeof playSound === 'function') playSound();
    else playLevelUpFanfare();
  }

  return new Promise((resolve) => {
    const okBtn = dlg.querySelector('.nf-lvlup-ok');
    const done = () => {
      okBtn.removeEventListener('click', onOk);
      dlg.removeEventListener('close', done);
      resolve();
    };
    const onOk = () => { if (dlg.open) dlg.close(); };
    okBtn.addEventListener('click', onOk);
    dlg.addEventListener('close', done);
    if (!dlg.open) dlg.showModal();
    okBtn.focus({ preventScroll: true });
  });
}

/**
 * 追蹤玩家等級變化，確保：
 * 1. 同一級只播放一次（重新整理不再跳）
 * 2. 一次跳多級合併成一次，顯示最後那一級
 * 3. 不在牌局進行中打斷，等畫面空下來才跳
 */
export const XP_FULL_TEXT = '今天的經驗已經拿滿　明天再繼續';
export function createLevelUpTracker({ isSafe, isMuted, playSound, onFull } = {}) {
  let slugKey = '';
  let knownLv = 0;
  let pending = null;
  let showing = false;
  let flushTimer = 0;
  let fullAt = 0; // 今天的經驗剛好拿滿：等畫面空下來提醒一次

  const storageKey = (slug) => `nf_seen_lv_${slug}`;
  const readSeen = (slug) => {
    if (!slug) return 0;
    try { return Number(localStorage.getItem(storageKey(slug)) || 0) || 0; } catch { return 0; }
  };
  const writeSeen = (slug, lv) => {
    if (!slug) return;
    try { localStorage.setItem(storageKey(slug), String(lv)); } catch { /* 無痕模式 */ }
  };

  function initFromAccount(acct) {
    if (!acct?.logged || !acct?.level?.lv) {
      slugKey = '';
      knownLv = 0;
      return;
    }
    const slug = acct.avatar?.slug || '';
    const lv = clampLv(acct.level.lv);
    if (!slugKey || slugKey !== slug) {
      slugKey = slug;
      knownLv = lv;
      const seen = readSeen(slug);
      if (lv > seen) writeSeen(slug, lv); // 首次載入頁面對齊目前等級，避免跨站重播
      return;
    }
    if (lv > knownLv) {
      const seen = Math.max(readSeen(slug), knownLv);
      knownLv = lv;
      if (lv > seen) {
        queue({
          fromLv: seen,
          toLv: lv,
          name: acct.name,
          avatarSlug: slug,
          avatarV: acct.avatar?.v || 0,
        });
      }
    }
  }

  function noteAward({ beforeLv, afterLv, name, avatarSlug, avatarV }) {
    const slug = avatarSlug || slugKey;
    const after = clampLv(afterLv);
    const seen = Math.max(readSeen(slug), knownLv || clampLv(beforeLv));
    knownLv = Math.max(knownLv, after);
    if (after > seen) {
      queue({ fromLv: seen, toLv: after, name, avatarSlug: slug, avatarV });
    }
  }

  /** 這一筆剛好把今天的經驗拿滿才會成立，所以一天只會有一次；什麼時候跳由 scheduleFlush 決定 */
  function noteDaily({ awarded, dailyPoints, dailyCap }) {
    if (awarded > 0 && dailyCap > 0 && dailyPoints >= dailyCap) fullAt = Date.now();
  }

  function tellFull() {
    const fresh = fullAt && Date.now() - fullAt < 600_000; // 放太久（可能已經隔天）就不講了
    fullAt = 0;
    if (fresh) onFull?.(XP_FULL_TEXT);
  }

  function queue(info) {
    if (pending) {
      pending = {
        ...info,
        fromLv: Math.min(pending.fromLv, info.fromLv),
        toLv: Math.max(pending.toLv, info.toLv),
      };
    } else {
      pending = info;
    }
    flush();
  }

  function flush() {
    if (showing || (!pending && !fullAt)) return;
    if (typeof isSafe === 'function' && !isSafe()) return;
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = 0; }
    if (!pending) { tellFull(); return; }
    const job = pending;
    pending = null;
    const seen = readSeen(job.avatarSlug);
    if (job.toLv <= seen) { flush(); return; }
    writeSeen(job.avatarSlug, job.toLv);
    showing = true;
    showLevelUpModal({ ...job, isMuted, playSound }).finally(() => {
      showing = false;
      flush(); // 還有下一個，或升級完接著提醒今天拿滿了
    });
  }

  function scheduleFlush(delayMs = 0) {
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = 0; }
    if (!pending && !fullAt) return;
    if (delayMs <= 0) { flush(); return; }
    flushTimer = setTimeout(() => {
      flushTimer = 0;
      flush();
    }, delayMs);
  }

  /** 下一局／下一手開始時自動收起升級畫面並取消等待中的延遲彈窗，絕不擋住玩家出手 */
  function dismiss() {
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = 0; }
    closeLevelUpModal();
  }

  return { initFromAccount, noteAward, noteDaily, flush, scheduleFlush, dismiss };
}
