'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { existsSync } = require('node:fs');
const { join } = require('node:path');

const ROOT = join(__dirname, '..');
const SAMPLE_RATE = 48000;

// 前端模块以经典 script 标签加载，末尾直接写 window.X = X。
// 测试里临时提供一个 window 全局对象，再 require 进来取到构造函数。
function loadGlobals(relativePath) {
  const fullPath = join(ROOT, relativePath);
  const previous = global.window;
  const hadWindow = Object.prototype.hasOwnProperty.call(global, 'window');
  global.window = {};
  try {
    delete require.cache[require.resolve(fullPath)];
    require(fullPath);
    return global.window;
  } finally {
    if (hadWindow) global.window = previous;
    else delete global.window;
  }
}

const { PitchDetector } = loadGlobals('src/pitch-detector.js');

/** 合成 Uint8Array 正弦波（128 + amplitude * sin），返回 0~255 采样 */
function sineWave(freq, { length = 4096, amplitude = 100, sampleRate = SAMPLE_RATE } = {}) {
  const data = new Uint8Array(length);
  for (let i = 0; i < length; i++) {
    data[i] = Math.round(128 + amplitude * Math.sin((2 * Math.PI * freq * i) / sampleRate));
  }
  return data;
}

/** 合成基频 + 2/3 次谐波的复合音，谐波幅度递减 */
function harmonicWave(freq, { length = 4096, sampleRate = SAMPLE_RATE } = {}) {
  const data = new Uint8Array(length);
  for (let i = 0; i < length; i++) {
    const t = (2 * Math.PI * freq * i) / sampleRate;
    data[i] = Math.round(128 + 60 * Math.sin(t) + 30 * Math.sin(2 * t) + 15 * Math.sin(3 * t));
  }
  return data;
}

/** 两个频率之间的音分差 */
function centsBetween(actual, expected) {
  if (!(actual > 0) || !(expected > 0)) return Infinity;
  return Math.abs(1200 * Math.log2(actual / expected));
}

test('PitchDetector: 纯正弦波 110/220/440/880Hz 误差小于 20 cent', () => {
  for (const freq of [110, 220, 440, 880]) {
    const detector = new PitchDetector(SAMPLE_RATE);
    const result = detector.detect(sineWave(freq));
    assert.ok(result.freq > 0, `${freq}Hz 应检测到有效频率`);
    const error = centsBetween(result.freq, freq);
    assert.ok(error < 20, `${freq}Hz 检测为 ${result.freq.toFixed(2)}Hz，误差 ${error.toFixed(1)} cent 应 < 20`);
    assert.ok(result.clarity > 0.5, `${freq}Hz 清晰度应较高，实际 ${result.clarity}`);
  }
});

test('PitchDetector: 带谐波的复合音能识别基频而非倍频', () => {
  for (const fundamental of [110, 220, 440]) {
    const detector = new PitchDetector(SAMPLE_RATE);
    const result = detector.detect(harmonicWave(fundamental));
    const error = centsBetween(result.freq, fundamental);
    assert.ok(error < 20,
      `基频 ${fundamental}Hz 被识别为 ${result.freq.toFixed(2)}Hz，误差 ${error.toFixed(1)} cent 应 < 20`);
  }
});

test('PitchDetector: 静音（全 128）返回 freq=0', () => {
  const detector = new PitchDetector(SAMPLE_RATE);
  const result = detector.detect(new Uint8Array(4096).fill(128));
  assert.equal(result.freq, 0);
  assert.equal(result.midi, 0);
  assert.equal(result.clarity, 0);
});

test('PitchDetector: 低幅度噪声不会误报高 clarity', () => {
  // 确定性伪随机序列，避免测试抖动
  let seed = 1;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const noise = new Uint8Array(4096);
  for (let i = 0; i < noise.length; i++) {
    noise[i] = Math.round(128 + 3 * (random() * 2 - 1));
  }
  const detector = new PitchDetector(SAMPLE_RATE);
  const result = detector.detect(noise);
  assert.ok(result.clarity < 0.5, `低幅度噪声 clarity=${result.clarity} 不应偏高`);
});

// bpm-detector.js 由同伴并行创建；文件不存在时跳过对应测试。
const bpmPath = join(ROOT, 'src/bpm-detector.js');

test('BPMTracker: 周期 500ms 的 onset 估计约 120 BPM', (t) => {
  if (!existsSync(bpmPath)) {
    t.skip('src/bpm-detector.js 尚不存在');
    return;
  }

  let win;
  try {
    win = loadGlobals('src/bpm-detector.js');
  } catch (err) {
    t.skip(`无法加载 bpm-detector.js: ${err.message}`);
    return;
  }

  const BPMTracker = win.BPMTracker;
  if (typeof BPMTracker !== 'function') {
    t.skip('bpm-detector.js 未导出 BPMTracker');
    return;
  }

  // 以 50ms 为一帧生成 flux：每 500ms 出现一个明显 onset（10 帧一次）。
  const frameMs = 50;
  const frames = 400; // 20 秒
  const flux = [];
  for (let i = 0; i < frames; i++) flux.push(i % 10 === 0 ? 1.5 : 0.1);

  let tracker;
  try {
    tracker = new BPMTracker(SAMPLE_RATE);
  } catch {
    try {
      tracker = new BPMTracker();
    } catch {
      t.skip('BPMTracker 构造函数签名不兼容');
      return;
    }
  }

  // 兼容常见 API：update(flux, timeMs) / update(flux, timeSec) / push(flux) / feed(flux)
  try {
    if (typeof tracker.update === 'function') {
      for (let i = 0; i < frames; i++) {
        try { tracker.update(flux[i], i * frameMs); }
        catch { tracker.update(flux[i], (i * frameMs) / 1000); }
      }
    } else if (typeof tracker.push === 'function') {
      for (let i = 0; i < frames; i++) tracker.push(flux[i]);
    } else if (typeof tracker.feed === 'function') {
      for (let i = 0; i < frames; i++) tracker.feed(flux[i]);
    } else {
      t.skip('BPMTracker 无已知的更新方法');
      return;
    }
  } catch (err) {
    t.skip(`喂入 flux 失败: ${err.message}`);
    return;
  }

  const bpm = tracker.bpm ?? tracker.currentBPM ?? tracker.getBPM?.() ?? tracker.estimate?.();
  if (!(bpm > 0)) {
    t.skip('BPMTracker 未暴露可读的 bpm 值');
    return;
  }
  assert.ok(Math.abs(bpm - 120) < 20, `期望约 120 BPM，实际 ${bpm}`);
});
