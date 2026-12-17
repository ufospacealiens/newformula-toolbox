// 遊戲區共用登場動畫排隊器、互動道具飛行與命中特效、道具選單、動態名牌省電觀察器
// 全程只用 transform（translate3d / scale / rotate）與 opacity，無任何行內 style="…"，符合嚴格 CSP 與舊手機順暢要求。

import { SHOP_ITEM_BY_ID, PROPS, PROP_BY_ID } from './shop-items.js?v=1a2a0abb';
import { playShopSfx, unlockShopAudio } from './shop-audio.js?v=2fea98b0';

const SVG_NS = 'http://www.w3.org/2000/svg';
const COIN_IMG = '/shop-img/prop-coin.webp';
const ENTRANCE_GAP_MS = 300; // 多人同時坐下：一個一個播，每個間隔 0.3 秒

// ---------- 1. 圖片共用快取池（同一張 WebP 只載一次，大家共用） ----------
const imagePool = new Map();

export function preloadShopImage(url) {
  if (!url || typeof Image === 'undefined') return null;
  let img = imagePool.get(url);
  if (!img) {
    img = new Image();
    img.decoding = 'async';
    img.src = url;
    imagePool.set(url, img);
  }
  return img;
}

export function warmShopAssets() {
  preloadShopImage(COIN_IMG);
  for (const p of PROPS) preloadShopImage(p.img);
}

// ---------- 2. 動態名牌省電管理（切背景分頁、不在畫面上自動暫停 CSS 動畫） ----------
let npObserverReady = false;
let io = null;

export function initDynamicNameplateObserver() {
  if (npObserverReady || typeof document === 'undefined' || typeof window === 'undefined') return;
  npObserverReady = true;

  const syncHidden = () => {
    document.body?.classList.toggle('nf-tab-hidden', Boolean(document.hidden));
  };
  document.addEventListener('visibilitychange', syncHidden);
  if (document.body) syncHidden();
  else window.addEventListener('DOMContentLoaded', syncHidden, { once: true });

  if (typeof IntersectionObserver === 'function') {
    io = new IntersectionObserver((entries) => {
      for (const e of entries) {
        e.target.classList.toggle('nf-np--offscreen', !e.isIntersecting);
      }
    }, { threshold: 0.01 });

    const observeTree = (root) => {
      if (!(root instanceof Element)) return;
      if (root.classList.contains('nf-np--dynamic')) io.observe(root);
      root.querySelectorAll?.('.nf-np--dynamic').forEach((el) => io.observe(el));
    };

    const startMo = () => {
      if (!document.body) return;
      observeTree(document.body);
      new MutationObserver((records) => {
        for (const r of records) {
          r.addedNodes.forEach(observeTree);
        }
      }).observe(document.body, { childList: true, subtree: true });
    };
    if (document.body) startMo();
    else window.addEventListener('DOMContentLoaded', startMo, { once: true });
  }
}

initDynamicNameplateObserver();

// ---------- 3. 共用非阻擋特效層（pointer-events: none，絕不擋按鈕／手牌／棋盤／骰子） ----------
let fxLayer = null;

function ensureFxLayer() {
  if (typeof document === 'undefined') return null;
  if (fxLayer && fxLayer.isConnected) return fxLayer;
  fxLayer = document.createElement('div');
  fxLayer.className = 'nf-fx-layer';
  fxLayer.id = 'nf-fx-layer';
  fxLayer.setAttribute('aria-hidden', 'true');
  document.body.append(fxLayer);
  return fxLayer;
}

const calmQuery = typeof window !== 'undefined' && window.matchMedia
  ? window.matchMedia('(prefers-reduced-motion: reduce)')
  : { matches: false };

function wa(el, keyframes, options) {
  if (!el || typeof el.animate !== 'function') return Promise.resolve();
  const anim = el.animate(keyframes, { fill: 'forwards', ...options });
  return anim.finished.catch(() => {});
}

function pinAt(el, x, y, durMs = 2500) {
  const tf = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
  if (typeof el.animate === 'function') {
    el.animate([{ transform: tf }, { transform: tf }], { duration: durMs, fill: 'forwards' });
  }
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function makeEl(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function makeIngotSvg(big = false) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 60 40');
  svg.setAttribute('class', big ? 'nf-ent-ingot nf-ent-ingot--big' : 'nf-ent-ingot');
  const p1 = document.createElementNS(SVG_NS, 'ellipse');
  p1.setAttribute('cx', '30'); p1.setAttribute('cy', '16'); p1.setAttribute('rx', '13'); p1.setAttribute('ry', '9');
  p1.setAttribute('fill', '#FFF099'); p1.setAttribute('stroke', '#8A5600'); p1.setAttribute('stroke-width', '2');
  const p2 = document.createElementNS(SVG_NS, 'path');
  p2.setAttribute('d', 'M4 16 Q16 26 30 26 Q44 26 56 16 L47 34 Q30 39 13 34 Z');
  p2.setAttribute('fill', '#F4B41A'); p2.setAttribute('stroke', '#7A4900'); p2.setAttribute('stroke-width', '2');
  svg.append(p1, p2);
  return svg;
}

function makeLanternSvg() {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 36 48');
  svg.setAttribute('class', 'nf-ent-lantern');
  const top = document.createElementNS(SVG_NS, 'rect');
  top.setAttribute('x', '11'); top.setAttribute('y', '4'); top.setAttribute('width', '14'); top.setAttribute('height', '4');
  top.setAttribute('fill', '#FFD24A');
  const body = document.createElementNS(SVG_NS, 'ellipse');
  body.setAttribute('cx', '18'); body.setAttribute('cy', '22'); body.setAttribute('rx', '14'); body.setAttribute('ry', '15');
  body.setAttribute('fill', '#D91E18'); body.setAttribute('stroke', '#FFD24A'); body.setAttribute('stroke-width', '2');
  const bot = document.createElementNS(SVG_NS, 'rect');
  bot.setAttribute('x', '12'); bot.setAttribute('y', '36'); bot.setAttribute('width', '12'); bot.setAttribute('height', '4');
  bot.setAttribute('fill', '#FFD24A');
  const tassel = document.createElementNS(SVG_NS, 'path');
  tassel.setAttribute('d', 'M15 40v7M18 40v8M21 40v7');
  tassel.setAttribute('stroke', '#FFD24A'); tassel.setAttribute('stroke-width', '2');
  svg.append(top, body, bot, tassel);
  return svg;
}

function makeBoltSvg(mirror = false) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 96 112');
  svg.setAttribute('class', 'nf-ent-bolt');
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', mirror
    ? 'M74 2 L46 46 L62 48 L34 108 L54 58 L38 56 Z'
    : 'M22 2 L50 46 L34 48 L62 108 L42 58 L58 56 Z');
  path.setAttribute('fill', '#F2FAFF');
  path.setAttribute('stroke', '#4DA6FF');
  path.setAttribute('stroke-width', '2.5');
  svg.append(path);
  return svg;
}

// ---------- 4. 六款登場動畫（每個 <= 2.1s，嚴格 < 2.5s；粒子 <= 33 個，播完 100% 移除不留殘影） ----------
async function runEntranceOnContainer(container, cx, cy, itemId) {
  const item = SHOP_ITEM_BY_ID[itemId];
  if (!item || item.category !== 'entrance' || !container) return;

  playShopSfx(item.sfx);

  const anchor = makeEl('div', 'nf-fx-anchor');
  container.append(anchor);
  pinAt(anchor, cx, cy, 2400);

  const killTimer = setTimeout(() => anchor.remove(), 2350);
  try {
    if (calmQuery.matches) {
      const halo = makeEl('div', 'nf-ent-halo');
      anchor.append(halo);
      await wa(halo, [{ opacity: 0, transform: 'scale(.7)' }, { opacity: 0.9, transform: 'scale(1.1)' }, { opacity: 0, transform: 'scale(1.2)' }], { duration: 900 });
      return;
    }

    if (itemId === 'ent_carpet') {
      // 1) 巨星紅毯：紅毯從座位前方鋪開，兩側兩道聚光燈打下來＋閃光燈
      const carpet = makeEl('div', 'nf-ent-carpet');
      const beamL = makeEl('div', 'nf-ent-beam');
      const beamR = makeEl('div', 'nf-ent-beam');
      anchor.append(carpet, beamL, beamR);
      const jobs = [
        wa(carpet, [
          { transform: 'translate3d(0, 8px, 0) scaleY(.05)', opacity: 0 },
          { transform: 'translate3d(0, 8px, 0) scaleY(1)', opacity: 1, offset: 0.25 },
          { transform: 'translate3d(0, 8px, 0) scaleY(1)', opacity: 1, offset: 0.8 },
          { transform: 'translate3d(0, 12px, 0) scaleY(.92)', opacity: 0 },
        ], { duration: 1950, easing: 'ease-out' }),
        wa(beamL, [
          { transform: 'translate3d(-34px, 0, 0) rotate(-26deg)', opacity: 0 },
          { transform: 'translate3d(-20px, 0, 0) rotate(-14deg)', opacity: 0.92, offset: 0.22 },
          { transform: 'translate3d(-12px, 0, 0) rotate(-8deg)', opacity: 0.88, offset: 0.76 },
          { transform: 'translate3d(-18px, 0, 0) rotate(-14deg)', opacity: 0 },
        ], { duration: 1950 }),
        wa(beamR, [
          { transform: 'translate3d(34px, 0, 0) rotate(26deg)', opacity: 0 },
          { transform: 'translate3d(20px, 0, 0) rotate(14deg)', opacity: 0.92, offset: 0.22 },
          { transform: 'translate3d(12px, 0, 0) rotate(8deg)', opacity: 0.88, offset: 0.76 },
          { transform: 'translate3d(18px, 0, 0) rotate(14deg)', opacity: 0 },
        ], { duration: 1950 }),
      ];
      for (const [delay, fx, fy] of [[420, -24, -18], [880, 26, -12], [1320, -4, -30]]) {
        const fl = makeEl('div', 'nf-ent-flash');
        anchor.append(fl);
        jobs.push(wa(fl, [
          { transform: `translate3d(${fx}px, ${fy}px, 0) scale(.2)`, opacity: 0 },
          { transform: `translate3d(${fx}px, ${fy}px, 0) scale(1.35)`, opacity: 1, offset: 0.25 },
          { transform: `translate3d(${fx}px, ${fy}px, 0) scale(.6)`, opacity: 0 },
        ], { duration: 280, delay }));
      }
      await Promise.all(jobs);
    } else if (itemId === 'ent_firework') {
      // 2) 煙火登場：座位上方炸開 3 朵彩色煙火（共 33 顆粒子 <= 40 上限）
      const bursts = [
        { delay: 480, ox: -28, oy: -44, r: 44, cls: 'c0' },
        { delay: 780, ox: 28, oy: -48, r: 46, cls: 'c1' },
        { delay: 1060, ox: 0, oy: -62, r: 52, cls: 'c2' },
      ];
      const jobs = [];
      // 升空火光
      const trail = makeEl('div', 'nf-ent-fw nf-ent-fw--c1');
      anchor.append(trail);
      jobs.push(wa(trail, [
        { transform: 'translate3d(0, 18px, 0) scale(1)', opacity: 1 },
        { transform: 'translate3d(-12px, -46px, 0) scale(.7)', opacity: 0.9, offset: 0.85 },
        { transform: 'translate3d(-16px, -50px, 0) scale(.2)', opacity: 0 },
      ], { duration: 500, easing: 'ease-out' }));

      for (const b of bursts) {
        for (let i = 0; i < 11; i++) {
          const ang = (i / 11) * Math.PI * 2;
          const dx = b.ox + Math.cos(ang) * b.r;
          const dy = b.oy + Math.sin(ang) * b.r;
          const dot = makeEl('div', `nf-ent-fw nf-ent-fw--${i % 3 === 0 ? 'c3' : b.cls}`);
          anchor.append(dot);
          jobs.push(wa(dot, [
            { transform: `translate3d(${b.ox}px, ${b.oy}px, 0) scale(.3)`, opacity: 0 },
            { transform: `translate3d(${b.ox}px, ${b.oy}px, 0) scale(1.25)`, opacity: 1, offset: 0.1 },
            { transform: `translate3d(${dx.toFixed(1)}px, ${(dy + 10).toFixed(1)}px, 0) scale(.9)`, opacity: 0.92, offset: 0.68 },
            { transform: `translate3d(${(dx * 1.08).toFixed(1)}px, ${(dy + 22).toFixed(1)}px, 0) scale(.2)`, opacity: 0 },
          ], { duration: 920, delay: b.delay, easing: 'cubic-bezier(.16,.84,.36,1)' }));
        }
      }
      await Promise.all(jobs);
    } else if (itemId === 'ent_coinrain') {
      // 3) 金幣雨：24 枚金幣（<= 40）從座位上方落下，掉在名牌上彈跳再淡出
      preloadShopImage(COIN_IMG);
      const jobs = [];
      for (let i = 0; i < 24; i++) {
        const img = makeEl('img', 'nf-ent-coin');
        img.src = COIN_IMG;
        img.alt = '';
        anchor.append(img);
        const x = ((i % 8) - 3.5) * 14 + ((i * 7) % 9) - 4;
        const bounceX = x + (i % 2 === 0 ? -10 : 10);
        const delay = (i * 46) % 720;
        const rot = (i % 2 === 0 ? 1 : -1) * (180 + (i * 37) % 180);
        jobs.push(wa(img, [
          { transform: `translate3d(${x}px, -96px, 0) scale(.75) rotate(0deg)`, opacity: 0 },
          { transform: `translate3d(${x}px, -74px, 0) scale(.95) rotate(${rot * 0.25}deg)`, opacity: 1, offset: 0.16 },
          { transform: `translate3d(${x}px, 26px, 0) scale(1) rotate(${rot * 0.7}deg)`, opacity: 1, offset: 0.62 },
          { transform: `translate3d(${bounceX}px, 4px, 0) scale(.92) rotate(${rot * 0.9}deg)`, opacity: 0.95, offset: 0.8 },
          { transform: `translate3d(${bounceX * 1.15}px, 32px, 0) scale(.65) rotate(${rot}deg)`, opacity: 0 },
        ], { duration: 1220, delay, easing: 'ease-in-out' }));
      }
      await Promise.all(jobs);
    } else if (itemId === 'ent_cardspin') {
      // 4) 撲克牌旋風：10 張撲克牌繞著大頭貼轉一圈，再往外散開
      const suits = [
        ['♠A', false], ['♥K', true], ['♦Q', true], ['♣J', false], ['♠10', false],
        ['♥A', true], ['♦K', true], ['♣Q', false], ['♠K', false], ['♥Q', true],
      ];
      const jobs = suits.map(([label, isRed], i) => {
        const card = makeEl('div', `nf-ent-card${isRed ? ' is-red' : ''}`, label);
        anchor.append(card);
        const a0 = (i / suits.length) * Math.PI * 2;
        const a1 = a0 + Math.PI * 1.35;
        const a2 = a0 + Math.PI * 2.2;
        const rOrbit = 42;
        const rBurst = 78;
        return wa(card, [
          { transform: `translate3d(${(Math.cos(a0) * 16).toFixed(1)}px, ${(Math.sin(a0) * 16).toFixed(1)}px, 0) scale(.4) rotate(0deg)`, opacity: 0 },
          { transform: `translate3d(${(Math.cos(a0 + 0.6) * rOrbit).toFixed(1)}px, ${(Math.sin(a0 + 0.6) * rOrbit).toFixed(1)}px, 0) scale(1) rotate(120deg)`, opacity: 1, offset: 0.25 },
          { transform: `translate3d(${(Math.cos(a1) * rOrbit).toFixed(1)}px, ${(Math.sin(a1) * rOrbit).toFixed(1)}px, 0) scale(1.04) rotate(260deg)`, opacity: 1, offset: 0.56 },
          { transform: `translate3d(${(Math.cos(a2) * rBurst).toFixed(1)}px, ${(Math.sin(a2) * rBurst).toFixed(1)}px, 0) scale(.75) rotate(420deg)`, opacity: 0 },
        ], { duration: 1780, delay: i * 24, easing: 'cubic-bezier(.22,.72,.28,1)' });
      });
      await Promise.all(jobs);
    } else if (itemId === 'ent_thunder') {
      // 5) 雷電降臨：兩道藍白閃電打在座位，大頭貼閃一下白光
      const boltL = makeBoltSvg(false);
      const boltR = makeBoltSvg(true);
      const halo = makeEl('div', 'nf-ent-halo');
      anchor.append(halo, boltL, boltR);
      await Promise.all([
        wa(boltL, [
          { transform: 'translate3d(-24px, -18px, 0) scaleY(.2)', opacity: 0 },
          { transform: 'translate3d(-24px, 0, 0) scaleY(1.05)', opacity: 1, offset: 0.12 },
          { transform: 'translate3d(-24px, 0, 0) scaleY(1)', opacity: 0.35, offset: 0.24 },
          { transform: 'translate3d(-24px, 0, 0) scaleY(1.08)', opacity: 1, offset: 0.36 },
          { transform: 'translate3d(-24px, 0, 0) scaleY(1)', opacity: 0.85, offset: 0.62 },
          { transform: 'translate3d(-24px, 4px, 0) scaleY(.95)', opacity: 0 },
        ], { duration: 1650 }),
        wa(boltR, [
          { transform: 'translate3d(24px, -18px, 0) scaleY(.2)', opacity: 0 },
          { transform: 'translate3d(24px, 0, 0) scaleY(1.05)', opacity: 1, offset: 0.18 },
          { transform: 'translate3d(24px, 0, 0) scaleY(1)', opacity: 0.3, offset: 0.30 },
          { transform: 'translate3d(24px, 0, 0) scaleY(1.08)', opacity: 1, offset: 0.44 },
          { transform: 'translate3d(24px, 0, 0) scaleY(1)', opacity: 0.85, offset: 0.68 },
          { transform: 'translate3d(24px, 4px, 0) scaleY(.95)', opacity: 0 },
        ], { duration: 1700 }),
        wa(halo, [
          { transform: 'scale(.3)', opacity: 0 },
          { transform: 'scale(1.45)', opacity: 1, offset: 0.16 },
          { transform: 'scale(.9)', opacity: 0.35, offset: 0.3 },
          { transform: 'scale(1.55)', opacity: 0.98, offset: 0.44 },
          { transform: 'scale(1.1)', opacity: 0 },
        ], { duration: 1680 }),
      ]);
    } else if (itemId === 'ent_wealthgod') {
      // 6) 財神駕到：金元寶和紅燈籠從上方落下，最後一個大元寶停在大頭貼上方閃光（壓軸）
      const jobs = [];
      const drops = [
        { kind: 'lantern', x: -46, endY: -8, delay: 40 },
        { kind: 'lantern', x: 46, endY: -8, delay: 90 },
        { kind: 'ingot', x: -28, endY: 20, delay: 160 },
        { kind: 'ingot', x: 28, endY: 20, delay: 220 },
        { kind: 'ingot', x: -14, endY: 28, delay: 290 },
        { kind: 'ingot', x: 14, endY: 28, delay: 350 },
      ];
      for (const d of drops) {
        const node = d.kind === 'lantern' ? makeLanternSvg() : makeIngotSvg(false);
        anchor.append(node);
        jobs.push(wa(node, [
          { transform: `translate3d(${d.x}px, -98px, 0) scale(.7)`, opacity: 0 },
          { transform: `translate3d(${d.x}px, -70px, 0) scale(1)`, opacity: 1, offset: 0.18 },
          { transform: `translate3d(${d.x}px, ${d.endY}px, 0) scale(1)`, opacity: 1, offset: 0.68 },
          { transform: `translate3d(${d.x}px, ${d.endY - 5}px, 0) scale(1.05)`, opacity: 0.95, offset: 0.82 },
          { transform: `translate3d(${d.x}px, ${d.endY + 10}px, 0) scale(.8)`, opacity: 0 },
        ], { duration: 1550, delay: d.delay, easing: 'ease-out' }));
      }
      // 壓軸大金元寶停在大頭貼正上方綻放金色閃光
      const heroGlow = makeEl('div', 'nf-ent-flash');
      const heroIngot = makeIngotSvg(true);
      anchor.append(heroGlow, heroIngot);
      jobs.push(
        wa(heroIngot, [
          { transform: 'translate3d(0, -110px, 0) scale(.5)', opacity: 0 },
          { transform: 'translate3d(0, -44px, 0) scale(1.22)', opacity: 1, offset: 0.28 },
          { transform: 'translate3d(0, -48px, 0) scale(1.06)', opacity: 1, offset: 0.42 },
          { transform: 'translate3d(0, -48px, 0) scale(1.16)', opacity: 1, offset: 0.82 },
          { transform: 'translate3d(0, -56px, 0) scale(.7)', opacity: 0 },
        ], { duration: 1700, delay: 380, easing: 'cubic-bezier(.2,.85,.3,1.1)' }),
        wa(heroGlow, [
          { transform: 'translate3d(0, -48px, 0) scale(.3)', opacity: 0 },
          { transform: 'translate3d(0, -48px, 0) scale(1.9)', opacity: 0.95, offset: 0.36 },
          { transform: 'translate3d(0, -48px, 0) scale(1.5)', opacity: 0.75, offset: 0.75 },
          { transform: 'translate3d(0, -48px, 0) scale(.6)', opacity: 0 },
        ], { duration: 1650, delay: 420 }),
      );
      await Promise.all(jobs);
    }
  } finally {
    clearTimeout(killTimer);
    anchor.remove();
  }
}

// 排隊佇列（多人同時坐下：一個接一個，間隔 0.3 秒）
const entranceQueue = [];
let entranceRunning = false;
let queueGeneration = 0;

export function enqueueEntranceFx({ itemId, getRect }) {
  if (!SHOP_ITEM_BY_ID[itemId] || SHOP_ITEM_BY_ID[itemId].category !== 'entrance') return;
  entranceQueue.push({ itemId, getRect, gen: queueGeneration });
  if (!entranceRunning) void drainEntranceQueue();
}

async function drainEntranceQueue() {
  if (entranceRunning) return;
  entranceRunning = true;
  try {
    while (entranceQueue.length > 0) {
      const job = entranceQueue.shift();
      if (!job || job.gen !== queueGeneration) continue;
      const layer = ensureFxLayer();
      const rect = typeof job.getRect === 'function' ? job.getRect() : null;
      if (!layer || !rect || (rect.width === 0 && rect.height === 0)) continue;
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      await runEntranceOnContainer(layer, cx, cy, job.itemId);
      if (entranceQueue.length > 0 && job.gen === queueGeneration) {
        await wait(ENTRANCE_GAP_MS);
      }
    }
  } finally {
    entranceRunning = false;
  }
}

/** 商店頂部展示台試戴播放（不進排隊佇列，重按立即換新動畫，不扣錢、別人看不到） */
let stagePreviewToken = 0;
export async function playStageEntrancePreview(stageFxEl, itemId) {
  if (!stageFxEl) return;
  const token = ++stagePreviewToken;
  stageFxEl.replaceChildren();
  const rect = stageFxEl.getBoundingClientRect();
  const cx = (rect.width || 380) / 2;
  const cy = Math.max(66, (rect.height || 214) * 0.42);
  await runEntranceOnContainer(stageFxEl, cx, cy, itemId);
  if (token === stagePreviewToken) stageFxEl.replaceChildren();
}

// ---------- 5. 六種互動道具飛行＋打中特效（出手到完全消失 <= 2.15s，嚴格 < 2.5s，零殘影） ----------
export async function playPropThrowFx({ propId, getFromRect, getToRect }) {
  const prop = PROP_BY_ID[propId];
  const layer = ensureFxLayer();
  if (!prop || !layer) return;

  const fromR = typeof getFromRect === 'function' ? getFromRect() : null;
  const toR0 = typeof getToRect === 'function' ? getToRect() : null;
  if (!toR0 && !fromR) return;

  const fx = fromR ? fromR.left + fromR.width / 2 : (window.innerWidth / 2);
  const fy = fromR ? fromR.top + fromR.height / 2 : (window.innerHeight - 60);
  let tx = toR0 ? toR0.left + toR0.width / 2 : (window.innerWidth / 2);
  let ty = toR0 ? toR0.top + toR0.height / 2 : (window.innerHeight / 3);

  preloadShopImage(prop.img);
  playShopSfx(prop.sfx);

  const root = makeEl('div', 'nf-fx-anchor');
  layer.append(root);
  const hardCleanup = setTimeout(() => root.remove(), 2350);

  try {
    // 階段一：飛行（0.46s）
    const fly = makeEl('img', 'nf-prop-fly');
    fly.src = prop.img;
    fly.alt = '';
    root.append(fly);

    const midX = (fx + tx) / 2;
    const arcLift = propId === 'beer' ? -6 : Math.max(46, Math.min(115, Math.hypot(tx - fx, ty - fy) * 0.34));
    const midY = Math.min(fy, ty) - arcLift;
    const rotEnd = propId === 'slipper' ? 760 : propId === 'tomato' ? 520 : propId === 'egg' ? 42 : propId === 'beer' ? 0 : 18;
    const flightMs = propId === 'bomb' ? 520 : 450;

    const flightJobs = [
      wa(fly, [
        { transform: `translate3d(${fx.toFixed(1)}px, ${fy.toFixed(1)}px, 0) scale(.68) rotate(0deg)`, opacity: 0.9 },
        { transform: `translate3d(${midX.toFixed(1)}px, ${midY.toFixed(1)}px, 0) scale(1.06) rotate(${(rotEnd * 0.5).toFixed(0)}deg)`, opacity: 1, offset: 0.5 },
        { transform: `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0) scale(.98) rotate(${rotEnd}deg)`, opacity: 1 },
      ], { duration: flightMs, easing: 'cubic-bezier(.25,.55,.45,.95)' }),
    ];

    if (propId === 'bomb' && !calmQuery.matches) {
      // 炸彈飛行時引信冒火花
      for (let i = 0; i < 6; i++) {
        const u = (i + 1) / 7;
        const sx = (1 - u) * (1 - u) * fx + 2 * (1 - u) * u * midX + u * u * tx + 10;
        const sy = (1 - u) * (1 - u) * fy + 2 * (1 - u) * u * midY + u * u * ty - 14;
        const sp = makeEl('div', 'nf-prop-spark');
        root.append(sp);
        flightJobs.push(wa(sp, [
          { transform: `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) scale(.3)`, opacity: 0 },
          { transform: `translate3d(${sx.toFixed(1)}px, ${(sy - 6).toFixed(1)}px, 0) scale(1.3)`, opacity: 1, offset: 0.3 },
          { transform: `translate3d(${(sx + (i % 2 ? 8 : -8)).toFixed(1)}px, ${(sy - 14).toFixed(1)}px, 0) scale(.2)`, opacity: 0 },
        ], { duration: 210, delay: Math.round(i * 68) }));
      }
    }

    await Promise.all(flightJobs);
    fly.remove();

    // 重新確認目標最新位置；若對方已離開座位或斷線，如該座標已消失就直接收掉或於原位俐落播完不留殘影
    const liveTo = typeof getToRect === 'function' ? getToRect() : null;
    if (liveTo && (liveTo.width > 0 || liveTo.height > 0)) {
      tx = liveTo.left + liveTo.width / 2;
      ty = liveTo.top + liveTo.height / 2;
    }

    const hit = makeEl('div', 'nf-fx-anchor');
    root.append(hit);
    pinAt(hit, tx, ty, 1900);

    // 階段二：命中效果（<= 1.55s，總時長 <= 2.1s < 2.5s）
    if (propId === 'tomato') {
      // 爆開紅色汁液濺在大頭貼上，慢慢往下流再淡出
      const splat = makeEl('div', 'nf-hit-tomato');
      hit.append(splat);
      const jobs = [
        wa(splat, [
          { transform: 'scale(.3)', opacity: 0.9 },
          { transform: 'scale(1.15)', opacity: 0.95, offset: 0.15 },
          { transform: 'translate3d(0, 6px, 0) scale(1.02, 1.12)', opacity: 0.9, offset: 0.55 },
          { transform: 'translate3d(0, 22px, 0) scale(.96, 1.24)', opacity: 0 },
        ], { duration: 1450, easing: 'ease-out' }),
      ];
      for (let i = 0; i < 6; i++) {
        const ang = (i / 6) * Math.PI * 2;
        const drop = makeEl('div', 'nf-hit-drop');
        hit.append(drop);
        const dx = Math.cos(ang) * 28;
        const dy = Math.sin(ang) * 24;
        jobs.push(wa(drop, [
          { transform: 'translate3d(0, 0, 0) scale(.4)', opacity: 1 },
          { transform: `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(1)`, opacity: 0.95, offset: 0.3 },
          { transform: `translate3d(${dx.toFixed(1)}px, ${(dy + 22).toFixed(1)}px, 0) scale(.7, 1.3)`, opacity: 0 },
        ], { duration: 1250 }));
      }
      await Promise.all(jobs);
    } else if (propId === 'egg') {
      // 蛋殼碎開，蛋黃黏在大頭貼上滑下來
      const eggWhite = makeEl('div', 'nf-hit-eggwhite');
      const shellL = makeEl('div', 'nf-hit-shell');
      const shellR = makeEl('div', 'nf-hit-shell');
      hit.append(eggWhite, shellL, shellR);
      await Promise.all([
        wa(shellL, [
          { transform: 'translate3d(-4px, 0, 0) rotate(0deg)', opacity: 1 },
          { transform: 'translate3d(-30px, -14px, 0) rotate(-48deg)', opacity: 0.95, offset: 0.35 },
          { transform: 'translate3d(-38px, 26px, 0) rotate(-85deg)', opacity: 0 },
        ], { duration: 760 }),
        wa(shellR, [
          { transform: 'translate3d(4px, 0, 0) rotate(0deg)', opacity: 1 },
          { transform: 'translate3d(30px, -12px, 0) rotate(52deg)', opacity: 0.95, offset: 0.35 },
          { transform: 'translate3d(38px, 28px, 0) rotate(88deg)', opacity: 0 },
        ], { duration: 760 }),
        wa(eggWhite, [
          { transform: 'scale(.4)', opacity: 0.9 },
          { transform: 'scale(1.08)', opacity: 0.96, offset: 0.16 },
          { transform: 'translate3d(0, 8px, 0) scale(1, 1.12)', opacity: 0.94, offset: 0.58 },
          { transform: 'translate3d(0, 26px, 0) scale(.94, 1.26)', opacity: 0 },
        ], { duration: 1450 }),
      ]);
    } else if (propId === 'slipper') {
      // 「啪」打在臉上，彈開掉下去
      const slap = makeEl('div', 'nf-hit-slap');
      const reb = makeEl('img', 'nf-prop-fly');
      reb.src = prop.img;
      reb.alt = '';
      hit.append(slap, reb);
      await Promise.all([
        wa(slap, [
          { transform: 'scale(.3)', opacity: 1 },
          { transform: 'scale(1.25)', opacity: 0.92, offset: 0.25 },
          { transform: 'scale(1.45)', opacity: 0 },
        ], { duration: 680 }),
        wa(reb, [
          { transform: 'translate3d(0, 0, 0) scale(1.12) rotate(-25deg)', opacity: 1 },
          { transform: 'translate3d(24px, -18px, 0) scale(.96) rotate(95deg)', opacity: 1, offset: 0.32 },
          { transform: 'translate3d(42px, 46px, 0) scale(.75) rotate(240deg)', opacity: 0 },
        ], { duration: 1050, easing: 'ease-out' }),
      ]);
    } else if (propId === 'beer') {
      // 在對方面前碰杯，泡沫溢出
      const mugL = makeEl('img', 'nf-prop-fly');
      const mugR = makeEl('img', 'nf-prop-fly');
      mugL.src = prop.img; mugL.alt = '';
      mugR.src = prop.img; mugR.alt = '';
      const foam = makeEl('div', 'nf-hit-foam');
      hit.append(mugL, mugR, foam);
      await Promise.all([
        wa(mugL, [
          { transform: 'translate3d(-28px, 6px, 0) scale(.9) rotate(-14deg)', opacity: 0.95 },
          { transform: 'translate3d(-11px, -4px, 0) scale(1.05) rotate(14deg)', opacity: 1, offset: 0.22 },
          { transform: 'translate3d(-14px, -2px, 0) scale(1) rotate(6deg)', opacity: 1, offset: 0.72 },
          { transform: 'translate3d(-18px, 8px, 0) scale(.85) rotate(0deg)', opacity: 0 },
        ], { duration: 1420 }),
        wa(mugR, [
          { transform: 'translate3d(28px, 6px, 0) scale(-.9, .9) rotate(-14deg)', opacity: 0.95 },
          { transform: 'translate3d(11px, -4px, 0) scale(-1.05, 1.05) rotate(14deg)', opacity: 1, offset: 0.22 },
          { transform: 'translate3d(14px, -2px, 0) scale(-1, 1) rotate(6deg)', opacity: 1, offset: 0.72 },
          { transform: 'translate3d(18px, 8px, 0) scale(-.85, .85) rotate(0deg)', opacity: 0 },
        ], { duration: 1420 }),
        wa(foam, [
          { transform: 'translate3d(0, -10px, 0) scale(.2)', opacity: 0 },
          { transform: 'translate3d(0, -24px, 0) scale(1.12)', opacity: 1, offset: 0.3 },
          { transform: 'translate3d(0, -18px, 0) scale(1.2)', opacity: 0.9, offset: 0.68 },
          { transform: 'translate3d(0, -8px, 0) scale(.95)', opacity: 0 },
        ], { duration: 1380 }),
      ]);
    } else if (propId === 'cake') {
      // 奶油糊滿大頭貼，停一下再滑落
      const cream = makeEl('div', 'nf-hit-cream');
      hit.append(cream);
      await wa(cream, [
        { transform: 'scale(.35)', opacity: 0.9 },
        { transform: 'scale(1.16, .94)', opacity: 1, offset: 0.14 },
        { transform: 'scale(1.04, 1.02)', opacity: 1, offset: 0.28 },
        { transform: 'translate3d(0, 3px, 0) scale(1.03, 1.05)', opacity: 0.98, offset: 0.62 },
        { transform: 'translate3d(0, 28px, 0) scale(.96, 1.22)', opacity: 0 },
      ], { duration: 1520, easing: 'ease-in-out' });
    } else if (propId === 'bomb') {
      // 爆炸一團煙，大頭貼變黑、冒煙、頭上轉小星星
      const boom = makeEl('div', 'nf-hit-boom');
      const soot = makeEl('div', 'nf-hit-soot');
      hit.append(soot, boom);
      const jobs = [
        wa(boom, [
          { transform: 'scale(.25)', opacity: 1 },
          { transform: 'scale(1.32)', opacity: 0.95, offset: 0.24 },
          { transform: 'scale(1.55)', opacity: 0 },
        ], { duration: 540 }),
        wa(soot, [
          { transform: 'scale(.8)', opacity: 0 },
          { transform: 'scale(1.04)', opacity: 0.92, offset: 0.14 },
          { transform: 'scale(1.02)', opacity: 0.88, offset: 0.74 },
          { transform: 'scale(1)', opacity: 0 },
        ], { duration: 1560 }),
      ];
      for (let i = 0; i < 3; i++) {
        const sm = makeEl('div', 'nf-hit-smoke');
        hit.append(sm);
        const sx = (i - 1) * 16;
        jobs.push(wa(sm, [
          { transform: `translate3d(${sx}px, 4px, 0) scale(.5)`, opacity: 0 },
          { transform: `translate3d(${sx}px, -16px, 0) scale(1.1)`, opacity: 0.85, offset: 0.3 },
          { transform: `translate3d(${sx * 1.3}px, -44px, 0) scale(1.5)`, opacity: 0 },
        ], { duration: 1380, delay: 100 + i * 110 }));
      }
      for (let i = 0; i < 4; i++) {
        const star = makeEl('div', 'nf-hit-star');
        hit.append(star);
        const a0 = (i / 4) * Math.PI * 2;
        const a1 = a0 + Math.PI;
        const a2 = a0 + Math.PI * 2;
        jobs.push(wa(star, [
          { transform: `translate3d(${(Math.cos(a0) * 22).toFixed(1)}px, ${(-28 + Math.sin(a0) * 7).toFixed(1)}px, 0) scale(.4)`, opacity: 0 },
          { transform: `translate3d(${(Math.cos(a0 + 0.6) * 24).toFixed(1)}px, ${(-30 + Math.sin(a0 + 0.6) * 8).toFixed(1)}px, 0) scale(1)`, opacity: 1, offset: 0.2 },
          { transform: `translate3d(${(Math.cos(a1) * 24).toFixed(1)}px, ${(-30 + Math.sin(a1) * 8).toFixed(1)}px, 0) scale(1.05)`, opacity: 1, offset: 0.56 },
          { transform: `translate3d(${(Math.cos(a2) * 24).toFixed(1)}px, ${(-32 + Math.sin(a2) * 8).toFixed(1)}px, 0) scale(.5)`, opacity: 0 },
        ], { duration: 1380, delay: 180 }));
      }
      await Promise.all(jobs);
    }
  } finally {
    clearTimeout(hardCleanup);
    root.remove();
  }
}

export function clearAllShopFx() {
  queueGeneration += 1;
  entranceQueue.length = 0;
  stagePreviewToken += 1;
  if (fxLayer) fxLayer.replaceChildren();
  closePropMenu();
}

export function getActiveShopFxCount() {
  return fxLayer ? fxLayer.childElementCount : 0;
}

// ---------- 6. 互動道具選單（點座位大頭貼彈出一排 6 個道具；點空白處收起；不顯示剩幾次） ----------
let propPop = null;
let propDocCleanup = null;

export function closePropMenu() {
  if (propDocCleanup) {
    propDocCleanup();
    propDocCleanup = null;
  }
  if (propPop) {
    propPop.hidden = true;
    propPop.replaceChildren();
  }
}

/**
 * 開啟一排 6 個互動道具選單：
 * opts: {
 *   anchorEl,          // 被點擊的大頭貼／座位元素
 *   targetName,        // 對象名字
 *   coins,             // 玩家目前金幣（null 表示未登入）
 *   rule,              // { ok: boolean, reason?: string }（例如 { ok: false, reason: '這局已用完' }）
 *   onSelect(propId),  // 點選某個道具時回呼
 * }
 */
export function openPropMenu({ anchorEl, targetName = '', coins = 0, rule = { ok: true }, onSelect } = {}) {
  if (typeof document === 'undefined' || !anchorEl) return;
  unlockShopAudio();
  warmShopAssets();
  closePropMenu();

  if (!propPop || !propPop.isConnected) {
    propPop = makeEl('div', 'nf-prop-pop');
    propPop.id = 'nf-prop-pop';
    propPop.setAttribute('role', 'dialog');
    propPop.setAttribute('aria-label', '互動道具選單');
    propPop.hidden = true;
    document.body.append(propPop);
  }

  const head = makeEl('div', 'nf-prop-head');
  const tgt = makeEl('span', 'nf-prop-target', targetName ? `對「${targetName}」丟道具` : '丟道具');
  const reasonEl = makeEl('span', 'nf-prop-reason');
  const numCoins = Number(coins) || 0;
  const minPrice = Math.min(...PROPS.map((p) => p.price));

  let globalBlockReason = '';
  if (!rule.ok) {
    globalBlockReason = rule.reason || '目前不能丟道具';
  } else if (numCoins < minPrice) {
    globalBlockReason = '金幣不夠';
  }
  if (globalBlockReason) reasonEl.textContent = globalBlockReason;
  head.append(tgt, reasonEl);

  const row = makeEl('div', 'nf-prop-row');
  for (const prop of PROPS) {
    const btn = makeEl('button', 'nf-prop-btn');
    btn.type = 'button';
    btn.dataset.propId = prop.id;
    const lackCoins = rule.ok && numCoins < prop.price;
    const disabled = !rule.ok || lackCoins;
    btn.disabled = disabled;
    if (lackCoins && !globalBlockReason) btn.title = '金幣不夠';
    else if (!rule.ok) btn.title = globalBlockReason;

    const ic = makeEl('img', 'nf-prop-ic');
    ic.src = prop.img;
    ic.alt = prop.name;
    const nm = makeEl('span', 'nf-prop-nm', prop.name);
    const pr = makeEl('span', 'nf-prop-pr');
    const cImg = makeEl('img');
    cImg.src = COIN_IMG;
    cImg.alt = '';
    pr.append(cImg, document.createTextNode(String(prop.price)));
    btn.append(ic, nm, pr);

    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (btn.disabled) return;
      closePropMenu();
      onSelect?.(prop.id);
    });
    row.append(btn);
  }

  propPop.replaceChildren(head, row);
  propPop.hidden = false;

  // 計算不超出版面邊緣的固定座標（以 Web Animations 定位，零行內 style）
  const r = anchorEl.getBoundingClientRect();
  const popRect = propPop.getBoundingClientRect();
  const pw = popRect.width || 356;
  const ph = popRect.height || 108;
  const vw = window.innerWidth || 390;
  const vh = window.innerHeight || 844;

  let x = r.left + r.width / 2 - pw / 2;
  x = Math.max(6, Math.min(vw - pw - 6, x));
  // 優先放頭像上方，上方空間不夠就放下方
  let y = r.top - ph - 8;
  if (y < 8) y = Math.min(vh - ph - 8, r.bottom + 8);
  y = Math.max(6, y);

  const tf = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
  propPop.animate([{ transform: tf }, { transform: tf }], { duration: 1, fill: 'forwards' });

  const onDocPointer = (ev) => {
    if (!propPop || propPop.hidden) return;
    if (ev.target instanceof Node && propPop.contains(ev.target)) return;
    closePropMenu();
  };
  const onDocKey = (ev) => {
    if (ev.key === 'Escape') closePropMenu();
  };
  setTimeout(() => {
    if (!propPop || propPop.hidden) return;
    document.addEventListener('pointerdown', onDocPointer, true);
    window.addEventListener('keydown', onDocKey);
  }, 0);

  propDocCleanup = () => {
    document.removeEventListener('pointerdown', onDocPointer, true);
    window.removeEventListener('keydown', onDocKey);
  };
}
