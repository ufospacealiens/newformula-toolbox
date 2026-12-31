// 商店與互動道具／登場動畫獨立音效系統（官網與四款遊戲共用正本）
// 規則：
// 1. 與各遊戲原本的音效開關完全獨立：玩家把遊戲音效關掉，商店音效照樣會響。
// 2. 瀏覽器規定玩家先在畫面上互動過一次才能出聲；在那之前的音效直接略過、不報錯。
// 3. 狼人殺有人在講話時，呼叫 setShopAudioDuck(true) 自動降為一半音量（0.5），講完恢復（1.0）。

// 切走了，聲音要不要停（主意大師 2026-12-30，每一款遊戲、商店都一樣，全部問這裡，不要自己寫）：
//   手機、平板：切到別的 App、滑掉、鎖屏 → 停，回來再接上。
//   電腦：換分頁、切到別的視窗、縮到最小 → 照放。
// 平板的瀏覽器常常假裝成電腦，所以能多指觸控、又不是 Windows 和 Chromebook 的也算
const PHONE = typeof navigator !== 'undefined' && (/Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && !/Windows|CrOS/.test(navigator.userAgent)));
export const away = () => PHONE && (document.hidden || dark);
/** 切走、鎖屏、回來，都會叫 fn 一次；fn 裡面問 away() 就知道現在是哪一種。會出聲的地方都用這個，不要自己聽 visibilitychange */
export const onAway = (fn) => { watchers.add(fn); };
const watchers = new Set();
const tell = () => { for (const fn of watchers) try { fn(); } catch (e) { console.error(e); } };

// 有的手機鎖屏不會通知網頁（主意大師 2026-12-30：「它鎖屏了，螢幕關掉了，聲音還在」；蘋果自己的回報單 WebKit 207256、252684），
// 所以自己看：每 0.3 秒看一次畫面有沒有在動，連三次沒動＝螢幕關了（約 1 秒）。畫面一動、或手指一碰到＝回來了，當下就接回去
let dark = false, moved = true, asked = false, still = 0, looking = 0;
function setDark(on) { if (dark !== on) { dark = on; tell(); } }
function look() {
  looking = 0;
  if (document.hidden) return; // 手機有通知，用它的；回來再繼續看
  still = moved ? 0 : still + 1;
  if (still >= 3) setDark(true);
  moved = false;
  if (!asked) { asked = true; requestAnimationFrame(() => { asked = false; moved = true; setDark(false); }); }
  looking = setTimeout(look, 300); // 看完才排下一次：網頁自己卡住一下，不會被當成螢幕關了
}
if (typeof document !== 'undefined') document.addEventListener?.('visibilitychange', () => {
  dark = false; moved = true;
  if (PHONE && !document.hidden && !looking) look();
  tell();
});
if (PHONE && typeof window !== 'undefined') {
  for (const ev of ['pointerdown', 'touchstart']) window.addEventListener(ev, () => { moved = true; still = 0; setDark(false); }, { capture: true, passive: true });
  look();
}

const BASE_GAIN = 0.72;
const DUCK_RATIO = 0.5;
const DUCK_RELEASE_MS = 350;

let ctx = null;
let masterGain = null;
let duckGain = null;
let gestureUnlocked = false;
let isDucked = false;
let fxSilent = false; // 面對面等「這支手機要安靜」模式：連商店音樂、道具／登場音效與升級配樂一起靜音
let restoreTimer = 0;
let playCount = 0;
let lastPlayedName = '';

const bufferCache = new Map(); // name -> Promise<AudioBuffer | null>

function ensureCtx() {
  if (!gestureUnlocked || typeof window === 'undefined') return null;
  if (!ctx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    try {
      ctx = new Ctx();
      masterGain = ctx.createGain();
      masterGain.gain.value = BASE_GAIN;
      duckGain = ctx.createGain();
      duckGain.gain.value = isDucked ? DUCK_RATIO : 1.0;
      masterGain.connect(duckGain);
      duckGain.connect(ctx.destination);
      // iOS Safari 1-sample 靜音緩衝解鎖
      const b = ctx.createBuffer(1, 1, 22050);
      const s = ctx.createBufferSource();
      s.buffer = b;
      s.connect(ctx.destination);
      s.start(0);
    } catch {
      ctx = null;
      return null;
    }
  }
  if (ctx.state !== 'running') { // iPhone 鎖過屏、被電話打斷是「interrupted」，不是「suspended」，一樣要叫醒（2026-12-30 商店沒聲音）
    ctx.resume().catch(() => {});
  }
  return ctx;
}

// iPhone 滑掉再回來、或麥克風開關過之後，聲音出口會說自己是 running，其實完全沒聲音，叫醒也沒用
// （WebKit 263627；主意大師 2026-12-30：「點商店，商店又沒聲音」）。所以不問它好不好：發生過就記下來，下一次點畫面換一個全新的
let stale = false;
function renew() {
  stale = false;
  const old = ctx;
  ctx = null;
  bgmNow = null;
  bgmGen += 1;
  liveSources.clear();
  bufferCache.clear(); // 舊出口解到一半的可能永遠不會好，重新拿（檔案手機裡有，不用重新下載）
  try { old?.close().catch(() => {}); } catch { /* 已經關了 */ }
  ensureCtx();
  void syncShopBgm();
}

export function unlockShopAudio() {
  gestureUnlocked = true;
  ensureCtx();
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const onFirstGesture = (e) => {
    gestureUnlocked = true;
    if (stale && ctx && /touchend|click|keydown/.test(e.type)) renew(); // 這幾種 iPhone 才准新的出口出聲
    else ensureCtx();
  };
  const spoil = () => { if (PHONE) stale = true; };
  onAway(() => { if (away()) spoil(); });
  document.addEventListener?.('nf-mic', spoil); // 遊戲的麥克風打開或關掉時會說一聲
  for (const ev of ['pointerdown', 'touchstart', 'touchend', 'click', 'keydown']) {
    window.addEventListener(ev, onFirstGesture, { capture: true, passive: true });
  }
}

async function loadSfxBuffer(name) {
  const ac = ensureCtx();
  if (!ac) return null;
  if (bufferCache.has(name)) return bufferCache.get(name);
  const job = (async () => {
    try {
      const res = await fetch(`/shop-sfx/${encodeURIComponent(name)}.mp3?v=2`, { cache: 'force-cache' });
      if (!res.ok) return null;
      const arr = await res.arrayBuffer();
      return await ac.decodeAudioData(arr.slice(0));
    } catch {
      bufferCache.delete(name);
      return null;
    }
  })();
  bufferCache.set(name, job);
  return job;
}

/** 面對面安靜模式開關：開啟後立刻停掉商店音樂與所有道具／登場音效，且不播放新音效 */
export const isShopFxSilent = () => fxSilent;
export function setShopFxSilent(on) {
  const next = Boolean(on);
  if (fxSilent === next) return;
  fxSilent = next;
  if (fxSilent) {
    stopShopSfx();
    bgmWant = false;
    speaker(false);
    bgmGen += 1;
    clearTimeout(bgmYieldTimer);
    void syncShopBgm();
  }
}

/**
 * 播放商店音效（例如 'ent-carpet'、'prop-tomato'、'shop-buy'）。
 * 若玩家尚未與頁面互動、手機鎖屏或處於面對面安靜模式，安靜略過不報錯。
 */
let sfxAllGen = 0;
let sfxEntGen = 0;

export async function playShopSfx(name) {
  if (!name || !gestureUnlocked) return false;
  if (away() || fxSilent) return false;
  const isEnt = String(name).startsWith('ent-');
  const allG = sfxAllGen;
  const entG = isEnt ? sfxEntGen : -1;
  const stale = () => allG !== sfxAllGen || (isEnt && entG !== sfxEntGen);
  const ac = ensureCtx();
  if (!ac || !masterGain) return false;
  let buf = await loadSfxBuffer(name);
  if (!buf || away() || fxSilent || stale()) return false;
  let liveAc = ensureCtx();
  if (!liveAc || !masterGain) return false;
  if (liveAc !== ac) {
    // 等待解碼期間觸發了 iOS renew() 換新 AudioContext：改用新出口重載一次，避免跨 Context 報錯
    buf = await loadSfxBuffer(name);
    liveAc = ensureCtx();
    if (!buf || !liveAc || !masterGain || away() || fxSilent || stale()) return false;
  }
  try {
    if (liveAc.state !== 'running') void liveAc.resume().catch(() => {}); // 不等它：iPhone 可能一直不回答
    const src = liveAc.createBufferSource();
    src.buffer = buf;
    src.connect(masterGain);
    src.start(0);
    const live = { name, src };
    liveSources.add(live);
    src.onended = () => liveSources.delete(live);
    if (name !== 'shop-click') yieldBgmFor(buf.duration);
    playCount += 1;
    lastPlayedName = name;
    return true;
  } catch {
    return false;
  }
}

// 正在播的音效，開局時可以把登場動畫的聲音一起停掉
const liveSources = new Set();
export function stopShopSfx(prefix = '') {
  if (!prefix) {
    sfxAllGen += 1;
    sfxEntGen += 1;
  } else if (prefix === 'ent-') {
    sfxEntGen += 1;
  }
  for (const live of [...liveSources]) {
    if (prefix && !String(live.name).startsWith(prefix)) continue;
    try { live.src.stop(); } catch { /* 已經停了 */ }
    liveSources.delete(live);
  }
}

/**
 * 狼人殺語音自動壓低音量：speaking = true 時降為 0.5（約一半），speaking = false 後延遲 350ms 平滑恢復 1.0。
 */
export function setShopAudioDuck(speaking) {
  const want = Boolean(speaking);
  if (want) {
    if (restoreTimer) {
      clearTimeout(restoreTimer);
      restoreTimer = 0;
    }
    if (!isDucked) {
      isDucked = true;
      applyDuckGain(DUCK_RATIO);
    }
    return;
  }
  if (!isDucked || restoreTimer) return;
  restoreTimer = setTimeout(() => {
    restoreTimer = 0;
    isDucked = false;
    applyDuckGain(1.0);
  }, DUCK_RELEASE_MS);
}

// ---------- 商店背景音樂（2026-12-22）----------
// 曲子：Cleyton Kauffman「Buy Something! (Shop Theme)」，CC0，https://opengameart.org/content/shop-theme
// 原曲一半音量；買到、登場動畫的音效響起時再壓低讓位。遊戲原本的音樂由各遊戲聽 nf-shop-open 事件自己暫停和接回。
const BGM_GAIN = 0.5; // 主意大師 12/22：原曲音量的 50%
const BGM_YIELD = 0.3;
const BGM_LOOP = [1, 89]; // 檔尾多接了開頭 1.5 秒，循環點放中間才不會有空隙
let bgmWant = false;
let bgmNow = null; // { src, gain }
let bgmGen = 0;
let bgmYieldTimer = 0;

function tellPage(open) {
  const detail = { open, muted: false, mic: false }; // mic：桌上正開著麥克風（阿瓦隆、狼人殺會填）
  document.dispatchEvent(new CustomEvent('nf-shop-open', { detail }));
  return detail;
}

async function syncShopBgm(back = false) {
  const on = bgmWant && !away() && !fxSilent;
  if (on === Boolean(bgmNow)) return;
  const gen = ++bgmGen;
  if (!on) {
    const { src, gain } = bgmNow;
    bgmNow = null;
    try {
      const t = ctx.currentTime;
      gain.gain.cancelScheduledValues(t);
      gain.gain.setTargetAtTime(0, t, away() || fxSilent ? 0.02 : 0.18); // 鎖屏／靜音馬上停
      src.stop(t + (away() || fxSilent ? 0.15 : 0.9));
    } catch { /* 已經停了 */ }
    return;
  }
  const buf = await loadSfxBuffer('shop-bgm');
  if (!buf && gen === bgmGen && bgmWant && !fxSilent) { // 網路一時抓不到：等一下再試，不要整間店都沒音樂
    bufferCache.delete('shop-bgm');
    setTimeout(() => { if (gen === bgmGen) void syncShopBgm(); }, 1500);
    return;
  }
  if (!buf || gen !== bgmGen || bgmNow || !bgmWant || away() || fxSilent || !ctx) return;
  const src = ctx.createBufferSource();
  const gain = ctx.createGain();
  src.buffer = buf;
  src.loop = true;
  [src.loopStart, src.loopEnd] = BGM_LOOP;
  gain.gain.setValueAtTime(0, ctx.currentTime);
  gain.gain.setTargetAtTime(BGM_GAIN, ctx.currentTime, back ? 0.05 : 0.5); // 解鎖回來要瞬間接上（主意大師 2026-12-30）
  src.connect(gain);
  gain.connect(duckGain);
  src.start(0, BGM_LOOP[0]);
  bgmNow = { src, gain };
}

function yieldBgmFor(seconds) {
  if (!bgmNow) return;
  const set = (v, k) => { try { bgmNow?.gain.gain.cancelScheduledValues(ctx.currentTime); bgmNow?.gain.gain.setTargetAtTime(v, ctx.currentTime, k); } catch { /* ignore */ } };
  set(BGM_GAIN * BGM_YIELD, 0.05);
  clearTimeout(bgmYieldTimer);
  bgmYieldTimer = setTimeout(() => set(BGM_GAIN, 0.4), Math.min(4000, seconds * 1000));
}

// iPhone 側邊切靜音時，遊戲音樂聽得到、商店這種網頁音效會被關掉：開店時當成「播音樂」，關店就還回去。
// 開著麥克風時不能動，不然麥克風會斷
let lent = false;
function speaker(on) {
  try {
    const session = navigator.audioSession;
    if (on && session?.type === 'auto') { session.type = 'playback'; lent = true; }
    else if (!on && lent) { lent = false; session.type = 'auto'; }
  } catch { /* 舊系統沒有 */ }
}

/** 商店打開：先請遊戲停自己的音樂；玩家把音樂關掉、或官網音樂區正在播歌，就不放 */
export function startShopBgm() {
  const { muted, mic } = tellPage(true);
  void loadSfxBuffer('shop-click');
  bgmWant = !muted && !fxSilent && navigator.mediaSession?.playbackState !== 'playing';
  if (bgmWant && !mic) speaker(true);
  void syncShopBgm();
}

export function stopShopBgm() {
  bgmWant = false;
  speaker(false);
  bgmGen += 1;
  clearTimeout(bgmYieldTimer);
  void syncShopBgm();
  bufferCache.delete('shop-bgm'); // 解開後很佔記憶體，關店就放掉
  tellPage(false);
}

if (typeof document !== 'undefined') {
  onAway(() => { if (away()) stopShopSfx(); else if (!document.hidden && ctx) ensureCtx(); void syncShopBgm(true); });
}

function applyDuckGain(target) {
  if (!ctx || !duckGain) return;
  try {
    const now = ctx.currentTime;
    duckGain.gain.cancelScheduledValues(now);
    duckGain.gain.setTargetAtTime(target, now, 0.04);
  } catch {
    duckGain.gain.value = target;
  }
}

export function getShopAudioDebugState() {
  return {
    unlocked: gestureUnlocked,
    ducked: isDucked,
    fxSilent,
    currentDuckRatio: isDucked ? DUCK_RATIO : 1.0,
    playCount,
    lastPlayedName,
    bgmPlaying: Boolean(bgmNow),
    bgmWant,
    bgmGen,
    bgmCached: bufferCache.has('shop-bgm'),
    ctxState: ctx?.state || 'none',
  };
}
