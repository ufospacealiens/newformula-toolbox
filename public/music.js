// 第三格私人音樂區：電腦瀏覽器版音樂播放器 ＋ DJ 級對拍自動混音引擎 ＋ 真隨機洗牌（對接 /api/music/*）
// 僅在輸入密碼解鎖後才啟用；鎖上後立即停播並清空記憶體資料。
import { analyzeAudioPCM, computeBeatmatchPlan, buildSmartShuffleOrder } from './music-engine.js?v=7c706196';
import { MvPlayer, YT_LOGIN_URL, videoIdOf, videoIdInTags } from './music-mv.js?v=5cfdd540';
import { away, onAway } from './shop-audio.js?v=07f922b6';

const SVG = 'http://www.w3.org/2000/svg';
const IS_IOS = typeof navigator !== 'undefined' && (/iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
const PREF_KEY = 'nf-music-prefs-v1';
const RECENT_KEY = 'nf-music-recent-v1';
const RESUME_KEY = 'nf-music-resume-v1';
const NEW_TRACK_MS = 30 * 864e5;
const MAX_RECENT = 60;
const MAX_AUTO_SKIPS = 3;
const MAX_BLOB_CACHE = 3;
const MAX_ANALYSIS_CACHE = 160;
const MAX_PRELOAD_BYTES = 45 * 1024 * 1024; // 超過 45MB 改用瀏覽器原生串流預載
// 連線中斷的處理：起播失敗重試兩次；播到一半斷線多試幾次再放棄。「沒有新資料」連續這麼多秒就當作卡住
const START_RETRY_MS = [450, 1200];
const MIDWAY_RETRY_MS = [800, 2000, 4000, 8000];
const START_QUIET_SEC = 22; // 伺服器搬進暫存區上限 20 秒，前端留餘裕不提早重抓
const MIDWAY_QUIET_SEC = 10;
const OFFLINE_WAIT_MS = 90000;
const WAIT_HINT_MS = 500; // 等不到半秒就不顯示提示，免得每次換歌都閃一下
const MAX_IOS_DECODE_BYTES = 28 * 1024 * 1024; // iPhone 混音模式單首解碼上限 28MB，避免 Safari 記憶體過載

const DEFAULT_PREFS = {
  crossfade: true,       // 自動混音：重疊接歌，也一起跳過前後空白；關掉就整首原樣播完
  crossfadeSec: 6,
  shuffle: false,
  repeat: 'all',        // 'all' | 'one' | 'off'
  iosMode: 'lockscreen', // 'lockscreen'（鎖屏省流） | 'automix'（亮屏混音）
  keepAwake: true,       // iPhone 亮屏混音模式自動防止螢幕休眠
};

// 頻譜的取樣：切得夠細低音才分得開；範圍放寬到 -14，大聲的歌低音才不會整排頂到最高
const SPEC_MIN_DB = -90;
const SPEC_MAX_DB = -14;
function tuneAnalyser(analyser) {
  analyser.fftSize = 4096;
  analyser.minDecibels = SPEC_MIN_DB;
  analyser.maxDecibels = SPEC_MAX_DB;
  analyser.smoothingTimeConstant = 0.5;
}

// 產生極短 2 秒無聲單聲道 WAV（約 32KB），作為 iPhone Web Audio 混音模式的背景保活與 MediaSession 錨點
function makeSilentWavUrl() {
  const sr = 8000;
  const samples = sr * 2;
  const dataBytes = samples * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buf);
  const w = (off, s) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); view.setUint32(4, 36 + dataBytes, true); w(8, 'WAVE');
  w(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
  view.setUint16(22, 1, true); view.setUint32(24, sr, true); view.setUint32(28, sr * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  w(36, 'data'); view.setUint32(40, dataBytes, true);
  return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
}

// 產生等功率淡入／淡出曲線供 Web Audio 硬體時鐘 setValueCurveAtTime 使用
function buildEqualPowerCurve(isFadeIn, scale = 1, steps = 32) {
  const arr = new Float32Array(steps);
  for (let i = 0; i < steps; i++) {
    const p = i / (steps - 1);
    const v = (isFadeIn ? Math.sin(p * Math.PI * 0.5) : Math.cos(p * Math.PI * 0.5)) * scale;
    arr[i] = Math.max(0.0001, v);
  }
  return arr;
}

function scheduleParamRamp(param, values, start, duration) {
  param.cancelScheduledValues(start);
  param.setValueAtTime(values[0], start);
  for (let i = 1; i < values.length; i++) {
    param.linearRampToValueAtTime(values[i], start + duration * i / (values.length - 1));
  }
}

function readStorage(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? { ...fallback, ...JSON.parse(raw) } : { ...fallback };
  } catch { return { ...fallback }; }
}
function writeStorage(key, val) {
  try { localStorage.setItem(key, JSON.stringify(val)); } catch { /* 無痕模式 */ }
}
function isRecentNewTrack(t) {
  if (!t) return false;
  if (t.addedAt > 0) return Date.now() - t.addedAt < NEW_TRACK_MS;
  return Number(t.newDaysLeft) > 0;
}
function newDaysLeftOf(t) {
  if (!t) return 0;
  if (t.addedAt > 0) {
    const rem = NEW_TRACK_MS - (Date.now() - t.addedAt);
    return rem > 0 ? Math.max(1, Math.ceil(rem / 864e5)) : 0;
  }
  return Math.max(0, Number(t.newDaysLeft) || 0);
}
function readRecentIds() {
  try {
    const raw = localStorage.getItem(RECENT_KEY);
    return Array.isArray(JSON.parse(raw || '[]')) ? JSON.parse(raw || '[]') : [];
  } catch { return []; }
}
function pushRecentId(id) {
  if (!id) return;
  const list = [id, ...readRecentIds().filter((x) => x !== id)].slice(0, MAX_RECENT);
  try { localStorage.setItem(RECENT_KEY, JSON.stringify(list)); } catch { /* 無痕模式 */ }
}
function readResumeState() {
  try {
    const raw = localStorage.getItem(RESUME_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}
function writeResumeState(data) {
  try { localStorage.setItem(RESUME_KEY, JSON.stringify(data)); } catch { /* 無痕模式 */ }
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function icon(id, className = '') {
  const s = document.createElementNS(SVG, 'svg');
  const u = document.createElementNS(SVG, 'use');
  u.setAttribute('href', '#' + id);
  s.setAttribute('aria-hidden', 'true');
  if (className) s.setAttribute('class', className);
  s.append(u);
  return s;
}

function fmtTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const s = Math.floor(sec);
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

function fmtSize(bytes) {
  if (!bytes) return '';
  if (bytes >= 1024 ** 3) return (bytes / 1024 ** 3).toFixed(2) + ' GB';
  if (bytes >= 1024 ** 2) return (bytes / 1024 ** 2).toFixed(1) + ' MB';
  return Math.max(1, Math.round(bytes / 1024)) + ' KB';
}

// ---------- 零版權立體聲「自動混音試聽示範曲目」生成器（僅在點擊試聽時於記憶體產生） ----------
function makeDemoWavBlob({ bpm, baseHz, chordIntervals, timbre, durationSec = 22 }) {
  const sampleRate = 22050;
  const total = Math.floor(sampleRate * durationSec);
  const left = new Float32Array(total);
  const right = new Float32Array(total);
  const beatLen = 60 / bpm;

  for (let i = 0; i < total; i++) {
    const t = i / sampleRate;
    const beatFloat = t / beatLen;
    const beatIdx = Math.floor(beatFloat);
    const beatPos = beatFloat - beatIdx;
    const barIdx = Math.floor(beatIdx / 4);
    const chord = chordIntervals[barIdx % chordIntervals.length];

    // 淡入 0.6 秒、淡出 1.2 秒，保留真實尾音方便測試自動混音
    let env = 1;
    if (t < 0.6) env = t / 0.6;
    else if (t > durationSec - 1.2) env = Math.max(0, (durationSec - t) / 1.2);

    // 溫暖和弦墊音（左右微幅立體聲相位差）
    let padL = 0, padR = 0;
    for (let c = 0; c < chord.length; c++) {
      const f = baseHz * Math.pow(2, chord[c] / 12);
      const w = 2 * Math.PI * f * t;
      const harmonic = timbre === 'synth'
        ? Math.sin(w) * 0.65 + Math.sin(w * 2) * 0.22 + Math.sin(w * 3) * 0.08
        : timbre === 'lofi'
          ? Math.sin(w) * 0.8 + Math.sin(w * 2 + 0.3) * 0.14
          : Math.sin(w) * 0.72 + Math.sin(w * 1.5) * 0.18;
      padL += harmonic * (0.16 + 0.03 * Math.sin(t * 0.9 + c));
      padR += harmonic * (0.16 + 0.03 * Math.cos(t * 0.85 + c));
    }

    // 明確的低音貝斯線（展示 DJ 低音過渡時鼓點與貝斯切換的清晰差異）
    const bassFreq = baseHz * 0.5 * Math.pow(2, chord[0] / 12);
    const bassEnv = Math.exp(-beatPos * 3.8);
    const bass = Math.sin(2 * Math.PI * bassFreq * t) * 0.34 * bassEnv;

    // 節奏大鼓（每拍或奇偶拍）
    const isKick = beatIdx % 2 === 0;
    let kick = 0;
    if (isKick && beatPos < 0.28) {
      const kFreq = 125 * Math.exp(-beatPos * 22) + 42;
      kick = Math.sin(2 * Math.PI * kFreq * beatPos * beatLen) * Math.exp(-beatPos * 14) * 0.42;
    }

    // 輕快分解旋律音
    const stepFloat = t / (beatLen / 2);
    const stepIdx = Math.floor(stepFloat);
    const stepPos = stepFloat - stepIdx;
    const melNote = chord[stepIdx % chord.length] + 12;
    const melFreq = baseHz * Math.pow(2, melNote / 12);
    const melEnv = Math.exp(-stepPos * 6.5) * (stepIdx % 4 === 3 ? 0.4 : 1);
    const mel = Math.sin(2 * Math.PI * melFreq * t) * 0.18 * melEnv;

    // 輕微立體聲擺位
    const pan = 0.5 + 0.35 * Math.sin(t * 1.4);
    left[i] = Math.tanh((padL + bass + kick + mel * (1 - pan * 0.4)) * env * 0.9);
    right[i] = Math.tanh((padR + bass + kick + mel * (0.6 + pan * 0.4)) * env * 0.9);
  }

  // 封裝標準 16-bit PCM 立體聲 WAV
  const dataBytes = total * 4;
  const buf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buf);
  const writeStr = (off, s) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);           // PCM
  view.setUint16(22, 2, true);           // Stereo
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 4, true);
  view.setUint16(32, 4, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataBytes, true);
  let off = 44;
  for (let i = 0; i < total; i++) {
    view.setInt16(off, Math.max(-1, Math.min(1, left[i])) * 32767, true);
    view.setInt16(off + 2, Math.max(-1, Math.min(1, right[i])) * 32767, true);
    off += 4;
  }
  return new Blob([buf], { type: 'audio/wav' });
}

function buildDemoTracks() {
  const specs = [
    {
      id: 'demo-1',
      title: '霓虹夜行（混音試聽 A）',
      artist: '新配方試聽室',
      album: 'AutoMix 雙軌示範',
      folder: '混音試聽示範',
      ext: 'WAV',
      bpm: 112,
      baseHz: 220,
      timbre: 'synth',
      chordIntervals: [[0, 3, 7, 10], [8, 12, 15, 19], [5, 8, 12, 15], [7, 10, 14, 17]],
    },
    {
      id: 'demo-2',
      title: '雨後咖啡館（混音試聽 B）',
      artist: '新配方試聽室',
      album: 'AutoMix 雙軌示範',
      folder: '混音試聽示範',
      ext: 'WAV',
      bpm: 92,
      baseHz: 261.63,
      timbre: 'lofi',
      chordIntervals: [[0, 4, 7, 11], [9, 12, 16, 19], [2, 5, 9, 12], [7, 11, 14, 17]],
    },
    {
      id: 'demo-3',
      title: '星際漫遊（混音試聽 C）',
      artist: '新配方試聽室',
      album: 'AutoMix 雙軌示範',
      folder: '混音試聽示範',
      ext: 'WAV',
      bpm: 102,
      baseHz: 196,
      timbre: 'ambient',
      chordIntervals: [[0, 7, 12, 14], [5, 12, 17, 19], [9, 12, 16, 21], [7, 11, 14, 19]],
    },
  ];
  return specs.map((s) => {
    const blob = makeDemoWavBlob(s);
    const url = URL.createObjectURL(blob);
    return {
      id: s.id,
      name: s.title + '.wav',
      title: s.title,
      artist: s.artist,
      album: s.album,
      folder: s.folder,
      size: blob.size,
      duration: 22,
      ext: s.ext,
      mime: 'audio/wav',
      streamUrl: url,
      coverUrl: '',
      isLocal: true,
    };
  });
}

// ---------- 雙軌 A/B 無縫自動混音引擎 ----------
class CrossfadeEngine {
  constructor(callbacks) {
    this.cb = callbacks;
    this.prefs = readStorage(PREF_KEY, DEFAULT_PREFS);
    delete this.prefs.volume; // 2026-12-23 拿掉音量條：不沿用以前記住的音量和靜音，否則會卡在小聲
    delete this.prefs.muted;
    this.ctx = null;
    this.decks = [this.makeAudio(), this.makeAudio()];
    this.activeIdx = 0; // 目前主軌道 0 或 1
    this.deckTracks = [null, null];
    this.preloadedTrackId = '';
    this.preloadStatus = 'idle'; // 'idle' | 'loading' | 'ready'
    this.blobCache = new Map(); // trackId -> objectUrl
    this.analysisCache = new Map(); // trackId -> { bpm, bpmConfidence, beatPhase, introOffset, outroStart, audibleEnd, gainNorm }
    this.analyzingIds = new Set();
    this.preloadAbort = null;
    this.mixing = false;
    this.mixBeatmatched = false;
    this.mixBpm = 0;
    this.mixTimer = 0;
    this.mixEndTimer = 0;
    this.finishDesktopMix = null;
    this.pendingBeatTimer = 0;
    this.mixProgress = 0;
    this.silenceStart = 0;
    this.tickRaf = 0;
    this.freqData = null;
    this.timeData = null;
    this.pendingSeekSec = 0;
    this.restoredDuration = 0;
    this.playSeq = 0; // 每次切歌／播暫停遞增，避免快速連點造成舊 Promise 覆蓋新狀態
    this.recovering = null; // { idx, seq }：正在起播或重新連線的音軌
    this.link = ''; // '' | 'loading' | 'reconnect' | 'failed' | 'gone' | 'blocked'，畫面照這個顯示
    this.linkTimer = 0;
    this.linkPending = '';
    this.quietSec = [0, 0]; // 每條音軌連續幾秒沒收到新資料
    this.watchTimer = 0;
    this.watchPos = -1;
    this.authGeneration = 0;
    this.authProbe = null;
    this.wantPlaying = false; // 僅在使用者真的按了播放時才顯示音軌錯誤，避免剛開網頁待命誤報紅字

    // MV 模式：mvOn＝使用者開著 MV；mvTrack＝現在這首真的在播影片（沒有影片的歌照常走音軌）
    this.mvOn = false;
    this.mvTrack = null;
    // mvAway＝影片現在看不到（手機收起「正在播放」、手機平板鎖螢幕或切走）：先改播音樂，看得到再接回影片
    this.mvAway = false;
    this.mvStoppedAt = 0; // 影片不是我們按暫停、自己停下來的時間
    this.mvPlayer = null;
    this.mvIds = [];
    this.mvStart = 0;

    // iPhone「亮屏混音模式」專用純前端 Web Audio 引擎狀態（AudioBuffer + GainNode + 硬體時鐘排程）
    this.iosCtx = null;
    this.iosMaster = null;
    this.iosCompressor = null;
    this.iosAnalyser = null;
    this.iosFreqData = null;
    this.iosKeepAlive = null;
    this.iosKeepAliveUrl = '';
    this.iosKeepAliveIgnoreUntil = 0; // 避免程式自行呼叫 play/pause 誤觸外部耳機同步
    this.iosBuffers = new Map();       // trackId -> AudioBuffer（最多保留 2 首防爆記憶體）
    this.iosDecoding = new Map();      // trackId -> Promise<AudioBuffer|null>
    this.iosActive = null;             // 目前播放中的 BufferSource 節點組
    this.iosFadingOut = null;          // 淡出中的上一首節點組
    this.iosScheduled = null;          // 已用 ctx.currentTime 預排好的下一首
    this.iosPausedTrack = null;
    this.iosPausedOffset = 0;
    this.iosPausedDur = 0;
    this.iosLoadingTrackId = '';
    this.iosMixStartCtx = 0;
    this.iosMixFadeSec = 0;
    this.iosRetryAfter = 0; // 解碼失敗時的重試冷卻時間，避免一直重複抓
    this.wakeLock = null;

    for (let i = 0; i < 2; i++) {
      this.decks[i].addEventListener('ended', () => {
        if (!this.decks[i].ended) return;
        if (i === this.activeIdx) this.clearWaiting();
        this.finishDesktopMix?.();
        if (i === this.activeIdx && !this.mixing) {
          this.cb.onTrackEnded();
        }
      });
      this.decks[i].addEventListener('timeupdate', () => {
        if (i === this.activeIdx && document.hidden) this.tryAutoCrossfade(performance.now());
      });
      this.decks[i].addEventListener('play', () => this.cb.onPlayState());
      this.decks[i].addEventListener('pause', () => {
        if (i === this.activeIdx && !this.recovering && !this.mixing) this.clearWaiting();
        this.cb.onPlayState();
      });
      const applyPendingSeek = () => {
        if (i !== this.activeIdx) return;
        const a = this.decks[i];
        if (this.pendingSeekSec > 0 && Number.isFinite(a.duration) && a.duration > 2) {
          const target = Math.min(a.duration - 1, this.pendingSeekSec);
          try {
            a.currentTime = Math.max(0, target);
            // iOS Safari 在 loadedmetadata 可能還未允許跳轉，確認真的跳過去才清除待跳秒數
            if (Math.abs(a.currentTime - target) < 2 || a.readyState >= 3) {
              this.pendingSeekSec = 0;
            }
          } catch { /* 等 canplay 再補跳 */ }
        }
        this.cb.onTimeUpdate();
      };
      this.decks[i].addEventListener('loadedmetadata', applyPendingSeek);
      this.decks[i].addEventListener('canplay', applyPendingSeek);
      this.decks[i].addEventListener('progress', () => { this.quietSec[i] = 0; });
      this.decks[i].addEventListener('waiting', () => {
        if (i === this.activeIdx && this.wantPlaying && !this.recovering) this.showWaiting('loading');
      });
      this.decks[i].addEventListener('playing', () => {
        if (i === this.activeIdx && !this.recovering) this.clearWaiting();
      });
      this.decks[i].addEventListener('error', () => {
        if (i !== this.activeIdx || !this.wantPlaying || this.isRecovering || this.mvTrack) return;
        if (!this.decks[i].getAttribute('src')) return;
        this.recoverMidway();
      });
    }
  }

  makeAudio() {
    const a = new Audio();
    // 同源 /api/music/stream/* 不可設 crossOrigin（設了在 iOS Safari 會觸發嚴格 CORS 檢查直接拒播；不設本身就會帶 Cookie 且允許同源 Web Audio）
    a.preload = 'auto';
    a.playsInline = true;
    // 變速不變調（DJ 對拍時只微調速度、不改變音高與歌手聲音）
    a.preservesPitch = true;
    a.mozPreservesPitch = true;
    a.webkitPreservesPitch = true;
    return a;
  }

  ensureGraph() {
    // iOS 瀏覽器（Safari/Chrome/Brave）鎖屏時會把 Web Audio 靜音；改走原生單軌直通可讓鎖屏與縮小持續連播下一首
    if (IS_IOS) return;
    if (this.ctx) {
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    this.ctx = ctx;

    this.masterGain = ctx.createGain();
    // 透明防破音安全網：平常播單曲不壓縮動態（原汁原味），僅在雙軌混音重疊超載接近 0dB 時保護不爆音
    this.compressor = ctx.createDynamicsCompressor();
    this.compressor.threshold.value = -1;
    this.compressor.knee.value = 0;
    this.compressor.ratio.value = 20;
    this.compressor.attack.value = 0.002;
    this.compressor.release.value = 0.08;

    this.analyser = ctx.createAnalyser();
    tuneAnalyser(this.analyser);
    this.freqData = new Uint8Array(this.analyser.frequencyBinCount);
    this.timeData = new Uint8Array(128); // 只給尾段靜音偵測用

    this.masterGain.connect(this.compressor);
    this.compressor.connect(this.analyser);
    this.analyser.connect(ctx.destination);

    this.deckSources = [];
    this.deckFilters = [];
    this.deckGains = [];
    for (let i = 0; i < 2; i++) {
      const src = ctx.createMediaElementSource(this.decks[i]);
      const filter = ctx.createBiquadFilter();
      filter.type = 'highpass';
      filter.frequency.value = 10;
      filter.Q.value = 0.7;
      const gain = ctx.createGain();
      gain.gain.value = i === this.activeIdx ? 1 : 0;
      src.connect(filter);
      filter.connect(gain);
      gain.connect(this.masterGain);
      this.deckSources.push(src);
      this.deckFilters.push(filter);
      this.deckGains.push(gain);
    }

    this.applyVolume();
  }

  get useIosWebAudio() { return IS_IOS && this.prefs.iosMode === 'automix'; }
  get activeAudio() { return this.decks[this.activeIdx]; }
  get standByIdx() { return 1 - this.activeIdx; }
  get standByAudio() { return this.decks[this.standByIdx]; }
  get currentTrack() {
    if (this.mvTrack) return this.mvTrack;
    if (this.useIosWebAudio) return this.iosActive?.track || this.iosPausedTrack || null;
    return this.deckTracks[this.activeIdx];
  }
  get isPlaying() {
    if (this.mvTrack) return this.wantPlaying && (this.mvPlayer.playing || !this.mvPlayer.started);
    if (this.useIosWebAudio) return Boolean(this.iosActive);
    if (this.isRecovering && this.wantPlaying) return true; // 重新連線的空檔仍算播放中，按鈕與鎖定畫面不會閃成暫停
    return !this.activeAudio.paused && !this.activeAudio.ended;
  }
  get isRecovering() { return Boolean(this.recovering && this.recovering.seq === this.playSeq); }
  get isDecoding() { return Boolean(!this.mvTrack && this.useIosWebAudio && this.iosLoadingTrackId); }
  get displayTime() {
    if (this.mvTrack) return this.mvPlayer.time;
    if (this.useIosWebAudio) {
      if (this.iosActive && this.iosCtx) {
        const elapsed = Math.max(0, this.iosCtx.currentTime - this.iosActive.startCtx);
        return Math.min(this.iosActive.duration, this.iosActive.startOffset + elapsed * (this.iosActive.rate || 1));
      }
      return this.iosPausedOffset || this.pendingSeekSec || 0;
    }
    return this.pendingSeekSec > 0 ? this.pendingSeekSec : (this.activeAudio.currentTime || 0);
  }
  get displayDuration() {
    if (this.mvTrack) return this.mvPlayer.duration;
    if (this.useIosWebAudio) {
      return this.iosActive?.duration || this.iosPausedDur || this.restoredDuration || this.currentTrack?.duration || 0;
    }
    const d = this.activeAudio.duration;
    if (Number.isFinite(d) && d > 0) return d;
    return this.restoredDuration || this.currentTrack?.duration || 0;
  }

  // ---------- iPhone 亮屏混音模式：純 Web Audio（AudioBuffer + GainNode + 硬體時鐘排程） ----------
  ensureIosContext() {
    if (!IS_IOS) return null;
    try {
      // 強制宣告媒體播放通道：iPhone 撥到側邊靜音鍵照樣有聲，並減少系統掛起音訊
      if ('audioSession' in navigator && navigator.audioSession) {
        navigator.audioSession.type = 'playback';
      }
    } catch { /* 舊版 iOS 略過 */ }

    if (!this.iosCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      const ctx = new AC();
      this.iosCtx = ctx;
      this.iosMaster = ctx.createGain();
      this.iosCompressor = ctx.createDynamicsCompressor();
      this.iosCompressor.threshold.value = -1;
      this.iosCompressor.knee.value = 0;
      this.iosCompressor.ratio.value = 20;
      this.iosCompressor.attack.value = 0.002;
      this.iosCompressor.release.value = 0.08;
      this.iosAnalyser = ctx.createAnalyser();
      tuneAnalyser(this.iosAnalyser);
      this.iosFreqData = new Uint8Array(this.iosAnalyser.frequencyBinCount);

      this.iosMaster.connect(this.iosCompressor);
      this.iosCompressor.connect(this.iosAnalyser);
      this.iosAnalyser.connect(ctx.destination);
      ctx.addEventListener('statechange', () => {
        // 來電／Siri／通知打斷結束後自動喚醒 AudioContext（iOS 會進入 'interrupted' 狀態）
        if (this.useIosWebAudio && this.isPlaying && ctx.state !== 'running' && document.visibilityState === 'visible') {
          ctx.resume().catch(() => {});
        }
      });
      this.applyVolume();
    }
    if (this.iosCtx.state !== 'running') {
      this.iosCtx.resume().catch(() => {});
    }

    // 掛一軌極短靜音 <audio> 保活，讓 iOS 控制中心／耳機切歌與 MediaSession 正常運作，並雙向同步耳機暫停／播放
    if (!this.iosKeepAlive) {
      this.iosKeepAliveUrl = makeSilentWavUrl();
      const ka = new Audio(this.iosKeepAliveUrl);
      ka.loop = true;
      ka.playsInline = true;
      ka.preload = 'auto';
      ka.addEventListener('pause', () => {
        if (Date.now() < this.iosKeepAliveIgnoreUntil) return;
        if (this.useIosWebAudio && this.isPlaying) this.togglePlay();
      });
      ka.addEventListener('play', () => {
        if (Date.now() < this.iosKeepAliveIgnoreUntil) return;
        if (this.useIosWebAudio && !this.isPlaying && this.currentTrack) this.togglePlay();
      });
      this.iosKeepAlive = ka;
    }
    if (this.iosKeepAlive.paused) {
      this.iosKeepAliveIgnoreUntil = Date.now() + 250;
      this.iosKeepAlive.play().catch(() => {});
    }
    return this.iosCtx;
  }

  // ---------- MV 模式 ----------
  // 開著 MV 時：有影片的歌停掉音軌改播影片，播完一樣接下一首；沒有影片的照常播音樂。都不混音。
  async setMv(on) {
    if (this.mvOn === on) return;
    const track = this.currentTrack;
    const pos = this.displayTime;
    const dur = this.displayDuration;
    const wasPlaying = this.isPlaying;
    this.mvOn = on;
    if (on) {
      if (track && !this.mvAway) this.playMv(track, this.cb.findMv?.(track) || [], pos);
    } else {
      const wasMv = Boolean(this.mvTrack);
      this.leaveMv();
      this.mvPlayer?.close();
      if (wasMv && track && wasPlaying) {
        await this.playTrack(track, { startAt: pos });
      } else if (wasMv && track) {
        this.restoreTrack(track, pos, dur, { scroll: false });
      }
    }
    this.syncWakeLock();
    this.cb.onMvState?.();
    this.cb.onPlayState();
  }

  // 看不到影片就從同一秒改播音樂（不白白吃流量，鎖螢幕也不會斷）；看得到了再接回影片。暫停中的先不動，按播放時才換
  setMvAway(away) {
    if (this.mvAway === away) return;
    this.mvAway = away;
    // 手機鎖螢幕時系統可能搶先一步停掉影片，剛停的也算還在播
    if (this.mvMisplaced && (this.isPlaying || (away && Date.now() - this.mvStoppedAt < 1000))) this.switchMv();
  }

  // 現在播的（影片或音樂）和看不看得到不合
  get mvMisplaced() {
    if (!this.mvOn) return false;
    return this.mvTrack ? this.mvAway : !this.mvAway && Boolean(this.cb.findMv?.(this.currentTrack)?.length);
  }

  switchMv() {
    const going = this.playTrack(this.currentTrack, { startAt: this.displayTime });
    this.cb.onMvState?.();
    return going;
  }

  // 回傳有沒有影片可以播。startAt：從音樂切過來時接著原本的秒數（影片比較短、超過片尾時 YouTube 會自己從頭播）
  playMv(track, ids, startAt = 0) {
    if (!ids.length) return false;
    ++this.playSeq;
    this.wantPlaying = true;
    this.cancelMix();
    this.stopIosPlayback(false);
    this.decks[0].pause();
    this.decks[1].pause();
    this.preloadAbort?.abort();
    this.preloadedTrackId = '';
    this.preloadStatus = 'idle';
    this.mvIds = [...ids];
    this.mvStart = startAt > 3 ? startAt : 0;
    this.mvRetried = false;
    const player = this.mvPlayer ||= this.cb.makeMvPlayer({
      onState: () => {
        if (!this.mvTrack) return;
        if (player.playing) this.wantPlaying = true;
        else if (player.paused) {
          if (this.wantPlaying) this.mvStoppedAt = Date.now();
          this.wantPlaying = false;
        }
        if (player.buffering) this.showWaiting('loading');
        else if (player.playing) this.setLink('');
        this.syncWakeLock();
        this.cb.onPlayState();
      },
      onTime: () => {
        if (!this.mvTrack) return;
        this.cb.onTimeUpdate();
      },
      onEnded: () => { if (this.mvTrack) this.cb.onTrackEnded(); },
      onBlocked: () => { if (this.mvTrack) { this.wantPlaying = false; this.setLink('blocked'); this.cb.onPlayState(); } },
      onError: (reason) => {
        const lost = this.mvTrack;
        if (!lost) return;
        if (reason === 'offline') { // 連不上 YouTube：退回聽音樂
          this.setMv(false);
          return;
        }
        // 播到一半被停（同一個 YouTube 帳號在別處也在播，會停掉其中一個）：同一支先從當下的秒數接回一次
        if (player.started) {
          this.mvStart = player.time;
          if (!this.mvRetried) {
            this.mvRetried = true;
            player.load(this.mvIds[0], this.mvStart);
            return;
          }
        }
        this.cb.onMvBroken?.(lost, this.mvIds.shift());
        if (this.mvIds.length) player.load(this.mvIds[0], this.mvStart);
        else this.playTrack(lost, { startAt: this.mvStart });
      },
    });
    this.mvTrack = track;
    this.setLink('');
    this.showWaiting('loading');
    player.load(ids[0], this.mvStart);
    this.cb.onTrackChanged(track);
    this.cb.onMvState?.();
    this.cb.onPlayState();
    return true;
  }

  leaveMv() {
    if (!this.mvTrack) return;
    this.mvTrack = null;
    // 還開著 MV 只是這首沒影片：留著播放器，下一首影片才能自動接著播（手機要靠第一次的點擊），但清空影片編號避免載入中偷播疊音
    this.mvPlayer.standby();
    this.setLink('');
  }

  async syncWakeLock() {
    const need = (this.mvOn || (this.useIosWebAudio && this.prefs.keepAwake)) && this.isPlaying && document.visibilityState === 'visible';
    if (need) {
      if (!this.wakeLock && navigator.wakeLock?.request) {
        try {
          const wl = await navigator.wakeLock.request('screen');
          this.wakeLock = wl;
          wl.addEventListener('release', () => { if (this.wakeLock === wl) this.wakeLock = null; });
        } catch { /* 不支援或省電模式略過 */ }
      }
    } else if (this.wakeLock) {
      const wl = this.wakeLock;
      this.wakeLock = null;
      try { await wl.release(); } catch { /* 略過 */ }
    }
  }

  pruneIosBuffers(keepIds = []) {
    const keep = new Set([
      ...keepIds,
      this.iosActive?.track?.id,
      this.iosFadingOut?.track?.id,
      this.iosScheduled?.track?.id,
      this.iosPausedTrack?.id,
      this.preloadedTrackId,
    ].filter(Boolean));
    for (const id of [...this.iosBuffers.keys()]) {
      if (!keep.has(id)) this.iosBuffers.delete(id);
    }
    // 嚴格上限最多 2 首 PCM 解碼快取，避免 iPhone Safari 記憶體壓力
    while (this.iosBuffers.size > 2) {
      const oldest = [...this.iosBuffers.keys()].find((k) => k !== this.iosActive?.track?.id && k !== this.iosScheduled?.track?.id);
      if (!oldest) break;
      this.iosBuffers.delete(oldest);
    }
  }

  handleStreamStatus(status, generation, signal) {
    if (status !== 401) return false;
    if (generation === this.authGeneration && !signal?.aborted) this.cb.onAuthExpired();
    return true;
  }

  async checkStreamSession(seq) {
    const generation = this.authGeneration;
    if (!this.authProbe) {
      // 原生 audio 只會回報媒體錯誤，無法直接取得 HTTP 狀態。
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 2500);
      const probe = fetch('/api/music/status', { cache: 'no-store', signal: controller.signal })
        .then((response) => response.status, () => 0)
        .finally(() => {
          clearTimeout(timeout);
          if (this.authProbe === probe) this.authProbe = null;
        });
      this.authProbe = probe;
    }
    const status = await this.authProbe;
    return seq === this.playSeq && this.handleStreamStatus(status, generation);
  }

  async decodeIosBuffer(track, signal = null) {
    if (!track) return null;
    const cached = this.iosBuffers.get(track.id);
    if (cached) return cached;
    if (!track.isLocal && track.size && track.size > MAX_IOS_DECODE_BYTES) return null;
    const inflight = this.iosDecoding.get(track.id);
    if (inflight) return inflight;

    const ctx = this.ensureIosContext();
    if (!ctx) return null;

    const generation = this.authGeneration;
    const job = (async () => {
      try {
        const res = await fetch(track.streamUrl, signal ? { signal } : undefined);
        if (this.handleStreamStatus(res.status, generation, signal) || !res.ok) return null;
        const arrBuf = await res.arrayBuffer();
        if (signal?.aborted || generation !== this.authGeneration) return null;
        const decoded = await ctx.decodeAudioData(arrBuf.slice(0));
        if (signal?.aborted || generation !== this.authGeneration) return null;

        this.iosBuffers.set(track.id, decoded);
        this.pruneIosBuffers([track.id]);
        // 不阻塞起播：解碼完立刻回傳 AudioBuffer 讓音樂馬上響，120ms 後再用左聲道零拷貝補算 BPM 與響度平衡
        if (!this.analysisCache.has(track.id)) {
          setTimeout(() => {
            if (generation !== this.authGeneration || this.analysisCache.has(track.id)) return;
            try {
              const info = analyzeAudioPCM(decoded.getChannelData(0), decoded.sampleRate);
              this.analysisCache.set(track.id, info);
              while (this.analysisCache.size > MAX_ANALYSIS_CACHE) {
                this.analysisCache.delete(this.analysisCache.keys().next().value);
              }
              if (this.iosActive?.track?.id === track.id && !this.mixing && this.iosCtx) {
                this.iosActive.gainNorm = info.gainNorm || 1;
                this.iosActive.gain.gain.setTargetAtTime(this.iosActive.gainNorm, this.iosCtx.currentTime, 0.05);
                this.cb.onAnalysisReady(track, info);
                this.rescheduleIosNext();
              }
            } catch { /* 略過 */ }
          }, 120);
        }
        return decoded;
      } catch {
        return null;
      } finally {
        if (this.iosDecoding.get(track.id) === job) this.iosDecoding.delete(track.id);
      }
    })();

    this.iosDecoding.set(track.id, job);
    return job;
  }

  stopIosSlot(slot) {
    if (!slot) return;
    try {
      slot.src.onended = null;
      slot.src.stop();
    } catch { /* 已停止 */ }
    try { slot.src.disconnect(); } catch { /* 略過 */ }
    try { slot.filter.disconnect(); } catch { /* 略過 */ }
    try { slot.gain.disconnect(); } catch { /* 略過 */ }
  }

  cancelIosScheduled() {
    const sc = this.iosScheduled;
    if (!sc) return;
    this.iosScheduled = null;
    this.stopIosSlot(sc);
    // 取消原本排在目前音軌上的自動淡出，恢復正常音量與低音
    if (this.iosActive && this.iosCtx) {
      const now = this.iosCtx.currentTime;
      try {
        this.iosActive.gain.gain.cancelScheduledValues(now);
        this.iosActive.gain.gain.setValueAtTime(this.iosActive.gainNorm || 1, now);
        this.iosActive.filter.frequency.cancelScheduledValues(now);
        this.iosActive.filter.frequency.setValueAtTime(10, now);
      } catch { /* 略過 */ }
    }
  }

  stopIosPlayback(clearBuffers = false) {
    this.cancelIosScheduled();
    this.stopIosSlot(this.iosActive);
    this.stopIosSlot(this.iosFadingOut);
    this.iosActive = null;
    this.iosFadingOut = null;
    this.iosLoadingTrackId = '';
    this.mixing = false;
    this.mixBeatmatched = false;
    this.mixBpm = 0;
    this.mixProgress = 0;
    if (this.iosKeepAlive && !this.iosKeepAlive.paused) {
      this.iosKeepAliveIgnoreUntil = Date.now() + 250;
      this.iosKeepAlive.pause();
    }
    if (clearBuffers) {
      this.iosBuffers.clear();
      this.iosPausedTrack = null;
      this.iosPausedOffset = 0;
      this.iosPausedDur = 0;
    }
    this.syncWakeLock();
  }

  // 用硬體時鐘 ctx.currentTime 預先排定下一首歌的起播與等功率混音淡入淡出
  scheduleIosAutoNext(nextTrack, nextBuf) {
    if (this.mvOn || !this.useIosWebAudio || !this.iosActive || !this.iosCtx || !this.prefs.crossfade) return;
    if (!nextTrack || !nextBuf || this.iosActive.duration <= 6) return;
    this.cancelIosScheduled();

    const prev = this.iosActive;
    const fromInfo = this.getAnalysis(prev.track.id);
    const toInfo = this.getAnalysis(nextTrack.id);
    const curPos = this.displayTime;
    const plan = computeBeatmatchPlan(fromInfo, toInfo, {
      baseCrossfadeSec: this.prefs.crossfadeSec,
      currentTime: curPos,
      manual: false,
    });
    const durA = prev.duration;
    const fadeSec = Math.max(1.2, Math.min(plan.fadeSec, durA * 0.42));
    const smartOut = this.prefs.crossfade && fromInfo?.outroStart
      ? Math.min(durA - fadeSec, Math.max(durA * 0.72, fromInfo.outroStart - Math.min(2, fadeSec * 0.35)))
      : durA - fadeSec;

    const mixStartCtx = prev.startCtx + (smartOut - prev.startOffset);
    const nowCtx = this.iosCtx.currentTime;
    if (mixStartCtx <= nowCtx + 0.15) {
      // 已經進入尾聲來不及預排，直接立刻做短混音切歌
      const rem = Math.max(1.0, durA - curPos);
      this.cb.onAutoCrossfade(Math.min(fadeSec, rem));
      return;
    }

    const toStartSec = this.prefs.crossfade ? Math.min(Math.max(0, nextBuf.duration - 2), plan.toStartSec) : 0;
    const ctx = this.iosCtx;
    const srcB = ctx.createBufferSource();
    srcB.buffer = nextBuf;
    const filterB = ctx.createBiquadFilter();
    filterB.type = 'highpass';
    filterB.Q.value = 0.7;
    const gainB = ctx.createGain();
    srcB.connect(filterB);
    filterB.connect(gainB);
    gainB.connect(this.iosMaster);

    // 硬體排程：上一首平滑淡出＋收低音（不對 prev.src 提前下不可取消的 stop()，避免使用者關閉混音或改秒數時誤斬正在播的歌）
    prev.gain.gain.cancelScheduledValues(mixStartCtx);
    prev.gain.gain.setValueAtTime(plan.fromGainNorm, mixStartCtx);
    prev.gain.gain.setValueCurveAtTime(buildEqualPowerCurve(false, plan.fromGainNorm), mixStartCtx, fadeSec);
    prev.filter.frequency.cancelScheduledValues(mixStartCtx);
    prev.filter.frequency.setValueAtTime(10, mixStartCtx);
    prev.filter.frequency.exponentialRampToValueAtTime(480, mixStartCtx + fadeSec);

    // 硬體排程：下一首精準進場淡入＋低音釋放＋對拍滑回原速
    gainB.gain.setValueAtTime(0.0001, mixStartCtx);
    gainB.gain.setValueCurveAtTime(buildEqualPowerCurve(true, plan.toGainNorm), mixStartCtx, fadeSec);
    filterB.frequency.setValueAtTime(320, mixStartCtx);
    filterB.frequency.exponentialRampToValueAtTime(10, mixStartCtx + fadeSec);
    if (plan.beatmatched && Math.abs(plan.startRate - 1) > 0.002) {
      srcB.playbackRate.setValueAtTime(plan.startRate, mixStartCtx);
      srcB.playbackRate.setValueAtTime(plan.startRate, mixStartCtx + fadeSec * 0.35);
      srcB.playbackRate.linearRampToValueAtTime(1, mixStartCtx + fadeSec);
    }
    srcB.start(mixStartCtx, toStartSec);

    const slotB = {
      track: nextTrack,
      buffer: nextBuf,
      src: srcB,
      filter: filterB,
      gain: gainB,
      startCtx: mixStartCtx,
      startOffset: toStartSec,
      duration: nextBuf.duration,
      rate: 1,
      gainNorm: plan.toGainNorm,
      mixStartCtx,
      fadeSec,
      plan,
      promoted: false,
    };
    srcB.onended = () => {
      if (this.iosActive?.src === srcB && !this.iosScheduled?.promoted) {
        this.iosActive = null;
        this.iosPausedTrack = nextTrack;
        this.iosPausedOffset = 0;
        this.iosPausedDur = nextBuf.duration;
        this.cb.onTrackEnded();
      }
    };
    this.iosScheduled = slotB;
  }

  rescheduleIosNext() {
    if (!this.useIosWebAudio) return;
    if (!this.prefs.crossfade) {
      this.cancelIosScheduled();
      return;
    }
    const nextTrack = this.cb.getNextTrack?.();
    if (!nextTrack) return;
    const buf = this.iosBuffers.get(nextTrack.id);
    if (buf && this.iosActive) {
      this.scheduleIosAutoNext(nextTrack, buf);
    }
  }

  promoteIosScheduled() {
    const sc = this.iosScheduled;
    if (!sc || sc.promoted) return;
    sc.promoted = true;
    this.iosScheduled = null;
    const prev = this.iosActive;
    if (prev) {
      prev.src.onended = null;
      this.stopIosSlot(this.iosFadingOut);
      this.iosFadingOut = prev;
      // 已正式進入交疊淡出：補上硬體時鐘停止時間，畫面停頓時舊歌也會準時停乾淨
      try { prev.src.stop(sc.mixStartCtx + sc.fadeSec + 0.06); } catch { /* 略過 */ }
    }
    this.iosActive = sc;
    this.iosPausedTrack = sc.track;
    this.iosPausedOffset = sc.startOffset;
    this.iosPausedDur = sc.duration;
    this.activeIdx = 1 - this.activeIdx;
    this.mixing = true;
    this.mixBeatmatched = sc.plan.beatmatched;
    this.mixBpm = sc.plan.matchedBpm;
    this.mixProgress = 0;
    this.iosMixStartCtx = sc.mixStartCtx;
    this.iosMixFadeSec = sc.fadeSec;
    this.preloadedTrackId = '';
    this.preloadStatus = 'idle';
    this.pruneIosBuffers([sc.track.id]);
    this.cb.onIosAutoPromoted?.(sc.track);
    this.cb.onMixState(true, 0);
  }

  async playIosTrack(track, { crossfade = false, manual = false, durationSec = null, startOffset = null, isSeek = false, seq, onFailure }) {
    const ctx = this.ensureIosContext();
    if (!ctx) {
      this.cb.onError('這台裝置不支援 Web Audio 混音，請切回「鎖屏省流」模式');
      return;
    }
    const tooBig = !track.isLocal && track.size > MAX_IOS_DECODE_BYTES;
    if (tooBig) {
      if (!this.iosActive) this.wantPlaying = false;
      this.cb.onError('這首無損大檔超過 28MB，請切回「鎖屏省流」模式播放');
      this.cb.onPlayState();
      onFailure?.();
      return;
    }
    const alreadyCached = this.iosBuffers.has(track.id);
    this.iosPausedTrack = track;
    this.iosPausedOffset = Math.max(0, startOffset || 0);
    this.iosPausedDur = track.duration || this.iosPausedDur || 0;
    if (!alreadyCached) this.iosLoadingTrackId = track.id;
    // 同曲拉進度條秒切時不重複觸發 onTrackChanged，避免畫面閃爍
    if (!isSeek) {
      this.cb.onTrackChanged(track);
      this.cb.onPlayState();
    }

    if (!alreadyCached) this.showWaiting('loading');
    let buf = await this.decodeIosBuffer(track);
    let lost = '';
    if (!buf && seq === this.playSeq) {
      lost = await this.checkLost(track, seq);
      for (const delayMs of lost ? [] : START_RETRY_MS) {
        await this.waitBeforeRetry(delayMs);
        if (seq !== this.playSeq) return;
        buf = await this.decodeIosBuffer(track);
        if (buf || seq !== this.playSeq) break;
      }
    }
    if (seq !== this.playSeq || lost === 'aborted') return;
    this.iosLoadingTrackId = '';
    if (buf) this.clearWaiting();

    if (!buf) {
      await this.settleFailure(track, lost || 'failed', seq, { resumeAt: startOffset || 0, onFailure });
      return;
    }

    const toInfo = this.getAnalysis(track.id);
    const canMix = crossfade && this.iosActive && this.iosActive.track.id !== track.id && startOffset == null;
    this.cancelIosScheduled();

    if (!canMix) {
      this.stopIosSlot(this.iosActive);
      this.stopIosSlot(this.iosFadingOut);
      this.iosActive = null;
      this.iosFadingOut = null;
      this.mixing = false;
      this.mixBeatmatched = false;
      this.mixBpm = 0;
      this.mixProgress = 0;

      const offset = startOffset != null
        ? Math.max(0, Math.min(buf.duration - 0.5, startOffset))
        : (this.prefs.crossfade && toInfo?.introOffset ? Math.min(buf.duration - 1, toInfo.introOffset) : 0);

      const src = ctx.createBufferSource();
      src.buffer = buf;
      const filter = ctx.createBiquadFilter();
      filter.type = 'highpass';
      filter.Q.value = 0.7;
      filter.frequency.value = 10;
      const gain = ctx.createGain();
      const gainNorm = toInfo?.gainNorm || 1;
      gain.gain.value = gainNorm;
      src.connect(filter);
      filter.connect(gain);
      gain.connect(this.iosMaster);

      const startCtx = ctx.currentTime + 0.03;
      src.start(startCtx, offset);
      const slot = { track, buffer: buf, src, filter, gain, startCtx, startOffset: offset, duration: buf.duration, rate: 1, gainNorm };
      src.onended = () => {
        if (this.iosActive?.src === src && !this.iosScheduled?.promoted) {
          this.iosActive = null;
          this.iosPausedTrack = track;
          this.iosPausedOffset = 0;
          this.iosPausedDur = buf.duration;
          this.cb.onTrackEnded();
        }
      };
      this.iosActive = slot;
      this.iosPausedDur = buf.duration;
    } else {
      // 立即執行雙軌等功率＋低音交換混音切歌
      this.stopIosSlot(this.iosFadingOut);
      const prev = this.iosActive;
      prev.src.onended = null;
      const fromInfo = this.getAnalysis(prev.track.id);
      const curPos = this.displayTime;
      const plan = computeBeatmatchPlan(fromInfo, toInfo, {
        baseCrossfadeSec: durationSec ?? this.prefs.crossfadeSec,
        currentTime: curPos,
        manual,
      });
      const remNow = Math.max(0.8, prev.duration - curPos);
      const fadeSec = Math.max(1.0, Math.min(plan.fadeSec, remNow));
      const mixStartCtx = ctx.currentTime + 0.04;
      const toStartSec = this.prefs.crossfade ? Math.min(Math.max(0, buf.duration - 2), plan.toStartSec) : 0;

      prev.gain.gain.cancelScheduledValues(mixStartCtx);
      prev.gain.gain.setValueAtTime(plan.fromGainNorm, mixStartCtx);
      prev.gain.gain.setValueCurveAtTime(buildEqualPowerCurve(false, plan.fromGainNorm), mixStartCtx, fadeSec);
      prev.filter.frequency.cancelScheduledValues(mixStartCtx);
      prev.filter.frequency.setValueAtTime(10, mixStartCtx);
      prev.filter.frequency.exponentialRampToValueAtTime(480, mixStartCtx + fadeSec);
      try { prev.src.stop(mixStartCtx + fadeSec + 0.06); } catch { /* 略過 */ }

      const src = ctx.createBufferSource();
      src.buffer = buf;
      const filter = ctx.createBiquadFilter();
      filter.type = 'highpass';
      filter.Q.value = 0.7;
      filter.frequency.setValueAtTime(320, mixStartCtx);
      filter.frequency.exponentialRampToValueAtTime(10, mixStartCtx + fadeSec);
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, mixStartCtx);
      gain.gain.setValueCurveAtTime(buildEqualPowerCurve(true, plan.toGainNorm), mixStartCtx, fadeSec);
      if (plan.beatmatched && Math.abs(plan.startRate - 1) > 0.002) {
        src.playbackRate.setValueAtTime(plan.startRate, mixStartCtx);
        src.playbackRate.setValueAtTime(plan.startRate, mixStartCtx + fadeSec * 0.35);
        src.playbackRate.linearRampToValueAtTime(1, mixStartCtx + fadeSec);
      }
      src.connect(filter);
      filter.connect(gain);
      gain.connect(this.iosMaster);
      src.start(mixStartCtx, toStartSec);

      const slot = { track, buffer: buf, src, filter, gain, startCtx: mixStartCtx, startOffset: toStartSec, duration: buf.duration, rate: 1, gainNorm: plan.toGainNorm };
      src.onended = () => {
        if (this.iosActive?.src === src && !this.iosScheduled?.promoted) {
          this.iosActive = null;
          this.iosPausedTrack = track;
          this.iosPausedOffset = 0;
          this.iosPausedDur = buf.duration;
          this.cb.onTrackEnded();
        }
      };
      this.iosFadingOut = prev;
      this.iosActive = slot;
      this.iosPausedDur = buf.duration;
      this.mixing = true;
      this.mixBeatmatched = plan.beatmatched;
      this.mixBpm = plan.matchedBpm;
      this.mixProgress = 0;
      this.iosMixStartCtx = mixStartCtx;
      this.iosMixFadeSec = fadeSec;
      this.cb.onMixState(true, 0);
    }

    this.activeIdx = 1 - this.activeIdx;
    this.pruneIosBuffers([track.id]);
    this.startLoop();
    this.syncWakeLock();
    this.cb.onPlayState();
    this.cb.onAnalysisReady(track, toInfo);
    // 當前歌曲已正式起播：若下一首已在快取立刻寫入硬體排程（拖進度條／暫停續播都 100% 補排），否則立刻背景預載
    this.rescheduleIosNext();
    this.cb.onRequestPreload();
  }

  // 一鍵切換 iPhone「鎖屏省流」↔「亮屏混音」模式（無縫接續當前歌與進度）
  async setIosMode(mode) {
    if (!IS_IOS) return;
    const target = mode === 'automix' ? 'automix' : 'lockscreen';
    if (this.prefs.iosMode === target) return;
    const track = this.currentTrack;
    const pos = this.displayTime;
    const dur = this.displayDuration;
    const wasPlaying = this.isPlaying || this.isDecoding;
    const seq = ++this.playSeq;

    // 停掉舊模式播放
    if (this.useIosWebAudio) {
      this.stopIosPlayback(true);
    } else {
      this.cancelMix();
      this.decks[0].pause();
      this.decks[1].pause();
    }
    this.preloadAbort?.abort();
    this.preloadedTrackId = '';
    this.preloadStatus = 'idle';

    this.updatePref({ iosMode: target });
    if (target === 'automix') {
      // 趁還在點擊手勢內先解鎖 AudioContext 與保活軌
      this.ensureIosContext();
    }
    this.cb.onIosModeChanged?.(target);

    if (track) {
      if (wasPlaying) {
        if (target === 'automix') {
          await this.playIosTrack(track, { crossfade: false, startOffset: pos, seq });
        } else {
          this.pendingSeekSec = pos > 1 ? pos : 0;
          await this.playTrack(track, { crossfade: false });
        }
      } else {
        this.restoreTrack(track, pos, dur, { scroll: false });
      }
    }
    this.cb.onPlayState();
  }

  // 重開網頁時原地還原上次聽到的歌與秒數（延遲載入不搶先發串流，等按播放再連線，完全不誤報錯誤也省流量）
  restoreTrack(track, sec = 0, savedDur = 0, { scroll = true } = {}) {
    if (!track) return;
    this.leaveMv();
    ++this.playSeq;
    this.wantPlaying = false;
    this.setLink('');
    if (this.useIosWebAudio) {
      this.stopIosPlayback(false);
      this.iosPausedTrack = track;
      this.iosPausedOffset = Math.max(0, Number(sec) || 0);
      this.iosPausedDur = Math.max(0, Number(savedDur) || track.duration || 0);
      this.restoredDuration = this.iosPausedDur;
      this.cb.onTrackRestored(track, { scroll });
      return;
    }
    this.cancelMix();
    const idx = this.activeIdx;
    const a = this.decks[idx];
    a.pause();
    a.playbackRate = 1;
    a.removeAttribute('src');
    this.deckTracks[idx] = track;
    this.pendingSeekSec = Math.max(0, Number(sec) || 0);
    this.restoredDuration = Math.max(0, Number(savedDur) || 0);
    this.cb.onTrackRestored(track, { scroll });
  }

  updatePref(patch) {
    this.prefs = { ...this.prefs, ...patch };
    writeStorage(PREF_KEY, this.prefs);
    this.applyVolume();
    if (this.useIosWebAudio && ('keepAwake' in patch)) {
      this.syncWakeLock();
    }
    if (this.useIosWebAudio && ('crossfade' in patch || 'crossfadeSec' in patch)) {
      this.rescheduleIosNext();
    }
  }

  applyVolume() {
    const v = 1; // 音量固定 100%，大小聲由電腦、手機或喇叭調（2026-12-23 主意大師）
    if (this.iosMaster && this.iosCtx) {
      this.iosMaster.gain.setTargetAtTime(v, this.iosCtx.currentTime, 0.02);
    }
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02);
    } else {
      for (const a of this.decks) a.volume = v;
    }
  }

  setDeckGain(idx, value) {
    if (this.deckGains && this.ctx) {
      this.deckGains[idx].gain.cancelScheduledValues(this.ctx.currentTime);
      this.deckGains[idx].gain.setValueAtTime(value, this.ctx.currentTime);
    } else {
      this.decks[idx].volume = Math.max(0, Math.min(1, value));
    }
  }

  setDeckHighpass(idx, freq) {
    if (this.deckFilters && this.ctx) {
      this.deckFilters[idx].frequency.cancelScheduledValues(this.ctx.currentTime);
      this.deckFilters[idx].frequency.setValueAtTime(freq, this.ctx.currentTime);
    }
  }

  cancelMix() {
    if (this.pendingBeatTimer) {
      clearTimeout(this.pendingBeatTimer);
      this.pendingBeatTimer = 0;
    }
    if (this.mixTimer) {
      cancelAnimationFrame(this.mixTimer);
      this.mixTimer = 0;
    }
    clearTimeout(this.mixEndTimer);
    this.mixEndTimer = 0;
    if (this.finishDesktopMix) {
      this.finishDesktopMix = null;
      this.setDeckGain(this.activeIdx, this.getAnalysis(this.currentTrack?.id)?.gainNorm || 1);
      this.setDeckGain(this.standByIdx, 0);
      this.setDeckHighpass(this.activeIdx, 10);
      this.setDeckHighpass(this.standByIdx, 10);
    }
    this.mixing = false;
    this.mixBeatmatched = false;
    this.mixBpm = 0;
    this.mixProgress = 0;
    for (const a of this.decks) a.playbackRate = 1;
  }

  getAnalysis(trackId) {
    return trackId ? (this.analysisCache.get(trackId) || null) : null;
  }

  // 在背景靜默掃描音訊能量與節拍（BPM、鼓點相位、前奏空白、尾奏點、響度平衡），不卡介面
  async analyzeTrack(track, preloadedBlob = null) {
    if (IS_IOS) return null;
    if (!track || this.analysisCache.has(track.id) || this.analyzingIds.has(track.id)) return this.getAnalysis(track?.id);
    if (track.size && track.size > MAX_PRELOAD_BYTES) return null;
    this.analyzingIds.add(track.id);
    const generation = this.authGeneration;
    try {
      let arrBuf;
      if (preloadedBlob) {
        arrBuf = await preloadedBlob.arrayBuffer();
      } else {
        const url = this.playableUrlFor(track);
        const res = await fetch(url);
        if (this.handleStreamStatus(res.status, generation) || !res.ok) return null;
        const blob = await res.blob();
        if (generation !== this.authGeneration) return null;
        if (!track.isLocal && !this.blobCache.has(track.id)) this.rememberBlob(track, blob);
        arrBuf = await blob.arrayBuffer();
      }
      const AC = window.OfflineAudioContext || window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      const decoder = this.ctx || new (window.AudioContext || window.webkitAudioContext)();
      const decoded = await decoder.decodeAudioData(arrBuf.slice(0));
      if (generation !== this.authGeneration) return null;
      const ch0 = decoded.getChannelData(0);
      let mono = ch0;
      if (decoded.numberOfChannels > 1) {
        const ch1 = decoded.getChannelData(1);
        mono = new Float32Array(ch0.length);
        for (let i = 0; i < ch0.length; i++) mono[i] = (ch0[i] + ch1[i]) * 0.5;
      }
      const info = analyzeAudioPCM(mono, decoded.sampleRate);
      this.analysisCache.set(track.id, info);
      while (this.analysisCache.size > MAX_ANALYSIS_CACHE) {
        const oldest = this.analysisCache.keys().next().value;
        this.analysisCache.delete(oldest);
      }
      // 若剛好是目前正在播且不在混音中的曲目，立即套用響度平衡與 LCD BPM 顯示
      if (!this.mixing && this.currentTrack?.id === track.id) {
        this.setDeckGain(this.activeIdx, info.gainNorm || 1);
        this.cb.onAnalysisReady(track, info);
      }
      return info;
    } catch {
      return null;
    } finally {
      if (generation === this.authGeneration) this.analyzingIds.delete(track.id);
    }
  }

  // 把整首歌留在記憶體：重播、斷線接回都不用再下載。只留幾首，兩條音軌正在用的絕不釋放
  rememberBlob(track, blob) {
    const objUrl = URL.createObjectURL(blob);
    this.blobCache.set(track.id, objUrl);
    const keepIds = new Set([track.id, this.deckTracks[0]?.id, this.deckTracks[1]?.id].filter(Boolean));
    for (const [k, u] of [...this.blobCache.entries()]) {
      if (this.blobCache.size <= MAX_BLOB_CACHE) break;
      if (keepIds.has(k) || this.isBlobInUse(u)) continue;
      this.blobCache.delete(k);
      try { URL.revokeObjectURL(u); } catch { /* 略過 */ }
    }
    return objUrl;
  }

  resolveAbsUrl(url) {
    if (!url) return '';
    try { return new URL(url, location.href).href; } catch { return url; }
  }

  sameSrc(audio, url) {
    if (!audio || !url) return false;
    const cur = audio.getAttribute('src');
    if (!cur) return false;
    return cur === url || audio.src === this.resolveAbsUrl(url);
  }

  isBlobInUse(objUrl) {
    if (!objUrl) return false;
    return this.decks.some((d) => d.src === objUrl || d.currentSrc === objUrl);
  }

  evictBlob(trackId) {
    const u = this.blobCache.get(trackId);
    if (!u) return;
    this.blobCache.delete(trackId);
    if (!this.isBlobInUse(u)) {
      try { URL.revokeObjectURL(u); } catch { /* 略過 */ }
    }
  }

  freshStreamUrl(track) {
    if (!track) return '';
    if (track.isLocal) return track.streamUrl;
    const sep = track.streamUrl.includes('?') ? '&' : '?';
    return `${track.streamUrl}${sep}r=${Date.now()}`;
  }

  loadDeckSrc(audio, url, { forceReload = false } = {}) {
    const isSame = this.sameSrc(audio, url);
    if (!isSame) {
      audio.src = url;
      return true;
    }
    if (forceReload || audio.error || audio.networkState === 3) {
      audio.src = url;
      audio.load();
      return true;
    }
    return false;
  }

  // ---------- 連線狀態：載入中、重新連線中、失敗 ----------
  setLink(kind) {
    clearTimeout(this.linkTimer);
    this.linkPending = '';
    if (this.link === kind) return;
    this.link = kind;
    this.cb.onLinkState?.(kind);
  }

  showWaiting(kind) {
    if (this.link === kind || this.linkPending === kind) return;
    // 已經在顯示「載入中」時，改成「重新連線中」不用再等
    if (this.link === 'loading' || this.link === 'reconnect') { this.setLink(kind); return; }
    clearTimeout(this.linkTimer);
    this.linkPending = kind;
    this.linkTimer = setTimeout(() => this.setLink(kind), WAIT_HINT_MS);
  }

  clearWaiting() {
    if (this.link === '' || this.link === 'loading' || this.link === 'reconnect') this.setLink('');
  }

  // 開始播放一條音軌；太久沒有任何新資料就當作卡住（資料還在進來就繼續等，網路慢不會被打斷）
  async startDeck(idx) {
    let timer = 0;
    this.quietSec[idx] = 0;
    const stuck = new Promise((_, reject) => {
      timer = setInterval(() => {
        if (++this.quietSec[idx] >= START_QUIET_SEC) reject(new DOMException('stuck', 'TimeoutError'));
      }, 1000);
    });
    const started = this.decks[idx].play();
    started?.catch(() => {});
    try { await Promise.race([started, stuck]); } finally { clearInterval(timer); }
  }

  // 等一下再試；網路一恢復就提早試，整個離線時先等網路回來
  async waitBeforeRetry(ms) {
    const untilOnline = (limit) => new Promise((resolve) => {
      const done = () => { clearTimeout(timer); window.removeEventListener('online', done); resolve(); };
      const timer = setTimeout(done, limit);
      window.addEventListener('online', done);
    });
    if (navigator.onLine === false) await untilOnline(OFFLINE_WAIT_MS);
    else if (ms > 0) await untilOnline(ms);
  }

  // 雲端是不是已經沒有這首（網頁開著時，歌曲在雲端被換掉或移除）
  async isTrackGone(track) {
    if (track.isLocal) return false;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2500);
    try {
      return (await fetch(track.streamUrl, { method: 'HEAD', cache: 'no-store', signal: controller.signal })).status === 404;
    } catch {
      return false;
    } finally {
      clearTimeout(timeout);
    }
  }

  // 換上全新的來源再播，成功回 'ok'。背景已經整首下載好的就直接用，不必再連線
  async reopenDeck(idx, track, seq, delays, resumeAt = 0) {
    const a = this.decks[idx];
    const info = this.getAnalysis(track.id);
    for (const delayMs of delays) {
      await this.waitBeforeRetry(delayMs);
      if (seq !== this.playSeq) return 'aborted';
      if (track.isLocal) {
        a.load();
      } else {
        const blob = this.blobCache.get(track.id);
        const blobFailed = Boolean(blob) && this.sameSrc(a, blob);
        if (blobFailed) this.blobCache.delete(track.id);
        a.src = blob && !blobFailed ? blob : this.freshStreamUrl(track);
        if (blobFailed && !this.isBlobInUse(blob)) {
          try { URL.revokeObjectURL(blob); } catch { /* 略過 */ }
        }
      }
      if (resumeAt > 1) this.pendingSeekSec = resumeAt;
      a.playbackRate = 1;
      this.setDeckGain(idx, info?.gainNorm || 1);
      this.setDeckHighpass(idx, 10);
      this.setDeckGain(1 - idx, 0);
      this.setDeckHighpass(1 - idx, 10);
      try {
        await this.startDeck(idx);
        return seq === this.playSeq ? 'ok' : 'aborted';
      } catch (err) {
        if (seq !== this.playSeq || err?.name === 'AbortError') return 'aborted';
        if (err?.name === 'NotAllowedError') return 'not-allowed';
      }
    }
    return 'failed';
  }

  // 起播：失敗時先看是不是密碼過期、歌是不是已經不在雲端，再自動重試兩次，無須狂按播放鍵
  async playWithRecovery(idx, track, seq) {
    this.recovering = { idx, seq };
    this.showWaiting('loading');
    let outcome = 'aborted';
    try {
      const resumeAt = this.pendingSeekSec;
      try {
        await this.startDeck(idx);
        outcome = 'ok';
      } catch (err) {
        outcome = err?.name === 'AbortError' ? 'aborted' : err?.name === 'NotAllowedError' ? 'not-allowed' : 'failed';
      }
      if (seq !== this.playSeq) return 'aborted';
      if (outcome === 'failed') {
        outcome = await this.checkLost(track, seq) || await this.reopenDeck(idx, track, seq, START_RETRY_MS, resumeAt);
        if (outcome === 'failed' && !track.isLocal && await this.checkStreamSession(seq)) outcome = 'aborted';
      }
      return outcome;
    } finally {
      this.endRecovering(seq, outcome);
    }
  }

  async checkLost(track, seq) {
    if (track.isLocal) return '';
    const [expired, gone] = await Promise.all([this.checkStreamSession(seq), this.isTrackGone(track)]);
    if (expired || seq !== this.playSeq) return 'aborted';
    return gone ? 'gone' : '';
  }

  // 播不了的時候先不收提示，由 settleFailure 直接換成失敗，畫面不會閃一下空白
  endRecovering(seq, outcome) {
    if (this.recovering?.seq !== seq) return;
    this.recovering = null;
    if (seq === this.playSeq && (outcome === 'ok' || outcome === 'aborted')) this.clearWaiting();
  }

  // 播到一半斷線或卡住：從原來的秒數接回去
  async recoverMidway() {
    const idx = this.activeIdx;
    const track = this.deckTracks[idx];
    if (!track) return;
    const seq = this.playSeq;
    const a = this.decks[idx];
    const resumeAt = this.pendingSeekSec || a.currentTime || 0;
    this.restoredDuration = this.displayDuration;
    if (this.mixing) {
      this.cancelMix();
      this.standByAudio.pause();
      this.cb.onMixState(false, 0);
    }
    this.recovering = { idx, seq };
    this.showWaiting('reconnect');
    let outcome = 'aborted';
    try {
      outcome = await this.reopenDeck(idx, track, seq, [0], resumeAt); // 先馬上接一次，多半這次就好
      if (outcome === 'failed' && !track.isLocal) {
        outcome = await this.checkLost(track, seq) || await this.reopenDeck(idx, track, seq, MIDWAY_RETRY_MS, resumeAt);
        if (outcome === 'failed' && await this.checkStreamSession(seq)) outcome = 'aborted';
      }
    } finally {
      this.endRecovering(seq, outcome);
    }
    if (seq !== this.playSeq || outcome === 'aborted') return;
    if (outcome !== 'ok') {
      this.pendingSeekSec = resumeAt > 1 ? resumeAt : 0;
      await this.settleFailure(track, outcome, seq, { resumeAt });
      return;
    }
    this.cb.onPlayState();
    this.startLoop();
    this.startWatch();
    this.cb.onRequestPreload();
  }

  // 真的播不了：歌被換過就改播新的那首，否則停下來讓畫面顯示重試
  async settleFailure(track, outcome, seq, { resumeAt = 0, onFailure } = {}) {
    if (outcome === 'gone') {
      const swap = await this.cb.onTrackGone?.(track);
      if (seq !== this.playSeq) return;
      if (swap) {
        await this.playTrack(swap, { crossfade: false, startAt: resumeAt, onFailure });
        return;
      }
    }
    this.wantPlaying = false;
    if (this.useIosWebAudio) {
      this.stopIosPlayback(false);
      this.iosPausedTrack = track;
      this.iosPausedOffset = Math.max(0, resumeAt || 0);
      this.iosPausedDur = track.duration || 0;
    } else {
      this.activeAudio.pause();
    }
    this.setLink(outcome === 'not-allowed' ? 'blocked' : outcome === 'gone' ? 'gone' : 'failed');
    this.cb.onPlayState();
    if (outcome !== 'not-allowed') onFailure?.();
  }

  // 每秒看一次：該播卻停在同一秒、又一直沒有新資料，就當作斷線重新接
  startWatch() {
    this.watchPos = -1;
    if (this.watchTimer) return;
    this.watchTimer = setInterval(() => {
      if (!this.wantPlaying || this.useIosWebAudio || this.mvTrack) {
        clearInterval(this.watchTimer);
        this.watchTimer = 0;
        return;
      }
      const i = this.activeIdx;
      const a = this.decks[i];
      if (this.isRecovering || a.paused || a.ended) return;
      if (a.currentTime !== this.watchPos || a.readyState >= 3) {
        this.watchPos = a.currentTime;
        this.quietSec[i] = 0;
        return;
      }
      if (this.ctx && this.ctx.state !== 'running') return;
      if (++this.quietSec[i] >= MIDWAY_QUIET_SEC) this.recoverMidway();
    }, 1000);
  }

  // 解析實際播放來源（若背景已預載 Blob 則零延遲直接用記憶體 Blob；iOS 一律直連原生串流）
  playableUrlFor(track) {
    if (!track) return '';
    if (track.isLocal || IS_IOS) return track.streamUrl;
    return this.blobCache.get(track.id) || track.streamUrl;
  }

  // 背景預載下一首歌到閒置軌道，消除雲端串流換歌延遲
  async preloadNext(track) {
    if (track && this.mvOn && !this.mvAway && this.cb.findMv?.(track)?.length) return; // 下一首會播影片，不用先抓音檔
    if (!track) {
      this.preloadAbort?.abort();
      this.preloadedTrackId = '';
      this.preloadStatus = 'idle';
      this.cb.onPreloadChange();
      return;
    }
    // iOS 鎖屏省流模式走原生單軌串流，不做整首預抓；亮屏混音模式則預先解碼下一首並寫入硬體混音排程
    if (IS_IOS) {
      if (!this.useIosWebAudio) {
        this.preloadedTrackId = track.id;
        this.preloadStatus = 'idle';
        this.cb.onPreloadChange();
        return;
      }
      if (this.preloadedTrackId === track.id && this.preloadStatus === 'ready') {
        const cached = this.iosBuffers.get(track.id);
        if (cached) {
          if (this.iosActive && !this.iosScheduled && this.prefs.crossfade) {
            this.scheduleIosAutoNext(track, cached);
          }
          return;
        }
        // 快取已被記憶體回收時，往下重新解碼
      }
      if (this.preloadedTrackId === track.id && this.preloadStatus === 'loading') return;
      if (Date.now() < this.iosRetryAfter) return;
      this.preloadAbort?.abort();
      const ac = new AbortController();
      this.preloadAbort = ac;
      this.preloadedTrackId = track.id;
      this.preloadStatus = 'loading';
      this.cb.onPreloadChange();
      const buf = await this.decodeIosBuffer(track, ac.signal);
      if (ac.signal.aborted || !this.useIosWebAudio) return;
      if (!buf) {
        // 失敗時清空 preloadedTrackId 並設 6 秒冷卻，讓之後還有機會自動重試補排混音
        this.preloadedTrackId = '';
        this.preloadStatus = 'idle';
        this.iosRetryAfter = Date.now() + 6000;
        this.cb.onPreloadChange();
        return;
      }
      this.iosRetryAfter = 0;
      this.preloadStatus = 'ready';
      this.cb.onPreloadChange();
      if (this.iosActive && this.prefs.crossfade) {
        this.scheduleIosAutoNext(track, buf);
      }
      return;
    }
    if (this.preloadedTrackId === track.id) return;

    this.preloadAbort?.abort();
    const ac = new AbortController();
    this.preloadAbort = ac;
    this.preloadedTrackId = track.id;
    this.preloadStatus = 'loading';
    this.cb.onPreloadChange();

    let srcUrl = this.playableUrlFor(track);
    let fetchedBlob = null;
    const generation = this.authGeneration;
    if (!track.isLocal && !this.blobCache.has(track.id) && (!track.size || track.size <= MAX_PRELOAD_BYTES)) {
      try {
        const res = await fetch(track.streamUrl, { signal: ac.signal });
        if (this.handleStreamStatus(res.status, generation, ac.signal)) return;
        if (res.ok) {
          fetchedBlob = await res.blob();
          if (ac.signal.aborted) return;
          srcUrl = this.rememberBlob(track, fetchedBlob);
        }
      } catch {
        if (ac.signal.aborted) return;
      }
    }

    if (ac.signal.aborted) return;
    if (this.mixing) {
      this.preloadedTrackId = '';
      this.preloadStatus = 'idle';
      return;
    }
    const deckIndex = this.standByIdx;
    const standby = this.decks[deckIndex];
    this.deckTracks[deckIndex] = track;
    const ready = await new Promise((resolve) => {
      const finish = (result) => {
        clearTimeout(timer);
        standby.removeEventListener('canplay', onReady);
        standby.removeEventListener('error', onError);
        ac.signal.removeEventListener('abort', onError);
        resolve(result);
      };
      const onReady = () => finish(true);
      const onError = () => finish(false);
      const timer = setTimeout(onError, 15000);
      standby.addEventListener('canplay', onReady);
      standby.addEventListener('error', onError);
      ac.signal.addEventListener('abort', onError);
      if (!this.sameSrc(standby, srcUrl)) {
        standby.src = srcUrl;
        standby.load();
      } else if (standby.error || standby.readyState >= 3) {
        finish(!standby.error);
      }
    });
    if (ac.signal.aborted || this.preloadedTrackId !== track.id) return;
    const stillPrepared = deckIndex === this.standByIdx && this.sameSrc(standby, srcUrl);
    this.preloadStatus = ready && stillPrepared ? 'ready' : 'failed';
    this.cb.onPreloadChange();
    if (this.preloadStatus === 'ready') this.analyzeTrack(track, fetchedBlob);
  }

  // 立即播放某首歌（支援 DJ 級變速不變調對拍混音、跳過前奏空白與響度平衡）
  async playTrack(track, { crossfade = false, manual = false, durationSec = null, allowSameTrack = false, startAt: resumeAt = 0, onFailure } = {}) {
    if (!track) return;
    if (this.mvOn && !this.mvAway && this.playMv(track, this.cb.findMv?.(track) || [], resumeAt)) return;
    this.leaveMv();
    const seq = ++this.playSeq;
    this.wantPlaying = true;
    this.setLink('');
    if (this.mvOn) crossfade = false;
    if (this.useIosWebAudio) {
      return this.playIosTrack(track, { crossfade, manual, durationSec, startOffset: resumeAt || null, seq, onFailure });
    }
    this.ensureGraph();
    this.silenceStart = 0;
    this.pendingSeekSec = 0;
    this.restoredDuration = 0;

    const canMix = !IS_IOS && this.deckGains && crossfade && this.isPlaying && !this.recovering && !this.activeAudio.error && this.currentTrack && (allowSameTrack || this.currentTrack.id !== track.id) && !this.mixing;
    const fromInfo = this.getAnalysis(this.currentTrack?.id);
    const toInfo = this.getAnalysis(track.id);

    if (!canMix) {
      this.cancelMix();
      const oldSb = this.standByAudio;
      oldSb.pause();
      try { oldSb.currentTime = 0; } catch { /* 略過 */ }
      oldSb.playbackRate = 1;
      const idx = this.activeIdx;
      const a = this.decks[idx];
      this.deckTracks[idx] = track;
      const url = this.playableUrlFor(track);
      const changed = this.loadDeckSrc(a, url);
      a.playbackRate = 1;
      // 開啟跳過空白時，直接從有聲音的前奏點起播；iOS 換新 src 時不在未載完前硬設 currentTime 避免打斷播放
      const startAt = !IS_IOS && this.prefs.crossfade && toInfo?.introOffset ? toInfo.introOffset : 0;
      if (resumeAt > 1) {
        this.pendingSeekSec = resumeAt;
      } else if (startAt > 0) {
        try { a.currentTime = startAt; } catch { this.pendingSeekSec = startAt; }
      } else if (!changed) {
        try { a.currentTime = 0; } catch { /* 尚未可跳轉 */ }
      }
      this.setDeckGain(idx, toInfo?.gainNorm || 1);
      this.setDeckHighpass(idx, 10);
      this.setDeckGain(this.standByIdx, 0);
      this.setDeckHighpass(this.standByIdx, 10);
      this.cb.onTrackChanged(track);

      const outcome = await this.playWithRecovery(idx, track, seq);
      if (seq !== this.playSeq || outcome === 'aborted') return;
      if (outcome !== 'ok') {
        await this.settleFailure(track, outcome, seq, { onFailure });
        return;
      }
      this.startLoop();
      this.startWatch();
      // 延遲 2.2 秒再補分析當前曲目，把開頭頻寬優先讓給播放與下一首預載，跳預載更快
      setTimeout(() => { if (this.currentTrack?.id === track.id) this.analyzeTrack(track); }, 2200);
      return;
    }

    // ---------- 執行 DJ 級雙軌無縫對拍混音（Beatmatch + 等功率 + 低音平滑交換） ----------
    this.cancelMix();
    this.mixing = true;
    this.mixProgress = 0;
    const fromIdx = this.activeIdx;
    const toIdx = this.standByIdx;
    const fromAudio = this.decks[fromIdx];
    const toAudio = this.decks[toIdx];
    const url = this.playableUrlFor(track);

    const plan = computeBeatmatchPlan(fromInfo, toInfo, {
      baseCrossfadeSec: durationSec ?? this.prefs.crossfadeSec,
      currentTime: fromAudio.currentTime || 0,
      manual,
    });
    // 若剩餘時間比計畫混音短，自動貼齊剩餘時間避免上一首突然斷掉
    const remNow = Number.isFinite(fromAudio.duration) ? Math.max(0.8, fromAudio.duration - fromAudio.currentTime) : plan.fadeSec;
    const fadeDuration = Math.max(1.0, Math.min(plan.fadeSec, remNow));
    this.mixBeatmatched = plan.beatmatched;
    this.mixBpm = plan.matchedBpm;

    this.deckTracks[toIdx] = track;
    if (this.loadDeckSrc(toAudio, url)) {
      toAudio.load();
    }

    const startTargetSec = this.prefs.crossfade ? plan.toStartSec : 0;
    const beginMixNow = async () => {
      this.pendingBeatTimer = 0;
      if (seq !== this.playSeq || !this.mixing) return;
      try { toAudio.currentTime = startTargetSec; } catch { /* 尚未載完時略過 */ }
      toAudio.playbackRate = plan.beatmatched ? plan.startRate : 1;

      // 先輕柔收住新歌低音，交接中點平滑交換低音，鼓點完全不打架
      this.setDeckGain(toIdx, 0.0001);
      this.setDeckHighpass(toIdx, 320);
      this.setDeckHighpass(fromIdx, 10);

      // 新歌還在載入時上一首照樣播，超過半秒就先顯示載入中，讓人知道有按到
      this.showWaiting('loading');
      try {
        await this.startDeck(toIdx);
      } catch {
        if (seq !== this.playSeq) return;
        this.mixing = false;
        this.evictBlob(track.id);
        return this.playTrack(track, { crossfade: false, onFailure });
      }

      // 若等待 play() 期間使用者又按了下一首或暫停，立刻停止這條舊混音避免狀態錯亂
      if (seq !== this.playSeq || !this.mixing) {
        toAudio.pause();
        return;
      }
      this.clearWaiting();
      this.startWatch();

      // 立即把主視角切到新歌，讓介面無縫更新
      this.activeIdx = toIdx;
      this.cb.onTrackChanged(track);
      this.cb.onMixState(true, 0);
      this.analyzeTrack(track);

      const finish = () => {
        if (seq !== this.playSeq || this.finishDesktopMix !== finish) return;
        this.cancelMix();
        fromAudio.pause();
        try { fromAudio.currentTime = 0; } catch { /* 略過 */ }
        this.setDeckGain(toIdx, plan.toGainNorm);
        this.cb.onMixState(false, 0);
      };
      this.finishDesktopMix = finish;

      // 音量和濾波用音訊時鐘排程。背景分頁暫停繪圖時，淡入仍會完成。
      const start = this.ctx.currentTime;
      const remaining = Number.isFinite(fromAudio.duration) ? fromAudio.duration - fromAudio.currentTime : fadeDuration;
      const duration = Math.min(fadeDuration, remaining);
      if (duration < 0.04 || fromAudio.ended) {
        finish();
        this.startLoop();
        return;
      }
      scheduleParamRamp(this.deckGains[fromIdx].gain, buildEqualPowerCurve(false, plan.fromGainNorm), start, duration);
      scheduleParamRamp(this.deckGains[toIdx].gain, buildEqualPowerCurve(true, plan.toGainNorm), start, duration);
      const filterProgress = Array.from({ length: 32 }, (_, i) => i / 31);
      const outFilterValues = filterProgress.map((p) => p < 0.48 ? 10 + p * 70 : 200 + (p - 0.48) / 0.52 * 440);
      const inFilterValues = filterProgress.map((p) => p < 0.48 ? 320 - p * 100 : Math.max(10, 270 * ((1 - p) / 0.52) ** 2.2));
      scheduleParamRamp(this.deckFilters[fromIdx].frequency, outFilterValues, start, duration);
      scheduleParamRamp(this.deckFilters[toIdx].frequency, inFilterValues, start, duration);
      this.mixEndTimer = setTimeout(finish, duration * 1000);

      const step = () => {
        if (seq !== this.playSeq || this.finishDesktopMix !== finish) return;
        const p = Math.min(1, (this.ctx.currentTime - start) / duration);
        if (p >= 1 || fromAudio.ended) {
          finish();
          return;
        }
        this.mixProgress = p;
        if (plan.beatmatched) {
          const glide = p < 0.35 ? 0 : (p - 0.35) / 0.65;
          const eased = glide * glide * (3 - 2 * glide);
          toAudio.playbackRate = plan.startRate + (1 - plan.startRate) * eased;
        }
        this.cb.onMixState(true, p);
        this.mixTimer = requestAnimationFrame(step);
      };
      this.mixTimer = requestAnimationFrame(step);
      this.startLoop();
    };

    // 若對拍計算出距離下一個正拍還剩一點點（而且剩餘時間夠），等這幾百毫秒精準踩拍進歌！
    const waitMs = plan.beatmatched && plan.waitForBeatSec > 0.025 && remNow > plan.waitForBeatSec + 1.4
      ? Math.round(plan.waitForBeatSec * 1000)
      : 0;
    if (waitMs > 0) {
      this.pendingBeatTimer = setTimeout(beginMixNow, waitMs);
    } else {
      await beginMixNow();
    }
  }

  async togglePlay() {
    if (!this.currentTrack) return false;
    if (!this.isPlaying && this.mvMisplaced) {
      await this.switchMv();
      return this.isPlaying;
    }
    if (this.mvTrack) {
      this.setLink('');
      if (this.isPlaying) {
        this.wantPlaying = false;
        this.mvPlayer.pause();
      } else {
        this.wantPlaying = true;
        this.mvPlayer.play();
      }
      this.cb.onPlayState();
      return this.wantPlaying;
    }
    if (this.useIosWebAudio) {
      const seq = ++this.playSeq;
      this.setLink('');
      if (this.isPlaying) {
        const curPos = this.displayTime;
        const curTrack = this.currentTrack;
        const curDur = this.displayDuration;
        this.stopIosPlayback(false);
        this.iosPausedTrack = curTrack;
        this.iosPausedOffset = curPos;
        this.iosPausedDur = curDur;
        this.cb.onPlayState();
        return false;
      }
      await this.playIosTrack(this.currentTrack, {
        crossfade: false,
        startOffset: this.iosPausedOffset || 0,
        seq,
      });
      return this.isPlaying;
    }
    this.ensureGraph();
    const seq = ++this.playSeq;
    if (this.isPlaying) {
      this.wantPlaying = false;
      this.cancelMix();
      this.decks[0].pause();
      this.decks[1].pause();
      this.setLink('');
      this.cb.onPlayState(); // 重新連線的空檔音軌本來就停著，不會自己通知畫面
      return false;
    }
    this.wantPlaying = true;
    this.cancelMix();
    this.standByAudio.pause();
    const idx = this.activeIdx;
    const a = this.decks[idx];
    const track = this.currentTrack;
    const info = this.getAnalysis(track.id);
    this.setDeckGain(idx, info?.gainNorm || 1);
    this.setDeckHighpass(idx, 10);
    this.setDeckGain(this.standByIdx, 0);
    this.setDeckHighpass(this.standByIdx, 10);
    this.applyVolume();

    // 若音軌尚未載入（重開網頁待命）或處於錯誤狀態，主動載入乾淨串流，按一下播放就能直接接續不必 F5
    const hadError = Boolean(a.error || a.networkState === 3 || this.link === 'failed');
    this.setLink('');
    if (!a.getAttribute('src') || hadError) {
      if (a.currentTime > 1 && !this.pendingSeekSec) this.pendingSeekSec = a.currentTime;
      if (hadError) this.evictBlob(track.id);
      a.src = hadError ? this.freshStreamUrl(track) : this.playableUrlFor(track);
    } else if (this.pendingSeekSec > 0 && a.readyState >= 1 && Number.isFinite(a.duration) && a.duration > 2) {
      try { a.currentTime = Math.min(a.duration - 1, this.pendingSeekSec); } catch { /* 等 metadata */ }
      this.pendingSeekSec = 0;
    }

    const outcome = await this.playWithRecovery(idx, track, seq);
    if (seq !== this.playSeq || outcome === 'aborted') return false;
    if (outcome !== 'ok') {
      await this.settleFailure(track, outcome, seq, { resumeAt: this.pendingSeekSec });
      return false;
    }
    this.startLoop();
    this.startWatch();
    this.cb.onRequestPreload();
    setTimeout(() => { if (this.currentTrack?.id === track.id) this.analyzeTrack(track); }, 2200);
    return true;
  }

  seek(sec) {
    if (!this.currentTrack || !Number.isFinite(sec)) return;
    const dur = this.displayDuration;
    if (!Number.isFinite(dur) || dur <= 0) return;
    this.silenceStart = 0;
    const target = Math.max(0, Math.min(dur - 0.1, sec));
    if (this.mvTrack) {
      this.mvPlayer.seek(target);
      this.cb.onTimeUpdate();
      this.cb.onSeeked?.();
      return;
    }
    if (this.useIosWebAudio) {
      this.cancelIosScheduled();
      if (this.isPlaying) {
        const seq = ++this.playSeq;
        this.playIosTrack(this.currentTrack, { crossfade: false, startOffset: target, isSeek: true, seq });
      } else {
        this.iosPausedOffset = target;
      }
      this.cb.onTimeUpdate();
      this.cb.onSeeked?.();
      return;
    }
    if (this.activeAudio.readyState >= 1) {
      this.pendingSeekSec = 0;
      this.activeAudio.currentTime = target;
    } else {
      this.pendingSeekSec = target;
    }
    this.cb.onTimeUpdate();
    this.cb.onSeeked?.();
  }

  tryAutoCrossfade(now) {
    const dur = this.activeAudio.duration;
    const cur = this.activeAudio.currentTime;
    if (this.mvOn || IS_IOS || !this.deckGains || !this.isPlaying || !this.prefs.crossfade || this.mixing || !Number.isFinite(dur) || dur <= 8 || !this.cb.getNextTrack?.()) return;
    const rem = dur - cur;
    const cf = Math.min(this.prefs.crossfadeSec, dur * 0.42);
    const info = this.getAnalysis(this.currentTrack?.id);
    const smartOut = this.prefs.crossfade && info?.outroStart
      ? Math.min(dur - cf, Math.max(dur * 0.72, info.outroStart - Math.min(2, cf * 0.35)))
      : dur - cf;
    let shouldTrigger = cur >= smartOut && rem > 0.25;

    // 即時尾段靜音偵測：未分析的曲目也能提早銜接。
    if (!shouldTrigger && this.prefs.crossfade && cur > dur * 0.72 && rem <= cf + 14 && this.analyser && this.timeData) {
      this.analyser.getByteTimeDomainData(this.timeData);
      let sum = 0;
      for (const sample of this.timeData) sum += ((sample - 128) / 128) ** 2;
      if (Math.sqrt(sum / this.timeData.length) < 0.015) {
        if (!this.silenceStart) this.silenceStart = now;
        shouldTrigger = now - this.silenceStart > 750;
      } else {
        this.silenceStart = 0;
      }
    }
    if (shouldTrigger) this.cb.onAutoCrossfade(Math.min(cf, Math.max(1.2, rem)));
  }

  // 主迴圈：更新進度、自動預載下一首、偵測自動混音時機與結尾靜音、驅動頻譜
  startLoop() {
    if (this.tickRaf) return;
    const loop = (now) => {
      if (this.useIosWebAudio) {
        const playing = Boolean(this.iosActive);
        const nowCtx = this.iosCtx?.currentTime || 0;
        // 檢查硬體排程好的下一首是否已開始交疊，立刻把畫面與歌單推進到下一首
        if (this.iosScheduled && !this.iosScheduled.promoted && nowCtx >= this.iosScheduled.mixStartCtx) {
          this.promoteIosScheduled();
        }
        if (this.mixing && this.iosMixFadeSec > 0) {
          const p = Math.min(1, Math.max(0, (nowCtx - this.iosMixStartCtx) / this.iosMixFadeSec));
          this.mixProgress = p;
          this.cb.onMixState(true, p);
          if (p >= 1) {
            this.stopIosSlot(this.iosFadingOut);
            this.iosFadingOut = null;
            this.mixing = false;
            this.mixBeatmatched = false;
            this.mixBpm = 0;
            this.mixProgress = 0;
            this.cb.onMixState(false, 0);
          }
        }
        this.cb.onTimeUpdate();
        if (playing && !this.mixing && !this.iosScheduled) {
          const cur = this.displayTime;
          const dur = this.displayDuration;
          if (dur > 0 && (cur > 2 || dur - cur < 35)) {
            this.cb.onRequestPreload();
          }
        }
        if (this.iosAnalyser && this.iosFreqData) {
          this.iosAnalyser.getByteFrequencyData(this.iosFreqData);
          this.cb.onSpectrum(this.iosFreqData, playing, this.iosCtx.sampleRate);
        }
        if (playing || this.mixing) {
          this.tickRaf = requestAnimationFrame(loop);
        } else {
          this.tickRaf = 0;
        }
        return;
      }

      const a = this.activeAudio;
      const playing = !a.paused && !a.ended;
      this.cb.onTimeUpdate();

      if (playing && Number.isFinite(a.duration) && a.duration > 0) {
        const cur = a.currentTime;
        const dur = a.duration;
        const rem = dur - cur;

        // 播過 2.5 秒後或剩不到 30 秒時，確保下一首歌已在背景預載
        if (!this.mixing && (cur > 2.5 || rem < 30)) {
          this.cb.onRequestPreload();
        }

        this.tryAutoCrossfade(now);
      }

      if (this.analyser && this.freqData) {
        this.analyser.getByteFrequencyData(this.freqData);
        this.cb.onSpectrum(this.freqData, playing, this.ctx.sampleRate);
      }

      if (playing || this.mixing) {
        this.tickRaf = requestAnimationFrame(loop);
      } else {
        this.tickRaf = 0;
      }
    };
    this.tickRaf = requestAnimationFrame(loop);
  }

  stopAllAndClear() {
    this.mvOn = false;
    this.leaveMv();
    this.mvPlayer?.destroy();
    this.mvPlayer = null;
    ++this.playSeq;
    ++this.authGeneration;
    this.authProbe = null;
    this.wantPlaying = false;
    this.recovering = null;
    this.setLink('');
    this.cancelMix();
    this.stopIosPlayback(true);
    if (this.iosKeepAliveUrl) {
      try { URL.revokeObjectURL(this.iosKeepAliveUrl); } catch { /* 略過 */ }
      this.iosKeepAliveUrl = '';
      this.iosKeepAlive = null;
    }
    this.preloadAbort?.abort();
    if (this.tickRaf) {
      cancelAnimationFrame(this.tickRaf);
      this.tickRaf = 0;
    }
    for (const a of this.decks) {
      a.pause();
      a.removeAttribute('src');
      a.load();
    }
    for (const url of this.blobCache.values()) URL.revokeObjectURL(url);
    this.blobCache.clear();
    this.analysisCache.clear();
    this.analyzingIds.clear();
    this.pendingSeekSec = 0;
    this.restoredDuration = 0;
    this.deckTracks = [null, null];
    this.preloadedTrackId = '';
    this.preloadStatus = 'idle';
  }
}

// ---------- 主模組狀態與介面 ----------
let callbacks = { onCount: () => {}, onOpenMusic: () => {}, onAuthExpired: () => {}, onBackLayerChange: () => {} };
let libraryRequest = null;
let unlocked = false;
let activeTab = false;
let mounted = false;
let initialized = false;

let cloudState = { configured: false, provider: 'none', folderName: '/Music', region: 'auto', error: '', loading: false, lastSyncAt: '' };
let cloudTracks = [];
let cloudChangelog = [];
let localChangelog = [];
let localTracks = [];
let localUrls = [];
let folders = [];

let navView = 'all';       // 'all' | 'recent' | 'folder' | 'artists' | 'albums' | 'changelog'
let selectedFolder = '';
let selectedGroup = '';    // 點進特定歌手或專輯時
let searchQuery = '';
let sortBy = 'default';    // 'default' | 'title' | 'artist' | 'recent'

let sourceList = [];
let queue = [];
let queuePos = -1;
let ui = {};
let engine = null;
const mobileMq = window.matchMedia('(max-width: 720px)');
let mobileSheetOpen = false;

function setMobileSheet(open) {
  const next = Boolean(open) && mobileMq.matches && activeTab && unlocked;
  mobileSheetOpen = next;
  document.body.classList.toggle('mz-sheet-open', next);
  if (ui.right) ui.right.setAttribute('aria-hidden', mobileMq.matches && !next ? 'true' : 'false');
  syncMvAway();
  callbacks.onBackLayerChange?.();
}
mobileMq.addEventListener('change', () => {
  if (!mobileMq.matches && mobileSheetOpen) setMobileSheet(false);
  // 手機看 MV 轉成橫的再轉回直的：把「正在播放」打開，影片才不會不見
  if (mobileMq.matches && engine?.mvTrack) setMobileSheet(true);
  syncMvAway();
});

// 往下拖收合：拖超過面板四分之一、或往下快速一撥就收合，否則彈回去。
// 拖進度條、混音長度這類滑桿不算；左右滑不算；面板內容已往下捲時先讓它捲動。
const SHEET_CLOSE_RATIO = 0.25;
const SHEET_FLICK_SPEED = 0.6; // 每毫秒幾像素
function bindSheetSwipe(sheet, veil) {
  let drag = null;
  const reset = () => {
    sheet.classList.remove('mz-dragging');
    document.body.classList.remove('mz-sheet-dragging');
    sheet.style.removeProperty('transform');
    veil.style.removeProperty('opacity');
  };
  sheet.addEventListener('touchstart', (e) => {
    drag = null;
    if (!mobileSheetOpen || e.touches.length !== 1) return;
    if (e.target instanceof Element && e.target.closest('input[type="range"], .mz-prog')) return;
    const t = e.touches[0];
    drag = { x0: t.clientX, y0: t.clientY, active: false, d: 0, lastY: t.clientY, lastT: e.timeStamp, speed: 0 };
  }, { passive: true });
  sheet.addEventListener('touchmove', (e) => {
    if (!drag) return;
    const t = e.touches[0];
    const dx = t.clientX - drag.x0;
    const dy = t.clientY - drag.y0;
    if (!drag.active) {
      if (Math.abs(dx) > Math.abs(dy) || dy < 0 || sheet.scrollTop > 0) { drag = null; return; }
      if (dy < 2) return;
      drag.active = true;
      drag.y0 = t.clientY;
      sheet.classList.add('mz-dragging');
      document.body.classList.add('mz-sheet-dragging');
    }
    e.preventDefault();
    drag.d = Math.max(0, t.clientY - drag.y0);
    const dt = e.timeStamp - drag.lastT;
    if (dt > 0) drag.speed = (t.clientY - drag.lastY) / dt;
    drag.lastY = t.clientY;
    drag.lastT = e.timeStamp;
    sheet.style.transform = `translateY(${drag.d}px)`;
    veil.style.opacity = String(Math.max(0, 1 - drag.d / (sheet.offsetHeight || 1)));
  }, { passive: false });
  const finish = () => {
    const done = drag;
    drag = null;
    if (!done?.active) return;
    const close = done.d > sheet.offsetHeight * SHEET_CLOSE_RATIO || (done.speed > SHEET_FLICK_SPEED && done.d > 30);
    // 先拿掉拖曳狀態，動畫才會從手指放開的位置接著滑走或彈回
    reset();
    if (close) setMobileSheet(false);
  };
  sheet.addEventListener('touchend', finish);
  sheet.addEventListener('touchcancel', () => { drag = null; reset(); });
}

function fmtNowTw(now = Date.now()) {
  const d = new Date(now + 8 * 3600e3);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}/${p(d.getUTCMonth() + 1)}/${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
}

function allChangelog() {
  return [...cloudChangelog, ...localChangelog];
}

function pushLocalLog(label, addedTracks) {
  if (!addedTracks.length) return;
  localChangelog = [{
    id: 'local-log-' + Date.now(),
    type: 'local',
    label,
    at: fmtNowTw(),
    total: allTracks().length,
    totalSize: allTracks().reduce((s, t) => s + (t.size || 0), 0),
    addedCount: addedTracks.length,
    removedCount: 0,
    changedCount: 0,
    added: addedTracks.map((t) => ({ id: t.id, title: t.title, artist: t.artist, folder: t.folder, size: t.size, ext: t.ext })),
    removed: [],
    changed: [],
  }, ...localChangelog].slice(0, 15);
}

function allTracks() {
  return [...cloudTracks, ...localTracks];
}

const compareChinese = new Intl.Collator('zh-Hant').compare;
const compareTrackTitle = new Intl.Collator('zh-Hant', { numeric: true }).compare;

function compareFolders(a, b) {
  if (a === b) return 0;
  if (a === '未分類') return 1;
  if (b === '未分類') return -1;
  return compareChinese(a, b);
}

function compareCloudTracks(a, b) {
  if (a.folder !== b.folder) return compareFolders(a.folder, b.folder);
  if (a.trackNo && b.trackNo && a.trackNo !== b.trackNo) return a.trackNo - b.trackNo;
  return compareTrackTitle(a.title, b.title);
}

function visibleTracks() {
  let list = allTracks();
  if (navView === 'recent') list = list.filter((t) => isRecentNewTrack(t));
  else if (navView === 'folder' && selectedFolder) list = list.filter((t) => t.folder === selectedFolder);
  else if (navView === 'artists' && selectedGroup) list = list.filter((t) => t.artist === selectedGroup);
  else if (navView === 'albums' && selectedGroup) list = list.filter((t) => (t.album || '單曲 / 未分專輯') === selectedGroup);

  const q = searchQuery.trim().toLowerCase();
  if (q) {
    list = list.filter((t) =>
      t.title.toLowerCase().includes(q)
      || t.artist.toLowerCase().includes(q)
      || (t.album || '').toLowerCase().includes(q)
      || (t.folder || '').toLowerCase().includes(q)
      || t.name.toLowerCase().includes(q));
  }

  if (navView === 'recent' && sortBy === 'default') {
    return [...list].sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0) || compareChinese(a.title, b.title));
  }
  if (sortBy === 'title') return [...list].sort((a, b) => compareTrackTitle(a.title, b.title));
  if (sortBy === 'artist') return [...list].sort((a, b) => compareChinese(a.artist, b.artist) || compareChinese(a.title, b.title));
  if (sortBy === 'recent') return [...list].sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0) || (b.modified || '').localeCompare(a.modified || ''));
  return list;
}

function rebuildFolders() {
  const map = new Map();
  for (const t of allTracks()) {
    const f = t.folder || '未分類';
    map.set(f, (map.get(f) || 0) + 1);
  }
  folders = [...map.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => compareFolders(a.name, b.name));
}

// 重新建構播放順序：開隨機時用「真隨機洗牌袋」（整輪不重複、防同歌手連莊、近期聽過往後排）
function rebuildQueueOrder({ keepCurrent = true, reshuffleAll = false } = {}) {
  if (!sourceList.length) {
    queue = [];
    queuePos = -1;
    return;
  }
  const curId = keepCurrent ? (engine.currentTrack?.id || queue[queuePos]?.id || '') : '';
  if (engine.prefs.shuffle) {
    queue = buildSmartShuffleOrder(sourceList, {
      currentId: reshuffleAll ? '' : curId,
      recentIds: readRecentIds(),
    });
    queuePos = curId && !reshuffleAll ? queue.findIndex((t) => t.id === curId) : 0;
  } else {
    queue = [...sourceList];
    queuePos = curId ? queue.findIndex((t) => t.id === curId) : 0;
  }
  // 佇列順序更新後，背景立即改預載新的下一首（iPhone 混音模式同步重排硬體時鐘）
  const next = peekNextTrack();
  if (engine.useIosWebAudio) engine.cancelIosScheduled();
  if (next && engine.currentTrack && next.id !== engine.preloadedTrackId) {
    engine.preloadNext(next);
  } else if (next && engine.useIosWebAudio) {
    engine.rescheduleIosNext();
  }
}

function currentTrackIsQueued() {
  return Boolean(queue[queuePos] && queue[queuePos].id === engine.currentTrack?.id);
}

// 歌在雲端重新上傳會換編號：用資料夾、歌名、歌手認回同一首
const songKey = (track) => [track.folder, track.title, track.artist].map((v) => String(v || '').trim().toLowerCase()).join('|');
function findSameSong(track) {
  const key = songKey(track);
  return allTracks().find((t) => t.id === track.id) ? null : allTracks().find((t) => !t.isLocal && songKey(t) === key) || null;
}

function syncQueueWithLibrary() {
  if (!sourceList.length && !queue.length) return;
  const previousNext = peekNextTrack()?.id;
  const tracksById = new Map(allTracks().map((track) => [track.id, track]));
  const known = new Set([...sourceList, ...queue].map((track) => track.id));
  const songs = new Map(allTracks().filter((track) => !track.isLocal && !known.has(track.id)).map((track) => [songKey(track), track]));
  const current = (track) => tracksById.get(track.id) || songs.get(songKey(track));
  sourceList = sourceList.map(current).filter(Boolean);
  const previousPosition = queuePos;
  queuePos = queue.slice(0, previousPosition + 1).filter(current).length - 1;
  queue = queue.map(current).filter(Boolean);
  const next = peekNextTrack();
  if (next?.id !== previousNext) {
    if (engine.useIosWebAudio) engine.cancelIosScheduled();
    if (engine.isPlaying || engine.preloadedTrackId) engine.preloadNext(next);
  }
  saveResumeProgress(true);
}

function peekNextTrack() {
  if (!queue.length) return null;
  if (engine.prefs.repeat === 'one' && currentTrackIsQueued()) return queue[queuePos];
  if (queuePos + 1 < queue.length) return queue[queuePos + 1];
  if (engine.prefs.repeat === 'all') return queue[0];
  return null;
}

async function playFromList(list, startIndex, { crossfade = null, forceShuffle = false } = {}) {
  if (!list.length) return;
  sourceList = [...list];
  if (forceShuffle) {
    engine.updatePref({ shuffle: true });
    queue = buildSmartShuffleOrder(sourceList, { recentIds: readRecentIds() });
    queuePos = 0;
  } else {
    const picked = list[Math.max(0, Math.min(list.length - 1, startIndex))];
    if (engine.prefs.shuffle) {
      queue = buildSmartShuffleOrder(sourceList, { currentId: picked.id, recentIds: readRecentIds() });
      queuePos = 0;
    } else {
      queue = [...sourceList];
      queuePos = Math.max(0, Math.min(queue.length - 1, startIndex));
    }
  }
  const doMix = crossfade ?? (engine.prefs.crossfade && engine.isPlaying);
  await engine.playTrack(queue[queuePos], { crossfade: doMix, manual: true });
}

async function playNext({ auto = false, manualMix = false, durationSec = null, skipped = new Set() } = {}) {
  if (!queue.length) return;
  const play = (track, options) => {
    if (!auto) return engine.playTrack(track, options);
    if (!track || skipped.has(track.id)) return;
    return engine.playTrack(track, {
      ...options,
      onFailure: () => {
        skipped.add(track.id);
        if (skipped.size <= MAX_AUTO_SKIPS) playNext({ auto: true, durationSec: 0, skipped });
      },
    });
  };
  if (auto && engine.prefs.repeat === 'one' && !skipped.size && currentTrackIsQueued()) {
    await play(queue[queuePos], {
      crossfade: engine.prefs.crossfade,
      durationSec: durationSec ?? engine.prefs.crossfadeSec,
      allowSameTrack: true,
    });
    return;
  }
  if (queuePos + 1 < queue.length) {
    queuePos++;
  } else if (engine.prefs.repeat === 'all') {
    // 隨機模式播完一整輪：自動重新洗出全新一輪，且避免剛結束那首馬上重播或同歌手連莊！
    if (engine.prefs.shuffle && sourceList.length > 1) {
      const lastId = queue[queuePos]?.id || '';
      const lastArtist = (queue[queuePos]?.artist || '').toLowerCase();
      const freshBag = buildSmartShuffleOrder(sourceList, { recentIds: [lastId, ...readRecentIds()] });
      if (freshBag.length > 1 && (freshBag[0].id === lastId || (freshBag[0].artist || '').toLowerCase() === lastArtist)) {
        const swapIdx = freshBag.findIndex((t, idx) => idx > 0 && t.id !== lastId && (t.artist || '').toLowerCase() !== lastArtist);
        if (swapIdx > 0) [freshBag[0], freshBag[swapIdx]] = [freshBag[swapIdx], freshBag[0]];
      }
      queue = freshBag;
    }
    queuePos = 0;
  } else {
    return;
  }
  const doMix = auto ? engine.prefs.crossfade : (manualMix || (engine.prefs.crossfade && engine.isPlaying));
  const dur = durationSec ?? (manualMix ? Math.min(2.8, Math.max(1.6, engine.prefs.crossfadeSec)) : (auto ? engine.prefs.crossfadeSec : Math.min(2.2, engine.prefs.crossfadeSec)));
  await play(queue[queuePos], { crossfade: doMix, manual: !auto, durationSec: dur, allowSameTrack: auto && queue.length === 1 });
}

async function playPrev() {
  if (!queue.length) return;
  if (engine.displayTime > 3) {
    engine.seek(0);
    return;
  }
  const previous = queuePos - (currentTrackIsQueued() ? 1 : 0);
  const prevIdx = previous >= 0 ? previous : (engine.prefs.repeat === 'all' ? queue.length - 1 : 0);
  queuePos = prevIdx;
  await engine.playTrack(queue[queuePos], { crossfade: engine.prefs.crossfade && engine.isPlaying, manual: true });
}

// iPhone 亮屏混音模式：硬體時鐘自動切到下一首時，同步推進待播清單與畫面
function handleIosAutoPromoted(track) {
  if (!track || !queue.length) return;
  if (engine.prefs.repeat !== 'one') {
    if (queuePos + 1 < queue.length && queue[queuePos + 1]?.id === track.id) {
      queuePos++;
    } else if (engine.prefs.repeat === 'all' && queue[0]?.id === track.id) {
      // 隨機模式播完一整輪自動接續下一輪時，重新洗出全新不重複順序（讓剛接上的這首排第一）
      if (engine.prefs.shuffle && sourceList.length > 1) {
        queue = buildSmartShuffleOrder(sourceList, { currentId: track.id, recentIds: readRecentIds() });
      }
      queuePos = 0;
    } else {
      const found = queue.findIndex((x) => x.id === track.id);
      if (found >= 0) queuePos = found;
    }
  }
  if (cloudState.playError) {
    cloudState.playError = '';
    renderStatusCard();
  }
  pushRecentId(track.id);
  saveResumeProgress(true, true);
  updateMediaSession(track);
  syncPlayingRowHighlight();
  renderRightPanel();
  updateNowPlayingUI();
  const next = peekNextTrack();
  if (next && next.id !== engine.preloadedTrackId) engine.preloadNext(next);
}

function syncIosModeUI() {
  if (!IS_IOS || !engine) return;
  const isMix = engine.prefs.iosMode === 'automix';
  document.body.classList.add('is-ios');
  document.body.classList.toggle('ios-automix', isMix);
  document.body.classList.toggle('ios-lockscreen', !isMix);
  if (!mounted) return;
  for (const bar of (ui.iosModeBars || [])) {
    bar.lockBtn.classList.toggle('active', !isMix);
    bar.mixBtn.classList.toggle('active', isMix);
    if (bar.hint) {
      bar.hint.textContent = isMix
        ? '亮屏自動混音中・請保持螢幕開啟使用（要鎖屏放口袋請切左側）'
        : '單軌直通・關螢幕放口袋不斷線，最省電省流量';
    }
  }
  renderMixBox();
  renderRightPanel();
  updateNowPlayingUI();
  updateTimeUI();
}

function makeIosModeSwitch({ withHint = false } = {}) {
  const wrap = el('div', 'mz-ios-mode' + (withHint ? ' in-sheet' : ' in-side'));
  const seg = el('div', 'mz-mode-seg');
  const lockBtn = el('button', 'mz-mode-btn', '🔒 鎖屏省流');
  lockBtn.type = 'button';
  lockBtn.onclick = () => engine.setIosMode('lockscreen');
  const mixBtn = el('button', 'mz-mode-btn', '🎧 亮屏混音');
  mixBtn.type = 'button';
  mixBtn.onclick = () => engine.setIosMode('automix');
  seg.append(lockBtn, mixBtn);
  wrap.append(seg);
  let hint = null;
  if (withHint) {
    hint = el('p', 'mz-mode-hint', '');
    wrap.append(hint);
  }
  return { wrap, lockBtn, mixBtn, hint };
}

function updateMediaSession(track) {
  if (!('mediaSession' in navigator) || !track) return;
  try {
    navigator.mediaSession.metadata = new MediaMetadata({
      title: track.title,
      artist: track.artist,
      album: track.album || track.folder || '新配方的音樂區',
      artwork: track.coverUrl ? [{ src: track.coverUrl, sizes: '300x300', type: 'image/jpeg' }] : [],
    });
    navigator.mediaSession.setActionHandler('play', () => { if (!engine.isPlaying) engine.togglePlay(); });
    navigator.mediaSession.setActionHandler('pause', () => { if (engine.isPlaying) engine.togglePlay(); });
    navigator.mediaSession.setActionHandler('previoustrack', () => playPrev());
    navigator.mediaSession.setActionHandler('nexttrack', () => playNext({ auto: false }));
    navigator.mediaSession.setActionHandler('seekto', (d) => { if (d.seekTime != null) engine.seek(d.seekTime); });
    updateMediaSessionState();
  } catch { /* 部分環境不支援 MediaMetadata */ }
}

let lastPosSyncMs = 0;
function updateMediaSessionState(force = false) {
  if (!('mediaSession' in navigator) || !engine?.currentTrack) return;
  try {
    navigator.mediaSession.playbackState = engine.isPlaying ? 'playing' : 'paused';
    const now = Date.now();
    if (!force && now - lastPosSyncMs < 1000) return;
    const dur = engine.displayDuration;
    if (navigator.mediaSession.setPositionState && Number.isFinite(dur) && dur > 0) {
      lastPosSyncMs = now;
      const pos = Math.max(0, Math.min(dur, engine.displayTime || 0));
      navigator.mediaSession.setPositionState({ duration: dur, playbackRate: 1, position: pos });
    }
  } catch { /* 部分環境不支援 setPositionState */ }
}

let lastResumeSaveMs = 0;
let resumeApplied = false;
const resumeOwner = crypto.randomUUID?.() || Math.random().toString(36).slice(2);

function saveResumeProgress(force = false, claim = false) {
  if (!unlocked || !engine) return;
  const now = Date.now();
  if (!force && now - lastResumeSaveMs < 2500) return;
  const t = engine.currentTrack;
  // 僅記憶可跨次重播的歌曲（雲端歌或內建示範曲，略過重開後會失效的本機暫時檔案）
  if (!t || (t.isLocal && !String(t.id).startsWith('demo-'))) return;
  if (!claim && readResumeState()?.owner !== resumeOwner) return;
  lastResumeSaveMs = now;
  const cur = engine.displayTime;
  const dur = engine.displayDuration;
  writeResumeState({
    owner: resumeOwner,
    trackId: t.id,
    time: Number((cur || 0).toFixed(1)),
    duration: Number((dur || 0).toFixed(1)),
    navView,
    selectedFolder,
    selectedGroup,
    queueIds: queue.map((x) => x.id),
    sourceIds: sourceList.map((x) => x.id),
    savedAt: now,
  });
}

function tryRestoreResume() {
  if (resumeApplied || engine?.currentTrack) return;
  const saved = readResumeState();
  if (!saved) return;
  const list = allTracks();
  if (!list.length) return;
  const byId = new Map(list.map((t) => [t.id, t]));

  // 先還原上次停留的資料夾或分類視圖
  if (saved.navView && ['all', 'recent', 'folder', 'artists', 'albums', 'changelog'].includes(saved.navView)) {
    if (saved.navView !== 'folder' || folders.some((f) => f.name === saved.selectedFolder)) {
      navView = saved.navView;
      selectedFolder = saved.selectedFolder || '';
      selectedGroup = saved.selectedGroup || '';
    }
  }

  const target = saved.trackId ? byId.get(saved.trackId) : null;
  if (!target) {
    resumeApplied = true;
    return;
  }

  resumeApplied = true;
  // 舊版最多保存 300 首。短清單完整保留，只有舊版可能截斷的清單才補接。
  const restoredQueue = Array.isArray(saved.queueIds)
    ? saved.queueIds.map((id) => byId.get(id)).filter(Boolean)
    : [];
  const baseList = visibleTracks();
  sourceList = baseList.some((x) => x.id === target.id) ? [...baseList] : [...list];
  if (restoredQueue.some((x) => x.id === target.id)) {
    queue = restoredQueue;
    if (Array.isArray(saved.sourceIds)) {
      sourceList = saved.sourceIds.map((id) => byId.get(id)).filter(Boolean);
      if (!sourceList.some((x) => x.id === target.id)) sourceList = [...queue];
    } else if (saved.queueIds.length < 300) {
      sourceList = [...queue];
    } else {
      const seen = new Set(queue.map((x) => x.id));
      const tail = sourceList.filter((x) => !seen.has(x.id));
      queue = [...queue, ...(engine.prefs.shuffle ? buildSmartShuffleOrder(tail, { recentIds: readRecentIds() }) : tail)];
    }
  } else {
    queue = [...sourceList];
  }
  queuePos = Math.max(0, queue.findIndex((x) => x.id === target.id));
  engine.restoreTrack(target, saved.time || 0, saved.duration || target.duration || 0);
}

// 取得雲端歌單（/api/music/library）
async function fetchCloudLibrary(refresh = false) {
  if (!unlocked || libraryRequest) return;
  const request = new AbortController();
  libraryRequest = request;
  const timeout = setTimeout(() => request.abort(), 25000);
  cloudState.loading = true;
  cloudState.error = '';
  renderStatusCard();

  try {
    const res = await fetch('/api/music/library' + (refresh ? '?refresh=1' : ''), { cache: 'no-store', signal: request.signal });
    const data = await res.json().catch(() => ({}));
    request.signal.throwIfAborted();
    if (res.status === 401) {
      callbacks.onAuthExpired();
      return;
    }
    if (!res.ok || typeof data.configured !== 'boolean') {
      cloudState.loading = false;
      cloudState.error = data.message || '暫時無法連線到 pCloud 雲端資料夾';
      renderAll();
      return;
    }
    const syncState = res.headers.get('X-Music-Sync-State');
    const checkedAt = Number(res.headers.get('X-Music-Checked-At'));
    const stale = syncState === 'failed' || Boolean(data.stale);
    cloudState = {
      configured: Boolean(data.configured),
      provider: data.provider || 'none',
      folderName: data.folderName || '/Music',
      region: data.region || 'auto',
      error: '',
      stale,
      notice: syncState === 'busy' ? '另一個分頁正在同步，先顯示上次的歌單。'
        : data.warning || (stale ? '這次同步未完成，目前顯示上次成功的歌單。' : ''),
      loading: false,
      lastSyncAt: checkedAt > 0 ? fmtNowTw(checkedAt) : data.lastSyncAt || '',
    };
    cloudTracks = Array.isArray(data.tracks) ? data.tracks.sort(compareCloudTracks) : [];
    cloudChangelog = Array.isArray(data.changelog) ? data.changelog : [];
    if (!stale && syncState !== 'busy') syncQueueWithLibrary();
  } catch {
    if (libraryRequest !== request) return;
    cloudState.loading = false;
    cloudState.error = request.signal.aborted
      ? '同步等候逾時，請稍後再按重新同步'
      : '網路連線中斷，請稍後再按重新同步';
  } finally {
    clearTimeout(timeout);
    if (libraryRequest === request) libraryRequest = null;
  }

  rebuildFolders();
  tryRestoreResume();
  callbacks.onCount(allTracks().length);
  renderAll();
}

// 本機試聽匯入（拖放或選檔，檔案僅存在瀏覽器記憶體供測試播放與混音）
function addLocalFiles(fileList) {
  const accepted = /\.(mp3|m4a|mp4|aac|flac|wav|ogg|opus|webm|aiff?)$/i;
  const added = [];
  for (const file of [...fileList]) {
    if (!accepted.test(file.name) && !file.type.startsWith('audio/')) continue;
    const url = URL.createObjectURL(file);
    localUrls.push(url);
    const base = file.name.replace(/\.[^.]+$/, '').replace(/^\d{1,3}\s*[.\-_]\s*/, '');
    const dash = base.indexOf(' - ');
    const artist = dash > 0 ? base.slice(0, dash).trim() : '本機試聽';
    const title = dash > 0 ? base.slice(dash + 3).trim() : base;
    const ext = (file.name.split('.').pop() || 'AUDIO').toUpperCase();
    added.push({
      id: 'local-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
      name: file.name,
      title,
      artist,
      album: '本機試聽清單',
      folder: '本機試聽',
      size: file.size,
      duration: 0,
      ext,
      mime: file.type || 'audio/mpeg',
      streamUrl: url,
      coverUrl: '',
      isLocal: true,
    });
  }
  if (!added.length) return;
  localTracks = [...localTracks, ...added];
  rebuildFolders();
  pushLocalLog('本機選歌試聽', added);
  callbacks.onCount(allTracks().length);
  navView = 'folder';
  selectedFolder = '本機試聽';
  renderAll();
  if (!engine.currentTrack) playFromList(added, 0);
}

// ---------- MV：哪首歌配哪支影片 ----------
const mvKey = (track) => `${String(track.title || '').trim().toLowerCase()}|${String(track.artist || '').trim().toLowerCase()}`;
let mvMap = {};             // 先配好的：歌名|歌手 → [影片編號…]
let mvMine = {};            // 自己換過的：影片編號，空字串＝這首不要 MV
let mvBroken = new Set();   // 這次打不開的影片（被下架、不給嵌入）
let mvAsked = new Set();    // 已經看過檔案標籤的歌
let mvView = null;          // 'mid'（中間歌單的位置）| 'big'（整頁）| 'side'（挑歌時縮到右邊）
let mvLoginOpened = false;
const MV_LOGIN_KEY = 'nf-music-yt-login';
const finePointer = window.matchMedia('(hover: hover) and (pointer: fine)');

function findMv(track) {
  if (!track || track.isLocal) return [];
  const key = mvKey(track);
  const ids = key in mvMine ? [mvMine[key]] : [mvMap[key] || []].flat();
  return ids.filter((id) => id && !mvBroken.has(id));
}

async function loadMvMap() {
  const read = (path) => fetch('/api/music/' + path).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const [map, mine] = await Promise.all([read('mv'), read('mv/mine')]);
  if (!unlocked) return;
  // 沒抓到就留著原本的
  if (map) mvMap = map;
  if (mine) mvMine = mine;
  updateMvUI();
}

// 按同步：歌單和 MV 清單一起更新，剛加的新歌才看得到 MV
function syncCloud() {
  fetchCloudLibrary(true);
  loadMvMap();
}

async function saveMv(track, id) {
  const key = mvKey(track);
  if (id === null) delete mvMine[key]; else mvMine[key] = id;
  updateMvUI();
  const res = await fetch('/api/music/mv', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key, id }),
  }).catch(() => null);
  return Boolean(res?.ok);
}

// 還沒配到影片的歌：下載來的檔案常把來源影片寫在標籤裡，播了一會兒（已經在暫存區）再看一眼
function learnMvFromFile(track) {
  if (!track || track.isLocal || mvAsked.has(track.id) || mvKey(track) in mvMine || mvMap[mvKey(track)]) return;
  setTimeout(async () => {
    if (!unlocked || mvAsked.has(track.id) || engine.mvTrack || engine.currentTrack?.id !== track.id || !engine.isPlaying) return;
    mvAsked.add(track.id);
    try {
      const res = await fetch(track.streamUrl, { headers: { Range: 'bytes=0-262143' } });
      const id = res.status === 206 ? videoIdInTags(await res.arrayBuffer()) : '';
      if (id && unlocked) saveMv(track, id);
    } catch { /* 下次播到再看 */ }
  }, 10000);
}

// ---------- MV：畫面 ----------
const mvCanShrink = () => window.innerWidth > 1040 && window.innerHeight >= 500;
const phoneOnSide = () => window.innerHeight < 500 && window.innerWidth > window.innerHeight; // 手機橫放

// 手機收起「正在播放」、手機平板鎖螢幕或切到別的 App：看不到影片。電腦切分頁不算，影片照放
function syncMvAway() {
  if (!engine || !unlocked) return;
  const left = away() || (document.visibilityState === 'hidden' && (IS_IOS || !finePointer.matches));
  engine.setMvAway(left || (mobileMq.matches && !mobileSheetOpen && !phoneOnSide()));
}

function openMv() {
  if (mobileMq.matches) setMobileSheet(true);
  engine.setMv(true);
}

function mvLayout() {
  if (!engine?.mvOn) return '';
  if (phoneOnSide()) return 'big';
  if (mobileMq.matches) return engine.mvTrack ? 'phone' : '';
  if (!mvCanShrink()) return 'big';
  return mvView || (finePointer.matches ? 'mid' : 'big');
}

function growMv() {
  const now = mvLayout();
  mvView = now === 'mid' ? 'big' : 'mid';
  updateMvUI();
}

// 看 MV 時點左邊的分類或資料夾：影片先縮到右邊，讓歌單出來
function showListBesideMv() {
  if (mvLayout() !== 'mid') return;
  mvView = 'side';
  updateMvUI();
}

function makeMvChip() {
  const b = el('button', 'mz-mix-chip mz-mv-chip');
  b.type = 'button';
  b.append(icon('ic-mv'), el('span', '', 'MV'));
  b.onclick = () => {
    const track = engine.currentTrack;
    if (engine.mvOn) engine.setMv(false);
    else if (!track || findMv(track).length) openMv();
    else openMvPicker(track);
  };
  return b;
}

function makeMvSwap(label) {
  const b = el('button', 'mz-mv-link', label);
  b.type = 'button';
  b.onclick = () => openMvPicker(engine.currentTrack);
  return b;
}

// 在這個瀏覽器登入 YouTube 之後，嵌入的影片才認得 Premium。回到這一頁時重新打開影片，讓它認人
function makeMvLogin() {
  const b = el('button', 'mz-mv-link mz-mv-login', '登入 YouTube');
  b.type = 'button';
  b.title = '用有 Premium 的帳號登入，影片就不放廣告';
  b.onclick = () => {
    mvLoginOpened = true;
    try { localStorage.setItem(MV_LOGIN_KEY, '1'); } catch { /* 無痕模式略過 */ }
    window.open(YT_LOGIN_URL, '_blank', 'noopener');
  };
  return b;
}

function afterMvLogin() {
  if (!mvLoginOpened || document.visibilityState !== 'visible') return;
  mvLoginOpened = false;
  if (engine.mvTrack) engine.mvPlayer.reopen();
  else engine.mvPlayer?.close(); // 影片正讓給音樂：接回來時重新打開
  updateMvUI();
}

function updateMvUI() {
  if (!mounted || !engine) return;
  const layout = mvLayout();
  const track = engine.currentTrack;
  const has = Boolean(engine.mvTrack || findMv(track).length);
  ui.root.dataset.mv = layout;
  document.documentElement.classList.toggle('mz-mv-big', layout === 'big' && activeTab);
  ui.root.classList.toggle('mv-on', engine.mvOn);
  ui.root.classList.toggle('mv-none', engine.mvOn && !engine.mvTrack);
  for (const chip of ui.mvChips) {
    chip.classList.toggle('on', engine.mvOn);
    chip.classList.toggle('none', Boolean(track) && !has);
    chip.lastChild.textContent = track && !has ? '沒有 MV' : 'MV';
    chip.setAttribute('aria-pressed', String(engine.mvOn));
  }
  let used = false;
  try { used = localStorage.getItem(MV_LOGIN_KEY) === '1'; } catch { /* 略過 */ }
  for (const b of ui.root.querySelectorAll('.mz-dock-vol .mz-mv-login, .mz-mv-links .mz-mv-login')) b.hidden = used && !mvLoginOpened;
  ui.mvGrow.replaceChildren(icon(layout === 'big' ? 'ic-shrink' : 'ic-grow'));
  callbacks.onBackLayerChange?.();
  ui.mvGrow.title = layout === 'big' ? '縮小（Esc）' : '放大';
  ui.mvGrow.setAttribute('aria-label', layout === 'big' ? '縮小影片' : '放大影片');
  ui.mvGrow.hidden = layout === 'big' && !mvCanShrink();
  if (track?.coverUrl) { if (ui.mvCoverImg.getAttribute('src') !== track.coverUrl) ui.mvCoverImg.src = track.coverUrl; } else ui.mvCoverImg.removeAttribute('src');
  if (layout === 'big') ui.root.style.setProperty('--mv-dock', ui.dock.offsetHeight + 'px');
}

// 換一支：列出找到的其他影片，也可以自己貼網址，或這首不要 MV
async function openMvPicker(track) {
  if (!track || track.isLocal) return;
  const key = mvKey(track);
  const dlg = el('dialog', 'gdlg mz-mv-dlg');
  dlg.setAttribute('aria-label', '換一支 MV');
  const close = el('button', 'gdlg-x', '×');
  close.type = 'button';
  close.setAttribute('aria-label', '關閉');
  close.onclick = () => dlg.close();
  dlg.onclose = () => dlg.remove();
  {
    let downOut = false;
    const out = (e) => {
      if (e.target !== dlg) return false;
      const r = dlg.getBoundingClientRect();
      return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
    };
    dlg.addEventListener('pointerdown', (e) => { downOut = e.button === 0 && out(e); });
    dlg.addEventListener('pointercancel', () => { downOut = false; });
    dlg.addEventListener('click', (e) => { const ok = downOut && out(e); downOut = false; if (ok) dlg.close(); });
  }
  const list = el('div', 'mz-mv-list');
  const note = el('p', 'gdlg-note', '找影片中…');
  const choose = async (id) => {
    dlg.close();
    mvBroken.delete(id);
    const startAt = engine.displayTime;
    const saving = saveMv(track, id);
    if (engine.currentTrack?.id === track.id) {
      if (!engine.mvOn && id) openMv();
      else if (engine.mvOn) engine.playTrack(track, { startAt }); // 接著原本的進度，不從頭
    }
    if (!await saving) engine.cb.onError('影片沒有存成功，下次要再選一次');
  };
  const paste = el('form', 'mz-mv-paste');
  const input = el('input', 'mz-search');
  input.type = 'text';
  input.placeholder = '貼上 YouTube 網址';
  input.setAttribute('aria-label', 'YouTube 網址');
  const ok = el('button', 'mz-mini-btn', '用這支');
  ok.type = 'submit';
  paste.append(input, ok);
  paste.onsubmit = (e) => {
    e.preventDefault();
    const id = videoIdOf(input.value);
    if (id) choose(id);
    else { note.hidden = false; note.textContent = '這不是 YouTube 影片的網址'; }
  };
  const foot = el('div', 'mz-mv-foot');
  const none = el('button', 'mz-mv-link', '這首不要 MV');
  none.type = 'button';
  none.onclick = () => choose('');
  foot.append(none, makeMvLogin());
  dlg.append(close, el('h2', '', track.title), list, note, paste, foot);
  ui.root.append(dlg);
  dlg.showModal();
  let shard = 0;
  for (let i = 0; i < key.length; i++) shard = (shard + key.charCodeAt(i)) % 16;
  const found = await fetch('/api/music/mv/alt-' + shard).then((r) => (r.ok ? r.json() : {})).catch(() => ({}));
  const rows = found[key] || [];
  const now = engine.mvTrack?.id === track.id ? engine.mvPlayer.id : findMv(track)[0];
  note.hidden = rows.length > 0;
  note.textContent = '沒有找到其他影片，可以自己貼網址';
  for (const [id, title, channel, dur] of rows) {
    const b = el('button', 'mz-q-item' + (id === now ? ' now' : ''));
    b.type = 'button';
    const info = el('span', 'mz-q-info');
    info.append(el('span', 'mz-q-title', title), el('span', 'mz-q-sub', [channel, dur ? fmtTime(dur) : ''].filter(Boolean).join(' · ')));
    b.append(info);
    if (id === now) b.append(el('span', 'mz-q-tag', '現在'));
    b.onclick = () => choose(id);
    list.append(b);
  }
}

function loadDemoTracks() {
  if (localTracks.some((t) => t.id === 'demo-1')) {
    navView = 'folder';
    selectedFolder = '混音試聽示範';
    renderAll();
    const list = visibleTracks();
    if (list.length) playFromList(list, 0);
    return;
  }
  const demos = buildDemoTracks();
  for (const d of demos) localUrls.push(d.streamUrl);
  localTracks = [...demos, ...localTracks];
  rebuildFolders();
  pushLocalLog('載入混音試聽示範', demos);
  callbacks.onCount(allTracks().length);
  navView = 'folder';
  selectedFolder = '混音試聽示範';
  renderAll();
  playFromList(demos, 0);
}

// 解鎖音樂區時才按需載入完整版思源黑體（Google Fonts 自動分塊只抓畫面上出現的字，不影響首頁速度）
let musicFontLoaded = false;
function ensureMusicFont() {
  if (musicFontLoaded) return;
  musicFontLoaded = true;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = 'https://fonts.googleapis.com/css2?family=Noto+Sans+TC:wght@400;500;700;900&display=swap';
  document.head.append(link);
}

// ---------- 手機迷你播放列：平常是小圈，點一下展開、拖得動 ----------
const MINI_POS_KEY = 'nf-mini-pos-v1';

function placeMiniFab(mini) {
  const pos = loadMiniPos();
  mini.style.setProperty('--fab-y', String(pos.y));
  mini.classList.toggle('fab-left', pos.side === 'left');
}

function loadMiniPos() {
  try {
    const p = JSON.parse(localStorage.getItem(MINI_POS_KEY) || 'null');
    if (p && Number.isFinite(p.y)) return { side: p.side === 'left' ? 'left' : 'right', y: Math.min(1, Math.max(0, p.y)) };
  } catch { /* 壞掉就用預設 */ }
  return { side: 'right', y: 0.7 };
}

function buildMiniFab(mini) {
  const fab = el('button', 'mp-fab');
  fab.type = 'button';
  fab.setAttribute('aria-label', '展開播放列，按住可以拖動');
  fab.append(icon('m-music'));
  placeMiniFab(mini);

  let drag = null; // { dx, dy, x0, y0, moved }
  let openedAt = 0;
  const open = () => { openedAt = Date.now(); mini.classList.add('open'); };
  fab.addEventListener('pointerdown', (e) => {
    if (e.button) return;
    const r = mini.getBoundingClientRect();
    drag = { dx: e.clientX - r.left, dy: e.clientY - r.top, x0: e.clientX, y0: e.clientY, moved: false };
    fab.setPointerCapture(e.pointerId);
  });
  fab.addEventListener('pointermove', (e) => {
    if (!drag) return;
    if (!drag.moved && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 8) return;
    drag.moved = true;
    mini.classList.add('dragging');
    const maxX = document.documentElement.clientWidth - mini.offsetWidth - 4;
    const maxY = window.innerHeight - mini.offsetHeight - 4;
    mini.style.left = `${Math.min(maxX, Math.max(4, e.clientX - drag.dx))}px`;
    mini.style.top = `${Math.min(maxY, Math.max(4, e.clientY - drag.dy))}px`;
  });
  const drop = () => {
    if (!drag) return;
    const moved = drag.moved;
    drag = null;
    if (!moved) return;
    openedAt = Date.now(); // 剛拖完的那一下不算點
    const r = mini.getBoundingClientRect();
    // 跟 CSS 的算法一致：上下各留安全距離，中間用比例記
    const cs = getComputedStyle(mini);
    const top = parseFloat(cs.getPropertyValue('scroll-margin-top')) || 12;
    const bottom = parseFloat(cs.getPropertyValue('scroll-margin-bottom')) || 12;
    const span = window.innerHeight - top - bottom - r.height;
    const y = span > 0 ? Math.min(1, Math.max(0, (r.top - top) / span)) : 0.7;
    const side = r.left + r.width / 2 < document.documentElement.clientWidth / 2 ? 'left' : 'right';
    try { localStorage.setItem(MINI_POS_KEY, JSON.stringify({ side, y: Math.round(y * 1000) / 1000 })); } catch { /* 無痕模式 */ }
    mini.classList.remove('dragging');
    mini.style.left = '';
    mini.style.top = '';
    mini.style.setProperty('--fab-y', String(y));
    mini.classList.toggle('fab-left', side === 'left');
  };
  fab.addEventListener('pointerup', () => {
    const tapped = drag && !drag.moved;
    drop();
    if (tapped) open(); // 有些手機手指放開後不會再送 click，所以在這裡就展開
  });
  fab.addEventListener('pointercancel', drop);
  fab.addEventListener('contextmenu', (e) => e.preventDefault());
  // 剛展開時，同一下點擊不可以再按到播放列上的按鈕
  mini._fabGuard?.abort();
  mini._fabGuard = new AbortController();
  mini.addEventListener('click', (e) => {
    if (Date.now() - openedAt < 400) { e.preventDefault(); e.stopPropagation(); }
  }, { capture: true, signal: mini._fabGuard.signal });
  fab.addEventListener('click', () => { if (Date.now() - openedAt > 400) open(); }); // 鍵盤操作
  return fab;
}

// 展開後點旁邊就縮回小圈
document.addEventListener('pointerdown', (e) => {
  const mini = document.getElementById('mini-player');
  if (mini?.classList.contains('open') && !mini.contains(e.target)) mini.classList.remove('open');
});

// ---------- 建立 DOM 骨架 ----------
function mountUI() {
  if (mounted) return;
  mounted = true;
  if (IS_IOS) document.body.classList.add('is-ios');
  ensureMusicFont();
  const root = document.getElementById('music-zone');
  const mini = document.getElementById('mini-player');
  if (!root || !mini) return;

  root.replaceChildren();

  // 主三欄工作台
  const grid = el('div', 'mz-grid');

  // --- 左欄：上方「資料夾歌單」，下方「分類與更新紀錄」（與手機橫向順序一致） ---
  const side = el('aside', 'mz-side');
  const sideTitle = el('div', 'mz-side-head');
  sideTitle.append(icon('m-music'), el('span', '', '我的音樂庫'));
  const folderHead = el('div', 'mz-subhead', '資料夾歌單');
  const folderList = el('div', 'mz-folders');
  const navSep = el('div', 'mz-nav-sep');
  const navList = el('div', 'mz-nav');
  const iosModeBars = [];
  let sideIosBar = null;
  if (IS_IOS) {
    sideIosBar = makeIosModeSwitch({ withHint: false });
    iosModeBars.push(sideIosBar);
  }
  const statusCard = el('div', 'mz-status');
  const fileInput = el('input', 'sr');
  fileInput.type = 'file';
  fileInput.accept = 'audio/*,.mp3,.m4a,.flac,.wav,.ogg,.opus,.aac';
  fileInput.multiple = true;
  fileInput.onchange = () => { if (fileInput.files?.length) addLocalFiles(fileInput.files); fileInput.value = ''; };

  side.append(sideTitle, folderHead, folderList, navSep, navList);
  if (sideIosBar) side.append(sideIosBar.wrap);
  side.append(statusCard, fileInput);

  // --- 中欄：曲目列表 ---
  const main = el('section', 'mz-main');
  const toolbar = el('div', 'mz-toolbar');
  const tbLeft = el('div', 'mz-tb-left');
  const tbTitleRow = el('div', 'mz-tb-trow');
  const listTitle = el('h2', 'mz-title', '全部歌曲');
  const mobileSyncBtn = el('button', 'mz-msync-btn');
  mobileSyncBtn.type = 'button';
  mobileSyncBtn.title = '重新同步雲端歌單';
  mobileSyncBtn.setAttribute('aria-label', '重新同步雲端歌單');
  mobileSyncBtn.append(icon('ic-sync'));
  mobileSyncBtn.onclick = syncCloud;
  tbTitleRow.append(listTitle, mobileSyncBtn);
  const listMeta = el('p', 'mz-meta', '0 首歌曲');
  tbLeft.append(tbTitleRow, listMeta);

  const tbActions = el('div', 'mz-tb-actions');
  const playAllBtn = el('button', 'mz-btn mz-btn-primary');
  playAllBtn.type = 'button';
  playAllBtn.title = '全部播放';
  playAllBtn.setAttribute('aria-label', '全部播放');
  playAllBtn.append(icon('ic-play'), el('span', '', '全部播放'));
  playAllBtn.onclick = () => {
    const list = visibleTracks();
    if (!list.length) return;
    if (engine.prefs.shuffle) engine.updatePref({ shuffle: false });
    playFromList(list, 0);
    updateControlButtons();
  };
  const shufAllBtn = el('button', 'mz-btn');
  shufAllBtn.type = 'button';
  shufAllBtn.title = '隨機播放';
  shufAllBtn.setAttribute('aria-label', '隨機播放');
  shufAllBtn.append(icon('ic-shuffle'), el('span', '', '隨機播放'));
  shufAllBtn.onclick = () => {
    const list = visibleTracks();
    if (!list.length) return;
    playFromList(list, 0, { forceShuffle: true });
    updateControlButtons();
  };
  tbActions.append(playAllBtn, shufAllBtn);
  toolbar.append(tbLeft, tbActions);

  const filterBar = el('div', 'mz-filter');
  const searchInput = el('input', 'mz-search');
  searchInput.type = 'search';
  searchInput.placeholder = '搜尋歌名、歌手、專輯或資料夾…';
  searchInput.setAttribute('aria-label', '搜尋音樂');
  let searchTimer = 0;
  searchInput.oninput = () => {
    searchQuery = searchInput.value;
    clearTimeout(searchTimer);
    if (!searchQuery.trim()) renderTrackList();
    else searchTimer = setTimeout(() => renderTrackList(), 120);
  };

  const sortSelect = el('select', 'mz-sort');
  sortSelect.setAttribute('aria-label', '排序方式');
  for (const [v, label] of [['default', '資料夾順序'], ['title', '依歌名'], ['artist', '依歌手'], ['recent', '最近加入']]) {
    const opt = el('option', '', label);
    opt.value = v;
    sortSelect.append(opt);
  }
  sortSelect.onchange = () => { sortBy = sortSelect.value; renderTrackList(); };
  filterBar.append(searchInput, sortSelect);

  const trackWrap = el('div', 'mz-list-wrap');
  trackWrap.addEventListener('scroll', () => scheduleListAids(true), { passive: true });

  // 長清單輔助：浮動「回到最上面」「正在播放」＋手機右邊快速捲動把手
  const listAids = el('div', 'mz-list-aids');
  listAids.hidden = true;
  const aidTop = el('button', 'mz-aid-btn');
  aidTop.type = 'button';
  aidTop.append(el('span', 'mz-aid-arrow', '↑'), el('span', '', '回到最上面'));
  aidTop.onclick = () => {
    if (mobileMq.matches) {
      window.scrollTo({ top: Math.max(0, root.getBoundingClientRect().top + window.scrollY - 10), behavior: 'smooth' });
    } else {
      trackWrap.scrollTo({ top: 0, behavior: 'smooth' });
    }
  };
  const aidNow = el('button', 'mz-aid-btn mz-aid-now');
  aidNow.type = 'button';
  aidNow.append(icon('m-music'), el('span', '', '正在播放'));
  aidNow.onclick = () => {
    const curId = engine.currentTrack?.id;
    const index = listCtl && curId ? listCtl.tracks.findIndex((t) => t.id === curId) : -1;
    if (index >= 0) jumpToIndex(index, { smooth: true, center: true });
  };
  listAids.append(aidTop, aidNow);
  const fs = el('div', 'mz-fs');
  const fsThumb = el('div', 'mz-fs-thumb');
  const fsBubble = el('div', 'mz-fs-bubble');
  fs.append(fsThumb, fsBubble);
  bindFastScroll(fs);
  main.append(toolbar, filterBar, trackWrap, listAids, fs);

  // 支援直接拖放電腦音樂檔進中欄試聽
  main.addEventListener('dragover', (e) => { e.preventDefault(); main.classList.add('drag-over'); });
  main.addEventListener('dragleave', () => main.classList.remove('drag-over'));
  main.addEventListener('drop', (e) => {
    e.preventDefault();
    main.classList.remove('drag-over');
    if (e.dataTransfer?.files?.length) addLocalFiles(e.dataTransfer.files);
  });

  // --- 右欄：正在播放 ＋ 自動混音 / 待播清單（手機版為點擊底部條滑出的大面板） ---
  const sheetVeil = el('div', 'mz-sheet-veil');
  sheetVeil.onclick = () => setMobileSheet(false);

  const right = el('aside', 'mz-right');

  const sheetHead = el('div', 'mz-sheet-head');
  const sheetTitle = el('span', 'mz-sheet-title', '正在播放');
  sheetHead.append(el('span', 'mz-sheet-grab'), sheetTitle);
  const sheetClose = el('button', 'mz-sheet-close', '×');
  sheetClose.type = 'button';
  sheetClose.setAttribute('aria-label', '收合播放畫面');
  sheetClose.onclick = () => setMobileSheet(false);
  const mBtnMv = makeMvChip();
  sheetHead.append(sheetClose, mBtnMv);

  // 手機「正在播放」：面板任何地方往下滑都能收合，面板跟著手指走（內容要先捲回最上面）
  bindSheetSwipe(right, sheetVeil);

  const nowCard = el('div', 'mz-now');
  const coverBox = el('div', 'mz-cover-box');
  const coverImg = el('img', 'mz-cover-img');
  coverImg.alt = '';
  coverImg.hidden = true;
  coverImg.onerror = () => { coverImg.hidden = true; vinyl.hidden = false; };
  const vinyl = el('div', 'mz-vinyl');
  vinyl.innerHTML = '<span class="mz-vinyl-ring"></span><span class="mz-vinyl-hole"></span>';
  coverBox.append(coverImg, vinyl);

  // 復古掌機 LCD 頻譜視窗
  const lcdBox = el('div', 'mz-lcd');
  const lcdTop = el('div', 'mz-lcd-top');
  const lcdDeck = el('span', 'mz-lcd-tag', 'DECK A');
  const lcdMix = el('span', 'mz-lcd-mix', 'AUTOMIX 待命');
  lcdTop.append(lcdDeck, lcdMix);
  const canvas = el('canvas', 'mz-spectrum');
  spec = makeSpec(canvas);
  lcdBox.append(lcdTop, canvas);

  const nowTitle = el('h3', 'mz-now-title', '尚未選擇歌曲');
  const nowArtist = el('p', 'mz-now-artist', '點選左側歌曲或載入混音試聽');
  const nowBadges = el('div', 'mz-now-badges');
  // 影片框固定放在這裡，大小和位置全靠樣式換（搬動嵌入框會重新載入、影片從頭開始）
  const mvStage = el('div', 'mz-mv');
  const mvCover = el('div', 'mz-mv-none');
  const mvCoverImg = el('img');
  mvCoverImg.alt = '';
  mvCover.append(mvCoverImg, el('p', '', '這首沒有 MV，播放音樂'));
  mvStage.append(mvCover);
  const mMvLinks = el('div', 'mz-mv-links');
  mMvLinks.append(makeMvSwap('不是這支？換一支'), makeMvLogin());
  nowCard.append(coverBox, mvStage, nowTitle, nowArtist, nowBadges, mMvLinks, lcdBox);

  // 手機版大面板專屬播放控制組（大進度條 ＋ 完整按鈕 ＋ 混音切歌，電腦版隱藏）
  const mCtrl = el('div', 'mz-mctrl');
  const mProgRow = el('div', 'mz-prog-row');
  const mTimeCur = el('span', 'mz-time', '0:00');
  const mProgBar = el('div', 'mz-prog');
  const mProgTrack = el('div', 'mz-prog-track');
  const mProgMixZone = el('div', 'mz-prog-mix');
  const mProgFill = el('div', 'mz-prog-fill');
  mProgTrack.append(mProgMixZone, mProgFill);
  const mProgRange = el('input', 'mz-prog-input');
  mProgRange.type = 'range';
  mProgRange.min = '0';
  mProgRange.max = '1000';
  mProgRange.value = '0';
  mProgRange.setAttribute('aria-label', '播放進度');
  mProgBar.append(mProgTrack, mProgRange);
  const mTimeDur = el('span', 'mz-time', '0:00');
  mProgRow.append(mTimeCur, mProgBar, mTimeDur);

  const mBtnRow = el('div', 'mz-mbtns');
  const mBtnShuffle = el('button', 'mz-icon-btn');
  mBtnShuffle.type = 'button';
  mBtnShuffle.setAttribute('aria-label', '隨機播放');
  mBtnShuffle.append(icon('ic-shuffle'));

  const mBtnPrev = el('button', 'mz-icon-btn');
  mBtnPrev.type = 'button';
  mBtnPrev.setAttribute('aria-label', '上一首');
  mBtnPrev.append(icon('ic-prev'));
  mBtnPrev.onclick = () => playPrev();

  const mBtnPlay = el('button', 'mz-play-btn');
  mBtnPlay.type = 'button';
  mBtnPlay.setAttribute('aria-label', '播放或暫停');
  mBtnPlay.append(icon('ic-play'));

  const mBtnNext = el('button', 'mz-icon-btn');
  mBtnNext.type = 'button';
  mBtnNext.setAttribute('aria-label', '下一首');
  mBtnNext.append(icon('ic-next'));
  mBtnNext.onclick = () => playNext({ auto: false });

  const mBtnRepeat = el('button', 'mz-icon-btn');
  mBtnRepeat.type = 'button';
  mBtnRepeat.setAttribute('aria-label', '循環模式');
  mBtnRepeat.append(icon('ic-repeat'), el('span', 'mz-rep-one', '1'));
  mBtnRow.append(mBtnShuffle, mBtnPrev, mBtnPlay, mBtnNext, mBtnRepeat);

  const mSubRow = el('div', 'mz-msub');
  const mBtnMix = el('button', 'mz-mix-chip');
  mBtnMix.type = 'button';
  mBtnMix.append(icon('ic-mix'), el('span', '', '混音切歌'));
  mBtnMix.onclick = () => playNext({ auto: false, manualMix: true });
  mSubRow.append(mBtnMix);
  mCtrl.append(mProgRow, mBtnRow);

  const rBody = el('div', 'mz-rbody');
  let sheetIosBar = null;
  if (IS_IOS) {
    sheetIosBar = makeIosModeSwitch({ withHint: true });
    iosModeBars.push(sheetIosBar);
  }
  // 「待播清單」標題列：手機版「混音切歌」縮成右邊的小膠囊；電腦版在下方播放列
  const mixBox = el('div', 'mz-mix-box');
  const qTitleRow = el('div', 'mz-q-title-row');
  const qHead = el('div', 'mz-q-head');
  qTitleRow.append(el('span', '', '待播清單'), mSubRow, qHead);
  right.append(sheetHead, nowCard, mCtrl);
  if (sheetIosBar) right.append(sheetIosBar.wrap);
  right.append(mixBox, qTitleRow, rBody);

  grid.append(side, main, right);

  // --- 底部主播放控制列（手機版縮為 66px 精巧固定條，點歌名展開大面板） ---
  const dock = el('div', 'mz-dock');
  const dockMProg = el('div', 'mz-dock-mprog');
  const dockMProgFill = el('i');
  dockMProg.append(dockMProgFill);
  const dockInfo = el('div', 'mz-dock-info');
  dockInfo.onclick = (e) => {
    if (!mobileMq.matches) return;
    if (e.target instanceof Element && e.target.closest('button')) return;
    setMobileSheet(true);
  };
  const dockThumb = el('div', 'mz-dock-thumb');
  const dockThumbIcon = icon('m-music');
  const dockThumbImg = el('img');
  dockThumbImg.alt = '';
  dockThumbImg.hidden = true;
  dockThumbImg.onerror = () => { dockThumbImg.hidden = true; dockThumbIcon.style.display = ''; };
  dockThumb.append(dockThumbIcon, dockThumbImg);
  const dockText = el('div', 'mz-dock-text');
  const dockTitle = el('div', 'mz-dock-title', '尚未播放');
  const dockSub = el('div', 'mz-dock-sub', '私人雲端音樂播放器');
  dockText.append(dockTitle, dockSub);
  dockInfo.append(dockThumb, dockText);

  const dockCenter = el('div', 'mz-dock-center');
  const ctrlRow = el('div', 'mz-ctrls');
  const btnShuffle = el('button', 'mz-icon-btn');
  btnShuffle.type = 'button';
  btnShuffle.title = '隨機播放';
  btnShuffle.append(icon('ic-shuffle'));
  const doToggleShuffle = () => {
    engine.updatePref({ shuffle: !engine.prefs.shuffle });
    rebuildQueueOrder({ keepCurrent: true });
    updateControlButtons();
    renderRightPanel();
  };
  btnShuffle.onclick = doToggleShuffle;
  mBtnShuffle.onclick = doToggleShuffle;

  const btnPrev = el('button', 'mz-icon-btn');
  btnPrev.type = 'button';
  btnPrev.title = '上一首（Shift + ←）';
  btnPrev.append(icon('ic-prev'));
  btnPrev.onclick = () => playPrev();

  const btnPlay = el('button', 'mz-play-btn');
  btnPlay.type = 'button';
  btnPlay.title = '播放 / 暫停（空白鍵）';
  btnPlay.append(icon('ic-play'));
  const doTogglePlay = () => {
    if (!engine.currentTrack) {
      const list = visibleTracks();
      if (list.length) playFromList(list, 0);
      return;
    }
    engine.togglePlay();
  };
  btnPlay.onclick = doTogglePlay;
  mBtnPlay.onclick = doTogglePlay;

  const btnNext = el('button', 'mz-icon-btn');
  btnNext.type = 'button';
  btnNext.title = '下一首（Shift + →）';
  btnNext.append(icon('ic-next'));
  btnNext.onclick = () => playNext({ auto: false });

  const btnRepeat = el('button', 'mz-icon-btn');
  btnRepeat.type = 'button';
  btnRepeat.title = '循環模式';
  btnRepeat.append(icon('ic-repeat'), el('span', 'mz-rep-one', '1'));
  const doCycleRepeat = () => {
    const order = ['all', 'one', 'off'];
    const next = order[(order.indexOf(engine.prefs.repeat) + 1) % order.length];
    engine.updatePref({ repeat: next });
    if (engine.useIosWebAudio) {
      engine.cancelIosScheduled();
      const upcoming = peekNextTrack();
      if (upcoming) engine.preloadNext(upcoming);
    }
    updateControlButtons();
  };
  btnRepeat.onclick = doCycleRepeat;
  mBtnRepeat.onclick = doCycleRepeat;
  ctrlRow.append(btnShuffle, btnPrev, btnPlay, btnNext, btnRepeat);

  const progRow = el('div', 'mz-prog-row');
  const timeCur = el('span', 'mz-time', '0:00');
  const progBar = el('div', 'mz-prog');
  const progTrack = el('div', 'mz-prog-track');
  const progMixZone = el('div', 'mz-prog-mix');
  const progFill = el('div', 'mz-prog-fill');
  progTrack.append(progMixZone, progFill);
  const progRange = el('input', 'mz-prog-input');
  progRange.type = 'range';
  progRange.min = '0';
  progRange.max = '1000';
  progRange.value = '0';
  progRange.setAttribute('aria-label', '播放進度');
  let seeking = false;
  const bindProgSeek = (inp) => {
    inp.oninput = () => {
      seeking = true;
      const dur = engine.displayDuration;
      if (Number.isFinite(dur) && dur > 0) {
        const pct = Number(inp.value) / 1000;
        const w = (pct * 100) + '%';
        progFill.style.width = w;
        mProgFill.style.width = w;
        dockMProgFill.style.width = w;
        const tStr = fmtTime(dur * pct);
        timeCur.textContent = tStr;
        mTimeCur.textContent = tStr;
      }
    };
    const commitSeek = () => {
      if (!seeking) return;
      seeking = false;
      const dur = engine.displayDuration;
      if (Number.isFinite(dur) && dur > 0) engine.seek(dur * (Number(inp.value) / 1000));
    };
    inp.onchange = commitSeek;
    inp.addEventListener('touchend', commitSeek, { passive: true });
    inp.addEventListener('touchcancel', () => { seeking = false; }, { passive: true });
    inp.addEventListener('pointercancel', () => { seeking = false; }, { passive: true });
  };
  bindProgSeek(progRange);
  bindProgSeek(mProgRange);
  progBar.append(progTrack, progRange);
  const timeDur = el('span', 'mz-time', '0:00');
  progRow.append(timeCur, progBar, timeDur);
  dockCenter.append(ctrlRow, progRow);

  const dockVol = el('div', 'mz-dock-vol');
  const mixNowBtn = el('button', 'mz-mix-chip');
  mixNowBtn.type = 'button';
  mixNowBtn.title = '立刻混音切到下一首';
  mixNowBtn.append(icon('ic-mix'), el('span', '', '混音切歌'));
  mixNowBtn.onclick = () => playNext({ auto: false, manualMix: true });

  // MV：登入 YouTube、換一支、放大／縮小、開關
  const mvLogin = makeMvLogin();
  const mvSwap = makeMvSwap('換一支');
  const mvGrow = el('button', 'mz-icon-btn mz-mv-grow');
  mvGrow.type = 'button';
  mvGrow.onclick = () => growMv();
  const btnMv = makeMvChip();
  dockVol.append(mixNowBtn, mvLogin, mvSwap, mvGrow, btnMv);

  dock.append(dockMProg, dockInfo, dockCenter, dockVol);
  root.append(sheetVeil, grid, dock);

  // --- 跨分頁迷你浮動播放列（切去工具箱／遊戲區時不斷歌） ---
  mini.replaceChildren();
  const miniInfo = el('button', 'mp-info');
  miniInfo.type = 'button';
  miniInfo.title = '回到音樂區';
  const miniTitle = el('span', 'mp-title', '');
  const miniSub = el('span', 'mp-sub', '');
  miniInfo.append(icon('m-music'), miniTitle, miniSub);
  miniInfo.onclick = () => callbacks.onOpenMusic();

  const miniPrev = el('button', 'mp-btn');
  miniPrev.type = 'button';
  miniPrev.setAttribute('aria-label', '上一首');
  miniPrev.append(icon('ic-prev'));
  miniPrev.onclick = () => playPrev();

  const miniPlay = el('button', 'mp-btn mp-play');
  miniPlay.type = 'button';
  miniPlay.setAttribute('aria-label', '播放或暫停');
  miniPlay.append(icon('ic-play'));
  miniPlay.onclick = () => engine.togglePlay();

  const miniNext = el('button', 'mp-btn');
  miniNext.type = 'button';
  miniNext.setAttribute('aria-label', '下一首');
  miniNext.append(icon('ic-next'));
  miniNext.onclick = () => playNext({ auto: false });

  const miniFab = buildMiniFab(mini);
  mini.append(miniFab, miniInfo, miniPrev, miniPlay, miniNext);

  ui = {
    root, mini, right, navList, folderList, statusCard, fileInput, grid, dock, sheetTitle, tbActions, filterBar,
    listAids, aidTop, aidNow, fs, fsThumb, fsBubble,
    listTitle, listMeta, mobileSyncBtn, trackWrap, iosModeBars,
    coverBox, coverImg, vinyl, lcdDeck, lcdMix, canvas,
    nowTitle, nowArtist, nowBadges, mixBox, qHead, rBody,
    dockThumbImg, dockThumbIcon, dockTitle, dockSub, dockMProgFill,
    btnShuffle, btnPlay, btnRepeat, mixNowBtn,
    mvStage, mvCover, mvCoverImg, mvGrow, mvChips: [btnMv, mBtnMv],
    mBtnShuffle, mBtnPlay, mBtnRepeat, mBtnMix,
    timeCur, timeDur, progFill, progMixZone, progRange,
    mTimeCur, mTimeDur, mProgFill, mProgMixZone, mProgRange,
    isSeeking: () => seeking,
    miniTitle, miniSub, miniPlay,
  };
  renderMixBox();
  if (IS_IOS) syncIosModeUI();
}

let listObserver = null;
function clearListObserver() {
  if (listObserver) {
    listObserver.disconnect();
    listObserver = null;
  }
}

// 播／暫停／切歌時只切換新舊兩列高亮，絕不拆掉重建 2042 列歌單與專輯封面
function syncPlayingRowHighlight() {
  if (!mounted || !ui.trackWrap) return;
  const curId = engine.currentTrack?.id || '';
  const playing = engine.isPlaying;
  for (const prev of ui.trackWrap.querySelectorAll('.mz-row.playing')) {
    if (prev.dataset.trackId !== curId) {
      prev.classList.remove('playing');
      const num = prev.querySelector('.mz-col-no');
      if (num) num.textContent = prev.dataset.rowNum || '';
    }
  }
  if (!curId) return;
  const safeId = curId.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
  for (const row of ui.trackWrap.querySelectorAll(`.mz-row[data-track-id="${safeId}"]`)) {
    row.classList.add('playing');
    const num = row.querySelector('.mz-col-no');
    if (!num) continue;
    if (playing) {
      if (!num.querySelector('.mz-eq-bars')) {
        const eq = el('span', 'mz-eq-bars');
        eq.innerHTML = '<i></i><i></i><i></i>';
        num.replaceChildren(eq);
      }
    } else {
      num.textContent = row.dataset.rowNum || '';
    }
  }
}

// ---------- 介面渲染 ----------
function renderSidebar() {
  if (!mounted) return;
  const total = allTracks().length;
  const recentCount = allTracks().filter((t) => isRecentNewTrack(t)).length;
  const artistCount = new Set(allTracks().map((t) => t.artist)).size;
  const albumCount = new Set(allTracks().map((t) => t.album || '單曲 / 未分專輯')).size;

  // 第四欄是手機版膠囊用的短名稱；第五欄決定手機版要不要顯示數字（歌手數、專輯數、紀錄筆數在手機上省略）
  const items = [
    ['all', '全部歌曲', total, '全部', true],
    ['recent', '最近新歌', recentCount, '最近新歌', true],
    ['artists', '依歌手', artistCount, '歌手', false],
    ['albums', '依專輯', albumCount, '專輯', false],
    ['changelog', '更新紀錄', allChangelog().length, '紀錄', false],
  ];
  ui.navList.replaceChildren();
  for (const [key, label, cnt, short, cntOnPhone] of items) {
    const b = el('button', 'mz-nav-btn' + (navView === key ? ' active' : ''));
    b.type = 'button';
    b.append(
      el('span', 'mz-nav-long', label),
      el('span', 'mz-nav-short', short),
      el('span', 'mz-cnt' + (cntOnPhone ? '' : ' mz-cnt-desk'), String(cnt)),
    );
    b.onclick = () => {
      navView = key;
      showListBesideMv();
      selectedFolder = '';
      selectedGroup = '';
      renderSidebar();
      renderTrackList();
      saveResumeProgress(true);
      if (mobileMq.matches) b.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
    };
    ui.navList.append(b);
  }

  ui.folderList.replaceChildren();
  if (!folders.length) {
    ui.folderList.append(el('p', 'mz-empty-small', '尚無資料夾歌單'));
  } else {
    for (const f of folders) {
      const b = el('button', 'mz-nav-btn mz-folder-btn' + (navView === 'folder' && selectedFolder === f.name ? ' active' : ''));
      b.type = 'button';
      const left = el('span', 'mz-folder-name');
      left.append(icon('ic-folder'), el('span', '', f.name));
      b.append(left, el('span', 'mz-cnt', String(f.count)));
      b.onclick = () => {
        navView = 'folder';
        showListBesideMv();
        selectedFolder = f.name;
        selectedGroup = '';
        renderSidebar();
        renderTrackList();
        saveResumeProgress(true);
        if (mobileMq.matches) b.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
      };
      ui.folderList.append(b);
    }
  }
}

function renderStatusCard() {
  if (!mounted) return;
  ui.statusCard.replaceChildren();
  const canSync = cloudState.configured || Boolean(cloudState.error);
  const hasAlert = Boolean(cloudState.loading || cloudState.error || cloudState.notice || cloudState.playError || !cloudState.configured);
  // 手機版平時連線正常且無錯誤時自動收合多餘的狀態大卡片，把螢幕空間留給歌單
  ui.statusCard.classList.toggle('mz-st-quiet', !hasAlert);
  if (ui.mobileSyncBtn) {
    ui.mobileSyncBtn.hidden = !canSync;
    ui.mobileSyncBtn.disabled = cloudState.loading;
    ui.mobileSyncBtn.classList.toggle('spinning', cloudState.loading);
  }

  const head = el('div', 'mz-st-head');
  const dot = el('span', 'mz-dot ' + (cloudState.loading ? 'busy' : cloudState.error ? 'err' : cloudState.configured ? 'ok' : 'wait'));
  const label = cloudState.loading
    ? '同步雲端歌單中…'
    : cloudState.error || cloudState.stale
      ? 'pCloud 連線異常'
      : cloudState.configured
        ? `pCloud 已連線（${cloudState.region.toUpperCase()}）`
        : 'pCloud 通道已就緒，待接線';
  head.append(dot, el('span', 'mz-st-label', label));
  ui.statusCard.append(head);

  if (cloudState.error) {
    ui.statusCard.append(el('p', 'mz-st-msg mz-st-err', cloudState.error));
  } else if (cloudState.configured) {
    const sizeSum = cloudTracks.reduce((s, t) => s + (t.size || 0), 0);
    ui.statusCard.append(el('p', 'mz-st-msg', `資料夾：${cloudState.folderName} · ${cloudTracks.length} 首${sizeSum && !mobileMq.matches ? ' · ' + fmtSize(sizeSum) : ''}`));
  } else {
    ui.statusCard.append(el('p', 'mz-st-msg', '等音樂傳到 pCloud 並設定憑證後，按「重新同步」建立歌單。'));
  }
  if (cloudState.notice) ui.statusCard.append(el('p', 'mz-st-msg', cloudState.notice));
  if (cloudState.playError) {
    ui.statusCard.append(el('p', 'mz-st-msg mz-st-err', cloudState.playError));
  }

  // 「重新同步」放在狀態第一行右邊，狀態整體只佔兩行，不會被下方播放列蓋住
  if (canSync) {
    const actions = el('div', 'mz-st-actions');
    const syncBtn = el('button', 'mz-mini-btn');
    syncBtn.type = 'button';
    syncBtn.disabled = cloudState.loading;
    syncBtn.append(icon('ic-sync'), el('span', '', '重新同步'));
    syncBtn.onclick = syncCloud;
    actions.append(syncBtn);
    head.append(actions);
  }
}

function renderTrackList() {
  if (!mounted) return;
  clearListObserver();
  listCtl = null;
  requestAnimationFrame(updateListAids);
  const tracks = visibleTracks();
  const totalSize = tracks.reduce((s, t) => s + (t.size || 0), 0);
  // 更新紀錄頁用不到播放、搜尋與排序
  ui.tbActions.hidden = navView === 'changelog';
  ui.filterBar.hidden = navView === 'changelog';

  if (navView === 'changelog') {
    renderChangelogView();
    return;
  }
  if (navView === 'artists' && !selectedGroup) {
    ui.listTitle.textContent = '依歌手瀏覽';
    renderGroupCards('artist');
    return;
  }
  if (navView === 'albums' && !selectedGroup) {
    ui.listTitle.textContent = '依專輯瀏覽';
    renderGroupCards('album');
    return;
  }

  const titleMap = {
    all: '全部歌曲',
    recent: '最近新歌（30 天內）',
    folder: selectedFolder || '資料夾歌單',
    artists: `歌手：${selectedGroup}`,
    albums: `專輯：${selectedGroup}`,
  };
  ui.listTitle.textContent = titleMap[navView] || '全部歌曲';
  ui.listMeta.textContent = mobileMq.matches
    ? `${tracks.length} 首歌曲`
    : `${tracks.length} 首歌曲${totalSize ? ' · ' + fmtSize(totalSize) : ''}`;

  ui.trackWrap.replaceChildren();

  if ((navView === 'artists' || navView === 'albums') && selectedGroup) {
    const back = el('button', 'mz-back-btn', '← 返回列表');
    back.type = 'button';
    back.onclick = () => { selectedGroup = ''; renderTrackList(); };
    ui.trackWrap.append(back);
  }

  if (!tracks.length) {
    const empty = el('div', 'mz-empty');
    if (!allTracks().length && !cloudState.configured && !cloudState.error && !cloudState.loading) {
      empty.append(
        el('h3', '', '音樂通道已經準備好了！'),
        el('p', '', '等你把 16GB 音樂上傳到 pCloud 並接上憑證，所有資料夾跟歌曲都會自動出現在這裡。'),
        el('p', 'mz-empty-hint', '現在就可以先點下面試聽「Apple Music 風格雙軌自動混音」，或是把電腦裡的 MP3 / FLAC 直接拖進這個區域試播：'),
      );
      const row = el('div', 'mz-empty-btns');
      const b1 = el('button', 'mz-btn mz-btn-primary');
      b1.type = 'button';
      b1.append(icon('ic-mix'), el('span', '', '載入 3 首混音試聽曲目'));
      b1.onclick = loadDemoTracks;
      const b2 = el('button', 'mz-btn');
      b2.type = 'button';
      b2.append(icon('ic-upload'), el('span', '', '選取本機音樂試播'));
      b2.onclick = () => ui.fileInput.click();
      row.append(b1, b2);
      empty.append(row);
    } else if (navView === 'recent') {
      empty.append(
        el('h3', '', '目前沒有 30 天內的新歌'),
        el('p', '', '從現在起，只要有新歌上傳到 pCloud 就會自動出現在這裡，維持 1 個月後自動移出（歌本身還是會留在原本的資料夾裡）。'),
      );
    } else {
      empty.append(el('p', '', searchQuery ? '找不到符合關鍵字的歌曲' : '這個清單目前沒有歌曲'));
    }
    ui.trackWrap.append(empty);
    return;
  }

  const table = el('div', 'mz-list');
  const BATCH = 100;
  const startId = engine.currentTrack?.id || '';
  const curIdx = startId ? tracks.findIndex((t) => t.id === startId) : -1;
  // 若目前播放曲在前 350 筆內，首屏先展開到它方便電腦版自動捲入視線；超大清單則分批渲染維持 60fps
  let rendered = 0;
  const firstLimit = Math.min(tracks.length, curIdx >= BATCH && curIdx < 350 ? curIdx + 30 : BATCH);

  // 每批補載入時重新看現在播哪首：清單打開後才換的歌，補進來的那列也要變綠
  const buildRow = (t, idx, curId, playing) => {
    const rowNum = String(idx + 1).padStart(2, '0');
    const row = el('div', 'mz-row' + (t.id === curId ? ' playing' : ''));
    row.dataset.trackId = t.id;
    row.dataset.rowNum = rowNum;
    row.tabIndex = 0;
    row.setAttribute('role', 'button');

    const numCell = el('span', 'mz-col-no');
    if (t.id === curId && playing) {
      const eq = el('span', 'mz-eq-bars');
      eq.innerHTML = '<i></i><i></i><i></i>';
      numCell.append(eq);
    } else {
      numCell.textContent = rowNum;
    }

    const thumb = el('span', 'mz-row-thumb');
    if (t.coverUrl) {
      const img = el('img');
      img.src = t.coverUrl;
      img.alt = '';
      img.loading = 'lazy';
      img.decoding = 'async';
      img.onerror = () => { thumb.replaceChildren(icon('m-music')); };
      thumb.append(img);
    } else {
      thumb.append(icon('m-music'));
    }

    const mainInfo = el('div', 'mz-col-main');
    mainInfo.append(el('div', 'mz-row-title', t.title), el('div', 'mz-row-sub', t.artist));

    // 沒有專輯就留空（不拿資料夾名稱頂替，免得看起來像專輯名）
    const albumCell = el('div', 'mz-col-album', t.album || '');
    // 「剩 N 天」只在「最近新歌」顯示；格式標籤只標不是 MP3 的歌
    const daysLeft = navView === 'recent' ? newDaysLeftOf(t) : 0;
    const ext = String(t.ext || '').toUpperCase();
    const badgeCell = daysLeft > 0
      ? el('span', 'mz-ext mz-new-days', `剩${daysLeft}天`)
      : ext && ext !== 'MP3'
        ? el('span', 'mz-ext', t.ext)
        : el('span', 'mz-ext-none');
    // 沒有長度時電腦版改顯示檔案大小；手機只看長度，大小不顯示
    const metaCell = el('span', 'mz-col-meta' + (t.duration ? '' : ' mz-meta-size'), t.duration ? fmtTime(t.duration) : fmtSize(t.size));

    row.append(numCell, thumb, mainInfo, albumCell, badgeCell, metaCell);
    row.onclick = () => playFromList(tracks, idx);
    row.onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); playFromList(tracks, idx); } };
    return row;
  };

  let moreBtn = null;
  const appendNext = (count) => {
    const end = Math.min(tracks.length, rendered + count);
    if (end <= rendered) return;
    const frag = document.createDocumentFragment();
    const curId = engine.currentTrack?.id || '';
    const playing = engine.isPlaying;
    for (let i = rendered; i < end; i++) frag.append(buildRow(tracks[i], i, curId, playing));
    rendered = end;
    table.append(frag);
    if (moreBtn) {
      const left = tracks.length - rendered;
      if (left <= 0) {
        moreBtn.remove();
        moreBtn = null;
        clearListObserver();
      } else {
        moreBtn.textContent = `往下滑自動載入更多（還有 ${left} 首）`;
      }
    }
  };

  appendNext(firstLimit);
  ui.trackWrap.append(table);

  if (rendered < tracks.length) {
    moreBtn = el('button', 'mz-more-btn', `往下滑自動載入更多（還有 ${tracks.length - rendered} 首）`);
    moreBtn.type = 'button';
    moreBtn.onclick = () => appendNext(BATCH);
    ui.trackWrap.append(moreBtn);
    if ('IntersectionObserver' in window) {
      listObserver = new IntersectionObserver((entries) => {
        if (entries.some((e) => e.isIntersecting)) appendNext(BATCH);
      }, { root: mobileMq.matches ? null : ui.trackWrap, rootMargin: '420px' });
      listObserver.observe(moreBtn);
    }
  }

  // 給快速捲動把手、「正在播放」按鈕用：需要時先把那一首之前的歌都放進清單
  listCtl = {
    tracks,
    ensure(index) { if (index >= rendered) appendNext(index - rendered + 30); },
    rowAt(index) { return table.children[index] || null; },
  };
}

// ---------- 長清單輔助：手機右邊快速捲動把手；「回到最上面」「正在播放」浮動按鈕 ----------
let listCtl = null;
let aidFrame = 0;
let fsShowUntil = 0;
let fsDragging = false;
const FS_MIN_TRACKS = 40;

function scheduleListAids(fromScroll = false) {
  if (fromScroll) fsShowUntil = performance.now() + 1500;
  if (aidFrame) return;
  aidFrame = requestAnimationFrame(() => { aidFrame = 0; updateListAids(); });
}

function listRowHeight() {
  return listCtl?.rowAt(0)?.offsetHeight || 58;
}

// 畫面最上方是第幾首（手機用整頁捲動，電腦用中欄自己的捲動）
function topVisibleIndex() {
  if (!listCtl) return 0;
  const phone = mobileMq.matches;
  const table = listCtl.rowAt(0)?.parentElement;
  if (!table) return 0;
  const offset = phone ? -table.getBoundingClientRect().top + 90 : ui.trackWrap.scrollTop;
  return Math.max(0, Math.min(listCtl.tracks.length - 1, Math.floor(offset / listRowHeight())));
}

function updateListAids() {
  if (!mounted || !ui.listAids) return;
  const phone = mobileMq.matches;
  const ctl = listCtl;
  const wrapRect = ui.trackWrap.getBoundingClientRect();
  const deep = Boolean(ctl) && (phone ? wrapRect.top < -400 : ui.trackWrap.scrollTop > 400);
  ui.aidTop.hidden = !deep;

  const curId = engine.currentTrack?.id || '';
  const curIdx = ctl && curId ? ctl.tracks.findIndex((t) => t.id === curId) : -1;
  let curOnScreen = false;
  const row = curIdx >= 0 ? ctl.rowAt(curIdx) : null;
  if (row) {
    const r = row.getBoundingClientRect();
    const top = phone ? 0 : wrapRect.top;
    const bottom = phone ? window.innerHeight - 90 : wrapRect.bottom;
    curOnScreen = r.bottom > top && r.top < bottom;
  }
  ui.aidNow.hidden = curIdx < 0 || curOnScreen;
  ui.listAids.hidden = ui.aidTop.hidden && ui.aidNow.hidden;

  const long = phone && ctl && ctl.tracks.length > FS_MIN_TRACKS
    && wrapRect.top < window.innerHeight * 0.5 && wrapRect.bottom > window.innerHeight * 0.5;
  const show = Boolean(long) && (fsDragging || performance.now() < fsShowUntil);
  ui.fs.classList.toggle('show', show);
  if (long && !fsDragging) {
    const n = ctl.tracks.length;
    placeFsThumb(n > 1 ? topVisibleIndex() / (n - 1) : 0);
  }
  if (show && !fsDragging) {
    clearTimeout(updateListAids.hideTimer);
    updateListAids.hideTimer = setTimeout(() => scheduleListAids(), Math.max(50, fsShowUntil - performance.now() + 30));
  }
}

function placeFsThumb(fraction) {
  const trackH = ui.fs.clientHeight;
  const thumbH = ui.fsThumb.offsetHeight || 46;
  const y = Math.max(0, Math.min(1, fraction)) * Math.max(0, trackH - thumbH);
  ui.fsThumb.style.transform = `translateY(${y}px)`;
  ui.fsBubble.style.transform = `translateY(${y + thumbH / 2}px) translateY(-50%)`;
}

function jumpToIndex(index, { smooth = false, center = false } = {}) {
  if (!listCtl) return;
  listCtl.ensure(index);
  const row = listCtl.rowAt(index);
  if (!row) return;
  // 距離超過兩個畫面就直接跳過去，不慢慢捲
  const viewH = mobileMq.matches ? window.innerHeight : ui.trackWrap.clientHeight;
  const rowTop = row.getBoundingClientRect().top;
  const viewTop = mobileMq.matches ? 0 : ui.trackWrap.getBoundingClientRect().top;
  if (Math.abs(rowTop - viewTop) > viewH * 2) smooth = false;
  if (center) {
    row.scrollIntoView({ block: 'center', behavior: smooth ? 'smooth' : 'auto' });
  } else if (mobileMq.matches) {
    window.scrollTo({ top: row.getBoundingClientRect().top + window.scrollY - 90, behavior: smooth ? 'smooth' : 'auto' });
  } else {
    const delta = row.getBoundingClientRect().top - ui.trackWrap.getBoundingClientRect().top;
    ui.trackWrap.scrollTo({ top: ui.trackWrap.scrollTop + delta, behavior: smooth ? 'smooth' : 'auto' });
  }
}

function bindFastScroll(fs) {
  const pick = (clientY) => {
    if (!listCtl) return;
    const rect = fs.getBoundingClientRect();
    const thumbH = ui.fsThumb.offsetHeight || 46;
    const f = Math.max(0, Math.min(1, (clientY - rect.top - thumbH / 2) / Math.max(1, rect.height - thumbH)));
    const n = listCtl.tracks.length;
    const index = Math.round(f * (n - 1));
    placeFsThumb(f);
    const t = listCtl.tracks[index];
    ui.fsBubble.replaceChildren(el('b', '', `第 ${index + 1} 首`), el('span', '', `${t.title}${t.artist ? ' · ' + t.artist : ''}`));
    jumpToIndex(index);
  };
  fs.addEventListener('pointerdown', (e) => {
    if (!fs.classList.contains('show') || !listCtl) return;
    e.preventDefault();
    fsDragging = true;
    fs.classList.add('dragging');
    fs.setPointerCapture?.(e.pointerId);
    pick(e.clientY);
  });
  fs.addEventListener('pointermove', (e) => { if (fsDragging) pick(e.clientY); });
  const end = () => {
    if (!fsDragging) return;
    fsDragging = false;
    fs.classList.remove('dragging');
    scheduleListAids(true);
  };
  fs.addEventListener('pointerup', end);
  fs.addEventListener('pointercancel', end);
}

function renderChangelogView() {
  const logs = allChangelog();
  const totalAll = allTracks().length;
  const sizeAll = allTracks().reduce((s, t) => s + (t.size || 0), 0);
  ui.listTitle.textContent = '更新紀錄';
  // 手機只看首數，不顯示容量
  const sizeText = sizeAll && !mobileMq.matches ? ' · ' + fmtSize(sizeAll) : '';
  ui.listMeta.textContent = `目前共 ${totalAll} 首${sizeText}${cloudState.lastSyncAt ? ' · 上次檢查 ' + cloudState.lastSyncAt : ''}`;
  ui.trackWrap.replaceChildren();

  const bar = el('div', 'mz-log-bar');
  bar.append(el('span', 'mz-log-note', '每次從 pCloud 同步歌單時，會自動記錄新增、搬動、修改與移除的歌曲，方便核對雲端備份。'));
  if (cloudState.configured) {
    const btn = el('button', 'mz-mini-btn');
    btn.type = 'button';
    btn.disabled = cloudState.loading;
    btn.append(icon('ic-sync'), el('span', '', cloudState.loading ? '檢查中…' : '立即檢查更新'));
    btn.onclick = syncCloud;
    bar.append(btn);
  }
  ui.trackWrap.append(bar);

  if (!logs.length) {
    const empty = el('div', 'mz-empty');
    empty.append(
      el('h3', '', '目前還沒有更新紀錄'),
      el('p', '', cloudState.configured
        ? '目前歌單尚未有異動。之後你在 pCloud 新增、改名、搬資料夾或刪除歌曲後，再回來同步就會自動記在這裡。'
        : '等接上 pCloud 後，每次新增、移除或調整歌曲都會自動記在這裡；你也可以先載入混音試聽或本機選歌看紀錄樣式。'),
    );
    ui.trackWrap.append(empty);
    return;
  }

  const byId = new Map(allTracks().map((t) => [t.id, t]));
  const wrap = el('div', 'mz-logs');

  for (const entry of logs) {
    const card = el('article', 'mz-log-card');
    const head = el('div', 'mz-log-head');
    const title = entry.type === 'init'
      ? '首次建立雲端備份基準'
      : entry.type === 'local'
        ? (entry.label || '本機試聽匯入')
        : '雲端歌單同步異動';
    const left = el('div', 'mz-log-hl');
    left.append(el('span', 'mz-log-title', title), el('span', 'mz-log-time', entry.at || ''));

    const badges = el('div', 'mz-log-badges');
    if (entry.addedCount) badges.append(el('span', 'mz-ltag add', `＋新增 ${entry.addedCount}`));
    if (entry.changedCount) badges.append(el('span', 'mz-ltag mod', `變動 ${entry.changedCount}`));
    if (entry.removedCount) badges.append(el('span', 'mz-ltag del', `－移除 ${entry.removedCount}`));
    head.append(left, badges);
    card.append(head);

    const rows = [];
    for (const item of (entry.added || [])) rows.push({ kind: 'add', tag: '新增', item, detail: item.folder ? `資料夾：${item.folder}` : '' });
    for (const item of (entry.changed || [])) rows.push({ kind: 'mod', tag: '變動', item, detail: (item.changes || []).join('；') });
    for (const item of (entry.removed || [])) rows.push({ kind: 'del', tag: '移除', item, detail: item.folder ? `原資料夾：${item.folder}` : '' });

    if (rows.length) {
      const list = el('div', 'mz-log-items');
      const LIMIT = 6;
      const renderRows = (expanded) => {
        list.replaceChildren();
        const slice = expanded ? rows : rows.slice(0, LIMIT);
        for (const r of slice) {
          const liveTrack = byId.get(r.item.id);
          const row = el(liveTrack && r.kind !== 'del' ? 'button' : 'div', 'mz-log-row' + (liveTrack && r.kind !== 'del' ? ' clickable' : ''));
          if (row.tagName === 'BUTTON') {
            row.type = 'button';
            row.title = '點一下直接播放這首歌';
            row.onclick = () => playFromList(allTracks(), allTracks().findIndex((x) => x.id === liveTrack.id));
          }
          row.append(el('span', 'mz-ltag ' + r.kind, r.tag));
          const info = el('div', 'mz-log-info');
          info.append(
            el('div', 'mz-log-name', `${r.item.title || r.item.name}${r.item.artist ? ' — ' + r.item.artist : ''}`),
            r.detail ? el('div', 'mz-log-detail', r.detail) : el('span', ''),
          );
          row.append(info);
          if (r.item.size) row.append(el('span', 'mz-log-size', fmtSize(r.item.size)));
          list.append(row);
        }
        if (!expanded && rows.length > LIMIT) {
          const more = el('button', 'mz-log-more', `展開全部 ${rows.length} 筆明細`);
          more.type = 'button';
          more.onclick = () => renderRows(true);
          list.append(more);
        }
      };
      renderRows(false);
      card.append(list);
    }

    wrap.append(card);
  }
  ui.trackWrap.append(wrap);
}

function renderGroupCards(field) {
  const map = new Map();
  for (const t of allTracks()) {
    const key = field === 'artist' ? t.artist : (t.album || '單曲 / 未分專輯');
    if (!map.has(key)) map.set(key, { name: key, count: 0, cover: t.coverUrl, sub: field === 'album' ? t.artist : '' });
    const g = map.get(key);
    g.count++;
    if (!g.cover && t.coverUrl) g.cover = t.coverUrl;
  }
  const list = [...map.values()].sort((a, b) => compareChinese(a.name, b.name));
  ui.listMeta.textContent = `共 ${list.length} 個項目`;
  ui.trackWrap.replaceChildren();
  if (!list.length) {
    ui.trackWrap.append(el('div', 'mz-empty', '目前沒有歌曲'));
    return;
  }
  const cards = el('div', 'mz-cards');
  const BATCH = 72;
  let rendered = 0;
  let moreBtn = null;

  const appendCards = (count) => {
    const end = Math.min(list.length, rendered + count);
    if (end <= rendered) return;
    const frag = document.createDocumentFragment();
    for (let i = rendered; i < end; i++) {
      const g = list[i];
      const c = el('button', 'mz-card');
      c.type = 'button';
      const art = el('div', 'mz-card-art');
      if (g.cover) {
        const img = el('img');
        img.src = g.cover;
        img.alt = '';
        img.loading = 'lazy';
        img.decoding = 'async';
        img.onerror = () => { art.replaceChildren(icon('m-music')); };
        art.append(img);
      } else {
        art.append(icon('m-music'));
      }
      c.append(art, el('div', 'mz-card-name', g.name), el('div', 'mz-card-sub', `${g.count} 首${g.sub ? ' · ' + g.sub : ''}`));
      c.onclick = () => { selectedGroup = g.name; renderTrackList(); };
      frag.append(c);
    }
    rendered = end;
    cards.append(frag);
    if (moreBtn) {
      const left = list.length - rendered;
      if (left <= 0) {
        moreBtn.remove();
        moreBtn = null;
        clearListObserver();
      } else {
        moreBtn.textContent = `往下滑自動載入更多（還有 ${left} 項）`;
      }
    }
  };

  appendCards(BATCH);
  ui.trackWrap.append(cards);

  if (rendered < list.length) {
    moreBtn = el('button', 'mz-more-btn', `往下滑自動載入更多（還有 ${list.length - rendered} 項）`);
    moreBtn.type = 'button';
    moreBtn.onclick = () => appendCards(BATCH);
    ui.trackWrap.append(moreBtn);
    if ('IntersectionObserver' in window) {
      listObserver = new IntersectionObserver((entries) => {
        if (entries.some((e) => e.isIntersecting)) appendCards(BATCH);
      }, { root: mobileMq.matches ? null : ui.trackWrap, rootMargin: '420px' });
      listObserver.observe(moreBtn);
    }
  }
}

// 自動混音：一個開關管「重疊接歌」和「跳過空白」，秒數只在打開時出現
function renderMixBox() {
  if (!mounted) return;
  const p = engine.prefs;
  const box = ui.mixBox;
  box.replaceChildren();
  if (IS_IOS && p.iosMode === 'automix') {
    box.append(el('p', 'mz-ios-note', '亮屏混音中：請保持螢幕開啟使用，系統已開啟雙軌對拍交疊混音；若要鎖屏放口袋聽歌，請切回上方「🔒 鎖屏省流」。'));
    box.append(makeToggleRow('保持螢幕恆亮', '亮屏混音時自動防止 iPhone 螢幕變暗鎖定', p.keepAwake, (on) => {
      engine.updatePref({ keepAwake: on });
    }));
  }
  const card = el('div', 'mz-mix-card');
  const sec = el('label', 'mz-mix-sec');
  const secVal = el('b', '', `${p.crossfadeSec} 秒`);
  const secRange = el('input', 'mz-range');
  secRange.type = 'range';
  secRange.min = '1';
  secRange.max = '12';
  secRange.step = '1';
  secRange.value = String(p.crossfadeSec);
  secRange.setAttribute('aria-label', '重疊秒數');
  secRange.oninput = () => {
    const v = Number(secRange.value);
    secVal.textContent = `${v} 秒`;
    engine.updatePref({ crossfadeSec: v });
    updateTimeUI();
    updateMixLabel();
  };
  sec.append(el('span', '', '重疊'), secRange, secVal);
  const row = makeToggleRow('自動混音', '整首播完才換下一首', p.crossfade, (on) => {
    engine.updatePref({ crossfade: on });
    show(on);
    updateTimeUI();
    updateMixLabel();
  });
  const show = (on) => {
    sec.hidden = !on;
    row.querySelector('.mz-toggle-desc').hidden = on;
  };
  show(p.crossfade);
  card.append(row, sec);
  box.append(card);
}

function renderRightPanel() {
  if (!mounted) return;
  ui.rBody.replaceChildren();
  ui.qHead.replaceChildren();
  if (!queue.length) {
    ui.rBody.append(el('p', 'mz-empty-small', '播放任一首歌後，待播順序會顯示在這裡'));
    return;
  }
  const nextTrack = peekNextTrack();
  if (engine.prefs.shuffle && queue.length > 2) {
    ui.qHead.append(el('span', 'mz-q-hint', `剩 ${Math.max(0, queue.length - queuePos - 1)} 首不重複`));
    const reshuf = el('button', 'mz-q-reshuf', '重新洗牌');
    reshuf.type = 'button';
    reshuf.onclick = () => {
      rebuildQueueOrder({ keepCurrent: true });
      renderRightPanel();
    };
    ui.qHead.append(reshuf);
  }
  const list = el('div', 'mz-queue');
  const start = Math.max(0, queuePos + (currentTrackIsQueued() ? 0 : 1));
  const first = start >= queue.length && nextTrack ? 0 : start;
  queue.slice(first, first + 30).forEach((t, offset) => {
    const realIdx = first + offset;
    const isCurrent = t.id === engine.currentTrack?.id;
    const item = el('button', 'mz-q-item' + (isCurrent ? ' now' : ''));
    item.type = 'button';
    const tag = isCurrent
      ? '播放中'
      : nextTrack && t.id === nextTrack.id && engine.preloadedTrackId === t.id && engine.preloadStatus === 'ready'
        ? '已預載'
        : '';
    const info = el('div', 'mz-q-info');
    info.append(el('div', 'mz-q-title', t.title), el('div', 'mz-q-sub', t.artist));
    item.append(info);
    if (tag) item.append(el('span', 'mz-q-tag' + (tag === '已預載' ? ' ready' : ''), tag));
    item.onclick = () => {
      queuePos = realIdx;
      engine.playTrack(queue[queuePos], { crossfade: engine.prefs.crossfade && engine.isPlaying, manual: true });
    };
    list.append(item);
  });
  ui.rBody.append(list);
}

function makeToggleRow(title, desc, checked, onChange) {
  const row = el('label', 'mz-toggle-row');
  const txt = el('div', 'mz-toggle-txt');
  txt.append(el('div', 'mz-toggle-title', title), el('div', 'mz-toggle-desc', desc));
  const inp = el('input', 'mz-switch');
  inp.type = 'checkbox';
  inp.checked = Boolean(checked);
  inp.onchange = () => onChange(inp.checked);
  row.append(txt, inp);
  return row;
}

const LINK_TEXT = {
  loading: '載入中…',
  reconnect: '重新連線中…',
  failed: '連不上，按紅色鍵重試',
  gone: '雲端已經沒有這首歌',
  blocked: '請再按一次播放鍵',
};

function updateNowPlayingUI() {
  if (!mounted) return;
  const t = engine.currentTrack;
  const playing = engine.isPlaying;

  ui.coverBox.classList.toggle('spinning', playing);
  if (t?.coverUrl) {
    ui.coverImg.src = t.coverUrl;
    ui.coverImg.hidden = false;
    ui.vinyl.hidden = true;
    ui.dockThumbImg.src = t.coverUrl;
    ui.dockThumbImg.hidden = false;
    ui.dockThumbIcon.style.display = 'none';
  } else {
    ui.coverImg.hidden = true;
    ui.vinyl.hidden = false;
    ui.dockThumbImg.hidden = true;
    ui.dockThumbIcon.style.display = '';
  }

  ui.nowTitle.textContent = t ? t.title : '尚未選擇歌曲';
  // 連線狀態（A 案）：歌手那行換成狀態文字，圈圈與紅色重試鍵由樣式依 data-link 畫
  const linkText = t ? (engine.link === 'blocked' && engine.mvTrack ? '請點一下影片' : LINK_TEXT[engine.link] || '') : '';
  ui.dock.dataset.link = ui.right.dataset.link = linkText ? engine.link : '';
  ui.nowArtist.textContent = linkText && mobileMq.matches ? linkText
    : t ? `${t.artist}${t.album ? ' · ' + t.album : ''}` : '點選左側歌曲或載入混音試聽';
  ui.dockTitle.textContent = t ? t.title : '尚未播放';
  ui.dockSub.textContent = linkText || (engine.isDecoding
    ? '緩衝解碼中…'
    : (t ? t.artist : '私人雲端音樂播放器'));

  ui.sheetTitle.textContent = t?.folder ? `正在播放 · ${t.folder}` : '正在播放';
  updateSheetTint(t);

  ui.nowBadges.replaceChildren();
  if (t) {
    if (t.isLocal) ui.nowBadges.append(el('span', 'mz-pill mz-pill-desk', '本機試聽'));
    const next = peekNextTrack();
    if (engine.isDecoding) {
      ui.nowBadges.append(el('span', 'mz-pill', '⏳ 緩衝解碼中…'));
    } else if (next && engine.preloadedTrackId === next.id && engine.preloadStatus === 'ready') {
      ui.nowBadges.append(el('span', 'mz-pill ok', IS_IOS ? '🎧 下一首混音就緒' : '下一首已預載'));
    } else if (next && engine.preloadStatus === 'loading') {
      ui.nowBadges.append(el('span', 'mz-pill', '預載下一首…'));
    }
  }

  const curInfo = engine.getAnalysis(t?.id);
  ui.lcdDeck.textContent = (engine.activeIdx === 0 ? 'DECK A' : 'DECK B') + (curInfo?.bpm && curInfo.bpmConfidence >= 0.25 ? ` · ${Math.round(curInfo.bpm)} BPM` : '');
  updateMixLabel();
  updateControlButtons();
  updateMiniPlayer();
  updateMvUI();
}

function updateMixLabel(isMixing = engine.mixing, progress = engine.mixProgress) {
  if (!mounted) return;
  if (isMixing) {
    const pct = Math.round(progress * 100);
    ui.lcdMix.textContent = engine.mixBeatmatched && engine.mixBpm
      ? `BEATMATCH ${pct}%`
      : `MIXING ${pct}%`;
    ui.lcdMix.classList.add('hot');
  } else if (engine.prefs.crossfade) {
    ui.lcdMix.textContent = `AUTOMIX ${engine.prefs.crossfadeSec}s`;
    ui.lcdMix.classList.remove('hot');
  } else {
    ui.lcdMix.textContent = 'AUTOMIX 關';
    ui.lcdMix.classList.remove('hot');
  }
}

function updateControlButtons() {
  if (!mounted) return;
  const playing = engine.isPlaying;
  const failed = engine.link === 'failed';
  for (const btn of [ui.btnPlay, ui.mBtnPlay]) {
    btn.replaceChildren(icon(failed ? 'ic-sync' : playing ? 'ic-pause' : 'ic-play'));
    btn.setAttribute('aria-label', failed ? '重試' : '播放或暫停');
  }
  ui.btnPlay.title = failed ? '重試（空白鍵）' : '播放 / 暫停（空白鍵）';
  ui.miniPlay.replaceChildren(icon(playing ? 'ic-pause' : 'ic-play'));
  ui.mini.classList.toggle('playing', playing);
  ui.btnShuffle.classList.toggle('active', engine.prefs.shuffle);
  ui.mBtnShuffle.classList.toggle('active', engine.prefs.shuffle);
  ui.btnRepeat.classList.toggle('active', engine.prefs.repeat !== 'off');
  ui.mBtnRepeat.classList.toggle('active', engine.prefs.repeat !== 'off');
  ui.btnRepeat.classList.toggle('one', engine.prefs.repeat === 'one');
  ui.mBtnRepeat.classList.toggle('one', engine.prefs.repeat === 'one');
  const noMix = !engine.currentTrack || queue.length < 2;
  ui.mixNowBtn.disabled = noMix;
  ui.mBtnMix.disabled = noMix;
}

function updateTimeUI() {
  if (!mounted) return;
  const cur = engine.displayTime;
  const dur = engine.displayDuration;
  if (!ui.isSeeking()) {
    const curStr = fmtTime(cur);
    const durStr = fmtTime(dur);
    ui.timeCur.textContent = curStr;
    ui.timeDur.textContent = durStr;
    ui.mTimeCur.textContent = curStr;
    // 手機「正在播放」右邊顯示剩餘時間
    ui.mTimeDur.textContent = Number.isFinite(dur) && dur > 0 ? '-' + fmtTime(Math.max(0, dur - cur)) : durStr;
    const pct = dur > 0 ? Math.min(1, cur / dur) : 0;
    const w = (pct * 100) + '%';
    ui.progFill.style.width = w;
    ui.mProgFill.style.width = w;
    ui.dockMProgFill.style.width = w;
    const v = String(Math.round(pct * 1000));
    ui.progRange.value = v;
    ui.mProgRange.value = v;
  }
  if (engine.isPlaying) saveResumeProgress(false);
  if (engine.prefs.crossfade && (!IS_IOS || engine.useIosWebAudio) && dur > 8) {
    const info = engine.getAnalysis(engine.currentTrack?.id);
    const cf = Math.min(engine.prefs.crossfadeSec, dur * 0.42);
    const smartOut = engine.prefs.crossfade && info?.outroStart
      ? Math.min(dur - cf, Math.max(dur * 0.72, info.outroStart - Math.min(2, cf * 0.35)))
      : dur - cf;
    const cfPct = Math.min(45, Math.max(5, ((dur - smartOut) / dur) * 100));
    ui.progMixZone.style.width = cfPct + '%';
    ui.progMixZone.hidden = false;
    ui.mProgMixZone.style.width = cfPct + '%';
    ui.mProgMixZone.hidden = false;
  } else {
    ui.progMixZone.hidden = true;
    ui.mProgMixZone.hidden = true;
  }
}

// ---------- 頻譜「夜光音響」（2026-12-24 主意大師選 B；手機跟電腦一樣） ----------
const LCD_BARS = 36;
const LCD_ROW = 4;          // 一格的高度（含縫）
const LCD_GAP = 2;
const LCD_MIRROR = 4;       // 倒影幾格
const LCD_NOW = ['#4FD1A5', '#F2C14E', '#FF6B4A'];  // 正在播：綠、金、紅
const LCD_NEXT = ['#9B7BFF', '#D9B8FF', '#FF8A65']; // 混音時接進來的下一首：紫
let spec = null;

function makeSpec(canvas) {
  spec?.sizer.disconnect();
  const s = { canvas, w: 0, h: 0, key: '', layers: null, level: [], peak: [], hold: [], at: 0, mixed: 0, fade: 0, raf: 0 };
  s.sizer = new ResizeObserver(([entry]) => {
    s.w = Math.round(entry.contentRect.width);
    s.h = Math.round(entry.contentRect.height);
    if (!engine?.isPlaying) drawSpectrum(null, false);
  });
  s.sizer.observe(canvas);
  return s;
}

// 三層先畫好（沒亮的底格、綠的、紫的），播放時每條只剪需要的高度貼上去，不用每格重畫光暈
function buildLcdLayers(w, h, d) {
  const barW = (w - LCD_GAP * (LCD_BARS - 1)) / LCD_BARS;
  const floor = Math.round(h * 0.76);
  const rows = Math.floor(floor / LCD_ROW);
  const layer = (colors, lit) => {
    const c = el('canvas');
    c.width = w * d;
    c.height = h * d;
    const ctx = c.getContext('2d');
    ctx.scale(d, d);
    for (let k = 0; k < rows; k++) {
      const high = k / rows;
      ctx.fillStyle = ctx.shadowColor = colors[high > 0.78 ? 2 : high > 0.55 ? 1 : 0];
      for (let i = 0; i < LCD_BARS; i++) {
        const x = i * (barW + LCD_GAP);
        ctx.globalAlpha = lit ? 1 : 0.07;
        ctx.shadowBlur = lit ? 4 * d : 0;
        ctx.fillRect(x, floor - (k + 1) * LCD_ROW + 1, barW, LCD_ROW - 1.2);
        if (!lit || k >= LCD_MIRROR) continue;
        ctx.globalAlpha = 0.22 - 0.05 * k;
        ctx.shadowBlur = 0;
        ctx.fillRect(x, floor + 2 + k * LCD_ROW, barW, LCD_ROW - 1.2);
      }
    }
    return c;
  };
  return { rows, floor, step: barW + LCD_GAP, off: layer(LCD_NOW, false), now: layer(LCD_NOW, true), next: layer(LCD_NEXT, true) };
}

// 第 i 條現在多高（0～1）：低音到高音照耳朵的感覺分配，上下限照真的歌量出來（高音本來就比低音小聲很多）
function bandLevel(data, rate, i, bars) {
  const hz = rate / 2 / data.length;
  const from = 45 * (12000 / 45) ** (i / bars) / hz;
  const to = 45 * (12000 / 45) ** ((i + 1) / bars) / hz;
  let raw = 0;
  if (to - from < 1.5) {
    const mid = (from + to) / 2;
    const b = Math.floor(mid);
    raw = data[b] + (data[b + 1] - data[b]) * (mid - b);
  } else {
    for (let b = Math.round(from); b < to; b++) raw = Math.max(raw, data[b] || 0);
  }
  const db = SPEC_MIN_DB + raw / 255 * (SPEC_MAX_DB - SPEC_MIN_DB);
  const x = i / (bars - 1);
  const low = -49 - 12 * x - 16 * x ** 3;
  const top = -20 - 30 * x;
  return Math.min(1, Math.max(0, (db - low) / (top - low)));
}

function drawSpectrum(freqData, playing, rate = 44100) {
  const s = spec;
  if (!mounted || !activeTab || !s?.w || !s.h) return;
  const ctx = s.canvas.getContext('2d');
  if (!ctx) return;
  const bars = LCD_BARS;
  const d = Math.min(3, window.devicePixelRatio || 1);
  const key = [s.w, s.h, d].join();
  if (key !== s.key) {
    s.key = key;
    s.canvas.width = s.w * d;
    s.canvas.height = s.h * d;
    s.layers = buildLcdLayers(s.w, s.h, d);
    s.level = new Array(bars).fill(0);
    s.peak = new Array(bars).fill(0);
    s.hold = new Array(bars).fill(0);
  }
  // 快快跳上去、慢慢掉下來；最高點停一下再落
  const now = performance.now();
  const dt = Math.min(0.05, (now - s.at) / 1000);
  s.at = now;
  let moving = false;
  for (let i = 0; i < bars; i++) {
    const want = playing && freqData ? bandLevel(freqData, rate, i, bars) : 0;
    s.level[i] += (want - s.level[i]) * (1 - Math.exp(-dt * (want > s.level[i] ? 55 : 6)));
    if (s.level[i] >= s.peak[i]) {
      s.peak[i] = s.level[i];
      s.hold[i] = 0.35;
    } else if ((s.hold[i] -= dt) < 0) {
      s.peak[i] = Math.max(s.level[i], s.peak[i] - dt * 0.7);
    }
    if (s.peak[i] > 0.02) moving = true;
  }
  ctx.clearRect(0, 0, s.canvas.width, s.canvas.height);
  // 混音時下一首從左邊慢慢接過來；接完整排淡回綠色
  const progress = engine.mixing ? engine.mixProgress : 0;
  if (engine.mixing) s.fade = 0;
  else if (s.mixed > 0.9) s.fade = 1;
  else s.fade = Math.max(0, s.fade - dt / 0.8);
  s.mixed = progress;
  const { rows, floor, step, off, now: nowLayer, next } = s.layers;
  ctx.drawImage(off, 0, 0);
  const paste = (layer, i, y, h) => {
    const x = Math.round((i * step - LCD_GAP / 2) * d);
    const w = Math.round(((i + 1) * step - LCD_GAP / 2) * d) - x;
    ctx.drawImage(layer, Math.max(0, x), y * d, w, h * d, Math.max(0, x), y * d, w, h * d);
  };
  const bar = (layer, i) => {
    const lit = Math.max(1, Math.round(s.level[i] * rows));
    const top = Math.round(s.peak[i] * rows);
    paste(layer, i, floor - lit * LCD_ROW, lit * LCD_ROW + 2 + Math.min(lit, LCD_MIRROR) * LCD_ROW);
    if (top > lit) paste(layer, i, floor - top * LCD_ROW, LCD_ROW);
  };
  for (let i = 0; i < bars; i++) {
    const isNext = engine.mixing && i / (bars - 1) < progress;
    bar(isNext ? next : nowLayer, i);
    if (!isNext && s.fade > 0) {
      ctx.globalAlpha = s.fade;
      bar(next, i);
      ctx.globalAlpha = 1;
    }
  }
  if (s.fade > 0) moving = true;
  // 暫停後讓光柱自己落下來，落完就停，不再重畫
  cancelAnimationFrame(s.raf);
  if (!playing && moving) s.raf = requestAnimationFrame(() => { if (spec === s && !engine.isPlaying) drawSpectrum(null, false); });
}

// 手機「正在播放」背景跟著封面顏色：取封面平均色，壓暗到白字看得清楚的亮度
let tintCoverUrl = '';
function updateSheetTint(t) {
  const url = t?.coverUrl || '';
  if (url === tintCoverUrl) return;
  tintCoverUrl = url;
  const reset = () => {
    ui.right.style.removeProperty('--mz-tint');
    ui.right.style.removeProperty('--mz-tint-hi');
  };
  if (!url) { reset(); return; }
  const img = new Image();
  img.decoding = 'async';
  img.onload = () => {
    if (tintCoverUrl !== url || !mounted) return;
    try {
      const c = document.createElement('canvas');
      c.width = 12;
      c.height = 12;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, 12, 12);
      const d = ctx.getImageData(0, 0, 12, 12).data;
      let r = 0, g = 0, b = 0, n = 0;
      for (let i = 0; i < d.length; i += 4) {
        // 鮮豔的像素權重高一點，避免整片灰
        const w = 1 + (Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2])) / 48;
        r += d[i] * w; g += d[i + 1] * w; b += d[i + 2] * w; n += w;
      }
      const [h, s] = rgbToHsl(r / n, g / n, b / n);
      const sat = Math.min(0.55, s);
      ui.right.style.setProperty('--mz-tint', hslCss(h, sat, 0.26));
      ui.right.style.setProperty('--mz-tint-hi', hslCss(h, sat, 0.4));
    } catch { reset(); }
  };
  img.onerror = () => { if (tintCoverUrl === url) reset(); };
  img.src = url;
}
function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? ((g - b) / d + (g < b ? 6 : 0)) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, s, l];
}
function hslCss(h, s, l) {
  return `hsl(${Math.round(h)} ${Math.round(s * 100)}% ${Math.round(l * 100)}%)`;
}

// 電腦版三欄高度配合螢幕：打開音樂區時，三欄＋下方播放列剛好放進一個畫面，播放列不壓住任何東西
function fitDesktopLayout() {
  if (!mounted || !activeTab || !ui.grid) return;
  if (window.innerWidth <= 1040) {
    ui.grid.style.removeProperty('--mz-fit-h');
    return;
  }
  const top = ui.grid.getBoundingClientRect().top + window.scrollY;
  const dockH = ui.dock.offsetHeight || 96;
  // 16 = 三欄和播放列的間距；18 = 播放列下緣留白與陰影
  const h = Math.round(window.innerHeight - top - 16 - dockH - 18);
  ui.grid.style.setProperty('--mz-fit-h', Math.max(540, h) + 'px');
}

function updateMiniPlayer() {
  if (!mounted) return;
  const show = unlocked && !activeTab && Boolean(engine.currentTrack);
  ui.mini.hidden = !show;
  if (!show) { ui.mini.classList.remove('open'); return; }
  ui.miniTitle.textContent = engine.currentTrack.title;
  ui.miniSub.textContent = engine.currentTrack.artist;
}

function renderAll() {
  if (!mounted) return;
  renderSidebar();
  renderStatusCard();
  renderTrackList();
  renderRightPanel();
  updateNowPlayingUI();
  updateTimeUI();
  if (!engine.isPlaying) drawSpectrum(null, false);
}

// ---------- 對外介面（由 app.js 呼叫） ----------
export function initMusic(opts = {}) {
  if (initialized) return;
  initialized = true;
  callbacks = { ...callbacks, ...opts };
  let wasPlaying = false;
  engine = new CrossfadeEngine({
    findMv,
    makeMvPlayer: (cb) => new MvPlayer(ui.mvStage, cb),
    onMvState: () => {
      renderRightPanel();
      updateMvUI();
    },
    onMvBroken: (track, id) => { mvBroken.add(id); },
    onTrackChanged: (track) => {
      if (mvView === 'side') mvView = 'mid';
      learnMvFromFile(track);
      if (queue[queuePos]?.id !== track.id) {
        const index = queue.findIndex((entry) => entry.id === track.id);
        if (index >= 0) queuePos = index;
      }
      if (cloudState.playError) {
        cloudState.playError = '';
        renderStatusCard();
      }
      pushRecentId(track.id);
      saveResumeProgress(true, true);
      updateMediaSession(track);
      syncPlayingRowHighlight();
      scheduleListAids();
      renderRightPanel();
      updateNowPlayingUI();
      // 換歌當下立刻背景預載下一首（iPhone 亮屏混音模式等本首解碼起播後再抓下一首，讓本首獨享頻寬且絕不錯過排程）
      const next = peekNextTrack();
      if (next && !(engine.useIosWebAudio && engine.isDecoding) && next.id !== engine.preloadedTrackId) {
        engine.preloadNext(next);
      }
    },
    onTrackRestored: (track, { scroll = true } = {}) => {
      if (cloudState.playError) cloudState.playError = '';
      updateMediaSession(track);
      renderAll();
      // 僅在電腦版獨立捲動框內把上次聽的歌捲到視線內；手機版絕不強制把整頁往下拉！
      if (scroll && !mobileMq.matches) {
        requestAnimationFrame(() => {
          ui.trackWrap?.querySelector('.mz-row.playing')?.scrollIntoView({ block: 'nearest' });
        });
      }
    },
    onSeeked: () => {
      saveResumeProgress(true, true);
      updateMediaSessionState(true);
    },
    onAnalysisReady: () => {
      updateNowPlayingUI();
      updateTimeUI();
    },
    onPlayState: () => {
      const playing = engine.isPlaying;
      const started = playing && !wasPlaying;
      wasPlaying = playing;
      if (playing && cloudState.playError) {
        cloudState.playError = '';
        renderStatusCard();
      }
      saveResumeProgress(true, started);
      updateMediaSessionState(true);
      syncPlayingRowHighlight();
      updateNowPlayingUI();
    },
    onTimeUpdate: () => {
      updateTimeUI();
      if (engine.isPlaying) updateMediaSessionState(false);
    },
    onMixState: (isMixing, progress) => updateMixLabel(isMixing, progress),
    onPreloadChange: () => {
      updateNowPlayingUI();
      renderRightPanel();
    },
    onRequestPreload: () => {
      const next = peekNextTrack();
      if (!next) return;
      const needIosSchedule = engine.useIosWebAudio && engine.isPlaying && engine.prefs.crossfade && !engine.iosScheduled && engine.preloadStatus !== 'loading';
      if (next.id !== engine.preloadedTrackId || needIosSchedule) {
        engine.preloadNext(next);
      }
    },
    onAutoCrossfade: (dur) => {
      playNext({ auto: true, durationSec: dur });
    },
    onTrackEnded: () => {
      playNext({ auto: true, durationSec: 0 });
    },
    getNextTrack: () => peekNextTrack(),
    onIosAutoPromoted: (track) => handleIosAutoPromoted(track),
    onIosModeChanged: () => syncIosModeUI(),
    onSpectrum: (data, playing, rate) => drawSpectrum(data, playing, rate),
    onAuthExpired: () => {
      if (!unlocked) return;
      saveResumeProgress(true);
      callbacks.onAuthExpired();
    },
    onLinkState: () => updateNowPlayingUI(),
    // 雲端歌單換過時，重抓歌單找回同一首（找不到就回 null）
    onTrackGone: async (track) => {
      while (libraryRequest) await new Promise((resolve) => setTimeout(resolve, 200));
      await fetchCloudLibrary(false);
      return findSameSong(track);
    },
    onError: (msg) => {
      cloudState.playError = msg;
      renderStatusCard();
    },
  });
  // 關掉分頁、重整或切背景時立刻記住最後聽到哪一秒；回到畫面時補回防休眠鎖
  window.addEventListener('pagehide', () => saveResumeProgress(true));
  window.addEventListener('beforeunload', () => saveResumeProgress(true));
  onAway(() => {
    if (away()) saveResumeProgress(true);
    syncMvAway();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      saveResumeProgress(true);
      syncMvAway();
    } else if (engine) {
      afterMvLogin();
      syncMvAway();
      engine.syncWakeLock();
      // iPhone 切回畫面時，若混音模式正在播但 AudioContext 被系統打斷（interrupted），自動喚醒
      if (engine.useIosWebAudio && engine.isPlaying && engine.iosCtx && engine.iosCtx.state !== 'running') {
        engine.iosCtx.resume().catch(() => {});
        if (engine.iosKeepAlive?.paused) {
          engine.iosKeepAliveIgnoreUntil = Date.now() + 250;
          engine.iosKeepAlive.play().catch(() => {});
        }
      }
    }
  });

  // 視窗大小改變時重新配合螢幕高度；手機／電腦切換時重畫靜止頻譜的樣式
  let fitTimer = 0;
  window.addEventListener('resize', () => {
    clearTimeout(fitTimer);
    fitTimer = setTimeout(() => { fitDesktopLayout(); syncMvAway(); updateMvUI(); }, 120);
    updateMvUI();
    scheduleListAids();
  });
  // 手機歌單跟著整頁捲動：捲動時更新快速捲動把手與浮動按鈕
  window.addEventListener('scroll', () => {
    if (mounted && activeTab && mobileMq.matches) scheduleListAids(true);
  }, { passive: true });
  mobileMq.addEventListener('change', () => {
    if (mounted && engine && !engine.isPlaying) drawSpectrum(null, false);
  });
  document.fonts?.ready.then(() => fitDesktopLayout());

  // 電腦鍵盤快捷鍵僅在初始化時綁定一次，鎖上再重新解鎖絕不會重複疊加觸發
  document.addEventListener('keydown', (e) => {
    if (!unlocked || !activeTab || !mounted) return;
    if (document.querySelector('dialog[open]')) return;
    if (e.key === 'Escape' && mvLayout() === 'big') { if (mvCanShrink()) growMv(); else engine.setMv(false); return; }
    if (e.key === 'Escape' && mobileSheetOpen) { setMobileSheet(false); return; }
    if (e.defaultPrevented || (e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])'))) return;
    if (e.code === 'Space') {
      if (e.target instanceof Element && e.target.closest('button, a[href], summary, [role="button"], [role="tab"]')) return;
      e.preventDefault();
      ui.btnPlay?.click();
    } else if (e.key === 'ArrowRight' && e.shiftKey) {
      e.preventDefault();
      playNext({ auto: false });
    } else if (e.key === 'ArrowLeft' && e.shiftKey) {
      e.preventDefault();
      playPrev();
    } else if (e.key === 'ArrowRight' && engine.currentTrack) {
      e.preventDefault();
      engine.seek(engine.displayTime + 5);
    } else if (e.key === 'ArrowLeft' && engine.currentTrack) {
      e.preventDefault();
      engine.seek(Math.max(0, engine.displayTime - 5));
    }
  });
}

export function setMusicUnlocked(isUnlocked) {
  const next = Boolean(isUnlocked);
  if (next === unlocked) return;
  unlocked = next;
  if (unlocked) {
    mountUI();
    fetchCloudLibrary(false);
    loadMvMap();
  } else {
    mvMap = {};
    mvMine = {};
    mvBroken = new Set();
    mvAsked = new Set();
    mvView = null;
    libraryRequest?.abort();
    libraryRequest = null;
    activeTab = false;
    resumeApplied = false;
    navView = 'all';
    selectedFolder = '';
    selectedGroup = '';
    searchQuery = '';
    sortBy = 'default';
    cloudState = { configured: false, provider: 'none', folderName: '/Music', region: 'auto', error: '', loading: false, lastSyncAt: '' };
    clearListObserver();
    setMobileSheet(false);
    engine?.stopAllAndClear();
    if ('mediaSession' in navigator) {
      const session = navigator.mediaSession;
      session.metadata = null;
      session.playbackState = 'none';
      for (const action of ['play', 'pause', 'previoustrack', 'nexttrack', 'seekto']) {
        try { session.setActionHandler(action, null); } catch { /* 瀏覽器可能不支援這個操作 */ }
      }
      session.setPositionState?.();
    }
    for (const u of localUrls) URL.revokeObjectURL(u);
    localUrls = [];
    localTracks = [];
    cloudTracks = [];
    cloudChangelog = [];
    localChangelog = [];
    folders = [];
    sourceList = [];
    queue = [];
    queuePos = -1;
    callbacks.onCount(0);
    const root = document.getElementById('music-zone');
    const mini = document.getElementById('mini-player');
    if (root) { root.hidden = true; root.replaceChildren(); }
    if (mini) { mini.hidden = true; mini.replaceChildren(); }
    mounted = false;
  }
}

/** 播宣傳短片時先停音樂 */
export function pauseMusic() { if (engine?.isPlaying) engine.togglePlay?.(); }

/** 給 app.js 的 guardBack 使用：手機返回鍵先收起整頁 MV 或「正在播放」面板，不直接踢出網站 */
export function hasMusicBackLayer() {
  if (!unlocked || !activeTab || !mounted) return false;
  return mvLayout() === 'big' || mobileSheetOpen;
}
export function closeMusicBackLayer() {
  if (!unlocked || !activeTab || !mounted) return;
  if (mvLayout() === 'big') {
    if (mvCanShrink()) growMv(); else engine?.setMv(false);
    return;
  }
  if (mobileSheetOpen) setMobileSheet(false);
}

export function setMusicActive(isActive) {
  activeTab = Boolean(isActive) && unlocked;
  if (!activeTab) {
    setMobileSheet(false);
    engine?.setMv(false); // 離開音樂區看不到影片：接回音樂繼續聽
  }
  const root = document.getElementById('music-zone');
  if (root) root.hidden = !activeTab;
  if (activeTab && unlocked) {
    mountUI();
    renderAll();
    requestAnimationFrame(fitDesktopLayout);
  }
  updateMiniPlayer();
}
