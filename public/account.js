// 遊戲區帳號（網頁端）：Google 登入、金幣、每日禮包、救濟金、等級、大頭貼與商店入口。伺服器在 lib/game-server.js
// 金幣與等級一律以伺服器為準；這裡只負責顯示、裁切上傳和動畫。
import { DAILY_CAP, levelOf } from './levels.js?v=b82a6155';
import { away, onAway } from './shop-audio.js?v=07f922b6';
import {
  syncChipFrameEl,
  openShopModal,
  createLevelUpTracker,
  applyNameplateEl,
  noteMe,
  offlineMe,
  LINKING_HTML,
  displayTitleOf,
  titleBadgeHtml,
  playStageEntrancePreview,
  unlockShopAudio,
  SHOP_ITEM_BY_ID,
  RENAME_CARD_ID,
} from './nf-ui.js?v=7f4f785c';

const $ = (id) => document.getElementById(id);
const fmt = (n) => Math.max(0, Math.round(n)).toLocaleString('en-US');
const NEW_FLAG = 'nf-game-new';
const AVATAR_UPLOAD_LIMIT = 60 * 1024;
let shortenAsked = false;
let me = null, inGames = false, busy = false, reliefTried = false, welcomePending = false, lastCheck = 0, flowRunning = false, lastLogged = null;
// 放在官網網址底下玩的遊戲（和伺服器 lib/game-server.js 的 PLAY 一樣），登入直接共用
const PLAY_GAMES = new Set(['avalon', 'liar-dice', 'werewolf', 'chinese-chess', 'texas-holdem']);

// ---------- 音效：全部用程式即時合成，沒有音檔 ----------
const snd = { ctx: null, out: null, noise: null, on: true, stale: false };
function resetSnd() {
  snd.stale = false;
  const old = snd.ctx;
  snd.ctx = snd.out = snd.noise = null;
  try { old?.close().catch(() => {}); } catch { /* 已經關了 */ }
}
onAway(() => {
  if (away()) {
    snd.stale = true;
    if (snd.ctx?.state === 'running') snd.ctx.suspend().catch(() => {});
  } else if (snd.ctx && !document.hidden && snd.ctx.state !== 'running') {
    snd.ctx.resume().catch(() => {});
  }
});
if (typeof window !== 'undefined') {
  const refreshSnd = () => { if (snd.stale && snd.ctx) resetSnd(); };
  for (const ev of ['touchend', 'click', 'keydown']) window.addEventListener(ev, refreshSnd, { capture: true, passive: true });
}
// 領獎音效一定要有，沒有開關（使用者 2026-12-10 決定）
function ac() {
  if (away()) return null;
  if (!snd.ctx) {
    const C = window.AudioContext || window.webkitAudioContext;
    if (!C) return null;
    try { snd.ctx = new C(); } catch { return null; }
    snd.out = snd.ctx.createGain(); snd.out.gain.value = 0.55; snd.out.connect(snd.ctx.destination);
    const len = snd.ctx.sampleRate, b = snd.ctx.createBuffer(1, len, len), d = b.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    snd.noise = b;
  }
  if (snd.ctx.state !== 'running') snd.ctx.resume().catch(() => {});
  return snd.ctx;
}
function env(g, t, vol, a, dur) {
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(vol, t + a);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
}
function tone(f, at, dur, o = {}) {
  if (!snd.on || away()) return; const c = ac(); if (!c) return;
  const t = c.currentTime + at, osc = c.createOscillator(), g = c.createGain();
  osc.type = o.type || 'square'; osc.frequency.setValueAtTime(f, t);
  if (o.to) osc.frequency.exponentialRampToValueAtTime(o.to, t + dur);
  env(g, t, o.vol ?? 0.1, o.a ?? 0.005, dur);
  osc.connect(g); g.connect(snd.out); osc.start(t); osc.stop(t + dur + 0.05);
}
function hiss(at, dur, o = {}) {
  if (!snd.on || away()) return; const c = ac(); if (!c) return;
  const t = c.currentTime + at, src = c.createBufferSource(), f = c.createBiquadFilter(), g = c.createGain();
  src.buffer = snd.noise; src.loop = true;
  f.type = o.type || 'bandpass'; f.frequency.setValueAtTime(o.f || 1200, t);
  if (o.fTo) f.frequency.exponentialRampToValueAtTime(o.fTo, t + dur);
  f.Q.value = o.q ?? 1; env(g, t, o.vol ?? 0.2, o.a ?? 0.005, dur);
  src.connect(f); f.connect(g); g.connect(snd.out); src.start(t); src.stop(t + dur + 0.05);
}
const sfx = {
  coin(i) { const k = Math.pow(2, [0, 2, 4, 5, 7][i % 5] / 12); tone(1319 * k, 0, 0.07, { vol: 0.05 }); tone(1976 * k, 0.055, 0.2, { vol: 0.05 }); },
  shake(n) { hiss(0, 0.09, { f: 700 + n * 260, q: 3, vol: 0.3 }); hiss(0.1, 0.08, { f: 950 + n * 260, q: 3, vol: 0.24 }); tone(150 + n * 35, 0, 0.1, { type: 'triangle', vol: 0.2 }); },
  pop() { hiss(0, 0.3, { type: 'highpass', f: 1500, vol: 0.3 }); tone(540, 0, 0.22, { type: 'sine', vol: 0.35, to: 110 }); },
  sparkle() { [1047, 1319, 1568, 2093, 2637].forEach((f, i) => tone(f, i * 0.06, 0.4, { type: 'triangle', vol: 0.09 })); },
  fanfare() {
    [[523, 0, 0.14], [659, 0.14, 0.14], [784, 0.28, 0.14], [1047, 0.42, 0.75]].forEach(([f, t, d]) => { tone(f, t, d, { vol: 0.06 }); tone(f / 2, t, d, { type: 'triangle', vol: 0.12 }); });
    [523, 659, 784].forEach((f) => tone(f, 0.42, 0.95, { type: 'triangle', vol: 0.06 }));
  },
  wind() { hiss(0, 2.2, { type: 'lowpass', f: 450, fTo: 1400, q: 0.6, vol: 0.12, a: 0.7 }); },
  thud() { tone(150, 0, 0.35, { type: 'sine', vol: 0.55, to: 40 }); hiss(0, 0.25, { type: 'lowpass', f: 600, vol: 0.3 }); },
  ding() { tone(880, 0, 0.15, { type: 'triangle', vol: 0.12 }); tone(1319, 0.12, 0.4, { type: 'triangle', vol: 0.12 }); },
  tap() { tone(660, 0, 0.05, { type: 'triangle', vol: 0.08 }); },
  stamp() { tone(220, 0, 0.12, { type: 'triangle', vol: 0.2, to: 120 }); hiss(0, 0.06, { f: 800, vol: 0.15 }); },
};

// ---------- 小工具 ----------
const SVG = 'http://www.w3.org/2000/svg';
function coin(className = '') {
  const s = document.createElementNS(SVG, 'svg'), u = document.createElementNS(SVG, 'use');
  u.setAttribute('href', '#coin');
  s.setAttribute('class', ('coin ' + className).trim());
  s.setAttribute('aria-hidden', 'true');
  s.append(u);
  return s;
}
function el(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}
function anim(target, kf, o) {
  const opt = { fill: 'both', ...o };
  if (!target.animate) return Promise.resolve();
  return target.animate(kf, opt).finished.catch(() => {});
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let toastTimer = 0;
function toast(text) {
  const t = $('game-toast');
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2800);
}
async function api(path, post, payload) {
  try {
    const r = await fetch('/api/game/' + path, post ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload || {}) } : { cache: 'no-store' });
    return { status: r.status, data: await r.json().catch(() => ({})) };
  } catch { return { status: 0, data: {} }; }
}

// ---------- 上方的帳號列 ----------
function setWallet(n) {
  $('wallet-num').textContent = fmt(n);
  $('wallet-num').setAttribute('aria-label', '我的金幣 ' + fmt(n));
}
const levelUpTracker = createLevelUpTracker({
  isSafe: () => inGames && !busy && !$('stage')?.open && !$('avatar-crop-dlg')?.open,
  isMuted: () => !snd.on,
  playSound: () => { ac(); sfx.fanfare(); },
});

function levelInfoOfMe(data) {
  const lv = data?.level;
  if (lv && lv.lv) return lv;
  const pts = Math.max(0, Number(lv?.points) || 0);
  const base = levelOf(pts);
  return { ...base, points: pts, dailyPoints: 0, dailyCap: DAILY_CAP };
}

function renderLevelCard() {
  if (!me?.logged) return;
  const lv = levelInfoOfMe(me);
  const shownTitle = displayTitleOf(me.shop?.equipped?.title, lv.lv);
  const lvEl = $('acct-lv-name'), ptsEl = $('acct-lv-pts'), progEl = $('acct-prog'), nextEl = $('acct-lv-next'), dayEl = $('acct-lv-day');
  if (lvEl) lvEl.textContent = `LV.${lv.lv} ${shownTitle}`;
  const isMax = lv.next === null || lv.next === undefined;
  if (ptsEl) ptsEl.textContent = isMax ? `${fmt(lv.points)} 分` : `${fmt(lv.points)} / ${fmt(lv.next)} 分`;
  if (progEl) {
    const span = isMax ? 1 : Math.max(1, lv.next - lv.at);
    const pct = isMax ? 100 : Math.max(0, Math.min(100, ((lv.points - lv.at) / span) * 100));
    progEl.value = Math.round(pct * 10) / 10;
  }
  if (nextEl) {
    nextEl.hidden = isMax;
    if (!isMax) nextEl.textContent = '下一級：？？？';
  }
  if (dayEl) {
    const dp = Math.max(0, Number(lv.dailyPoints) || 0);
    const cap = Number(lv.dailyCap) || DAILY_CAP;
    const full = dp >= cap;
    dayEl.classList.toggle('is-full', full);
    dayEl.textContent = full ? '今天滿了，明天再來' : `今天 ${fmt(dp)} / ${fmt(cap)} 分`;
  }
}

// 連不上：名字、大頭貼留著變淡，金幣框寫「連線中」；這台裝置沒登入過就只有「連線中」
function drawLink(off) {
  const known = Boolean(off?.name);
  $('wallet').classList.toggle('nf-off', Boolean(off));
  $('p-avatar').classList.toggle('nf-off', Boolean(off));
  $('p-avatar').disabled = $('p-gift').disabled = Boolean(off);
  $('p-avatar').hidden = $('p-gift').hidden = $('p-shop').hidden = Boolean(off) && !known;
  if (!off) return;
  $('player').hidden = $('p-me').hidden = false;
  $('p-guest').hidden = $('p-dot').hidden = true;
  $('p-gift').classList.remove('ready');
  $('wallet-num').innerHTML = LINKING_HTML;
  $('wallet-num').removeAttribute('aria-label');
  if (known) drawFace(off);
}
// 上方的大頭貼、名字和稱號
function drawFace(who) {
  const lv = levelInfoOfMe(who), eq = who.shop?.equipped || {}, shownTitle = displayTitleOf(eq.title, lv.lv), slug = who.avatar?.slug || '', avV = who.avatar?.v || 0;
  syncChipFrameEl($('p-av-frame'), {
    lv: lv.lv, name: who.name, avatarSlug: slug, avatarV: avV, sizeClass: 'p-av-chip', small: true,
  });
  $('p-av-name').textContent = who.name;
  applyNameplateEl($('p-av-name'), eq.nameplate, { pill: true });
  $('p-av-lv').textContent = `LV.${lv.lv} ${shownTitle}`;
  $('p-avatar').setAttribute('aria-label', `我的帳號：${who.name}，LV.${lv.lv} ${shownTitle}`);
  return { lv, eq, slug, avV };
}
function render() {
  const off = offlineMe();
  drawLink(off);
  if (off) return;
  const ready = Boolean(me?.ready);
  const logged = Boolean(ready && me.logged);
  if (logged !== lastLogged) { lastLogged = logged; document.dispatchEvent(new Event('nf-account')); }
  $('player').hidden = !ready; // 還沒設定好登入，就整條不顯示
  if (!ready) return;
  $('p-guest').hidden = me.logged;
  $('p-me').hidden = !me.logged;
  if (!me.logged) return;
  if (!busy) setWallet(me.coins);
  const can = !me.gift.claimed;
  $('p-gift').classList.toggle('ready', can);
  $('p-dot').hidden = !can;
  $('p-gift').setAttribute('aria-label', can ? '每日禮包，今天可以領' : '每日禮包');
  const { lv, eq, slug, avV } = drawFace(me);
  syncChipFrameEl($('acct-av-frame'), {
    lv: lv.lv, name: me.name, avatarSlug: slug, avatarV: avV, sizeClass: 'nf-s136', small: false,
  });
  $('acct-name').textContent = me.name;
  applyNameplateEl($('acct-name'), eq.nameplate, { pill: true });
  const titleRow = $('acct-title-row');
  if (titleRow) {
    titleRow.innerHTML = eq.title
      ? titleBadgeHtml({ title: eq.title, lv: lv.lv, size: 'lg', showFallback: false })
      : `<span class="acct-lv-sub">${lv.name}</span>`;
  }
  renderLevelCard();
  renderRenameBox();
  // 名字上限改成 6 個字以前取的長名字：打開帳號視窗請他重新取名（這次免費、不算次數）
  if (me.rename?.mustShorten && !shortenAsked && !document.querySelector('dialog[open]')) {
    shortenAsked = true;
    $('acct-dlg').showModal();
    setRenaming(true);
  }
  drawDays();
  levelUpTracker.initFromAccount(me);
}
const RENAME_PRICE = SHOP_ITEM_BY_ID[RENAME_CARD_ID].price;
let renameOrder = ''; // 付金幣改名的單號：斷線重送用同一個，不會扣兩次
function renameMode() {
  const r = me.rename || {};
  if (r.mustShorten || r.freeAvailable) return 'free';
  return Number(r.cards ?? me.shop?.renameCards) > 0 ? 'card' : 'pay';
}
function renderRenameBox() {
  const inp = $('rename-inp'), btn = $('rename-btn'), msg = $('rename-msg'), price = $('rename-price'), have = $('rename-have');
  if (!inp || !btn || !msg || !me?.logged) return;
  const mode = renameMode(), poor = mode === 'pay' && me.coins < RENAME_PRICE;
  btn.dataset.mode = poor ? 'poor' : mode; // 按下去照畫面上寫的做，不會看到免費卻扣錢
  if (document.activeElement !== inp) inp.value = me.name || '';
  inp.hidden = msg.hidden = $('rename-no').hidden = poor;
  msg.classList.remove('err');
  msg.textContent = me.rename?.mustShorten ? `名字改成最多 6 個字了，「${me.name}」超過了，請重新取一個` : '最多 6 個字';
  price.classList.toggle('is-free', mode !== 'pay');
  if (mode === 'pay') price.innerHTML = `<img src="/shop-img/prop-coin.webp" alt="金幣">${fmt(RENAME_PRICE)}`;
  else price.textContent = mode === 'card' ? '用改名卡，不扣金幣' : me.rename?.mustShorten ? '這次免費' : '第一次免費';
  have.hidden = mode === 'free';
  have.classList.toggle('err', poor);
  have.textContent = mode === 'card' ? `你還有 ${me.rename?.cards ?? me.shop?.renameCards} 張改名卡`
    : poor ? `你有 ${fmt(me.coins)} 金幣，還差 ${fmt(RENAME_PRICE - me.coins)}`
    : `你有 ${fmt(me.coins)} 金幣`;
  btn.disabled = false;
  btn.classList.toggle('is-pay', mode === 'pay' && !poor);
  btn.textContent = poor ? '知道了' : mode === 'pay' ? `確定付 ${fmt(RENAME_PRICE)}` : mode === 'card' ? '用改名卡' : '免費改名';
}
// 按名字旁的小鉛筆，另外跳出改名視窗
function setRenaming(on) {
  const dlg = $('rename-dlg');
  if (!on) { if (dlg.open) dlg.close(); return; }
  $('rename-inp').value = me.name || '';
  renderRenameBox();
  if (!dlg.open) dlg.showModal();
  if (!$('rename-inp').hidden) { $('rename-inp').focus(); $('rename-inp').select(); }
}
// 打開自己的帳號視窗：在大頭貼上播一次目前戴的登場動畫（主意大師 2026-12-22）
function playMyEntrance() {
  const id = me?.shop?.equipped?.entrance;
  const fx = $('acct-fx'), av = $('acct-av-frame');
  if (!id || !fx || !av) return;
  unlockShopAudio();
  const f = fx.getBoundingClientRect(), a = av.getBoundingClientRect();
  void playStageEntrancePreview(fx, id, { x: a.left - f.left + a.width / 2, y: a.top - f.top + a.height / 2 });
}
function drawDays() {
  const g = me.gift, full = g.claimed && g.pos === 0 && g.count > 0;
  $('gift-round').textContent = 'ROUND ' + (Math.floor((g.count - (g.claimed ? 1 : 0)) / 7) + 1);
  $('days').replaceChildren(...g.amounts.map((amount, i) => {
    const s = full || i < g.pos ? 'done' : i === g.pos ? (g.claimed ? 'tomorrow' : 'today') : 'later';
    const li = el('li', 'day ' + s + (i === 6 ? ' big' : ''));
    li.dataset.i = i;
    if (s === 'today') li.append(el('b', 'badge', '今天'));
    if (s === 'tomorrow') li.append(el('b', 'badge', '明天'));
    const coins = el('span', 'd-coins');
    for (let k = 0; k < (i === 6 ? 3 : 1); k++) coins.append(coin());
    li.append(el('span', 'd-label', `第 ${i + 1} 天${i === 6 ? '・大禮包' : ''}`), coins, el('span', 'd-amt', fmt(amount)));
    if (s === 'done') li.append(el('span', 'stamp', '已領'));
    return li;
  }));
  // 帳號視窗裡那一列：七個點，實心＝領過了，發光＝今天可以領
  $('acct-gift-days').replaceChildren(...g.amounts.map((_, i) => el('i', full || i < g.pos ? 'done' : i === g.pos && !g.claimed ? 'today' : '')));
  $('acct-gift-days').setAttribute('aria-label', g.claimed ? `領到第 ${full ? 7 : g.pos} 天` : `今天可以領第 ${g.pos + 1} 天`);
  $('acct-gift').classList.toggle('ready', !g.claimed);
  const btn = $('claim');
  btn.disabled = g.claimed;
  btn.textContent = g.claimed ? '今天領過了，明天再來' : `領取第 ${g.pos + 1} 天禮包　+${fmt(g.amounts[g.pos])}`;
}

// ---------- 領取畫面（禮盒、空投補給箱、金幣飛進錢包） ----------
const BOX = (kind) => `<div class="gbob" id="holder"><div class="box ${kind}" id="thing"><div class="box-body" id="thing-body"></div><div class="box-lid" id="thing-lid"><span class="bow"></span></div></div></div>`;
const CHUTE = 'M8 56 C 18 4, 142 4, 152 56 Q 134 46 116 56 Q 98 46 80 56 Q 62 46 44 56 Q 26 46 8 56 Z';
const CRATE = () => `<div class="drop" id="drop"><svg class="chute" id="chute" viewBox="0 0 160 100" aria-hidden="true">
  <defs><clipPath id="chute-clip"><path d="${CHUTE}"/></clipPath></defs>
  <path d="M10 56 L36 100 M44 56 L58 100 M80 56 L80 100 M116 56 L102 100 M150 56 L124 100" stroke="#25231F" stroke-width="2.5"/>
  <g clip-path="url(#chute-clip)"><rect width="160" height="60" fill="#C93A10"/><rect x="44" width="36" height="60" fill="#FFFDF6"/><rect x="116" width="36" height="60" fill="#FFFDF6"/></g>
  <path d="${CHUTE}" fill="none" stroke="#25231F" stroke-width="4" stroke-linejoin="round"/>
</svg><div class="crate" id="thing"><div class="crate-lid" id="thing-lid"></div><div class="crate-body" id="thing-body"><span>救濟金</span></div></div></div>`;

let stageAction = null, stageNum = 0;
function setStageNum(n) { stageNum = n; $('stage-num').textContent = fmt(n); }
function bumpStage() { const w = $('stage-wallet'); w.classList.remove('bump'); void w.offsetWidth; w.classList.add('bump'); }

function flash() {
  const f = el('div', 'flash'); $('zone').append(f);
  anim(f, [{ transform: 'scale(.2)', opacity: 1 }, { transform: 'scale(3)', opacity: 0 }], { duration: 520, easing: 'ease-out' }).then(() => f.remove());
}
function dust() {
  [-1, 1].forEach((d) => {
    const p = el('div', 'puff'); $('zone').append(p);
    anim(p, [{ transform: 'translateX(0) scale(.4)', opacity: 0.9 }, { transform: `translateX(${d * 80}px) scale(1.7)`, opacity: 0 }], { duration: 650, easing: 'ease-out' }).then(() => p.remove());
  });
}
function confetti() {
  const colors = ['#F2B807', '#6B4FA3', '#C93A10', '#2F5D8C', '#FFFDF6', '#B9C98C'];
  for (let i = 0; i < 46; i++) {
    const c = el('div', 'confetti');
    c.style.left = Math.random() * 100 + 'vw';
    c.style.background = colors[i % colors.length];
    $('stage').append(c);
    const drift = (Math.random() - 0.5) * 160, spin = (Math.random() - 0.5) * 1080;
    anim(c, [{ transform: 'translate(0,0) rotate(0)' }, { transform: `translate(${drift}px, 112vh) rotate(${spin}deg)` }],
      { duration: 1800 + Math.random() * 1400, delay: Math.random() * 300, easing: 'cubic-bezier(.3,.4,.6,1)' }).then(() => c.remove());
  }
}
function flyCoins(n, from, to) {
  return new Promise((res) => {
    const z = $('zone').getBoundingClientRect(), fx = z.left + z.width / 2 - 13, fy = z.top + z.height * 0.62 - 13;
    const t = $('stage-coin').getBoundingClientRect(), tx = t.left + t.width / 2 - 13, ty = t.top + t.height / 2 - 13;
    let arrived = 0;
    for (let i = 0; i < n; i++) {
      const c = el('div', 'fly');
      const s = coin('spin');
      s.style.animationDelay = -(Math.random() * 0.55).toFixed(2) + 's';
      c.append(s);
      c.style.left = fx + 'px'; c.style.top = fy + 'px';
      $('stage').append(c);
      const a = Math.random() * Math.PI * 2, r = 50 + Math.random() * 90;
      const bx = Math.cos(a) * r, by = Math.sin(a) * r * 0.7 - 50;
      anim(c, [
        { transform: 'translate(0,0) scale(.3)', opacity: 0 },
        { transform: `translate(${bx}px,${by}px) scale(1.15)`, opacity: 1, offset: 0.32 },
        { transform: `translate(${bx}px,${by + 12}px) scale(1)`, opacity: 1, offset: 0.45 },
        { transform: `translate(${tx - fx}px,${ty - fy}px) scale(.6)`, opacity: 1 },
      ], { duration: 1050, delay: i * 48, easing: 'cubic-bezier(.45,0,.3,1)' }).then(() => {
        c.remove(); arrived++;
        sfx.coin(arrived); bumpStage();
        setStageNum(arrived === n ? to : from + (to - from) * arrived / n);
        if (arrived === n) res();
      });
    }
  });
}
async function land() {
  sfx.wind();
  await anim($('drop'), [
    { transform: 'translateY(-105vh) rotate(-7deg)' },
    { transform: 'translateY(-62vh) rotate(6deg)', offset: 0.3 },
    { transform: 'translateY(-26vh) rotate(-5deg)', offset: 0.6 },
    { transform: 'translateY(-6vh) rotate(3deg)', offset: 0.85 },
    { transform: 'translateY(0) rotate(0)' },
  ], { duration: 2300, easing: 'cubic-bezier(.3,.5,.5,1)' });
  sfx.thud(); dust();
  anim($('stage-in'), [{ transform: 'translateY(0)' }, { transform: 'translateY(7px)' }, { transform: 'translateY(-3px)' }, { transform: 'translateY(0)' }], { duration: 280 });
  anim($('thing'), [{ transform: 'scale(1,1)' }, { transform: 'scale(1.12,.86)', offset: 0.3 }, { transform: 'scale(.96,1.05)', offset: 0.65 }, { transform: 'scale(1,1)' }], { duration: 450 });
  await anim($('chute'), [{ transform: 'translate(0,0) rotate(0)', opacity: 1 }, { transform: 'translate(-60px,-50px) rotate(-20deg)', opacity: 0 }], { duration: 700, delay: 150, fill: 'forwards', easing: 'ease-in' });
}

// o: kind（gift / gold / welcome / relief）、title、sub、openLabel、landTitle、landSub、doneSub、from、claim()→{ amount, to }
function showStage(o) {
  return new Promise((done) => {
    busy = true;
    const stage = $('stage'), sTitle = $('stage-title'), sAmt = $('stage-amt'), sSub = $('stage-sub'), sBtn = $('stage-btn');
    setStageNum(o.from);
    $('rays').classList.remove('on');
    sAmt.hidden = true;
    sTitle.textContent = o.title;
    sSub.textContent = o.sub || '';
    $('prize').innerHTML = o.kind === 'relief' ? CRATE() : BOX(o.kind);
    sBtn.hidden = true;
    stageAction = null;
    stage.showModal();
    const finish = (label) => {
      sBtn.hidden = false; sBtn.textContent = label; sBtn.focus({ preventScroll: true });
      const close = () => { stageAction = null; stage.close(); $('prize').replaceChildren(); busy = false; done(); };
      stageAction = close;
      if (o.auto) setTimeout(() => { if (stageAction === close) close(); }, 3200); // 自動領的，看完自己關
    };
    const ready = () => {
      if (o.landTitle) { sTitle.textContent = o.landTitle; sSub.textContent = o.landSub || ''; }
      sBtn.hidden = false; sBtn.textContent = o.openLabel; sBtn.dataset.role = 'open';
      sBtn.focus({ preventScroll: true });
      stageAction = open;
      if (o.auto) setTimeout(() => { if (stageAction === open) open(); }, 900); // 不用按，自己打開
    };
    if (o.kind === 'relief') land().then(ready); else ready();

    async function open() {
      stageAction = null; sBtn.hidden = true; sBtn.dataset.role = ''; ac(); sfx.tap();
      const claiming = o.claim();
      $('holder')?.classList.remove('gbob');
      const thing = $('thing');
      for (let n = 0; n < 3; n++) {
        sfx.shake(n);
        const d = 6 + n * 3;
        await anim(thing, [
          { transform: 'rotate(0) scale(1)' }, { transform: `rotate(${-d}deg) scale(${1 + n * 0.03})` },
          { transform: `rotate(${d}deg) scale(${1 + n * 0.05})` }, { transform: `rotate(${-d / 2}deg) scale(${1 + n * 0.03})` },
          { transform: 'rotate(0) scale(1)' },
        ], { duration: 280, easing: 'ease-in-out' });
        await wait(110);
      }
      let got;
      try { got = await claiming; } catch {
        sSub.textContent = '連不上網站，等一下再試一次';
        finish('關閉');
        return;
      }
      sfx.pop(); flash();
      anim($('thing-lid'), [
        { transform: 'translate(0,0) rotate(0)', opacity: 1 },
        { transform: 'translate(40px,-150px) rotate(30deg)', opacity: 1, offset: 0.6 },
        { transform: 'translate(70px,-230px) rotate(50deg)', opacity: 0 },
      ], { duration: 720, easing: 'cubic-bezier(.2,.7,.4,1)', fill: 'forwards' });
      anim($('thing-body'), [{ transform: 'scale(1,1)' }, { transform: 'scale(1.14,.84)', offset: 0.3 }, { transform: 'scale(.95,1.06)', offset: 0.65 }, { transform: 'scale(1,1)' }], { duration: 420 });
      $('rays').classList.add('on');
      sAmt.textContent = '+' + fmt(got.amount);
      sAmt.hidden = false;
      anim(sAmt, [{ transform: 'scale(.3)', opacity: 0 }, { transform: 'scale(1.25)', opacity: 1, offset: 0.6 }, { transform: 'scale(1)', opacity: 1 }], { duration: 460 });
      if (o.kind === 'gold' || o.kind === 'welcome') { sfx.fanfare(); confetti(); } else sfx.sparkle();
      await flyCoins(o.kind === 'gold' ? 32 : o.kind === 'welcome' ? 28 : 16, o.from, got.to);
      sfx.ding();
      if (o.doneSub) sSub.textContent = o.doneSub;
      finish('收下');
    }
  });
}

function stampCell(i) {
  const s = document.querySelector(`#days .day[data-i="${i}"] .stamp`);
  if (!s) return;
  sfx.stamp();
  anim(s, [{ transform: 'rotate(-14deg) scale(2.2)', opacity: 0 }, { transform: 'rotate(-14deg) scale(.92)', opacity: 1, offset: 0.7 }, { transform: 'rotate(-14deg) scale(1)', opacity: 1 }], { duration: 320, easing: 'ease-in' });
}

// ---------- 動作 ----------
async function welcome() {
  if (!inGames) return;
  // 寫送他的數字，不是現在剩多少：從遊戲登入的人，回到官網時可能已經玩過幾局（2026-12-24）
  const amount = welcomePending > 1 ? welcomePending : me.coins;
  welcomePending = false;
  await showStage({
    auto: true, kind: 'welcome', title: '歡迎來到新配方遊戲區', sub: '新玩家見面禮', openLabel: '打開見面禮', from: 0,
    doneSub: '這是你的起始金幣，之後每個遊戲都用它',
    claim: async () => ({ amount, to: amount }),
  });
  render();
}

// 每日禮包：登入的人進到遊戲區就自動領，不用按（使用者 2026-11-26 決定）
async function autoGift() {
  if (busy || !inGames || !me?.logged || me.gift.claimed) return;
  const pos = me.gift.pos, from = me.coins;
  const { status, data } = await api('gift', true);
  if (status !== 200) {
    if (data.name) me = { ...me, ...data };
    render();
    return;
  }
  me = { ...me, ...data };
  if (!inGames) { render(); return; } // 領獎請求還在跑時已切離遊戲區：金幣已入帳，不搶其他分區畫面
  const amounts = me.gift.amounts;
  await showStage({
    auto: true, kind: pos === 6 ? 'gold' : 'gift', from, openLabel: '打開禮包',
    title: pos === 6 ? '第 7 天大禮包！' : `第 ${pos + 1} 天禮包`,
    sub: pos === 6 ? '7 天全部領完了' : '今天的禮包自動幫你領了',
    doneSub: pos === 6 ? '明天開始新的一輪' : `明天回來可以領第 ${pos + 2} 天：${fmt(amounts[pos + 1])} 金幣`,
    claim: async () => ({ amount: data.amount, to: data.coins }),
  });
  render();
}

// 進到遊戲區：見面禮 → 每日禮包 → 救濟金，一個接一個
async function enterFlow() {
  if (flowRunning || busy || !inGames || !me?.logged) return;
  flowRunning = true;
  try {
    if (welcomePending) await welcome();
    if (inGames && !me.gift.claimed) await autoGift();
    if (inGames) maybeRelief();
  } finally {
    flowRunning = false;
  }
}

// 「開始遊玩」的連結：遊戲就在官網底下，手機從主畫面打開才會一直全螢幕（2026-12-25 主意大師）
export const playUrl = (game) => (PLAY_GAMES.has(game.id) ? `/play/${game.id}/` : '');

function maybeRelief() {
  if (!inGames || busy || reliefTried || !me?.logged || !me.relief.available) return;
  reliefTried = true;
  const from = me.coins;
  showStage({
    kind: 'relief', from, title: '有東西從天上掉下來了…', openLabel: '打開補給箱',
    landTitle: '金幣用完了嗎？', landSub: `送你救濟金，幫你補到 ${fmt(me.relief.to)} 金幣`,
    doneSub: '每個帳號只能領一次，別灰心，再來一局！',
    claim: async () => {
      const { status, data } = await api('relief', true);
      if (status !== 200) { if (data.name) me = { ...me, ...data }; throw new Error(String(status)); }
      me = { ...me, ...data };
      return { amount: data.amount, to: data.coins };
    },
  }).then(render);
}

async function claimGift() {
  if (busy || !me?.logged || me.gift.claimed) return;
  ac();
  const btn = $('claim'), pos = me.gift.pos, from = me.coins;
  btn.disabled = true;
  btn.textContent = '打開中…';
  const { status, data } = await api('gift', true);
  if (status !== 200) {
    if (data.name) me = { ...me, ...data };
    if (status === 401) await refresh();
    render();
    toast(status === 409 ? '今天已經領過了' : status === 401 ? '登入過期了，請重新登入' : '連不上網站，請稍後再試');
    return;
  }
  me = { ...me, ...data };
  $('gift-dlg').close();
  const amounts = me.gift.amounts;
  await showStage({
    kind: pos === 6 ? 'gold' : 'gift', from, openLabel: '打開禮包',
    title: pos === 6 ? '第 7 天大禮包！' : `第 ${pos + 1} 天禮包`,
    sub: pos === 6 ? '7 天全部領完了' : '',
    doneSub: pos === 6 ? '明天開始新的一輪' : `明天回來可以領第 ${pos + 2} 天：${fmt(amounts[pos + 1])} 金幣`,
    claim: async () => ({ amount: data.amount, to: data.coins }),
  });
  render();
  $('gift-dlg').showModal();
  stampCell(pos);
}

async function refresh() {
  const { status, data } = await api('me');
  if (!noteMe(status === 200 ? data : null, () => refresh().then(() => { if (inGames) enterFlow(); }), me?.ready)) { me ||= { ready: false }; render(); return; }
  const before = me;
  me = data;
  // 從遊戲回來時剛好輸光，再給一次自動出現的機會
  if (me.logged && me.relief.available && !(before?.relief?.available)) reliefTried = false;
  if (!me.logged) welcomePending = false;
  render();
}

// 彈窗防誤關：按下去在視窗外、放開也在視窗外才關，拖大頭貼或滑出框不會誤關
export function bindBackdropClose(dlg, onClose = () => dlg.close()) {
  if (!dlg) return;
  let downOut = false;
  const outside = (e) => {
    if (e.target !== dlg) return false;
    const r = dlg.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  dlg.addEventListener('pointerdown', (e) => { downOut = e.button === 0 && outside(e); });
  dlg.addEventListener('pointercancel', () => { downOut = false; });
  dlg.addEventListener('close', () => { downOut = false; });
  dlg.addEventListener('click', (e) => {
    const ok = downOut && outside(e);
    downOut = false;
    if (ok) onClose();
  });
}

function wire() {
  for (const d of [$('gift-dlg'), $('acct-dlg')]) bindBackdropClose(d);
  $('gift-x').onclick = () => $('gift-dlg').close();
  $('acct-x').onclick = () => $('acct-dlg').close();
  $('p-gift').onclick = $('acct-gift').onclick = () => { ac(); if (me?.logged) { drawDays(); $('gift-dlg').showModal(); } };
  $('p-shop')?.addEventListener('click', () => { ac(); sfx.tap(); void openShopModal({ account: me }); });
  $('p-shop-guest')?.addEventListener('click', () => { ac(); sfx.tap(); void openShopModal({ account: me }); });
  $('acct-open-shop')?.addEventListener('click', () => { ac(); sfx.tap(); void openShopModal({ account: me }); });
  $('acct-open-bag')?.addEventListener('click', () => { ac(); sfx.tap(); void openShopModal({ mode: 'collection', account: me }); });
  document.addEventListener('nf-shop-account', (ev) => {
    if (ev.detail) {
      me = { ...me, ...ev.detail };
      render();
    }
  });
  $('p-avatar').onclick = () => { setRenaming(false); renderLevelCard(); $('acct-dlg').showModal(); playMyEntrance(); };
  wireAvatarCropper();
  $('rename-open').onclick = () => {
    setRenaming(true);
  };
  $('acct-dlg').addEventListener('close', () => { setRenaming(false); $('acct-fx')?.replaceChildren(); });
  $('rename-no').onclick = () => setRenaming(false);
  $('rename-inp').addEventListener('input', () => { renameOrder = ''; });
  // 要付金幣時一定要按到「確定付」，按 Enter 選字不會扣錢
  $('rename-inp').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing && $('rename-btn').dataset.mode !== 'pay') $('rename-btn').click(); });
  $('rename-btn').onclick = async () => {
    const inp = $('rename-inp'), btn = $('rename-btn'), msg = $('rename-msg');
    if (!me?.logged || !inp || btn.disabled) return;
    if (btn.dataset.mode === 'poor') { setRenaming(false); return; }
    const nextName = inp.value.trim();
    if (!nextName) { msg.classList.add('err'); msg.textContent = '請輸入新名稱'; return; }
    if ([...nextName].length > 6 && !(me.rename?.mustShorten && nextName === me.name)) { msg.classList.add('err'); msg.textContent = '名稱最多 6 個字'; return; }
    if (/[\u0000-\u001f\u007f<>&"'`]/.test(nextName)) { msg.classList.add('err'); msg.textContent = '名稱不能包含特殊符號'; return; }
    if (nextName === me.name) { msg.classList.add('err'); msg.textContent = '新名稱跟現在一樣喔'; return; }
    const pay = btn.dataset.mode === 'pay';
    if (pay && !renameOrder) renameOrder = `rn-${crypto.randomUUID()}`;
    btn.disabled = true;
    btn.textContent = '改名中…';
    const { status, data } = await api('rename', true, pay ? { name: nextName, pay: RENAME_PRICE, orderId: renameOrder } : { name: nextName });
    if (status) renameOrder = ''; // 有收到回應才換新單號；連不上時保留，再按一次不會重複扣
    if (status === 200 && data.name) {
      me = { ...me, ...data };
      if (snd.on) { ac(); sfx.ding(); }
      render();
      setRenaming(false);
      toast(`共用名稱已改成「${me.name}」`);
      return;
    }
    if (data.name) me = { ...me, ...data };
    render();
    renderRenameBox();
    if (data.error === 'insufficient-coins') return; // 上面那行已經寫了還差多少
    msg.classList.add('err');
    msg.textContent = data.error === 'empty' ? '請輸入新名稱'
      : data.error === 'too-long' ? '名稱最多 6 個字'
      : data.error === 'invalid' ? '名稱不能包含特殊符號'
      : data.error === 'same' ? '新名稱跟現在一樣喔'
      : data.error === 'taken' ? '這個名字有人取過了'
      : data.error === 'reserved' ? '這個名字不能用'
      : status ? '改名失敗，沒有扣金幣，請再試一次'
      : '連不上網站，再按一次不會重複扣金幣';
  };
  $('claim').onclick = claimGift;
  $('stage-btn').onclick = () => stageAction?.();
  $('zone').onclick = () => { if ($('stage-btn').dataset.role === 'open') stageAction?.(); };
  $('stage').addEventListener('cancel', (e) => e.preventDefault()); // 動畫中按 Esc 不關
  $('logout-btn').onclick = async () => {
    $('logout-btn').disabled = true;
    await api('logout', true);
    $('logout-btn').disabled = false;
    me = { ready: true, logged: false };
    noteMe(me); // 這台裝置不要再記得他
    $('acct-dlg').close();
    render();
    toast('已經登出');
  };
  // 從別的分頁（例如玩完吹牛骰子）回來時，更新金幣
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !me?.logged || busy || Date.now() - lastCheck < 5000) return;
    lastCheck = Date.now();
    refresh().then(() => { if (inGames) enterFlow(); });
  });
}

// ---------- 大頭貼選擇、裁切、洗掉 EXIF 後上傳（256×256 WebP/JPEG） ----------
const CROP_STAGE = 600, CROP_RADIUS = 230;
let cropState = null;

async function decodeImageFile(file) {
  if (!file || !file.size) throw new Error('empty');
  // 拒絕 SVG（就算瀏覽器能解也不收）
  if (file.type === 'image/svg+xml' || /\.svg$/i.test(file.name || '')) throw new Error('svg');
  if (typeof createImageBitmap === 'function') {
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
      if (bmp.width > 0 && bmp.height > 0) {
        return { img: bmp, w: bmp.width, h: bmp.height, free: () => bmp.close?.() };
      }
      bmp.close?.();
    } catch { /* 換用 Image 嘗試 */ }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = () => reject(new Error('decode'));
      i.src = url;
    });
    const w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
    if (!(w > 0 && h > 0)) throw new Error('size');
    return { img, w, h, free: () => URL.revokeObjectURL(url) };
  } catch (e) {
    URL.revokeObjectURL(url);
    throw e;
  }
}

function clampCrop(st) {
  const dw = st.w * st.baseScale * st.zoom;
  const dh = st.h * st.baseScale * st.zoom;
  const maxX = Math.max(0, dw / 2 - CROP_RADIUS);
  const maxY = Math.max(0, dh / 2 - CROP_RADIUS);
  st.ox = Math.max(-maxX, Math.min(maxX, st.ox));
  st.oy = Math.max(-maxY, Math.min(maxY, st.oy));
}

function drawCropPreview() {
  const canvas = $('crop-canvas');
  if (!canvas || !cropState) return;
  if (canvas.width !== CROP_STAGE || canvas.height !== CROP_STAGE) {
    canvas.width = CROP_STAGE;
    canvas.height = CROP_STAGE;
  }
  const ctx = canvas.getContext('2d');
  const st = cropState;
  clampCrop(st);
  const dw = st.w * st.baseScale * st.zoom;
  const dh = st.h * st.baseScale * st.zoom;
  ctx.clearRect(0, 0, CROP_STAGE, CROP_STAGE);
  ctx.fillStyle = '#0D0E0E';
  ctx.fillRect(0, 0, CROP_STAGE, CROP_STAGE);
  ctx.drawImage(st.img, CROP_STAGE / 2 + st.ox - dw / 2, CROP_STAGE / 2 + st.oy - dh / 2, dw, dh);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, CROP_STAGE, CROP_STAGE);
  ctx.arc(CROP_STAGE / 2, CROP_STAGE / 2, CROP_RADIUS, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.56)';
  ctx.fill('evenodd');
  ctx.beginPath();
  ctx.arc(CROP_STAGE / 2, CROP_STAGE / 2, CROP_RADIUS, 0, Math.PI * 2);
  ctx.strokeStyle = '#FFFFFF';
  ctx.lineWidth = 4;
  ctx.stroke();
  ctx.restore();
}

function encodeCanvas(canvas, type, quality) {
  return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), type, quality));
}

async function renderCroppedBlob(st) {
  const out = document.createElement('canvas');
  out.width = 256;
  out.height = 256;
  const ctx = out.getContext('2d');
  const dw = st.w * st.baseScale * st.zoom;
  const dh = st.h * st.baseScale * st.zoom;
  const ratio = 256 / (2 * CROP_RADIUS);
  ctx.fillStyle = '#181818';
  ctx.fillRect(0, 0, 256, 256);
  ctx.drawImage(st.img, (st.ox + CROP_RADIUS - dw / 2) * ratio, (st.oy + CROP_RADIUS - dh / 2) * ratio, dw * ratio, dh * ratio);

  for (const [mime, quals] of [['image/webp', [0.82, 0.7, 0.58, 0.45]], ['image/jpeg', [0.82, 0.7, 0.58, 0.45]]]) {
    let best = null;
    for (const q of quals) {
      const b = await encodeCanvas(out, mime, q);
      if (!b || b.type !== mime) break;
      best = b;
      if (b.size <= 26 * 1024) return b;
    }
    if (best && best.size <= AVATAR_UPLOAD_LIMIT) return best;
  }
  return null;
}

function closeCropper() {
  const dlg = $('avatar-crop-dlg');
  if (dlg?.open) dlg.close();
  if (cropState) { cropState.free(); cropState = null; }
}

function wireAvatarCropper() {
  const inp = $('avatar-file-inp');
  const pickBtn = $('avatar-pick-btn');
  const avFrame = $('acct-av-frame');
  const dlg = $('avatar-crop-dlg');
  const canvas = $('crop-canvas');
  const zoomInp = $('crop-zoom');
  const okBtn = $('crop-ok');
  if (!inp || !pickBtn || !dlg || !canvas || !zoomInp || !okBtn) return;

  const openPicker = () => { if (me?.logged) { inp.value = ''; inp.click(); } };
  pickBtn.onclick = openPicker;
  avFrame?.addEventListener('click', openPicker);

  inp.addEventListener('change', async () => {
    const file = inp.files?.[0];
    inp.value = '';
    if (!file) return;
    let decoded;
    try {
      decoded = await decodeImageFile(file);
    } catch {
      toast('這張照片讀不到，換一張試試');
      return;
    }
    if (cropState) cropState.free();
    cropState = {
      ...decoded,
      baseScale: (2 * CROP_RADIUS) / Math.min(decoded.w, decoded.h),
      zoom: 1,
      ox: 0,
      oy: 0,
    };
    zoomInp.value = '100';
    okBtn.disabled = false;
    okBtn.textContent = '用這張';
    drawCropPreview();
    dlg.showModal();
  });

  const setZoomVal = (val) => {
    if (!cropState) return;
    const clamped = Math.max(100, Math.min(300, Math.round(val)));
    zoomInp.value = String(clamped);
    cropState.zoom = clamped / 100;
    drawCropPreview();
  };
  zoomInp.addEventListener('input', () => setZoomVal(Number(zoomInp.value)));
  $('crop-zoom-out')?.addEventListener('click', () => setZoomVal(Number(zoomInp.value) - 15));
  $('crop-zoom-in')?.addEventListener('click', () => setZoomVal(Number(zoomInp.value) + 15));

  // 滑鼠與單指拖動、雙指縮放
  const pointers = new Map();
  let pinchStart = null;
  canvas.addEventListener('pointerdown', (e) => {
    if (!cropState) return;
    canvas.setPointerCapture?.(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      pinchStart = { dist: Math.hypot(a.x - b.x, a.y - b.y) || 1, zoom: cropState.zoom };
    }
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!cropState || !pointers.has(e.pointerId)) return;
    const prev = pointers.get(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.size === 2 && pinchStart) {
      const [a, b] = [...pointers.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y) || 1;
      setZoomVal(pinchStart.zoom * (dist / pinchStart.dist) * 100);
      return;
    }
    const rect = canvas.getBoundingClientRect();
    const scale = rect.width > 0 ? CROP_STAGE / rect.width : 1;
    cropState.ox += (e.clientX - prev.x) * scale;
    cropState.oy += (e.clientY - prev.y) * scale;
    drawCropPreview();
  });
  const endPtr = (e) => {
    pointers.delete(e.pointerId);
    if (pointers.size < 2) pinchStart = null;
  };
  canvas.addEventListener('pointerup', endPtr);
  canvas.addEventListener('pointercancel', endPtr);
  canvas.addEventListener('wheel', (e) => {
    if (!cropState) return;
    e.preventDefault();
    setZoomVal(Number(zoomInp.value) + (e.deltaY < 0 ? 12 : -12));
  }, { passive: false });

  $('crop-cancel').onclick = closeCropper;
  dlg.addEventListener('close', () => {
    if (cropState) { cropState.free(); cropState = null; }
  });
  bindBackdropClose(dlg, closeCropper);

  okBtn.onclick = async () => {
    if (!cropState || okBtn.disabled) return;
    okBtn.disabled = true;
    okBtn.textContent = '上傳中…';
    try {
      const blob = await renderCroppedBlob(cropState);
      if (!blob) {
        toast('這張照片讀不到，換一張試試');
        okBtn.disabled = false;
        okBtn.textContent = '用這張';
        return;
      }
      const res = await fetch('/api/game/avatar', {
        method: 'POST',
        headers: { 'Content-Type': blob.type },
        body: blob,
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 200 && data.ok) {
        me = { ...me, ...data };
        if (snd.on) { ac(); sfx.ding(); }
        closeCropper();
        render();
        toast('大頭貼已更新');
        return;
      }
      toast(res.status === 413 ? '照片檔案太大，請換一張試試' : res.status === 400 ? '這張照片讀不到，換一張試試' : '上傳失敗，請稍後再試');
    } catch {
      toast('連不上網站，請稍後再試');
    }
    okBtn.disabled = false;
    okBtn.textContent = '用這張';
  };
}

// 切到遊戲區時呼叫
export function accountMode(on) {
  inGames = on;
  if (on) enterFlow().then(() => levelUpTracker.flush());
}

export const myAccount = () => me; // 聊天大廳要知道是誰

export async function initAccount() {
  if (!$('player')) return;
  wire();
  try { welcomePending = Number(sessionStorage.getItem(NEW_FLAG)) || false; sessionStorage.removeItem(NEW_FLAG); } catch { /* 無痕模式 */ }
  await refresh();
  lastCheck = Date.now();
  accountMode(inGames);
}
