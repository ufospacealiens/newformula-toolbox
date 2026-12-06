// 極致音樂引擎純演算法模組：
// 1. 音訊能量與節拍深度分析（BPM、鼓點相位、前奏空白跳過點、尾奏切出點、響度平衡）
// 2. DJ 級變速不變調對拍混音規劃（Beatmatching + 緊湊零冷場過渡）
// 3. 真正不重複、防同歌手連莊、跨次記憶的真隨機洗牌（Smart Fisher-Yates Bag Shuffle）

// ---------- 1. 加密級均勻隨機數 ----------
function randFloat() {
  if (globalThis.crypto?.getRandomValues) {
    const a = new Uint32Array(1);
    globalThis.crypto.getRandomValues(a);
    return a[0] / 4294967296;
  }
  return Math.random();
}

// ---------- 2. 真正不重複＋防同歌手連莊＋記住近期聽過的真隨機洗牌 ----------
export function buildSmartShuffleOrder(tracks, { currentId = '', recentIds = [], randomFn = randFloat } = {}) {
  const list = Array.isArray(tracks) ? [...tracks] : [];
  if (list.length <= 1) return list;

  // 若指定了目前正在播的歌，固定放第 0 位，其餘全部重新洗牌
  let head = null;
  const pool = [];
  for (const t of list) {
    if (currentId && !head && t.id === currentId) head = t;
    else pool.push(t);
  }

  // 把「最近剛聽過的歌」跟「還沒聽過的新鮮歌」分成兩池：新鮮歌優先排前面，近期歌放後半段再洗牌
  const recentSet = new Set(Array.isArray(recentIds) ? recentIds : []);
  const fresh = [];
  const stale = [];
  for (const t of pool) {
    if (recentSet.has(t.id)) stale.push(t);
    else fresh.push(t);
  }

  const fisherYates = (arr) => {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(randomFn() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  };

  // 若全部都在最近清單裡（例如歌單很小只有幾首歌），就一起整包重新洗
  const ordered = fresh.length
    ? [...fisherYates(fresh), ...fisherYates(stale)]
    : fisherYates(pool);

  // 反聚集防連莊（Anti-Clumping）：避免連續播同一個歌手或同一個專輯/資料夾
  const result = head ? [head] : [];
  const remaining = [...ordered];
  while (remaining.length) {
    const prev = result[result.length - 1];
    const prev2 = result[result.length - 2];
    if (!prev || remaining.length === 1) {
      result.push(remaining.shift());
      continue;
    }

    // 在接下來最多 12 個候選裡找第一個「歌手不同且資料夾也不同」的（優先），次選「歌手不同」
    const windowLen = Math.min(remaining.length, 12);
    let pickIdx = -1;
    const prevArtist = (prev.artist || '').toLowerCase();
    const prev2Artist = (prev2?.artist || '').toLowerCase();
    const prevFolder = prev.folder || '';

    for (let i = 0; i < windowLen; i++) {
      const cand = remaining[i];
      const ca = (cand.artist || '').toLowerCase();
      const cf = cand.folder || '';
      if (ca !== prevArtist && ca !== prev2Artist && cf !== prevFolder) {
        pickIdx = i;
        break;
      }
    }
    if (pickIdx < 0) {
      for (let i = 0; i < windowLen; i++) {
        const ca = (remaining[i].artist || '').toLowerCase();
        if (ca !== prevArtist) {
          pickIdx = i;
          break;
        }
      }
    }
    if (pickIdx < 0) pickIdx = 0;
    result.push(remaining.splice(pickIdx, 1)[0]);
  }

  return result;
}

// ---------- 3. 音訊深度掃描（BPM、重拍相位、前奏跳過、尾奏切出、響度平衡） ----------
// 接受單聲道 Float32Array PCM 與取樣率（可由 AudioBuffer 混合左右聲道得來，方便單元測試）
export function analyzeAudioPCM(mono, sampleRate) {
  const duration = mono.length / sampleRate;
  if (!Number.isFinite(duration) || duration < 4) {
    return {
      duration: Math.max(0, duration || 0),
      introOffset: 0,
      outroStart: Math.max(0, (duration || 0) - 4),
      bpm: 0,
      bpmConfidence: 0,
      beatPhase: 0,
      rms: 0.15,
      gainNorm: 1,
    };
  }

  // 以每格 20ms（50 FPS）計算短時能量包絡與低頻瞬變（抓鼓點用）
  const hop = Math.max(64, Math.round(sampleRate * 0.02));
  const frames = Math.floor(mono.length / hop);
  const rmsEnv = new Float32Array(frames);
  const lowEnv = new Float32Array(frames);

  // 一階低通濾波器（約 170Hz）專門提取底鼓與貝斯節奏，避開人聲干擾
  const alpha = (2 * Math.PI * 170) / (sampleRate + 2 * Math.PI * 170);
  let lp = 0;

  let peakRms = 0;
  let totalSq = 0;
  for (let f = 0; f < frames; f++) {
    const start = f * hop;
    const end = Math.min(mono.length, start + hop);
    let sq = 0;
    let lsq = 0;
    for (let i = start; i < end; i++) {
      const s = mono[i];
      sq += s * s;
      lp += alpha * (s - lp);
      lsq += lp * lp;
    }
    const len = Math.max(1, end - start);
    const r = Math.sqrt(sq / len);
    rmsEnv[f] = r;
    lowEnv[f] = Math.sqrt(lsq / len);
    if (r > peakRms) peakRms = r;
    totalSq += sq;
  }

  const globalRms = Math.sqrt(totalSq / Math.max(1, mono.length));
  // 目標響度 -15 dBFS (~0.178)，限制自動平衡範圍在 0.65x ~ 1.45x（約 ±3.5dB）避免過度放大雜訊
  const gainNorm = globalRms > 0.01
    ? Math.max(0.65, Math.min(1.45, 0.175 / globalRms))
    : 1;

  const frameSec = hop / sampleRate;

  // (A) 尋找前奏真正進聲音的點（掃描前 14 秒或前 20%，跳過死寂與極小聲雜訊，保留 0.12s 自然進氣）
  const introThresh = Math.max(0.012, peakRms * 0.075);
  const maxIntroFrame = Math.min(frames - 1, Math.floor(Math.min(14, duration * 0.22) / frameSec));
  let introFrame = 0;
  for (let f = 0; f < maxIntroFrame; f++) {
    // 連續 3 格（60ms）高於門檻才算真正有聲音，避免爆音誤判
    if (rmsEnv[f] >= introThresh && rmsEnv[Math.min(frames - 1, f + 1)] >= introThresh && rmsEnv[Math.min(frames - 1, f + 2)] >= introThresh) {
      introFrame = Math.max(0, f - 6); // 往回留 120ms 保留第一個音頭完整度
      break;
    }
  }
  const introOffset = introFrame > 8 ? Number((introFrame * frameSec).toFixed(2)) : 0;

  // (B) 尋找尾奏結束點（從最後往前找最後一個有顯著聲音的位置，加上尋找尾聲能量墜落段）
  const tailSilenceThresh = Math.max(0.014, peakRms * 0.085);
  let lastAudibleFrame = frames - 1;
  while (lastAudibleFrame > frames * 0.65 && rmsEnv[lastAudibleFrame] < tailSilenceThresh) {
    lastAudibleFrame--;
  }
  const audibleEnd = Math.min(duration, (lastAudibleFrame + 4) * frameSec);

  // 同時掃描最後 22 秒內，是否已進入連續低能量淡出尾奏（低於主體均值的 38% 持續 1.6 秒）
  const fadeDropThresh = Math.max(tailSilenceThresh * 1.4, globalRms * 0.36);
  const scanTailFrom = Math.max(Math.floor(frames * 0.72), Math.floor((audibleEnd - 22) / frameSec));
  let outroStart = audibleEnd;
  let lowRun = 0;
  for (let f = scanTailFrom; f <= lastAudibleFrame; f++) {
    if (rmsEnv[f] < fadeDropThresh) {
      lowRun++;
      if (lowRun >= 80) { // 連續 1.6 秒明顯低能量尾奏
        outroStart = Math.max(duration * 0.72, (f - 65) * frameSec);
        break;
      }
    } else {
      lowRun = 0;
    }
  }
  outroStart = Number(Math.min(audibleEnd, Math.max(duration * 0.68, outroStart)).toFixed(2));

  // (C) BPM 精準偵測：使用低頻瞬變流（Onset Flux）＋ 自相關（Autocorrelation）
  // 取中段 12% ~ 85%（最長分析 60 秒）避開慢前奏和淡出尾奏
  const fStart = Math.floor(frames * 0.12);
  const fEnd = Math.min(frames - 1, Math.min(Math.floor(frames * 0.85), fStart + Math.floor(60 / frameSec)));
  const segLen = fEnd - fStart;

  let bpm = 0;
  let bpmConfidence = 0;
  let beatPhase = introOffset;

  if (segLen > 120) {
    // 結合低頻與全頻上升沿（只取能量變強的瞬間，對鼓點極敏感）
    const flux = new Float32Array(segLen);
    let fluxMean = 0;
    for (let i = 1; i < segLen; i++) {
      const idx = fStart + i;
      const dLow = Math.max(0, lowEnv[idx] - lowEnv[idx - 1]);
      const dAll = Math.max(0, rmsEnv[idx] - rmsEnv[idx - 1]);
      flux[i] = dLow * 1.6 + dAll * 0.6;
      fluxMean += flux[i];
    }
    fluxMean /= segLen;
    // 去均值並只保留明顯鼓點脈衝
    let fluxEnergy = 0;
    for (let i = 0; i < segLen; i++) {
      const v = Math.max(0, flux[i] - fluxMean * 1.15);
      flux[i] = v;
      fluxEnergy += v * v;
    }

    if (fluxEnergy > 1e-6) {
      // 搜尋 72 ~ 168 BPM 對應的 lag（格數）
      const minLag = Math.max(10, Math.floor((60 / 168) / frameSec));
      const maxLag = Math.min(Math.floor(segLen / 3), Math.ceil((60 / 72) / frameSec));
      const scores = new Float32Array(maxLag + 1);
      let bestLag = 0;
      let bestScore = 0;
      let avgScore = 0;
      let countLag = 0;

      for (let lag = minLag; lag <= maxLag; lag++) {
        let sum = 0;
        const limit = segLen - lag;
        for (let i = 0; i < limit; i++) sum += flux[i] * flux[i + lag];
        // 加上二倍 lag（2 拍）和半倍 lag 諧波加權，避免抓錯半拍或倍拍
        let harmonic = sum / limit;
        if (lag * 2 < segLen * 0.7) {
          let sum2 = 0;
          const lim2 = segLen - lag * 2;
          for (let i = 0; i < lim2; i++) sum2 += flux[i] * flux[i + lag * 2];
          harmonic += 0.5 * (sum2 / lim2);
        }
        // 輕微偏好流行／嘻哈／舞曲最常見的 85~145 BPM 區間
        const candBpm = 60 / (lag * frameSec);
        const prior = candBpm >= 82 && candBpm <= 148 ? 1.08 : 0.96;
        const val = harmonic * prior;
        scores[lag] = val;
        avgScore += val;
        countLag++;
        if (val > bestScore) {
          bestScore = val;
          bestLag = lag;
        }
      }

      avgScore = countLag ? avgScore / countLag : 0;
      if (bestLag > 0 && avgScore > 0) {
        // 拋物線插值微調 lag 到次格精準度（大幅降低 ±2 BPM 量化誤差）
        let refinedLag = bestLag;
        if (bestLag > minLag && bestLag < maxLag) {
          const y1 = scores[bestLag - 1];
          const y2 = scores[bestLag];
          const y3 = scores[bestLag + 1];
          const denom = y1 - 2 * y2 + y3;
          if (Math.abs(denom) > 1e-9) {
            const delta = Math.max(-0.5, Math.min(0.5, 0.5 * (y1 - y3) / denom));
            refinedLag = bestLag + delta;
          }
        }
        let rawBpm = 60 / (refinedLag * frameSec);
        // 歸一到自然範圍 75 ~ 160 BPM
        while (rawBpm < 75) rawBpm *= 2;
        while (rawBpm > 160) rawBpm /= 2;
        bpm = Math.round(rawBpm * 10) / 10;
        // 信心度：峰值相對於平均的突出程度（> 1.5 代表節奏明確）
        bpmConfidence = Math.min(1, Math.max(0, (bestScore / avgScore - 1.15) / 1.4));

        // 找鼓點相位（0 ~ beatSec）：把前 25 秒的 flux 折疊進一個節拍週期，找能量最高點即為正拍落點
        const beatSec = 60 / bpm;
        const bins = 24;
        const hist = new Float32Array(bins);
        const phaseEnd = Math.min(frames - 1, Math.floor(Math.min(35, duration * 0.5) / frameSec));
        for (let f = Math.max(1, introFrame); f < phaseEnd; f++) {
          const d = Math.max(0, lowEnv[f] - lowEnv[f - 1]);
          const t = f * frameSec;
          const b = Math.floor(((t % beatSec) / beatSec) * bins) % bins;
          hist[b] += d;
        }
        let bestBin = 0;
        for (let b = 1; b < bins; b++) if (hist[b] > hist[bestBin]) bestBin = b;
        beatPhase = Number(((bestBin / bins) * beatSec).toFixed(3));
      }
    }
  }

  return {
    duration: Number(duration.toFixed(2)),
    introOffset,
    outroStart,
    audibleEnd: Number(audibleEnd.toFixed(2)),
    bpm,
    bpmConfidence: Number(bpmConfidence.toFixed(2)),
    beatPhase,
    rms: Number(globalRms.toFixed(4)),
    gainNorm: Number(gainNorm.toFixed(3)),
  };
}

// ---------- 4. 計算「零冷場 ＋ DJ 對拍混音」交接方案 ----------
export function computeBeatmatchPlan(fromInfo, toInfo, { baseCrossfadeSec = 6, currentTime = 0, manual = false } = {}) {
  const introStart = toInfo?.introOffset || 0;
  const baseDur = Math.max(1.2, Math.min(12, Number(baseCrossfadeSec) || 6));

  // 檢查兩首歌是否都有明確節拍且相容（直接相近，或 2 倍/半倍拍相容，速差在 ±10% 以內）
  const bpmA = fromInfo?.bpm || 0;
  const bpmB = toInfo?.bpm || 0;
  const confident = (fromInfo?.bpmConfidence || 0) >= 0.25 && (toInfo?.bpmConfidence || 0) >= 0.25 && bpmA > 0 && bpmB > 0;

  let beatmatched = false;
  let matchedBpm = 0;
  let startRate = 1;
  let fadeSec = manual ? Math.min(2.8, Math.max(1.6, baseDur * 0.55)) : baseDur;
  let alignStartSec = introStart;
  let waitForBeatSec = 0;

  if (confident) {
    // 測試 1x、2x、0.5x 三種拍速關係，挑最接近 1.0 倍速的
    const candidates = [bpmA / bpmB, (bpmA * 2) / bpmB, (bpmA * 0.5) / bpmB];
    let bestRatio = 1;
    let bestDist = Infinity;
    for (const r of candidates) {
      const dist = Math.abs(r - 1);
      if (dist < bestDist) {
        bestDist = dist;
        bestRatio = r;
      }
    }

    // 速度差在 ±10% 以內 → 啟動變速不變調 DJ 對拍！
    if (bestDist <= 0.10) {
      beatmatched = true;
      startRate = Number(bestRatio.toFixed(4));
      matchedBpm = Math.round(bpmA);

      // 讓混音長度剛好對齊 4 拍 / 8 拍 / 12 拍 / 16 拍的整數倍，聽感極度順耳！
      const beatSecA = 60 / bpmA;
      const targetBeats = manual ? 4 : Math.max(4, Math.min(16, Math.round(baseDur / beatSecA / 4) * 4));
      fadeSec = Number(Math.max(1.5, Math.min(12, targetBeats * beatSecA)).toFixed(2));

      // 對準下一首歌的進歌正拍（在 introOffset 附近抓最接近的正拍）
      const beatSecB = 60 / bpmB;
      if (Number.isFinite(toInfo.beatPhase)) {
        const k = Math.max(0, Math.floor((introStart - toInfo.beatPhase) / beatSecB));
        const snapped = toInfo.beatPhase + k * beatSecB;
        if (snapped >= 0 && Math.abs(snapped - introStart) <= beatSecB) {
          alignStartSec = Number(snapped.toFixed(3));
        }
      }

      // 算出目前播放曲目距離「下一個正拍」還剩幾毫秒（自動混音時等待這一點點時間精準踩拍，最多不超過 1 拍）
      if (Number.isFinite(fromInfo.beatPhase) && currentTime > 0) {
        const rel = ((currentTime - fromInfo.beatPhase) % beatSecA + beatSecA) % beatSecA;
        const toNextBeat = rel < 0.04 ? 0 : beatSecA - rel;
        waitForBeatSec = Number((toNextBeat <= beatSecA * 0.9 ? toNextBeat : 0).toFixed(3));
      }
    } else if (!manual) {
      // 節奏差很多（例如慢歌接快歌）：走緊湊平滑過渡（縮到 3.5~5 秒），零空白、不拉扯音速
      fadeSec = Number(Math.min(baseDur, 4.5).toFixed(2));
    }
  }

  return {
    beatmatched,
    matchedBpm,
    startRate,
    endRate: 1,
    fadeSec,
    toStartSec: alignStartSec,
    waitForBeatSec: manual ? Math.min(0.28, waitForBeatSec) : waitForBeatSec,
    fromGainNorm: fromInfo?.gainNorm || 1,
    toGainNorm: toInfo?.gainNorm || 1,
  };
}
