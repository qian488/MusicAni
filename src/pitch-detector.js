'use strict';

/**
 * PitchDetector — 基于 YIN 算法的基频检测
 *
 * YIN 比简单自相关更准，能抑制谐波导致的「八度错误」。
 * 为实时性能做了两点优化：
 *   1. 输入降采样（默认 4 倍，48000Hz → 12000Hz）
 *   2. 限制搜索的基频范围（默认 65–1200Hz）
 *
 * 输出：freq(Hz) / midi(音高序号) / note(音名) / clarity(0~1 清晰度)
 *
 * 稳定性过滤（参考 Accordo 调音器的做法）：
 *   保留最近若干帧的有效检测，取中值，抑制偶发的八度跳变与噪声毛刺。
 */
class PitchDetector {
  constructor(sampleRate, options = {}) {
    this.sampleRate = sampleRate;
    this.downsample = options.downsample || 4;
    this.minFreq = options.minFreq || 65;
    this.maxFreq = options.maxFreq || 1200;
    this.threshold = options.threshold || 0.14;

    this.sr = sampleRate / this.downsample;
    this.minTau = Math.floor(this.sr / this.maxFreq);
    this.maxTau = Math.ceil(this.sr / this.minFreq);
    this.buffer = new Float32Array(2048);
    this.diff = new Float32Array(this.maxTau + 2);
    this.history = [];               // 最近有效 midi（含小数）
    this.historySize = options.historySize || 5;
  }

  /** 中值滤波：返回历史 midi 的中位数 */
  _medianMidi() {
    if (!this.history.length) return 0;
    const sorted = this.history.slice().sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  }

  /** 清空稳定性历史（切换音频源时调用） */
  reset() {
    this.history.length = 0;
  }

  /** 从 Uint8Array 时域数据（0~255）检测基频 */
  detect(timeData) {
    const step = this.downsample;
    const n = Math.floor(timeData.length / step);
    if (n < this.maxTau * 2) return { freq: 0, midi: 0, note: '', clarity: 0 };

    // 降采样 + 去直流 + 转浮点
    const buf = this.buffer;
    let mean = 0;
    for (let i = 0; i < n; i++) {
      const v = (timeData[i * step] - 128) / 128;
      buf[i] = v;
      mean += v;
    }
    mean /= n;
    for (let i = 0; i < n; i++) buf[i] -= mean;

    // 能量门控：静音或近静音直接返回，避免归一化除零产生伪音高
    let energy = 0;
    for (let i = 0; i < n; i++) energy += buf[i] * buf[i];
    const rms = Math.sqrt(energy / n);
    if (rms < 0.008) {
      this.history.length = 0;
      return { freq: 0, midi: 0, note: '', clarity: 0 };
    }

    // 1) 差分函数 d(τ)
    const diff = this.diff;
    for (let tau = 1; tau <= this.maxTau; tau++) {
      let sum = 0;
      const limit = n - tau;
      for (let i = 0; i < limit; i++) {
        const delta = buf[i] - buf[i + tau];
        sum += delta * delta;
      }
      diff[tau] = sum;
    }

    // 2) 累积均值归一化 d'(τ)
    let running = 0;
    diff[0] = 1;
    for (let tau = 1; tau <= this.maxTau; tau++) {
      running += diff[tau];
      diff[tau] = diff[tau] * tau / Math.max(1e-8, running);
    }

    // 3) 找第一个低于阈值的最小值
    let bestTau = -1;
    for (let tau = this.minTau; tau <= this.maxTau; tau++) {
      if (diff[tau] < this.threshold) {
        while (tau + 1 <= this.maxTau && diff[tau + 1] < diff[tau]) tau++;
        bestTau = tau;
        break;
      }
    }

    // 若没找到低于阈值的，退而求其次取全局最小（clarity 会较低）
    if (bestTau < 0) {
      let min = Infinity;
      for (let tau = this.minTau; tau <= this.maxTau; tau++) {
        if (diff[tau] < min) { min = diff[tau]; bestTau = tau; }
      }
    }

    // 4) 抛物线插值细化
    let tau = bestTau;
    if (tau > 0 && tau < this.maxTau) {
      const a = diff[tau - 1], b = diff[tau], c = diff[tau + 1];
      const denom = 2 * (2 * b - a - c);
      if (Math.abs(denom) > 1e-8) tau += (c - a) / denom;
    }

    const freq = this.sr / Math.max(1, tau);
    const clarity = Math.max(0, Math.min(1, 1 - diff[bestTau]));
    const rawMidi = freq > 0 ? 69 + 12 * Math.log2(freq / 440) : 0;

    // 稳定性过滤：清晰时纳入历史，取中值；不清晰时沿用上次中值
    if (clarity > 0.5 && rawMidi > 0) {
      this.history.push(rawMidi);
      if (this.history.length > this.historySize) this.history.shift();
    }
    const stableMidi = this._medianMidi() || rawMidi;
    return {
      freq: 440 * Math.pow(2, (stableMidi - 69) / 12),
      midi: Math.round(stableMidi),
      note: stableMidi > 0 ? PitchDetector.noteName(Math.round(stableMidi)) : '',
      clarity,
    };
  }

  static noteName(midi) {
    const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
    return names[((midi % 12) + 12) % 12] + (Math.floor(midi / 12) - 1);
  }
}

window.PitchDetector = PitchDetector;
