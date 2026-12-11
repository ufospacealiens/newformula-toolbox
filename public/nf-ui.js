// 官網與四款遊戲共用的等級籌碼框、商店「整修中」視窗、升級慶祝畫面
// 全程不用任何行內樣式（style="…"），符合官網 CSP 安全設定。
import { LEVELS } from './levels.js?v=db0fb1ab';

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const GEM_LEVELS = new Set([6, 8, 9, 10]);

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

// ---------- 商店「整修中」視窗 ----------
let shopDlg = null;
let shopPushedHistory = false;

function ensureShopClosedDialog() {
  if (shopDlg && shopDlg.isConnected) return shopDlg;
  const dlg = document.createElement('dialog');
  dlg.className = 'nf-closed';
  dlg.id = 'nf-shop-closed-dlg';
  dlg.setAttribute('aria-labelledby', 'nf-closed-t');
  dlg.innerHTML =
    '<button class="nf-closed-x" type="button" aria-label="關閉">✕</button>'
    + '<div class="nf-closed-room"><h2 class="nf-closed-sign" id="nf-closed-t">整修中</h2><p>商店正在裝潢，很快開門</p></div>'
    + '<button class="nf-closed-ok" type="button">知道了</button>';
  document.body.append(dlg);

  const closeShop = (fromPopState = false) => {
    if (dlg.open) dlg.close();
    if (!fromPopState && shopPushedHistory && history.state?.nfModal === 'shop-closed') {
      shopPushedHistory = false;
      try { history.back(); } catch { /* 略過 */ }
    } else if (fromPopState) {
      shopPushedHistory = false;
    }
  };

  dlg.querySelector('.nf-closed-x').addEventListener('click', () => closeShop(false));
  dlg.querySelector('.nf-closed-ok').addEventListener('click', () => closeShop(false));
  dlg.addEventListener('click', (ev) => {
    if (ev.target === dlg) closeShop(false);
  });
  dlg.addEventListener('cancel', () => {
    if (shopPushedHistory && history.state?.nfModal === 'shop-closed') {
      shopPushedHistory = false;
      try { history.back(); } catch { /* 略過 */ }
    }
  });
  window.addEventListener('popstate', () => {
    if (dlg.open) closeShop(true);
  });

  shopDlg = dlg;
  return dlg;
}

export function openShopClosedModal() {
  const dlg = ensureShopClosedDialog();
  if (dlg.open) return dlg;
  try {
    history.pushState({ ...(history.state || {}), nfModal: 'shop-closed' }, '', location.href);
    shopPushedHistory = true;
  } catch {
    shopPushedHistory = false;
  }
  dlg.showModal();
  dlg.querySelector('.nf-closed-ok')?.focus({ preventScroll: true });
  return dlg;
}

let shopDelegated = false;
export function enableShopButtons() {
  if (shopDelegated || typeof document === 'undefined') return;
  shopDelegated = true;
  document.addEventListener('click', (ev) => {
    const btn = ev.target instanceof Element ? ev.target.closest('[data-nf-shop]') : null;
    if (!btn) return;
    openShopClosedModal();
  });
}

// ---------- 升級慶祝音效與畫面 ----------
export function playLevelUpFanfare() {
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
export function createLevelUpTracker({ isSafe, isMuted, playSound } = {}) {
  let slugKey = '';
  let knownLv = 0;
  let pending = null;
  let showing = false;
  let flushTimer = 0;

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
    if (showing || !pending) return;
    if (typeof isSafe === 'function' && !isSafe()) return;
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = 0; }
    const job = pending;
    pending = null;
    const seen = readSeen(job.avatarSlug);
    if (job.toLv <= seen) return;
    writeSeen(job.avatarSlug, job.toLv);
    showing = true;
    showLevelUpModal({ ...job, isMuted, playSound }).finally(() => {
      showing = false;
      if (pending) flush();
    });
  }

  function scheduleFlush(delayMs = 0) {
    if (flushTimer) { clearTimeout(flushTimer); flushTimer = 0; }
    if (!pending) return;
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

  return { initFromAccount, noteAward, flush, scheduleFlush, dismiss };
}
