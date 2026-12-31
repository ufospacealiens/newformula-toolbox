// 全站共用背景音樂狀態機（官網正本，同步至五款與未來新遊戲）
// 統一處理：商店讓位（nf-shop-open）、手機鎖屏／切走（onAway）、靜音／面對面安靜模式（isShopFxSilent）、
// 非同步 play() 版本號防雙重播放、淡出中快切回來立即取消舊 fade、以及 iPhone 固定音量裝置判斷。
import { away, onAway, isShopFxSilent } from './shop-audio.js?v=07f922b6';

let fixedVol = null;
/** iPhone / iPad 不理網頁設定的 HTMLAudioElement.volume，混音時需要特殊處理 */
export function isFixedVolumeDevice() {
  if (fixedVol !== null) return fixedVol;
  if (typeof navigator === 'undefined') return (fixedVol = false);
  fixedVol = /iPhone|iPad|iPod/.test(navigator.userAgent)
    || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  return fixedVol;
}

/**
 * 通用 BGM 守門員：給所有遊戲共用（單曲輪播、雙播放器混音、Web Audio 迴圈皆適用）。
 * 自動監聽 nf-shop-open 與可選的 onAway，並維護單調遞增版本號防止非同步 play() 競態復活。
 */
export function createBgmGate({ isMuted = () => false, onHold = null, onAwayChange = null } = {}) {
  let shopHold = false;
  let gen = 0;

  const blocked = () => Boolean(isMuted()) || shopHold || away() || isShopFxSilent();
  const bump = () => ++gen;
  const next = () => ++gen;
  const alive = (token) => token === gen && !blocked();

  if (typeof document !== 'undefined') {
    document.addEventListener?.('nf-shop-open', (ev) => {
      const m = Boolean(isMuted()) || isShopFxSilent();
      if (ev.detail) ev.detail.muted = m;
      shopHold = Boolean(ev.detail?.open);
      bump();
      onHold?.(shopHold);
    });
  }
  if (onAwayChange) {
    onAway(() => {
      if (away()) bump();
      onAwayChange(away());
    });
  }

  return {
    get shopHold() { return shopHold; },
    get gen() { return gen; },
    blocked,
    bump,
    next,
    alive,
  };
}

/**
 * 單播放器歌單輪播 BGM 控制器（吹牛骰子、決戰象棋與未來新遊戲直接套用）：
 * - 內建防連播同曲隨機佇列
 * - 首次點商店或靜音／鎖屏瞬間的非同步 play() 自動作廢不雙播
 * - 200ms 淡出途中快速關商店會立刻取消舊淡出並平滑拉回音量
 * - 曲目自然播完（ended）與壓音回復（duck）皆守住 shopHold／muted／away
 */
export function createPlaylistBgm({
  tracks = [],
  baseVol = 1,
  duckVol = 0.29,
  muteKey = '',
  wanted: initWanted = true,
  fadeInMs = 240,
  fadeOutMs = 200,
  duckFadeInMs = 110,
  duckRecoverMs = 360,
  onChange = null,
} = {}) {
  let muted = false;
  if (muteKey) {
    try {
      if (typeof localStorage !== 'undefined') muted = localStorage.getItem(muteKey) === '1';
    } catch { muted = false; }
  }

  let wanted = Boolean(initWanted);
  let audio = null;
  let queue = [];
  let lastTrack = '';
  let hasUserStarted = false;
  let waiting = false;
  let fadeJob = 0;
  let duckTimer = 0;
  let isDucked = false;
  let duckTargetVol = duckVol;

  const notify = () => { try { onChange?.(); } catch { /* ignore */ } };

  const gate = createBgmGate({
    isMuted: () => muted,
    onHold(holding) {
      if (holding) pause(fadeOutMs);
      else if (wanted && hasUserStarted && !gate.blocked()) void start(false);
    },
    onAwayChange(isAway) {
      if (isAway) {
        pause(0);
      } else if (typeof document !== 'undefined' && !document.hidden && wanted && hasUserStarted && !gate.blocked()) {
        void start(false);
      }
    },
  });

  function refillQueue() {
    queue = [...tracks];
    for (let i = queue.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [queue[i], queue[j]] = [queue[j], queue[i]];
    }
    if (lastTrack && queue.length > 1 && queue[0] === lastTrack) {
      const swapIdx = 1 + Math.floor(Math.random() * (queue.length - 1));
      [queue[0], queue[swapIdx]] = [queue[swapIdx], queue[0]];
    }
  }

  function nextTrack() {
    if (!queue.length) refillQueue();
    const track = queue.shift();
    lastTrack = track || '';
    return lastTrack;
  }

  function setVol(v) {
    if (!audio) return;
    try { audio.volume = Math.max(0, Math.min(1, v)); } catch { /* iOS volume read-only */ }
  }

  function fadeVolume(targetVol, durationMs = fadeInMs, onDone = null) {
    if (!audio) return;
    clearInterval(fadeJob);
    fadeJob = 0;
    const clamped = Math.max(0, Math.min(1, targetVol));
    const startVol = audio.volume;
    const startTime = performance.now();
    if (durationMs <= 16) {
      setVol(clamped);
      onDone?.();
      return;
    }
    fadeJob = setInterval(() => {
      const t = Math.min(1, (performance.now() - startTime) / durationMs);
      setVol(startVol + (clamped - startVol) * t);
      if (t < 1) return;
      clearInterval(fadeJob);
      fadeJob = 0;
      onDone?.();
    }, 25);
  }

  function ensureAudio() {
    if (!tracks.length || typeof Audio === 'undefined') return null;
    if (audio) return audio;
    const first = nextTrack();
    if (!first) return null;
    audio = new Audio(first);
    audio.preload = 'auto';
    audio.loop = false;
    setVol(0);
    audio.addEventListener('ended', () => {
      if (!wanted || gate.blocked()) return;
      const track = nextTrack();
      if (!track) return;
      audio.src = track;
      audio.currentTime = 0;
      setVol(0);
      const token = gate.next();
      audio.play().then(() => {
        if (!wanted || gate.blocked()) {
          try { audio.pause(); } catch { /* ignore */ }
          return;
        }
        if (token !== gate.gen) return; // 等它開始的時候別的動作接手了，音量交給那邊
        waiting = false;
        fadeVolume(isDucked ? duckTargetVol : baseVol, Math.max(fadeInMs, 320));
        notify();
      }).catch(() => {
        if (token === gate.gen) { waiting = true; notify(); }
      });
    });
    return audio;
  }

  async function start(fromUserGesture = false) {
    if (fromUserGesture) hasUserStarted = true;
    if (!tracks.length || !wanted || gate.blocked()) {
      waiting = false;
      notify();
      return false;
    }
    const a = ensureAudio();
    if (!a) return false;
    if (!a.paused) {
      // 淡出途中馬上又恢復（例如 200ms 內快關商店）：取消舊 fadeJob 並拉回音量
      gate.bump();
      hasUserStarted = true;
      waiting = false;
      fadeVolume(isDucked ? duckTargetVol : baseVol, fadeInMs);
      notify();
      return true;
    }
    const token = gate.next();
    setVol(0);
    try {
      await a.play();
    } catch {
      if (token === gate.gen) { waiting = true; notify(); }
      return false;
    }
    if (!wanted || gate.blocked()) {
      try { a.pause(); } catch { /* ignore */ }
      return false;
    }
    // 歌還在載入時又點了一下、或商店開了又關：版本號變了，但音樂還是要播，不能停掉（手機點一下就會連來 pointerdown、click 好幾個）
    if (token !== gate.gen) return !a.paused;
    hasUserStarted = true;
    waiting = false;
    fadeVolume(isDucked ? duckTargetVol : baseVol, fadeInMs);
    notify();
    return true;
  }

  function pause(ms = fadeOutMs) {
    clearTimeout(duckTimer);
    duckTimer = 0;
    isDucked = false;
    const token = gate.bump();
    if (!audio || audio.paused) {
      clearInterval(fadeJob);
      fadeJob = 0;
      return;
    }
    fadeVolume(0, ms, () => {
      if (audio && (token === gate.gen || !wanted || gate.blocked())) {
        try { audio.pause(); } catch { /* ignore */ }
      }
    });
  }

  function duck(lowVol = duckVol, durationMs = 800, recoverMs = duckRecoverMs) {
    try {
      if (!audio || audio.paused || !wanted || gate.blocked()) return;
      isDucked = true;
      duckTargetVol = lowVol;
      clearTimeout(duckTimer);
      fadeVolume(lowVol, duckFadeInMs);
      duckTimer = setTimeout(() => {
        duckTimer = 0;
        isDucked = false;
        if (wanted && !gate.blocked() && audio && !audio.paused) {
          fadeVolume(baseVol, recoverMs);
        }
      }, Math.max(200, durationMs));
    } catch { /* ignore */ }
  }

  function setMuted(val, { save = true, fromGesture = false } = {}) {
    muted = Boolean(val);
    if (save && muteKey) {
      try { if (typeof localStorage !== 'undefined') localStorage.setItem(muteKey, muted ? '1' : '0'); } catch { /* ignore */ }
    }
    if (muted) {
      waiting = false;
      pause(fadeOutMs);
    } else if (wanted && (hasUserStarted || fromGesture) && !gate.blocked()) {
      void start(fromGesture);
    }
    notify();
    return muted;
  }

  function setWanted(val) {
    wanted = Boolean(val);
    if (wanted && !gate.blocked()) void start(false);
    else pause(fadeOutMs);
  }

  if (typeof window !== 'undefined') {
    window.addEventListener?.('pagehide', () => pause(0));
  }

  return {
    gate,
    ensureAudio,
    start,
    tryAutoplay: () => (!tracks.length || !wanted || gate.blocked() ? (waiting = false, notify(), Promise.resolve(false)) : start(false)),
    pause,
    stop: (ms = fadeOutMs) => pause(ms),
    duck,
    isMuted: () => muted,
    setMuted,
    toggleMute: () => setMuted(!muted, { fromGesture: true }),
    isWaiting: () => tracks.length > 0 && wanted && waiting && !muted,
    isWanted: () => wanted,
    setWanted,
    hasUserStarted: () => hasUserStarted,
    getAudio: () => audio,
    debugState: () => ({ muted, wanted, waiting, shopHold: gate.shopHold, gen: gate.gen, paused: audio ? audio.paused : true, vol: audio ? audio.volume : 0, isDucked }),
  };
}
