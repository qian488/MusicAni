'use strict';

/**
 * BPMTracker — 基于 onset 包络的 BPM 估计与节拍相位跟踪
 *
 * 设计要点：
 *   1. 环形缓冲区按「时间」而非「帧数」保留最近 historySeconds 秒的 onset 强度，
 *      因此帧率波动、掉帧都不会改变统计窗口的物理长度。
 *   2. 峰值挑选：局部极大值 且 强度 > 局部均值 × 1.3，并带一个绝对下限抑制噪声。
 *   3. BPM 估计：对挑选出的峰值间隔做直方图投票；每个间隔可折算成多个八度候选
 *      （×2 / ÷2 …），用中心 120 BPM 的对数高斯先验做八度纠错，再对峰邻域做
 *      加权质心细化，得到亚 BPM 精度的估计。
 *   4. 相位推进：period = 60000 / bpm，以上次拍点为锚点计算 phase∈[0,1)；
 *      当真实 onset 落在预测拍点附近时，小步校准锚点，使节拍与音乐保持锁定。
 *
 * 本文件不依赖任何外部库，可由经典 <script> 标签直接加载；
 * 在无 window 的环境（如 Node）下回退挂到 globalThis，便于离线测试。
 */

// 中心 BPM（对数高斯先验的均值）——流行音乐最常见的速度区间
const PRIOR_CENTER_BPM = 120;
// 先验标准差，单位：八度（log2）。0.6 表示对 ±1 个八度有约 0.25 的相对权重
const PRIOR_SIGMA_OCT = 0.6;
// 峰值判定：局部窗口半径（毫秒）与「大于局部均值 × 倍率」
const PEAK_RADIUS_MS = 100;
const PEAK_MEAN_RATIO = 1.3;
const PEAK_MIN_STRENGTH = 0.04;
// 可被视作节拍的峰值间隔范围（毫秒）：50 BPM ~ 500 BPM，留足八度纠错空间
const MIN_INTERVAL_MS = 120;
const MAX_INTERVAL_MS = 2400;
// 直方图分辨率（BPM/格）
const BPM_BIN_WIDTH = 0.5;

class BPMTracker {
  /**
   * @param {Object} [options]
   * @param {number[]} [options.bpmRange=[60,180]] 期望的 BPM 输出范围
   * @param {number} [options.historySeconds=12] 环形缓冲区保留的秒数
   */
  constructor(options = {}) {
    const range = Array.isArray(options.bpmRange) && options.bpmRange.length === 2
      ? options.bpmRange
      : [60, 180];
    const lo = Number(range[0]);
    const hi = Number(range[1]);
    this.minBpm = Number.isFinite(lo) && lo > 0 ? lo : 60;
    this.maxBpm = Number.isFinite(hi) && hi > this.minBpm ? hi : 180;

    const seconds = Number(options.historySeconds);
    this.historyMs = (Number.isFinite(seconds) && seconds > 0 ? seconds : 12) * 1000;

    // 环形缓冲区容量：按最坏情况（约 4ms 一帧）估算，保证时间窗口装得下
    this._cap = Math.min(8192, Math.max(512, Math.ceil(this.historyMs / 4)));
    this._bufT = new Float64Array(this._cap);
    this._bufV = new Float32Array(this._cap);
    this._bufId = new Float64Array(this._cap);
    this.reset();
  }

  /** 当前估计的 BPM（只读） */
  get bpm() { return this._bpm; }
  /** 当前估计置信度（只读） */
  get confidence() { return this._confidence; }

  /** 清空所有状态（切换音频源时调用） */
  reset() {
    this._head = 0;
    this._count = 0;
    this._nextId = 0;
    this._scannedId = 0;   // 已完成峰值判定的最大样本 id
    this._peaks = [];       // 已挑选出的峰值时间戳（毫秒）
    this._lastEstimateMs = -Infinity;

    this._bpm = 0;
    this._confidence = 0;
    this._lastBeatMs = 0;   // 最近一个拍点（锚点）时间
    this._lastCycle = 0;    // 上一帧所处的拍周期序号，用于检测「越过拍点」
    this._calibrated = false;
  }

  /** 写入一个样本并淘汰超出时间窗口的旧数据 */
  _pushSample(t, v) {
    const idx = (this._head + this._count) % this._cap;
    this._bufT[idx] = t;
    this._bufV[idx] = v;
    this._bufId[idx] = ++this._nextId;
    if (this._count < this._cap) {
      this._count++;
    } else {
      // 缓冲区已满：刚写入的位置就是最旧元素，前移 head 完成覆盖
      this._head = (this._head + 1) % this._cap;
    }
    const cutoff = t - this.historyMs;
    while (this._count > 0 && this._bufT[this._head] < cutoff) {
      this._head = (this._head + 1) % this._cap;
      this._count--;
    }
  }

  /**
   * 增量扫描「已成熟」的样本（即其后已有足够未来数据可供比较），
   * 返回本次新发现的峰值时间数组。
   */
  _detectPeaks(now) {
    const fresh = [];
    const radius = PEAK_RADIUS_MS;

    for (let k = 0; k < this._count; k++) {
      const idx = (this._head + k) % this._cap;
      const id = this._bufId[idx];
      if (id <= this._scannedId) continue;

      const ti = this._bufT[idx];
      // 样本还不够「老」：后续样本更不成熟，直接停止本轮扫描
      if (now - ti < radius) break;

      const vi = this._bufV[idx];
      if (vi >= PEAK_MIN_STRENGTH) {
        let sum = 0;
        let n = 0;
        let hasGreater = false;
        let hasEqualEarlier = false;
        for (let j = 0; j < this._count; j++) {
          const jdx = (this._head + j) % this._cap;
          const tj = this._bufT[jdx];
          if (Math.abs(tj - ti) > radius) continue;
          const vj = this._bufV[jdx];
          sum += vj;
          n++;
          if (vj > vi + 1e-9) hasGreater = true;
          else if (Math.abs(vj - vi) <= 1e-9 && tj < ti) hasEqualEarlier = true;
        }
        // 局部极大值（并列时取最早一个）且显著高于局部均值
        if (!hasGreater && !hasEqualEarlier && n > 0 && vi > (sum / n) * PEAK_MEAN_RATIO) {
          this._peaks.push(ti);
          fresh.push(ti);
        }
      }
      this._scannedId = id;
    }

    const cutoff = now - this.historyMs;
    while (this._peaks.length && this._peaks[0] < cutoff) this._peaks.shift();
    return fresh;
  }

  /**
   * 由峰值间隔估计 BPM 与置信度。
   * 返回 { bpm, confidence }，bpm 为 0 表示证据不足。
   */
  _estimateBpm() {
    const peaks = this._peaks;
    if (peaks.length < 4) return { bpm: 0, confidence: 0 };

    const intervals = [];
    for (let i = 1; i < peaks.length; i++) {
      const dt = peaks[i] - peaks[i - 1];
      if (dt >= MIN_INTERVAL_MS && dt <= MAX_INTERVAL_MS) intervals.push(dt);
    }
    if (intervals.length < 3) return { bpm: 0, confidence: 0 };

    const nBins = Math.round((this.maxBpm - this.minBpm) / BPM_BIN_WIDTH) + 1;
    const bins = new Float64Array(nBins);

    for (const dt of intervals) {
      const rawBpm = 60000 / dt;
      // 对每个间隔投票：遍历 ±2 个八度，落在范围内的候选都参与
      for (let oct = -2; oct <= 2; oct++) {
        const bpm = rawBpm * Math.pow(2, oct);
        if (bpm < this.minBpm - BPM_BIN_WIDTH || bpm > this.maxBpm + BPM_BIN_WIDTH) continue;
        const octDiff = Math.log2(bpm / PRIOR_CENTER_BPM) / PRIOR_SIGMA_OCT;
        const prior = Math.exp(-0.5 * octDiff * octDiff);
        const center = Math.round((bpm - this.minBpm) / BPM_BIN_WIDTH);
        // 用高斯核把票数摊到相邻格，抵消帧定时抖动带来的量化误差
        for (let k = -3; k <= 3; k++) {
          const bi = center + k;
          if (bi < 0 || bi >= nBins) continue;
          bins[bi] += prior * Math.exp(-0.5 * (k / 1.2) * (k / 1.2));
        }
      }
    }

    let bestBin = -1;
    let bestVal = -1;
    for (let i = 0; i < nBins; i++) {
      if (bins[i] > bestVal) { bestVal = bins[i]; bestBin = i; }
    }
    if (bestBin < 0 || bestVal <= 0) return { bpm: 0, confidence: 0 };

    // 峰邻域加权质心，得到更精细的 BPM
    let weightSum = 0;
    let valueSum = 0;
    for (let k = -3; k <= 3; k++) {
      const bi = bestBin + k;
      if (bi < 0 || bi >= nBins) continue;
      const w = bins[bi];
      weightSum += w;
      valueSum += w * (this.minBpm + bi * BPM_BIN_WIDTH);
    }
    let bpm = weightSum > 0 ? valueSum / weightSum : this.minBpm + bestBin * BPM_BIN_WIDTH;
    bpm = Math.max(this.minBpm, Math.min(this.maxBpm, bpm));

    // 一致性：有多少间隔在允许误差内支持该 BPM
    let matched = 0;
    for (const dt of intervals) {
      const rawBpm = 60000 / dt;
      let bestErr = Infinity;
      for (let oct = -2; oct <= 2; oct++) {
        const candidate = rawBpm * Math.pow(2, oct);
        if (candidate < this.minBpm || candidate > this.maxBpm) continue;
        bestErr = Math.min(bestErr, Math.abs(candidate - bpm) / bpm);
      }
      if (bestErr < 0.06) matched++;
    }
    const consistency = matched / intervals.length;
    const priorAt = Math.exp(-0.5 * Math.pow(Math.log2(bpm / PRIOR_CENTER_BPM) / PRIOR_SIGMA_OCT, 2));
    const coverage = Math.min(1, intervals.length / 8);
    const confidence = Math.max(0, Math.min(1, consistency * coverage * (0.5 + 0.5 * priorAt)));

    return { bpm, confidence };
  }

  /**
   * 每帧喂入 onset 强度（0~1）。
   * @param {number} onsetStrength 当前帧的 onset 强度
   * @param {number} [timestampMs] 当前帧时间戳；缺省时用 performance.now()/Date.now()
   * @returns {{bpm:number, confidence:number, phase:number, beats:boolean}}
   */
  update(onsetStrength, timestampMs) {
    let t = timestampMs;
    if (typeof t !== 'number' || !Number.isFinite(t)) {
      t = typeof performance !== 'undefined' && performance.now
        ? performance.now()
        : Date.now();
    }
    let v = Number(onsetStrength);
    if (!Number.isFinite(v)) v = 0;
    v = Math.max(0, Math.min(1, v));

    // 1) 写入并按时间淘汰
    this._pushSample(t, v);

    // 2) 增量挑选峰值
    const freshPeaks = this._detectPeaks(t);

    // 3) 周期性重估 BPM（首次或未锁定时每帧都算，锁定后每 200ms 一次）
    if (t - this._lastEstimateMs >= 200 || this._bpm === 0) {
      this._lastEstimateMs = t;
      const est = this._estimateBpm();
      if (est.bpm > 0) {
        if (this._bpm === 0) {
          this._bpm = est.bpm;
          this._confidence = est.confidence;
          const lastPeak = this._peaks[this._peaks.length - 1];
          this._lastBeatMs = typeof lastPeak === 'number' ? lastPeak : t;
          this._lastCycle = 0;
          this._calibrated = true;
        } else {
          const k = 0.15 + 0.25 * est.confidence;
          this._bpm += (est.bpm - this._bpm) * k;
          this._confidence += (est.confidence - this._confidence) * 0.2;
        }
      } else {
        // 证据暂时不足（如前奏/静音）：保留估计，仅缓慢降低置信度
        this._confidence *= 0.98;
      }
    }

    let phase = 0;
    let beats = false;

    if (this._bpm > 0) {
      const period = 60000 / this._bpm;

      // 4) 用本帧新峰值校准拍点锚点：只在 onset 贴近预测拍点时微调
      if (this._calibrated && freshPeaks.length) {
        for (const tp of freshPeaks) {
          const predicted = this._lastBeatMs + Math.round((tp - this._lastBeatMs) / period) * period;
          const err = tp - predicted;
          const tolerance = Math.min(120, period * 0.22);
          if (Math.abs(err) <= tolerance) this._lastBeatMs += err * 0.35;
        }
        if (this._lastBeatMs > t) this._lastBeatMs = t;
      }

      // 5) 相位推进：跨过整数个周期即视为越过拍点
      let elapsed = t - this._lastBeatMs;
      if (elapsed < 0) elapsed = 0;
      const cycles = Math.floor(elapsed / period);
      beats = cycles > this._lastCycle;
      this._lastCycle = cycles;
      this._lastBeatMs += cycles * period;
      elapsed = t - this._lastBeatMs;
      phase = (elapsed / period) % 1;
      if (phase < 0) phase += 1;
    }

    return {
      bpm: this._bpm,
      confidence: this._confidence,
      phase,
      beats,
    };
  }
}

// 浏览器：经典 script 标签全局挂载；Node：便于离线测试
if (typeof window !== 'undefined') window.BPMTracker = BPMTracker;
else if (typeof globalThis !== 'undefined') globalThis.BPMTracker = BPMTracker;

/**
 * 计算频谱通量（spectral flux）：只累加相邻两帧频谱的正向变化，
 * 抑制衰减造成的负向波动，再归一化到 0~1。
 *
 * @param {Uint8Array|number[]} freqData    当前帧频域数据（0~255）
 * @param {Uint8Array|number[]} prevFreqData 上一帧频域数据（0~255）
 * @returns {number} 0~1 的归一化通量，可作为 BPMTracker.update 的 onsetStrength
 */
function computeSpectralFlux(freqData, prevFreqData) {
  if (!freqData || !prevFreqData) return 0;
  const n = Math.min(freqData.length, prevFreqData.length);
  if (n <= 0) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const diff = freqData[i] - prevFreqData[i];
    if (diff > 0) sum += diff;
  }
  // 严格归一化 0~1 后再适度放大，使典型音乐片段的通量落在可用的 onset 区间
  return Math.min(1, (sum / (n * 255)) * 3);
}

if (typeof window !== 'undefined') window.computeSpectralFlux = computeSpectralFlux;
else if (typeof globalThis !== 'undefined') globalThis.computeSpectralFlux = computeSpectralFlux;
