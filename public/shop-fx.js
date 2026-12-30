// 遊戲區共用登場動畫排隊器、互動道具飛行與命中特效、道具選單、動態名牌省電觀察器
// 全程只用 transform（translate3d / scale / rotate）與 opacity，無任何行內 style="…"，符合嚴格 CSP 與舊手機順暢要求。

import { SHOP_ITEM_BY_ID, PROPS, PROP_BY_ID } from './shop-items.js?v=79e2ffb8';
import { playShopSfx, stopShopSfx, unlockShopAudio } from './shop-audio.js?v=7366440b';

const SVG_NS = 'http://www.w3.org/2000/svg';
const COIN_IMG = '/shop-img/prop-coin.webp';
const WEALTHGOD_IMG = '/shop-img/ent-wealthgod.webp';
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
  preloadShopImage(WEALTHGOD_IMG);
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

let entSvgUid = 0;

function makeIngotSvg(big = false) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 60 40');
  svg.setAttribute('class', big ? 'nf-ent-ingot nf-ent-ingot--big' : 'nf-ent-ingot');
  const defs = document.createElementNS(SVG_NS, 'defs');
  const gid = `nfIngotG_${++entSvgUid}`;
  const g = document.createElementNS(SVG_NS, 'linearGradient');
  g.setAttribute('id', gid); g.setAttribute('x1', '0%'); g.setAttribute('y1', '0%'); g.setAttribute('x2', '100%'); g.setAttribute('y2', '100%');
  for (const [o, c] of [['0%', '#FFF8C4'], ['45%', '#FFD24A'], ['100%', '#C97B08']]) {
    const s = document.createElementNS(SVG_NS, 'stop'); s.setAttribute('offset', o); s.setAttribute('stop-color', c); g.append(s);
  }
  defs.append(g);
  const p1 = document.createElementNS(SVG_NS, 'ellipse');
  p1.setAttribute('cx', '30'); p1.setAttribute('cy', '15'); p1.setAttribute('rx', '14'); p1.setAttribute('ry', '9');
  p1.setAttribute('fill', '#FFF5A8'); p1.setAttribute('stroke', '#8A5200'); p1.setAttribute('stroke-width', '2');
  const p2 = document.createElementNS(SVG_NS, 'path');
  p2.setAttribute('d', 'M4 15 Q16 25 30 25 Q44 25 56 15 L47 34 Q30 39 13 34 Z');
  p2.setAttribute('fill', `url(#${gid})`); p2.setAttribute('stroke', '#7A4600'); p2.setAttribute('stroke-width', '2');
  const hi = document.createElementNS(SVG_NS, 'ellipse');
  hi.setAttribute('cx', '26'); hi.setAttribute('cy', '12'); hi.setAttribute('rx', '5'); hi.setAttribute('ry', '2.5');
  hi.setAttribute('fill', '#FFFFFF'); hi.setAttribute('opacity', '0.75');
  svg.append(defs, p1, p2, hi);
  return svg;
}

function makeLanternSvg() {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 40 56');
  svg.setAttribute('class', 'nf-ent-lantern');
  const defs = document.createElementNS(SVG_NS, 'defs');
  const gid = `nfLanG_${++entSvgUid}`;
  const g = document.createElementNS(SVG_NS, 'radialGradient');
  g.setAttribute('id', gid); g.setAttribute('cx', '50%'); g.setAttribute('cy', '45%'); g.setAttribute('r', '55%');
  for (const [o, c] of [['0%', '#FF8A3D'], ['45%', '#E31E18'], ['100%', '#8E0808']]) {
    const s = document.createElementNS(SVG_NS, 'stop'); s.setAttribute('offset', o); s.setAttribute('stop-color', c); g.append(s);
  }
  defs.append(g);
  const cord = document.createElementNS(SVG_NS, 'line');
  cord.setAttribute('x1', '20'); cord.setAttribute('y1', '0'); cord.setAttribute('x2', '20'); cord.setAttribute('y2', '7');
  cord.setAttribute('stroke', '#FFD24A'); cord.setAttribute('stroke-width', '2');
  const top = document.createElementNS(SVG_NS, 'rect');
  top.setAttribute('x', '12'); top.setAttribute('y', '6'); top.setAttribute('width', '16'); top.setAttribute('height', '4'); top.setAttribute('rx', '1.5');
  top.setAttribute('fill', '#FFD24A');
  const body = document.createElementNS(SVG_NS, 'ellipse');
  body.setAttribute('cx', '20'); body.setAttribute('cy', '24'); body.setAttribute('rx', '15'); body.setAttribute('ry', '15');
  body.setAttribute('fill', `url(#${gid})`); body.setAttribute('stroke', '#FFD24A'); body.setAttribute('stroke-width', '2');
  const ribL = document.createElementNS(SVG_NS, 'path');
  ribL.setAttribute('d', 'M14 10 Q10 24 14 38 M26 10 Q30 24 26 38 M20 9 L20 39');
  ribL.setAttribute('fill', 'none'); ribL.setAttribute('stroke', 'rgba(255,210,74,.55)'); ribL.setAttribute('stroke-width', '1.2');
  const bot = document.createElementNS(SVG_NS, 'rect');
  bot.setAttribute('x', '13'); bot.setAttribute('y', '38'); bot.setAttribute('width', '14'); bot.setAttribute('height', '4'); bot.setAttribute('rx', '1.5');
  bot.setAttribute('fill', '#FFD24A');
  const tassel = document.createElementNS(SVG_NS, 'path');
  tassel.setAttribute('d', 'M16 42v10M20 42v12M24 42v10');
  tassel.setAttribute('stroke', '#FFD24A'); tassel.setAttribute('stroke-width', '2'); tassel.setAttribute('stroke-linecap', 'round');
  svg.append(defs, cord, top, body, ribL, bot, tassel);
  return svg;
}

function makeFractalBoltSvg(variant = 0) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 140 175');
  svg.setAttribute('class', 'nf-ent-bolt-svg');
  // 3 組多段分岔高壓寫實閃電路徑（主幹＋多道鋸齒側支）
  const shapes = [
    {
      main: 'M72 0 L61 24 L76 34 L54 68 L69 78 L48 118 L64 126 L56 168',
      branches: [
        'M61 24 L42 42 L34 54',
        'M76 34 L98 52 L112 66',
        'M54 68 L30 88 L20 104',
        'M69 78 L96 104 L106 122',
        'M48 118 L28 140',
      ],
    },
    {
      main: 'M42 0 L56 26 L44 38 L68 72 L55 86 L78 122 L66 134 L74 170',
      branches: [
        'M56 26 L78 40 L90 54',
        'M44 38 L24 62 L18 76',
        'M68 72 L94 90 L108 106',
        'M55 86 L34 114',
      ],
    },
    {
      main: 'M102 0 L86 28 L98 40 L74 74 L85 88 L64 124 L76 134 L66 170',
      branches: [
        'M86 28 L64 44 L52 56',
        'M98 40 L118 62 L126 78',
        'M74 74 L48 96 L38 112',
        'M85 88 L108 114',
      ],
    },
  ];
  const sh = shapes[variant % shapes.length];
  const addStroke = (d, cls, width) => {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d);
    p.setAttribute('fill', 'none');
    p.setAttribute('class', cls);
    p.setAttribute('stroke-width', String(width));
    p.setAttribute('stroke-linecap', 'round');
    p.setAttribute('stroke-linejoin', 'round');
    svg.append(p);
  };
  // 外層電漿紫藍強光暈 + 中層亮天藍電弧 + 核心純白熾熱閃電
  addStroke(sh.main, 'nf-bolt-aura', 9.5);
  for (const b of sh.branches) addStroke(b, 'nf-bolt-aura', 4.5);
  addStroke(sh.main, 'nf-bolt-mid', 4.4);
  for (const b of sh.branches) addStroke(b, 'nf-bolt-mid', 2.2);
  addStroke(sh.main, 'nf-bolt-core', 2.0);
  for (const b of sh.branches) addStroke(b, 'nf-bolt-core', 1.1);
  return svg;
}

function makeSparkArcSvg(variant = 0) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 60 28');
  svg.setAttribute('class', 'nf-thun-arc');
  const paths = [
    'M2 16 L16 6 L28 19 L44 7 L58 15',
    'M2 12 L18 22 L31 8 L46 20 L58 10',
  ];
  for (const [cls, w] of [['nf-bolt-mid', 3.4], ['nf-bolt-core', 1.5]]) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', paths[variant % 2]);
    p.setAttribute('fill', 'none');
    p.setAttribute('class', cls);
    p.setAttribute('stroke-width', String(w));
    p.setAttribute('stroke-linecap', 'round');
    p.setAttribute('stroke-linejoin', 'round');
    svg.append(p);
  }
  return svg;
}

function makeSunburstSvg() {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 220 220');
  svg.setAttribute('class', 'nf-wg-sunburst');
  const defs = document.createElementNS(SVG_NS, 'defs');
  const gid = `nfSunG_${++entSvgUid}`;
  const g = document.createElementNS(SVG_NS, 'radialGradient');
  g.setAttribute('id', gid); g.setAttribute('cx', '50%'); g.setAttribute('cy', '50%'); g.setAttribute('r', '50%');
  for (const [o, c, op] of [['0%', '#FFF8C4', '0.96'], ['36%', '#FFD147', '0.78'], ['76%', '#FF8C00', '0.32'], ['100%', '#FF5500', '0']]) {
    const s = document.createElementNS(SVG_NS, 'stop'); s.setAttribute('offset', o); s.setAttribute('stop-color', c); s.setAttribute('stop-opacity', op); g.append(s);
  }
  defs.append(g);
  svg.append(defs);
  for (let i = 0; i < 12; i++) {
    const a1 = (i / 12) * Math.PI * 2;
    const a2 = a1 + (Math.PI / 16);
    const x1 = 110 + Math.cos(a1) * 108;
    const y1 = 110 + Math.sin(a1) * 108;
    const x2 = 110 + Math.cos(a2) * 108;
    const y2 = 110 + Math.sin(a2) * 108;
    const ray = document.createElementNS(SVG_NS, 'polygon');
    ray.setAttribute('points', `110,110 ${x1.toFixed(1)},${y1.toFixed(1)} ${x2.toFixed(1)},${y2.toFixed(1)}`);
    ray.setAttribute('fill', `url(#${gid})`);
    svg.append(ray);
  }
  return svg;
}

function makeVortexSvg() {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 180 180');
  svg.setAttribute('class', 'nf-card-vortex');
  const arcs = [
    ['M90 14 A76 76 0 0 1 162 72', 'rgba(130, 214, 255, .85)', 3],
    ['M164 98 A74 74 0 0 1 94 166', 'rgba(255, 224, 128, .9)', 3.2],
    ['M78 164 A74 74 0 0 1 16 96', 'rgba(130, 214, 255, .78)', 2.8],
    ['M20 74 A72 72 0 0 1 82 18', 'rgba(255, 236, 170, .82)', 2.4],
    ['M90 36 A54 54 0 0 1 142 86', 'rgba(255, 255, 255, .75)', 2.2],
    ['M90 144 A54 54 0 0 1 38 94', 'rgba(255, 215, 102, .75)', 2.2],
  ];
  for (const [d, col, w] of arcs) {
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', d); p.setAttribute('fill', 'none'); p.setAttribute('stroke', col);
    p.setAttribute('stroke-width', String(w)); p.setAttribute('stroke-linecap', 'round');
    svg.append(p);
  }
  return svg;
}

// ---------- 4. 六款登場動畫（高質感多層次視覺，每個 <= 2.3s < 2.5s，純 GPU transform/opacity，播完零殘影） ----------
async function runEntranceOnContainer(container, cx, cy, itemId, targetEl = null) {
  const item = SHOP_ITEM_BY_ID[itemId];
  if (!item || item.category !== 'entrance' || !container) return;

  playShopSfx(item.sfx);

  const anchor = makeEl('div', 'nf-fx-anchor nf-fx-ent');
  container.append(anchor);
  pinAt(anchor, cx, cy, 2450);

  const killTimer = setTimeout(() => anchor.remove(), 2400);
  try {
    if (calmQuery.matches) {
      const halo = makeEl('div', 'nf-ent-halo');
      anchor.append(halo);
      await wa(halo, [{ opacity: 0, transform: 'scale(.7)' }, { opacity: 0.9, transform: 'scale(1.1)' }, { opacity: 0, transform: 'scale(1.2)' }], { duration: 900 });
      return;
    }

    if (itemId === 'ent_carpet') {
      // 1) 巨星紅毯：華麗金邊天鵝絨紅毯鋪開＋黃金柱光暈＋雙交錯舞台聚光燈＋星芒快門閃光燈＋金粉星光
      const carpet = makeEl('div', 'nf-ent-carpet');
      const sheen = makeEl('div', 'nf-ent-carpet-sheen');
      carpet.append(sheen);
      const beamL = makeEl('div', 'nf-ent-beam');
      const beamR = makeEl('div', 'nf-ent-beam');
      const vipAura = makeEl('div', 'nf-ent-vip-aura');
      anchor.append(vipAura, carpet, beamL, beamR);

      const jobs = [
        wa(vipAura, [
          { transform: 'scale(.35)', opacity: 0 },
          { transform: 'scale(1.15)', opacity: 0.9, offset: 0.25 },
          { transform: 'scale(1.05)', opacity: 0.78, offset: 0.76 },
          { transform: 'scale(1.25)', opacity: 0 },
        ], { duration: 2050 }),
        wa(carpet, [
          { transform: 'translate3d(0, 6px, 0) scaleY(.04)', opacity: 0 },
          { transform: 'translate3d(0, 6px, 0) scaleY(1.04)', opacity: 1, offset: 0.2 },
          { transform: 'translate3d(0, 6px, 0) scaleY(1)', opacity: 1, offset: 0.78 },
          { transform: 'translate3d(0, 14px, 0) scaleY(.92)', opacity: 0 },
        ], { duration: 2080, easing: 'cubic-bezier(.18,.84,.28,1)' }),
        wa(sheen, [
          { transform: 'translate3d(0, -100%, 0)', opacity: 0 },
          { transform: 'translate3d(0, 0%, 0)', opacity: 0.75, offset: 0.35 },
          { transform: 'translate3d(0, 120%, 0)', opacity: 0 },
        ], { duration: 1100, delay: 220 }),
        wa(beamL, [
          { transform: 'translate3d(-44px, 0, 0) rotate(-32deg) scaleX(.7)', opacity: 0 },
          { transform: 'translate3d(-18px, 0, 0) rotate(-14deg) scaleX(1)', opacity: 0.95, offset: 0.22 },
          { transform: 'translate3d(-6px, 0, 0) rotate(-4deg) scaleX(1.05)', opacity: 0.9, offset: 0.52 },
          { transform: 'translate3d(-22px, 0, 0) rotate(-18deg) scaleX(1)', opacity: 0.85, offset: 0.8 },
          { transform: 'translate3d(-34px, 0, 0) rotate(-26deg) scaleX(.8)', opacity: 0 },
        ], { duration: 2080 }),
        wa(beamR, [
          { transform: 'translate3d(44px, 0, 0) rotate(32deg) scaleX(.7)', opacity: 0 },
          { transform: 'translate3d(18px, 0, 0) rotate(14deg) scaleX(1)', opacity: 0.95, offset: 0.22 },
          { transform: 'translate3d(6px, 0, 0) rotate(4deg) scaleX(1.05)', opacity: 0.9, offset: 0.52 },
          { transform: 'translate3d(22px, 0, 0) rotate(18deg) scaleX(1)', opacity: 0.85, offset: 0.8 },
          { transform: 'translate3d(34px, 0, 0) rotate(26deg) scaleX(.8)', opacity: 0 },
        ], { duration: 2080 }),
      ];

      // 6 道星芒狗仔相機閃光燈（精準對齊 4 聲真實快門＋連拍閃光）
      for (const [delay, fx, fy, sc] of [
        [280, -34, -22, 1.3],
        [440, 38, -8, 1.05],
        [640, 28, -32, 1.45],
        [860, -24, 12, 1.0],
        [1040, -6, -38, 1.5],
        [1380, 32, -16, 1.25],
      ]) {
        const fl = makeEl('div', 'nf-ent-paparazzi');
        anchor.append(fl);
        jobs.push(wa(fl, [
          { transform: `translate3d(${fx}px, ${fy}px, 0) scale(.15) rotate(0deg)`, opacity: 0 },
          { transform: `translate3d(${fx}px, ${fy}px, 0) scale(${sc}) rotate(22deg)`, opacity: 1, offset: 0.22 },
          { transform: `translate3d(${fx}px, ${fy}px, 0) scale(${(sc * 0.45).toFixed(2)}) rotate(45deg)`, opacity: 0 },
        ], { duration: 290, delay, easing: 'cubic-bezier(.15,.85,.3,1)' }));
      }

      // 8 顆緩緩飄升的金色星塵
      for (let i = 0; i < 8; i++) {
        const g = makeEl('div', 'nf-ent-glint');
        anchor.append(g);
        const gx = (i - 3.5) * 16;
        jobs.push(wa(g, [
          { transform: `translate3d(${gx}px, 38px, 0) scale(.2) rotate(0deg)`, opacity: 0 },
          { transform: `translate3d(${(gx + (i % 2 ? 6 : -6))}px, -8px, 0) scale(.95) rotate(60deg)`, opacity: 0.95, offset: 0.45 },
          { transform: `translate3d(${(gx + (i % 2 ? 12 : -12))}px, -46px, 0) scale(.2) rotate(120deg)`, opacity: 0 },
        ], { duration: 1200, delay: 180 + i * 110 }));
      }
      await Promise.all(jobs);
    } else if (itemId === 'ent_firework') {
      // 2) 煙火登場：3 枚升空拖尾火箭 → 空中綻放雙環菊花拉絲煙火（帶光環核心、重力垂落與閃爍尾韻）
      const bursts = [
        { launchDelay: 0,   burstDelay: 380, ox: -38, oy: -48, r: 52, outerCls: 'c0', innerCls: 'c1' },
        { launchDelay: 280, burstDelay: 680, ox: 40,  oy: -54, r: 56, outerCls: 'c2', innerCls: 'c3' },
        { launchDelay: 560, burstDelay: 980, ox: 0,   oy: -70, r: 66, outerCls: 'c1', innerCls: 'c0' },
      ];
      const jobs = [];
      for (const b of bursts) {
        // 升空火光尾跡
        const rocket = makeEl('div', `nf-fw-rocket nf-ent-fw--${b.outerCls}`);
        anchor.append(rocket);
        const sx = b.ox * 0.35;
        jobs.push(wa(rocket, [
          { transform: `translate3d(${sx.toFixed(1)}px, 28px, 0) scale(.9, 1.4)`, opacity: 0.95 },
          { transform: `translate3d(${b.ox}px, ${b.oy}px, 0) scale(.7, 1.1)`, opacity: 1, offset: 0.88 },
          { transform: `translate3d(${b.ox}px, ${(b.oy - 4)}px, 0) scale(.2)`, opacity: 0 },
        ], { duration: Math.max(260, b.burstDelay - b.launchDelay), delay: b.launchDelay, easing: 'cubic-bezier(.2,.75,.35,1)' }));

        // 炸開瞬間強光核心＋擴散色環
        const core = makeEl('div', `nf-fw-core nf-fw-core--${b.outerCls}`);
        anchor.append(core);
        jobs.push(wa(core, [
          { transform: `translate3d(${b.ox}px, ${b.oy}px, 0) scale(.18)`, opacity: 1 },
          { transform: `translate3d(${b.ox}px, ${b.oy}px, 0) scale(1.35)`, opacity: 0.9, offset: 0.25 },
          { transform: `translate3d(${b.ox}px, ${b.oy}px, 0) scale(2.1)`, opacity: 0 },
        ], { duration: 420, delay: b.burstDelay, easing: 'ease-out' }));

        // 外環 12 道拉絲煙火芒跡（順飛行方向拉長＋重力垂墜閃滅）
        for (let i = 0; i < 12; i++) {
          const ang = (i / 12) * Math.PI * 2 + (b.ox ? 0.14 : 0);
          const deg = (ang * 180) / Math.PI;
          const dist = b.r * (0.86 + (i % 3) * 0.12);
          const dx = b.ox + Math.cos(ang) * dist;
          const dy = b.oy + Math.sin(ang) * dist;
          const st = makeEl('div', `nf-fw-streak nf-fw-streak--${i % 4 === 0 ? 'w' : b.outerCls}`);
          anchor.append(st);
          jobs.push(wa(st, [
            { transform: `translate3d(${b.ox}px, ${b.oy}px, 0) rotate(${deg.toFixed(0)}deg) scale(.2, .8)`, opacity: 0 },
            { transform: `translate3d(${(b.ox + (dx - b.ox) * 0.45).toFixed(1)}px, ${(b.oy + (dy - b.oy) * 0.45).toFixed(1)}px, 0) rotate(${deg.toFixed(0)}deg) scale(1.35, 1)`, opacity: 1, offset: 0.22 },
            { transform: `translate3d(${dx.toFixed(1)}px, ${(dy + 12).toFixed(1)}px, 0) rotate(${(deg + (Math.cos(ang) >= 0 ? 12 : -12)).toFixed(0)}deg) scale(.9, .9)`, opacity: 0.95, offset: 0.64 },
            { transform: `translate3d(${(dx + (dx - b.ox) * 0.12).toFixed(1)}px, ${(dy + 30).toFixed(1)}px, 0) rotate(${(deg + (Math.cos(ang) >= 0 ? 22 : -22)).toFixed(0)}deg) scale(.25, .6)`, opacity: 0 },
          ], { duration: 1020, delay: b.burstDelay, easing: 'cubic-bezier(.14,.84,.3,1)' }));
        }

        // 內環 6 顆撞色花蕊火星
        for (let i = 0; i < 6; i++) {
          const ang = (i / 6) * Math.PI * 2 + 0.3;
          const dx = b.ox + Math.cos(ang) * (b.r * 0.48);
          const dy = b.oy + Math.sin(ang) * (b.r * 0.48);
          const dot = makeEl('div', `nf-ent-fw nf-ent-fw--${b.innerCls}`);
          anchor.append(dot);
          jobs.push(wa(dot, [
            { transform: `translate3d(${b.ox}px, ${b.oy}px, 0) scale(.3)`, opacity: 0 },
            { transform: `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(1.15)`, opacity: 1, offset: 0.38 },
            { transform: `translate3d(${dx.toFixed(1)}px, ${(dy + 18).toFixed(1)}px, 0) scale(.2)`, opacity: 0 },
          ], { duration: 820, delay: b.burstDelay + 55, easing: 'ease-out' }));
        }
      }
      await Promise.all(jobs);
    } else if (itemId === 'ent_coinrain') {
      // 3) 金幣雨（純淨加強版）：無背景大光圈，30 枚遠近層次立體翻轉金幣傾瀉落下、雙段自然彈跳＋細緻金屬反光星點
      preloadShopImage(COIN_IMG);
      const jobs = [];
      for (let i = 0; i < 30; i++) {
        const img = makeEl('img', 'nf-ent-coin');
        img.src = COIN_IMG;
        img.alt = '';
        anchor.append(img);
        const col = (i % 10) - 4.5;
        const x = col * 13 + ((i * 7) % 11) - 5;
        const dir = i % 2 === 0 ? -1 : 1;
        const bounceX1 = x + dir * (11 + (i % 4) * 3);
        const bounceX2 = bounceX1 + dir * (8 + (i % 3) * 3);
        const delay = (i * 38) % 820;
        const sz = 0.72 + (i % 4) * 0.13; // 遠近景大小層次
        const rotZ = dir * (180 + (i * 43) % 210);
        const flipY = 360 + (i % 3) * 180;
        const dropY = 24 + (i % 3) * 4;
        const hopY = dropY - (22 + (i % 4) * 5);
        jobs.push(wa(img, [
          { transform: `translate3d(${x.toFixed(1)}px, -112px, 0) scale(${(sz * 0.76).toFixed(2)}) rotateY(0deg) rotateZ(0deg)`, opacity: 0 },
          { transform: `translate3d(${x.toFixed(1)}px, -82px, 0) scale(${sz.toFixed(2)}) rotateY(${(flipY * 0.2).toFixed(0)}deg) rotateZ(${(rotZ * 0.22).toFixed(0)}deg)`, opacity: 1, offset: 0.14 },
          { transform: `translate3d(${x.toFixed(1)}px, ${dropY}px, 0) scale(${(sz * 1.05).toFixed(2)}) rotateY(${(flipY * 0.56).toFixed(0)}deg) rotateZ(${(rotZ * 0.6).toFixed(0)}deg)`, opacity: 1, offset: 0.52 },
          { transform: `translate3d(${bounceX1.toFixed(1)}px, ${hopY}px, 0) scale(${(sz * 0.96).toFixed(2)}) rotateY(${(flipY * 0.78).toFixed(0)}deg) rotateZ(${(rotZ * 0.82).toFixed(0)}deg)`, opacity: 0.98, offset: 0.72 },
          { transform: `translate3d(${bounceX2.toFixed(1)}px, ${(dropY + 14)}px, 0) scale(${(sz * 0.68).toFixed(2)}) rotateY(${flipY}deg) rotateZ(${rotZ}deg)`, opacity: 0 },
        ], { duration: 1260, delay, easing: 'cubic-bezier(.28,.6,.42,1)' }));
      }
      // 僅在金幣撞擊彈跳瞬間點綴 6 顆細小金屬反光星芒（完全不加背景大光圈）
      for (let i = 0; i < 6; i++) {
        const gl = makeEl('div', 'nf-ent-glint');
        anchor.append(gl);
        const gx = (i - 2.5) * 20;
        const gy = 18 + (i % 2) * 8;
        jobs.push(wa(gl, [
          { transform: `translate3d(${gx}px, ${gy}px, 0) scale(.12) rotate(0deg)`, opacity: 0 },
          { transform: `translate3d(${gx}px, ${(gy - 6)}px, 0) scale(.85) rotate(45deg)`, opacity: 0.95, offset: 0.35 },
          { transform: `translate3d(${gx}px, ${(gy - 12)}px, 0) scale(.12) rotate(90deg)`, opacity: 0 },
        ], { duration: 360, delay: 440 + i * 145 }));
      }
      await Promise.all(jobs);
    } else if (itemId === 'ent_cardspin') {
      // 4) 撲克牌旋風（加強版）：雙層氣流渦旋環＋14 張精裝撲克牌雙軌道高速龍捲風＋猛烈360°爆散
      const vortex = makeVortexSvg();
      const burstFlash = makeEl('div', 'nf-card-flash');
      anchor.append(vortex, burstFlash);

      const suits = [
        ['A', '♠', false], ['K', '♥', true], ['Q', '♦', true], ['J', '♣', false],
        ['10', '♠', false], ['A', '♥', true], ['K', '♦', true], ['Q', '♣', false],
        ['A', '♦', true], ['K', '♠', false], ['J', '♥', true], ['10', '♥', true],
        ['A', '♣', false], ['K', '♣', false],
      ];
      const jobs = [
        wa(vortex, [
          { transform: 'scale(.25) rotate(0deg)', opacity: 0 },
          { transform: 'scale(1.05) rotate(220deg)', opacity: 0.92, offset: 0.26 },
          { transform: 'scale(1.18) rotate(520deg)', opacity: 0.88, offset: 0.62 },
          { transform: 'scale(1.65) rotate(780deg)', opacity: 0 },
        ], { duration: 1780, easing: 'cubic-bezier(.22,.72,.28,1)' }),
        wa(burstFlash, [
          { transform: 'scale(.2)', opacity: 0 },
          { transform: 'scale(1.55)', opacity: 0.9, offset: 0.35 },
          { transform: 'scale(2.1)', opacity: 0 },
        ], { duration: 420, delay: 980, easing: 'ease-out' }),
      ];

      suits.forEach(([rank, suit, isRed], i) => {
        const card = makeEl('div', `nf-ent-card${isRed ? ' is-red' : ''}`);
        const top = makeEl('span', 'nf-card-corner', `${rank}${suit}`);
        const mid = makeEl('span', 'nf-card-pip', suit);
        card.append(top, mid);
        anchor.append(card);
        const outer = i % 2 === 0;
        const a0 = (i / suits.length) * Math.PI * 2;
        const aMid = a0 + (outer ? Math.PI * 1.1 : Math.PI * 1.35);
        const aSpin = a0 + (outer ? Math.PI * 2.15 : Math.PI * 2.55);
        const aOut = aSpin + 0.55;
        const r1 = outer ? 50 : 35;
        const rBurst = outer ? 96 : 74;
        jobs.push(wa(card, [
          { transform: `translate3d(${(Math.cos(a0) * 12).toFixed(1)}px, ${(Math.sin(a0) * 12).toFixed(1)}px, 0) scale(.35) rotateY(160deg) rotate(0deg)`, opacity: 0 },
          { transform: `translate3d(${(Math.cos(aMid) * r1).toFixed(1)}px, ${(Math.sin(aMid) * r1).toFixed(1)}px, 0) scale(1.04) rotateY(0deg) rotate(${(outer ? 180 : -180)}deg)`, opacity: 1, offset: 0.28 },
          { transform: `translate3d(${(Math.cos(aSpin) * (r1 + 8)).toFixed(1)}px, ${(Math.sin(aSpin) * (r1 + 8)).toFixed(1)}px, 0) scale(1.12) rotateY(360deg) rotate(${(outer ? 390 : -360)}deg)`, opacity: 1, offset: 0.58 },
          { transform: `translate3d(${(Math.cos(aOut) * rBurst).toFixed(1)}px, ${(Math.sin(aOut) * rBurst).toFixed(1)}px, 0) scale(.72) rotateY(540deg) rotate(${(outer ? 560 : -520)}deg)`, opacity: 0 },
        ], { duration: 1760, delay: i * 18, easing: 'cubic-bezier(.2,.78,.26,1)' }));
      });
      await Promise.all(jobs);
    } else if (itemId === 'ent_thunder') {
      // 5) 雷電降臨（徹底重做）：烏雲電漿旋渦聚集 → 3 道高壓分岔寫實雷電疾速連劈閃爍 → 爆亮放電環＋10 道地表電弧四射＋微震擊
      const cloud = makeEl('div', 'nf-thun-cloud');
      const flash = makeEl('div', 'nf-thun-flash');
      const ring1 = makeEl('div', 'nf-thun-ring');
      const ring2 = makeEl('div', 'nf-thun-ring nf-thun-ring--outer');
      const bolt1 = makeFractalBoltSvg(0);
      const bolt2 = makeFractalBoltSvg(1);
      const bolt3 = makeFractalBoltSvg(2);
      anchor.append(cloud, ring2, ring1, flash, bolt1, bolt2, bolt3);

      const jobs = [
        // 頂部烏雲雷暴聚集與內部電光閃爍
        wa(cloud, [
          { transform: 'translate3d(0, -108px, 0) scale(.4)', opacity: 0 },
          { transform: 'translate3d(0, -102px, 0) scale(1.08)', opacity: 0.96, offset: 0.14 },
          { transform: 'translate3d(0, -102px, 0) scale(1.15)', opacity: 1, offset: 0.42 },
          { transform: 'translate3d(0, -106px, 0) scale(1.02)', opacity: 0.78, offset: 0.72 },
          { transform: 'translate3d(0, -114px, 0) scale(.8)', opacity: 0 },
        ], { duration: 1850 }),
        // 主閃電 1：極速高壓劈下＋真實閃爍重擊
        wa(bolt1, [
          { transform: 'translate3d(0, -24px, 0) scaleY(.12)', opacity: 0 },
          { transform: 'translate3d(0, 0, 0) scaleY(1.04)', opacity: 1, offset: 0.08 },
          { transform: 'translate3d(0, 0, 0) scaleY(1)', opacity: 0.12, offset: 0.16 },
          { transform: 'translate3d(0, 0, 0) scaleY(1.06)', opacity: 1, offset: 0.24 },
          { transform: 'translate3d(0, 0, 0) scaleY(1)', opacity: 0.25, offset: 0.36 },
          { transform: 'translate3d(0, 0, 0) scaleY(1.02)', opacity: 0.92, offset: 0.46 },
          { transform: 'translate3d(0, 0, 0) scaleY(.96)', opacity: 0 },
        ], { duration: 860, delay: 90 }),
        // 側分岔閃電 2（左切）
        wa(bolt2, [
          { transform: 'translate3d(-18px, -22px, 0) scaleY(.15)', opacity: 0 },
          { transform: 'translate3d(-18px, 0, 0) scaleY(1.04)', opacity: 1, offset: 0.12 },
          { transform: 'translate3d(-18px, 0, 0) scaleY(1)', opacity: 0.18, offset: 0.28 },
          { transform: 'translate3d(-18px, 0, 0) scaleY(1.05)', opacity: 0.95, offset: 0.42 },
          { transform: 'translate3d(-18px, 0, 0) scaleY(.95)', opacity: 0 },
        ], { duration: 720, delay: 230 }),
        // 側分岔閃電 3（右切補刀）
        wa(bolt3, [
          { transform: 'translate3d(18px, -22px, 0) scaleY(.15)', opacity: 0 },
          { transform: 'translate3d(18px, 0, 0) scaleY(1.05)', opacity: 1, offset: 0.14 },
          { transform: 'translate3d(18px, 0, 0) scaleY(1)', opacity: 0.15, offset: 0.32 },
          { transform: 'translate3d(18px, 0, 0) scaleY(1.04)', opacity: 0.92, offset: 0.48 },
          { transform: 'translate3d(18px, 0, 0) scaleY(.94)', opacity: 0 },
        ], { duration: 760, delay: 430 }),
        // 落雷點高壓藍白強光爆閃
        wa(flash, [
          { transform: 'scale(.2)', opacity: 0 },
          { transform: 'scale(1.65)', opacity: 1, offset: 0.12 },
          { transform: 'scale(.95)', opacity: 0.3, offset: 0.24 },
          { transform: 'scale(1.85)', opacity: 0.98, offset: 0.4 },
          { transform: 'scale(1.3)', opacity: 0.45, offset: 0.65 },
          { transform: 'scale(.8)', opacity: 0 },
        ], { duration: 1080, delay: 100 }),
        // 雙道電漿衝擊波環
        wa(ring1, [
          { transform: 'scale(.2)', opacity: 1 },
          { transform: 'scale(1.6)', opacity: 0.9, offset: 0.38 },
          { transform: 'scale(2.35)', opacity: 0 },
        ], { duration: 420, delay: 110, easing: 'cubic-bezier(.12,.86,.22,1)' }),
        wa(ring2, [
          { transform: 'scale(.22)', opacity: 0.9 },
          { transform: 'scale(1.9)', opacity: 0.72, offset: 0.42 },
          { transform: 'scale(2.65)', opacity: 0 },
        ], { duration: 520, delay: 360, easing: 'cubic-bezier(.12,.86,.22,1)' }),
      ];

      // 4 道在座位周圍劈啪亂竄的寫實細電弧
      for (let i = 0; i < 4; i++) {
        const arc = makeSparkArcSvg(i);
        anchor.append(arc);
        const deg = i * 90 + (i % 2 ? 22 : -18);
        const rx = Math.cos((deg * Math.PI) / 180) * 36;
        const ry = Math.sin((deg * Math.PI) / 180) * 28;
        jobs.push(wa(arc, [
          { transform: `translate3d(${rx.toFixed(1)}px, ${ry.toFixed(1)}px, 0) rotate(${deg}deg) scale(.4)`, opacity: 0 },
          { transform: `translate3d(${rx.toFixed(1)}px, ${ry.toFixed(1)}px, 0) rotate(${(deg + 8)}deg) scale(1.1)`, opacity: 1, offset: 0.22 },
          { transform: `translate3d(${rx.toFixed(1)}px, ${ry.toFixed(1)}px, 0) rotate(${(deg - 6)}deg) scale(.95)`, opacity: 0.2, offset: 0.48 },
          { transform: `translate3d(${rx.toFixed(1)}px, ${ry.toFixed(1)}px, 0) rotate(${(deg + 10)}deg) scale(1.08)`, opacity: 0.95, offset: 0.72 },
          { transform: `translate3d(${rx.toFixed(1)}px, ${ry.toFixed(1)}px, 0) rotate(${deg}deg) scale(.5)`, opacity: 0 },
        ], { duration: 820, delay: 200 + i * 115 }));
      }

      // 10 顆高速迸飛的藍白高壓電火花
      for (let i = 0; i < 10; i++) {
        const ang = (i / 10) * Math.PI * 2 + 0.15;
        const deg = (ang * 180) / Math.PI;
        const dist = 50 + (i % 3) * 18;
        const sp = makeEl('div', 'nf-thun-spark');
        anchor.append(sp);
        jobs.push(wa(sp, [
          { transform: `translate3d(0, 0, 0) rotate(${deg.toFixed(0)}deg) scale(.4, 1)`, opacity: 1 },
          { transform: `translate3d(${(Math.cos(ang) * dist).toFixed(1)}px, ${(Math.sin(ang) * dist).toFixed(1)}px, 0) rotate(${deg.toFixed(0)}deg) scale(1.25, .8)`, opacity: 0.95, offset: 0.45 },
          { transform: `translate3d(${(Math.cos(ang) * dist * 1.25).toFixed(1)}px, ${(Math.sin(ang) * dist * 1.25 + 10).toFixed(1)}px, 0) rotate(${deg.toFixed(0)}deg) scale(.2, .4)`, opacity: 0 },
        ], { duration: 480 + (i % 3) * 80, delay: 120 + (i % 4) * 70, easing: 'cubic-bezier(.15,.85,.3,1)' }));
      }

      if (targetEl) {
        jobs.push(wa(targetEl, [
          { transform: 'translate3d(0, 0, 0)' },
          { transform: 'translate3d(-5px, 2px, 0)', offset: 0.18 },
          { transform: 'translate3d(5px, -3px, 0)', offset: 0.38 },
          { transform: 'translate3d(-4px, -2px, 0)', offset: 0.58 },
          { transform: 'translate3d(3px, 2px, 0)', offset: 0.78 },
          { transform: 'translate3d(0, 0, 0)' },
        ], { duration: 240, delay: 110 }));
      }
      await Promise.all(jobs);
    } else if (itemId === 'ent_wealthgod') {
      // 6) 財神駕到（10,000 金幣壓軸旗艦）：旋轉萬道佛光金輪＋財神爺本尊乘金祥雲捧大元寶親臨＋「財神駕到」紅金聖旨橫幅＋雙宮廷紅燈籠＋金元寶與金幣滿天灑落！
      preloadShopImage(WEALTHGOD_IMG);
      preloadShopImage(COIN_IMG);

      const sun = makeSunburstSvg();
      const aura = makeEl('div', 'nf-wg-aura');
      const god = makeEl('img', 'nf-wg-hero');
      god.src = WEALTHGOD_IMG;
      god.alt = '';
      const banner = makeEl('div', 'nf-wg-banner', '✦ 財神駕到 ✦');
      anchor.append(sun, aura, god, banner);

      const jobs = [
        // 背後旋轉萬道金光輪
        wa(sun, [
          { transform: 'translate3d(0, -34px, 0) scale(.2) rotate(0deg)', opacity: 0 },
          { transform: 'translate3d(0, -34px, 0) scale(1.12) rotate(55deg)', opacity: 0.95, offset: 0.22 },
          { transform: 'translate3d(0, -34px, 0) scale(1.06) rotate(145deg)', opacity: 0.9, offset: 0.78 },
          { transform: 'translate3d(0, -34px, 0) scale(.7) rotate(200deg)', opacity: 0 },
        ], { duration: 2150, easing: 'ease-out' }),
        // 暖金聖光環
        wa(aura, [
          { transform: 'translate3d(0, -28px, 0) scale(.3)', opacity: 0 },
          { transform: 'translate3d(0, -28px, 0) scale(1.25)', opacity: 0.95, offset: 0.2 },
          { transform: 'translate3d(0, -28px, 0) scale(1.12)', opacity: 0.82, offset: 0.76 },
          { transform: 'translate3d(0, -28px, 0) scale(.75)', opacity: 0 },
        ], { duration: 2120 }),
        // 財神爺本尊乘金祥雲從天而降，威風漂浮再金光消散
        wa(god, [
          { transform: 'translate3d(0, -118px, 0) scale(.42)', opacity: 0 },
          { transform: 'translate3d(0, -36px, 0) scale(1.14)', opacity: 1, offset: 0.18 },
          { transform: 'translate3d(0, -44px, 0) scale(1.02)', opacity: 1, offset: 0.3 },
          { transform: 'translate3d(0, -38px, 0) scale(1.06)', opacity: 1, offset: 0.56 },
          { transform: 'translate3d(0, -44px, 0) scale(1.04)', opacity: 1, offset: 0.78 },
          { transform: 'translate3d(0, -68px, 0) scale(.78)', opacity: 0 },
        ], { duration: 2180, delay: 40, easing: 'cubic-bezier(.18,.88,.3,1.08)' }),
        // 紅金「✦ 財神駕到 ✦」橫幅展開
        wa(banner, [
          { transform: 'translate3d(0, 18px, 0) scaleX(.12) scaleY(.7)', opacity: 0 },
          { transform: 'translate3d(0, 18px, 0) scaleX(1.08) scaleY(1.04)', opacity: 1, offset: 0.2 },
          { transform: 'translate3d(0, 18px, 0) scaleX(1) scaleY(1)', opacity: 1, offset: 0.78 },
          { transform: 'translate3d(0, 26px, 0) scaleX(.82) scaleY(.85)', opacity: 0 },
        ], { duration: 2040, delay: 140, easing: 'cubic-bezier(.16,.86,.28,1)' }),
      ];

      // 兩盞喜氣紅金宮廷燈籠左右垂掛微晃
      for (const [lx, delay, sw] of [[-62, 70, -7], [62, 110, 7]]) {
        const lan = makeLanternSvg();
        anchor.append(lan);
        jobs.push(wa(lan, [
          { transform: `translate3d(${lx}px, -110px, 0) scale(.65) rotate(${sw}deg)`, opacity: 0 },
          { transform: `translate3d(${lx}px, -22px, 0) scale(1.08) rotate(${-sw}deg)`, opacity: 1, offset: 0.24 },
          { transform: `translate3d(${lx}px, -24px, 0) scale(1.04) rotate(${(sw * 0.65).toFixed(1)}deg)`, opacity: 1, offset: 0.52 },
          { transform: `translate3d(${lx}px, -22px, 0) scale(1.04) rotate(${(-sw * 0.5).toFixed(1)}deg)`, opacity: 1, offset: 0.78 },
          { transform: `translate3d(${lx}px, -10px, 0) scale(.8) rotate(0deg)`, opacity: 0 },
        ], { duration: 1960, delay, easing: 'ease-out' }));
      }

      // 6 顆立體金元寶向兩側華麗灑落彈跳
      for (const [ix, iy, delay, rot] of [
        [-48, 22, 240, -24], [48, 22, 280, 24],
        [-30, 34, 380, -16], [30, 34, 420, 16],
        [-64, 4,  520, -32], [64, 4,  560, 32],
      ]) {
        const ing = makeIngotSvg(false);
        anchor.append(ing);
        jobs.push(wa(ing, [
          { transform: `translate3d(${(ix * 0.35).toFixed(1)}px, -24px, 0) scale(.35) rotate(0deg)`, opacity: 0 },
          { transform: `translate3d(${ix}px, ${(iy - 16)}px, 0) scale(1.05) rotate(${rot}deg)`, opacity: 1, offset: 0.34 },
          { transform: `translate3d(${(ix * 1.15).toFixed(1)}px, ${(iy + 16)}px, 0) scale(.95) rotate(${(rot * 1.4).toFixed(0)}deg)`, opacity: 0.92, offset: 0.74 },
          { transform: `translate3d(${(ix * 1.24).toFixed(1)}px, ${(iy + 36)}px, 0) scale(.65) rotate(${(rot * 1.8).toFixed(0)}deg)`, opacity: 0 },
        ], { duration: 1320, delay, easing: 'cubic-bezier(.22,.72,.35,1)' }));
      }

      // 10 枚旋轉金幣噴灑＋8 片紅金喜慶彩帶星芒
      for (let i = 0; i < 10; i++) {
        const c = makeEl('img', 'nf-ent-coin');
        c.src = COIN_IMG; c.alt = '';
        anchor.append(c);
        const cxOut = ((i % 2 === 0 ? -1 : 1) * (22 + (i * 9) % 52));
        const delay = 220 + i * 68;
        jobs.push(wa(c, [
          { transform: 'translate3d(0, -30px, 0) scale(.4) rotateY(0deg)', opacity: 0 },
          { transform: `translate3d(${(cxOut * 0.65).toFixed(1)}px, -58px, 0) scale(.92) rotateY(180deg)`, opacity: 1, offset: 0.28 },
          { transform: `translate3d(${cxOut}px, 28px, 0) scale(.86) rotateY(540deg)`, opacity: 0.95, offset: 0.76 },
          { transform: `translate3d(${(cxOut * 1.15).toFixed(1)}px, 50px, 0) scale(.55) rotateY(720deg)`, opacity: 0 },
        ], { duration: 1220, delay, easing: 'ease-out' }));
      }
      for (let i = 0; i < 8; i++) {
        const cf = makeEl('div', i % 2 === 0 ? 'nf-wg-confetti nf-wg-confetti--gold' : 'nf-wg-confetti nf-wg-confetti--red');
        anchor.append(cf);
        const ax = (i - 3.5) * 20;
        jobs.push(wa(cf, [
          { transform: `translate3d(${(ax * 0.4).toFixed(1)}px, -60px, 0) rotate(0deg) scale(.5)`, opacity: 0 },
          { transform: `translate3d(${ax}px, -18px, 0) rotate(${(i % 2 ? 160 : -160)}deg) scale(1.1)`, opacity: 1, offset: 0.32 },
          { transform: `translate3d(${(ax * 1.25).toFixed(1)}px, 42px, 0) rotate(${(i % 2 ? 360 : -360)}deg) scale(.6)`, opacity: 0 },
        ], { duration: 1380, delay: 260 + i * 75 }));
      }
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

export function enqueueEntranceFx({ itemId, getRect, targetEl } = {}) {
  if (!SHOP_ITEM_BY_ID[itemId] || SHOP_ITEM_BY_ID[itemId].category !== 'entrance') return;
  entranceQueue.push({ itemId, getRect, targetEl, gen: queueGeneration });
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
      await runEntranceOnContainer(layer, cx, cy, job.itemId, job.targetEl || null);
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
export async function playStageEntrancePreview(stageFxEl, itemId, at = null) {
  if (!stageFxEl) return;
  const token = ++stagePreviewToken;
  stageFxEl.replaceChildren();
  const rect = stageFxEl.getBoundingClientRect();
  const cx = at?.x ?? (rect.width || 380) / 2;
  const cy = at?.y ?? Math.max(66, (rect.height || 214) * 0.42);
  await runEntranceOnContainer(stageFxEl, cx, cy, itemId);
  if (token === stagePreviewToken) stageFxEl.replaceChildren();
}

let boomSvgUid = 0;
function makeBombBlastSvg(kind) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 140 140');
  svg.setAttribute('class', kind === 'inner' ? 'nf-boom-svg nf-boom-svg--inner' : 'nf-boom-svg nf-boom-svg--outer');
  const defs = document.createElementNS(SVG_NS, 'defs');
  const grad = document.createElementNS(SVG_NS, 'radialGradient');
  const gid = `${kind === 'inner' ? 'nfBoomGradIn' : 'nfBoomGradOut'}_${++boomSvgUid}`;
  grad.setAttribute('id', gid);
  grad.setAttribute('cx', '50%'); grad.setAttribute('cy', '50%'); grad.setAttribute('r', '52%');
  const stops = kind === 'inner'
    ? [
        ['0%', '#ffffff', '1'],
        ['36%', '#fff6b0', '1'],
        ['72%', '#ffae19', '0.96'],
        ['100%', '#ff4d00', '0'],
      ]
    : [
        ['0%', '#ffe26a', '1'],
        ['38%', '#ff7a00', '0.98'],
        ['74%', '#d62400', '0.92'],
        ['92%', '#5c1509', '0.68'],
        ['100%', '#24130f', '0'],
      ];
  for (const [off, col, op] of stops) {
    const st = document.createElementNS(SVG_NS, 'stop');
    st.setAttribute('offset', off);
    st.setAttribute('stop-color', col);
    st.setAttribute('stop-opacity', op);
    grad.append(st);
  }
  defs.append(grad);
  svg.append(defs);

  const path = document.createElementNS(SVG_NS, 'path');
  if (kind === 'inner') {
    // 尖銳爆發內核火光（12 道不規則爆炸芒刺）
    path.setAttribute(
      'd',
      'M70 10 L80 42 L106 22 L93 52 L128 48 L100 69 L126 92 L92 87 L104 120 L78 96 L70 130 L61 97 L34 118 L48 86 L14 91 L40 69 L13 46 L48 52 L36 20 L60 42 Z',
    );
  } else {
    // 多瓣翻騰濃烈爆炸火團
    path.setAttribute(
      'd',
      'M70 6 C84 8 92 22 98 20 C112 16 125 32 120 46 C134 54 136 74 122 86 C130 102 114 122 97 118 C92 132 72 136 60 124 C44 134 24 122 24 105 C10 100 6 80 18 68 C8 54 18 32 34 32 C38 16 56 10 70 6 Z',
    );
  }
  path.setAttribute('fill', `url(#${gid})`);
  svg.append(path);
  return svg;
}

// ---------- 5. 六種互動道具：手往後拉 → 甩出去 → 拋物線飛過去 → 打中、頭往後彈（2026-12-29 重做手感） ----------
const WINDUP_MS = 170, SFX_HIT_MS = 450; // 音效檔裡「咻」到「啪」剛好 0.45 秒
/** 頭像跟著動：加在原本的位置上，不影響排版 */
const nudge = (el, frames, options) => (el?.isConnected && typeof el.animate === 'function' ? el.animate(frames, { composite: 'add', ...options }) : null);
/** 動到一半座位重畫了（例如金幣變了），就在新的頭像上接著做完 */
function sway(get, frames, options) {
  const t0 = performance.now();
  let el = get()?.el;
  nudge(el, frames, options);
  const watch = () => {
    const t = performance.now() - t0;
    if (t >= options.duration) return;
    if (el && !el.isConnected) { el = get()?.el; const a = nudge(el, frames, options); if (a) a.currentTime = t; }
    requestAnimationFrame(watch);
  };
  requestAnimationFrame(watch);
}
/** 我丟的：自己頭像上面飄出花了多少（主意大師 2026-12-30：「自己身上這邊應該要寫 -50」）。只有丟的人自己看得到 */
function paidFx(rect, price) {
  const e = makeEl('div', 'nf-prop-paid'), coin = makeEl('img'), x = Math.max(48, Math.min(window.innerWidth - 48, rect.left + rect.width / 2)), y = Math.max(44, rect.top - 4);
  coin.src = COIN_IMG;
  coin.alt = '';
  e.append(coin, `-${price}`); // 用一般的「-」：有幾款的粗字型沒有「−」，會變細
  ensureFxLayer().append(e);
  const at = (up, k = 1) => `translate3d(${x.toFixed(1)}px, ${(y - (calmQuery.matches ? 0 : up)).toFixed(1)}px, 0) translate(-50%, -100%) scale(${calmQuery.matches ? 1 : k})`;
  e.animate([{ transform: at(-10, .5), opacity: 0, easing: 'cubic-bezier(.2,.9,.3,1.3)' }, { transform: at(2, 1.12), opacity: 1, offset: .1 }, { transform: at(4), opacity: 1, offset: .18 }, { transform: at(12), opacity: 1, offset: .74, easing: 'ease-in' }, { transform: at(30), opacity: 0 }], { duration: 1800, delay: WINDUP_MS, fill: 'both' }).onfinish = () => e.remove();
}

/** mine＝這次是我丟的 */
export async function playPropThrowFx({ propId, getFromRect, getToRect, hitMe = false, mine = false } = {}) {
  const prop = PROP_BY_ID[propId];
  const layer = ensureFxLayer();
  if (!prop || !layer) return;

  const fromR = typeof getFromRect === 'function' ? getFromRect() : null;
  const toR0 = typeof getToRect === 'function' ? getToRect() : null;
  if (!toR0 && !fromR) return;
  if (mine && fromR) paidFx(fromR, prop.price);

  const fx = fromR ? fromR.left + fromR.width / 2 : (window.innerWidth / 2);
  const fy = fromR ? fromR.top + fromR.height / 2 : (window.innerHeight - 60);
  let tx = toR0 ? toR0.left + toR0.width / 2 : (window.innerWidth / 2);
  let ty = toR0 ? toR0.top + toR0.height / 2 : (window.innerHeight / 3);

  preloadShopImage(prop.img);
  const dist = Math.hypot(tx - fx, ty - fy), ux = dist ? (tx - fx) / dist : 0, uy = dist ? (ty - fy) / dist : -1, still = calmQuery.matches; // ux、uy：往對方的方向
  const soft = propId === 'beer', flightMs = Math.round(Math.max(420, Math.min(700, 300 + dist * .8)));
  setTimeout(() => playShopSfx(prop.sfx), Math.max(0, WINDUP_MS + flightMs - SFX_HIT_MS));

  const root = makeEl('div', 'nf-fx-anchor');
  layer.append(root);
  const hardCleanup = setTimeout(() => root.remove(), 2350 + WINDUP_MS + flightMs - 450);
  // 丟的人：身體往後拉，再往對方那邊甩一下
  if (!still) {
    const at = (d, r, s = 1) => `translate(${(ux * d).toFixed(1)}px, ${(uy * d).toFixed(1)}px) rotate(${(ux >= 0 ? r : -r).toFixed(1)}deg) scale(${s})`;
    if (fromR) sway(getFromRect, [{ transform: at(0, 0), easing: 'cubic-bezier(.3,0,.4,1)' }, { transform: at(-9, -13, .97), offset: .36, easing: 'cubic-bezier(.5,0,.2,1)' }, { transform: at(15, 15, 1.07), offset: .56, easing: 'cubic-bezier(.3,0,.3,1)' }, { transform: at(-2, -3), offset: .8 }, { transform: at(0, 0) }], { duration: 470 });
  }

  try {
    // 階段一：飛行（0.46s）
    const fly = makeEl('img', 'nf-prop-fly');
    fly.src = prop.img;
    fly.alt = '';
    root.append(fly);

    // 手上先出現、跟著手往後拉，放手才飛。飛是真的拋物線：越到中間越高、越靠近你（變大），影子留在桌上
    const lift = soft ? 14 : Math.max(60, Math.min(150, dist * .42)), turn = { slipper: 900, tomato: 560, egg: 400, cake: -34, bomb: 300 }[propId] ?? 0, spin = ux < 0 ? -turn : turn, all = WINDUP_MS + flightMs;
    const hx = fx - ux * 16, hy = fy - uy * 16 - 8, path = (t) => [hx + (tx - hx) * t, hy + (ty - hy) * t - lift * 4 * t * (1 - t)];
    const spot = (x, y, s, r) => `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0) scale(${s.toFixed(3)}) rotate(${r.toFixed(0)}deg)`, fit = (t) => (WINDUP_MS + flightMs * t) / all;
    const way = Array.from({ length: 13 }, (_, i) => { const t = i / 12, [x, y] = path(t); return { transform: spot(x, y, .95 + 1.7 * t * (1 - t) + .15 * t, spin * t), opacity: 1, offset: fit(t) }; });
    const [px, py] = [fx + ux * 6, fy + uy * 6];
    const flightJobs = [wa(fly, [{ transform: spot(px, py, .3, 0), opacity: 0, offset: 0, easing: 'cubic-bezier(.2,.8,.3,1)' }, { transform: spot(px, py, .95, 0), opacity: 1, offset: .35 * WINDUP_MS / all }, ...way], { duration: all })];
    if (!still) {
      const shade = makeEl('div', 'nf-prop-shade'), line = (t) => `translate3d(${(hx + (tx - hx) * t).toFixed(1)}px, ${(hy + (ty - hy) * t + 24).toFixed(1)}px, 0) scale(${(1 - 1.8 * t * (1 - t)).toFixed(2)})`;
      root.prepend(shade);
      flightJobs.push(wa(shade, [0, .25, .5, .75, 1].map((t) => ({ transform: line(t), opacity: .5 - 1.2 * t * (1 - t) })), { duration: flightMs, delay: WINDUP_MS }));
      if (!soft) for (const [late, dim] of [[38, .34], [76, .16]]) { // 甩出去的殘影
        const ghost = fly.cloneNode();
        root.prepend(ghost);
        flightJobs.push(wa(ghost, way.map((k, i) => ({ transform: k.transform, opacity: i && i < 12 ? dim : 0, offset: i / 12 })), { duration: flightMs, delay: WINDUP_MS + late }));
      }
    }

    if (propId === 'bomb' && !calmQuery.matches) {
      // 炸彈飛行時引信高速迸射亮橘白火花
      for (let i = 0; i < 10; i++) {
        const u = (i + 0.8) / 11;
        const [bx, by] = path(u), sx = bx + 10, sy = by - 14;
        const sp = makeEl('div', 'nf-prop-spark');
        root.append(sp);
        const dx = (i % 2 ? 1 : -1) * (10 + (i % 3) * 6);
        const dy = -12 - (i % 3) * 7;
        flightJobs.push(wa(sp, [
          { transform: `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) scale(.4)`, opacity: 0 },
          { transform: `translate3d(${(sx + dx * 0.35).toFixed(1)}px, ${(sy + dy * 0.35).toFixed(1)}px, 0) scale(1.45)`, opacity: 1, offset: 0.25 },
          { transform: `translate3d(${(sx + dx).toFixed(1)}px, ${(sy + dy).toFixed(1)}px, 0) scale(.15)`, opacity: 0 },
        ], { duration: 220, delay: WINDUP_MS + Math.round(u * flightMs) - 40 }));
      }
    }

    await flightJobs[0];
    fly.remove();

    // 重新確認目標最新位置；若對方已離開座位或斷線，如該座標已消失就直接收掉或於原位俐落播完不留殘影
    const liveTo = typeof getToRect === 'function' ? getToRect() : null;
    if (liveTo && (liveTo.width > 0 || liveTo.height > 0)) {
      tx = liveTo.left + liveTo.width / 2;
      ty = liveTo.top + liveTo.height / 2;
    }

    // 被打中的人：頭往後彈、壓扁一下再彈回來；打到的是我，桌子也震一下（只震桌子：震整頁的話，釘在底下的按鈕會跳掉）
    if (!still) {
      const hard = { slipper: 20, bomb: 24, cake: 17, tomato: 15, egg: 14 }[propId] || 4, tilt = (ux >= 0 ? 1 : -1) * (soft ? 5 : 16);
      const back = (d, r, sx = 1, sy = 1) => `translate(${(ux * hard * d).toFixed(1)}px, ${(uy * hard * d).toFixed(1)}px) rotate(${(tilt * r).toFixed(1)}deg) scale(${sx}, ${sy})`;
      if (toR0) sway(getToRect, [{ transform: back(0, 0), easing: 'cubic-bezier(.1,.9,.3,1)' }, { transform: back(1, 1, 1.13, .85), offset: .13 }, { transform: back(-.42, -.55, .95, 1.07), offset: .38 }, { transform: back(.2, .28, 1.03, .98), offset: .62 }, { transform: back(-.07, -.1), offset: .82 }, { transform: back(0, 0) }], { duration: propId === 'bomb' ? 760 : 560, easing: 'ease-out' });
      if (hitMe && !soft) nudge((liveTo?.el || toR0?.el)?.closest('.bj-scene, #dice-table, .table-wrap') || document.querySelector('.board-wrap'), [0, 1, -.7, .45, -.2, 0].map((k) => ({ transform: `translate(${(ux * 9 * k).toFixed(1)}px, ${(uy * 9 * k).toFixed(1)}px)` })), { duration: 300 });
      if (!soft) {
        const pow = makeEl('div', 'nf-prop-pow');
        root.append(pow);
        const o = `translate3d(${tx.toFixed(1)}px, ${ty.toFixed(1)}px, 0) `;
        void wa(pow, [{ transform: `${o}scale(.4)`, opacity: 1 }, { transform: `${o}scale(1.5)`, opacity: 0 }], { duration: 240, easing: 'ease-out' });
      }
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
      // 高質感多層次「砰！」大爆炸：高熱白閃＋雙衝擊波環＋多瓣火焰爆發＋火星四濺＋翻騰濃煙＋焦黑冒煙轉星星
      const soot = makeEl('div', 'nf-hit-soot');
      const fireOuter = makeBombBlastSvg('outer');
      const fireInner = makeBombBlastSvg('inner');
      const flash = makeEl('div', 'nf-boom-flash');
      const ring1 = makeEl('div', 'nf-boom-ring');
      const ring2 = makeEl('div', 'nf-boom-ring nf-boom-ring--outer');
      hit.append(soot, ring2, ring1, fireOuter, fireInner, flash);

      const jobs = [
        // 1. 0.09s 致盲高熱白金閃光
        wa(flash, [
          { transform: 'scale(.18)', opacity: 1 },
          { transform: 'scale(1.65)', opacity: 0.98, offset: 0.24 },
          { transform: 'scale(2.15)', opacity: 0 },
        ], { duration: 260, easing: 'cubic-bezier(.1,.88,.2,1)' }),
        // 2. 雙層衝擊波環向外炸開
        wa(ring1, [
          { transform: 'scale(.2)', opacity: 1 },
          { transform: 'scale(1.55)', opacity: 0.85, offset: 0.38 },
          { transform: 'scale(2.35)', opacity: 0 },
        ], { duration: 360, easing: 'cubic-bezier(.12,.86,.22,1)' }),
        wa(ring2, [
          { transform: 'scale(.25)', opacity: 0.85 },
          { transform: 'scale(1.85)', opacity: 0.6, offset: 0.45 },
          { transform: 'scale(2.75)', opacity: 0 },
        ], { duration: 460, delay: 45, easing: 'cubic-bezier(.12,.84,.24,1)' }),
        // 3. 外層翻騰橘紅火團
        wa(fireOuter, [
          { transform: 'scale(.16) rotate(-18deg)', opacity: 0.96 },
          { transform: 'scale(1.16) rotate(8deg)', opacity: 1, offset: 0.22 },
          { transform: 'scale(1.38) rotate(22deg)', opacity: 0.88, offset: 0.56 },
          { transform: 'scale(1.58) rotate(36deg)', opacity: 0 },
        ], { duration: 640, easing: 'cubic-bezier(.12,.88,.26,1)' }),
        // 4. 內核熾熱白金爆炸芒刺
        wa(fireInner, [
          { transform: 'scale(.15) rotate(12deg)', opacity: 1 },
          { transform: 'scale(1.18) rotate(-10deg)', opacity: 1, offset: 0.24 },
          { transform: 'scale(0.95) rotate(-24deg)', opacity: 0.72, offset: 0.62 },
          { transform: 'scale(1.25) rotate(-38deg)', opacity: 0 },
        ], { duration: 440, easing: 'cubic-bezier(.1,.9,.22,1)' }),
        // 5. 焦黑煙燻覆蓋大頭貼
        wa(soot, [
          { transform: 'scale(.55)', opacity: 0 },
          { transform: 'scale(1.12)', opacity: 0.94, offset: 0.14 },
          { transform: 'scale(1.04)', opacity: 0.9, offset: 0.74 },
          { transform: 'scale(1)', opacity: 0 },
        ], { duration: 1580, delay: 90 }),
      ];

      if (!calmQuery.matches) {
        // 7. 6 團翻滾爆炸濃煙（由火光映紅轉深灰擴散上升）
        for (let i = 0; i < 6; i++) {
          const ang = (i / 6) * Math.PI * 2 + (i % 2 ? 0.25 : -0.18);
          const dist = 28 + (i % 3) * 14;
          const cx = Math.cos(ang) * dist;
          const cy = Math.sin(ang) * dist;
          const cl = makeEl('div', 'nf-boom-cloud');
          hit.append(cl);
          jobs.push(wa(cl, [
            { transform: `translate3d(${(cx * 0.2).toFixed(1)}px, ${(cy * 0.2).toFixed(1)}px, 0) scale(.35) rotate(0deg)`, opacity: 0 },
            { transform: `translate3d(${(cx * 0.78).toFixed(1)}px, ${(cy * 0.75).toFixed(1)}px, 0) scale(1.12) rotate(${(i % 2 ? 28 : -28)}deg)`, opacity: 0.92, offset: 0.26 },
            { transform: `translate3d(${(cx * 1.18).toFixed(1)}px, ${(cy - 22).toFixed(1)}px, 0) scale(1.55) rotate(${(i % 2 ? 65 : -65)}deg)`, opacity: 0 },
          ], { duration: 860 + (i % 3) * 110, delay: 40 + i * 24, easing: 'cubic-bezier(.16,.78,.28,1)' }));
        }

        // 8. 14 道高速飛濺火星碎片（依飛行角度拉長帶尾跡並受重力微下墜）
        for (let i = 0; i < 14; i++) {
          const ang = (i / 14) * Math.PI * 2 + ((i * 37) % 10 - 5) * 0.04;
          const dist = 54 + (i % 4) * 16;
          const ex = Math.cos(ang) * dist;
          const ey = Math.sin(ang) * dist;
          const deg = (ang * 180) / Math.PI;
          const em = makeEl('div', i % 3 === 0 ? 'nf-boom-ember nf-boom-ember--hot' : 'nf-boom-ember');
          hit.append(em);
          jobs.push(wa(em, [
            { transform: `translate3d(0, 0, 0) rotate(${deg.toFixed(0)}deg) scale(.4, .8)`, opacity: 1 },
            { transform: `translate3d(${(ex * 0.58).toFixed(1)}px, ${(ey * 0.55).toFixed(1)}px, 0) rotate(${deg.toFixed(0)}deg) scale(1.4, 1)`, opacity: 1, offset: 0.34 },
            { transform: `translate3d(${ex.toFixed(1)}px, ${(ey + 18).toFixed(1)}px, 0) rotate(${(deg + 14).toFixed(0)}deg) scale(.25, .4)`, opacity: 0 },
          ], { duration: 480 + (i % 4) * 75, delay: 15 + (i % 3) * 18, easing: 'cubic-bezier(.14,.84,.28,1)' }));
        }
      }

      // 9. 炸後焦黑冒煙（4 縷黑煙嫋嫋上升）
      for (let i = 0; i < 4; i++) {
        const sm = makeEl('div', 'nf-hit-smoke');
        hit.append(sm);
        const sx = (i - 1.5) * 13;
        jobs.push(wa(sm, [
          { transform: `translate3d(${sx}px, 2px, 0) scale(.45)`, opacity: 0 },
          { transform: `translate3d(${(sx + (i % 2 ? 4 : -4))}px, -18px, 0) scale(1.15)`, opacity: 0.86, offset: 0.32 },
          { transform: `translate3d(${(sx * 1.45).toFixed(1)}px, -50px, 0) scale(1.65)`, opacity: 0 },
        ], { duration: 1320, delay: 180 + i * 95, easing: 'ease-out' }));
      }

      // 10. 頭頂 4 顆亮金暈眩小星星繞圈轉
      for (let i = 0; i < 4; i++) {
        const star = makeEl('div', 'nf-hit-star');
        hit.append(star);
        const a0 = (i / 4) * Math.PI * 2;
        const a1 = a0 + Math.PI;
        const a2 = a0 + Math.PI * 2;
        jobs.push(wa(star, [
          { transform: `translate3d(${(Math.cos(a0) * 24).toFixed(1)}px, ${(-30 + Math.sin(a0) * 7).toFixed(1)}px, 0) scale(.35) rotate(0deg)`, opacity: 0 },
          { transform: `translate3d(${(Math.cos(a0 + 0.6) * 26).toFixed(1)}px, ${(-32 + Math.sin(a0 + 0.6) * 8).toFixed(1)}px, 0) scale(1.08) rotate(90deg)`, opacity: 1, offset: 0.2 },
          { transform: `translate3d(${(Math.cos(a1) * 26).toFixed(1)}px, ${(-32 + Math.sin(a1) * 8).toFixed(1)}px, 0) scale(1.12) rotate(220deg)`, opacity: 1, offset: 0.56 },
          { transform: `translate3d(${(Math.cos(a2) * 26).toFixed(1)}px, ${(-34 + Math.sin(a2) * 8).toFixed(1)}px, 0) scale(.45) rotate(360deg)`, opacity: 0 },
        ], { duration: 1340, delay: 230 }));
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

// 遊戲一開始：正在播和排隊中的登場動畫全部停掉（連聲音），丟道具不受影響
// （2026-12-21 主意大師：「只要遊戲一開始，所有動畫直接暫停」）
export function stopEntranceFx() {
  queueGeneration += 1;
  entranceQueue.length = 0;
  if (fxLayer) fxLayer.querySelectorAll('.nf-fx-ent').forEach((el) => el.remove());
  stopShopSfx('ent-');
}

export function getActiveShopFxCount() {
  return fxLayer ? fxLayer.childElementCount : 0;
}

// ---------- 6. 互動道具選單 ----------
// 流程（主意大師 2026-12-21 定）：先按自己這邊的 🎯 → 能丟的人變紅圈 → 點一個人 → 畫面下方跳出 6 個道具。
// 沒按 🎯 時點別人的頭像不會跳選單，畫面比較乾淨。
let propPop = null;
let propDocCleanup = null;
let propHint = null;
let propPickCleanup = null;

export function isPropPicking() {
  return typeof document !== 'undefined' && document.body.classList.contains('nf-prop-picking');
}

export function stopPropPick() {
  if (typeof document === 'undefined') return;
  document.body.classList.remove('nf-prop-picking');
  if (propHint) propHint.hidden = true;
  if (propPickCleanup) {
    propPickCleanup();
    propPickCleanup = null;
  }
  for (const b of document.querySelectorAll('.nf-prop-fab.is-on')) b.classList.remove('is-on');
}

/** 進入「選人」模式：能丟的人頭像出現紅圈，上方提示，點空白處或再按一次 🎯 取消 */
export function startPropPick({ hint = '點一個人丟道具' } = {}) {
  if (typeof document === 'undefined') return;
  if (isPropPicking()) {
    stopPropPick();
    return;
  }
  closePropMenu();
  unlockShopAudio();
  warmShopAssets();
  if (!propHint || !propHint.isConnected) {
    propHint = makeEl('div', 'nf-prop-hint');
    propHint.setAttribute('role', 'status');
    document.body.append(propHint);
  }
  propHint.textContent = hint;
  propHint.hidden = false;
  document.body.classList.add('nf-prop-picking');
  for (const b of document.querySelectorAll('.nf-prop-fab')) b.classList.add('is-on');
  const onDown = (ev) => {
    const t = ev.target instanceof Element ? ev.target : null;
    if (t && t.closest('.nf-prop-fab, .nf-prop-pop, .is-prop-target, .cc-prop-target, .th-prop-target, .ww-prop-target')) return;
    stopPropPick();
  };
  const onKey = (ev) => { if (ev.key === 'Escape') stopPropPick(); };
  setTimeout(() => {
    if (!isPropPicking()) return;
    document.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey);
  }, 0);
  propPickCleanup = () => {
    document.removeEventListener('pointerdown', onDown, true);
    window.removeEventListener('keydown', onKey);
  };
}

/** 自己這邊的 🎯 按鈕（各遊戲放在自己的頭像旁） */
export function propFabHtml(extraClass = '') {
  return `<button type="button" class="nf-prop-fab${extraClass ? ' ' + extraClass : ''}" data-nf-prop-fab aria-label="丟道具" title="丟道具">🎯</button>`;
}

if (typeof document !== 'undefined') {
  document.addEventListener('click', (ev) => {
    const fab = ev.target instanceof Element ? ev.target.closest('[data-nf-prop-fab]') : null;
    if (!fab) return;
    ev.preventDefault();
    ev.stopPropagation();
    startPropPick();
  }, true);
}

export function closePropMenu() {
  if (propDocCleanup) {
    propDocCleanup();
    propDocCleanup = null;
  }
  if (propPop) {
    propPop.hidden = true;
    propPop.replaceChildren();
  }
  stopPropPick();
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
  // 沒先按 🎯 不跳選單
  if (!isPropPicking()) return;
  unlockShopAudio();
  warmShopAssets();
  if (propDocCleanup) {
    propDocCleanup();
    propDocCleanup = null;
  }
  document.body.classList.remove('nf-prop-picking');
  if (propHint) propHint.hidden = true;
  if (propPickCleanup) {
    propPickCleanup();
    propPickCleanup = null;
  }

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
  // 固定在畫面下方（CSS 定位，不跟著頭像跑）
  propPop.classList.add('is-sheet');
  for (const a of propPop.getAnimations()) a.cancel();
  propPop.hidden = false;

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
