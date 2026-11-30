'use strict';

/**
 * 另类视觉模式渲染器：波形环（ring）与频谱条（bars）
 * 与 ParticleSystem 接口一致（frame/setCount/setPalette/showCore/showTrails），
 * 绘制在同一张 Canvas 2D 上，可由 app.js 统一切换。
 */

const PALETTES_ALT = (typeof window !== 'undefined' && window.PALETTES) || {
  aurora: { hueLow: 168, hueHigh: 292, sat: 88, light: 64, core: [130, 255, 214], name: '极光' },
};

function drawBackdrop(ctx, cx, cy, unit, hue, pal, glow) {
  const bgR = unit * 0.47;
  const bg = ctx.createRadialGradient(cx, cy, 0, cx, cy, bgR);
  bg.addColorStop(0, 'rgba(6,12,26,0.58)');
  bg.addColorStop(0.55, 'rgba(6,12,26,0.30)');
  bg.addColorStop(1, 'rgba(6,12,26,0)');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
}

function hsl(h, s, l, a) {
  return `hsla(${h}, ${s}%, ${l}%, ${a})`;
}

// ---------------------------------------------------------------------------
// 波形环：把时域波形映射为环绕圆周的径向扰动
// ---------------------------------------------------------------------------
class RingVisualizer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: true });
    this.palette = 'aurora';
    this.showCore = true;
    this.showTrails = true;
    this.count = 0; // 接口占位
    this.spin = 0;
    this.pulse = 0;
    this.shockwaves = [];
    this.resize();
  }

  resize() {
    const dpr = Math.min((typeof window !== 'undefined' && window.devicePixelRatio) || 1, 2);
    const rect = this.canvas.getBoundingClientRect();
    this.w = Math.max(1, rect.width);
    this.h = Math.max(1, rect.height);
    this.canvas.width = Math.round(this.w * dpr);
    this.canvas.height = Math.round(this.h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.cx = this.w / 2;
    this.cy = this.h / 2;
    this.unit = Math.min(this.w, this.h);
  }

  setCount() {}
  setPalette(name) { if (PALETTES_ALT[name]) this.palette = name; }
  onBeat(strength) {
    this.pulse = Math.min(1.4, this.pulse + strength * 0.8);
    this.shockwaves.push({ r: this.unit * 0.18, alpha: 0.5 * strength });
  }

  frame(audio, dtMs) {
    const ctx = this.ctx;
    const t = Math.min(50, dtMs) / 1000;
    const pal = PALETTES_ALT[this.palette] || PALETTES_ALT.aurora;
    const centroid = audio?.centroid ?? 0.5;
    const hue = pal.hueLow + (pal.hueHigh - pal.hueLow) * centroid;
    const level = audio?.level ?? 0;
    const bass = audio?.bass ?? 0;
    const mid = audio?.mid ?? 0;
    const waveform = audio?.waveform;

    ctx.clearRect(0, 0, this.w, this.h);
    drawBackdrop(ctx, this.cx, this.cy, this.unit, hue, pal, 0);
    ctx.globalCompositeOperation = 'lighter';
    this.spin += t * (0.18 + mid * 0.5);
    this.pulse *= Math.pow(0.9, t * 60);
    const active = audio?.active ?? false;

    const baseR = this.unit * (0.255 + bass * 0.055 + this.pulse * 0.03);

    // 冲击波
    for (let i = this.shockwaves.length - 1; i >= 0; i--) {
      const w = this.shockwaves[i];
      w.r += this.unit * 0.5 * t;
      w.alpha *= Math.pow(0.965, t * 60);
      if (w.alpha < 0.012) { this.shockwaves.splice(i, 1); continue; }
      ctx.beginPath();
      ctx.arc(this.cx, this.cy, w.r, 0, Math.PI * 2);
      ctx.strokeStyle = hsl(hue + 12, pal.sat, pal.light + 10, w.alpha);
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    // 主波形环：多层同心环，每层用波形数据扰动半径
    const layers = 3;
    for (let L = 0; L < layers; L++) {
      const scale = 1 + L * 0.14;
      const pts = 180;
      ctx.beginPath();
      for (let i = 0; i <= pts; i++) {
        const idx = i / pts;
        const ang = idx * Math.PI * 2 + this.spin * (L % 2 ? -1 : 1);
        let wave = 0;
        if (waveform && active) {
          const wi = Math.floor(idx * (waveform.length - 1));
          wave = ((waveform[wi] - 128) / 128) * this.unit * 0.075;
        } else {
          wave = Math.sin(idx * Math.PI * 12 + this.spin * 3) * this.unit * 0.008;
        }
        const r = baseR * scale + wave * (1 - L * 0.2);
        const x = this.cx + Math.cos(ang) * r;
        const y = this.cy + Math.sin(ang) * r;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.strokeStyle = hsl(hue + L * 18, pal.sat, pal.light + L * 4, 0.32 + level * 0.5 - L * 0.07);
      ctx.lineWidth = Math.max(0.8, this.unit * (0.006 - L * 0.0013));
      ctx.stroke();
    }

    // 环形光点：随五频段能量在圆周上分布
    const bands = audio?.bands || [0, 0, 0, 0, 0];
    for (let i = 0; i < 64; i++) {
      const idx = i / 64;
      const bandIdx = Math.floor(idx * 5);
      const e = bands[bandIdx] || 0;
      const ang = idx * Math.PI * 2 - this.spin * 0.6;
      const r = baseR * 1.42 + e * this.unit * 0.06;
      const x = this.cx + Math.cos(ang) * r;
      const y = this.cy + Math.sin(ang) * r;
      const size = 1 + e * 3.2;
      ctx.beginPath();
      ctx.arc(x, y, size, 0, Math.PI * 2);
      ctx.fillStyle = hsl(hue + bandIdx * 14, pal.sat, pal.light + 8, 0.25 + e * 0.7);
      ctx.fill();
    }

    // 核心
    if (this.showCore) {
      const cr = this.unit * 0.075 * (1 + level * 0.9 + bass * 0.4 + this.pulse * 0.2);
      const [r0, g0, b0] = pal.core;
      const g = ctx.createRadialGradient(this.cx, this.cy, 0, this.cx, this.cy, cr * 2.2);
      g.addColorStop(0, `rgba(255,255,255,${0.5 + this.pulse * 0.2})`);
      g.addColorStop(0.25, `rgba(${r0},${g0},${b0},0.4)`);
      g.addColorStop(1, `rgba(${r0},${g0},${b0},0)`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(this.cx, this.cy, cr * 2.2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalCompositeOperation = 'source-over';
  }
}

// ---------------------------------------------------------------------------
// 频谱条：环形分布的频谱柱 + 中心脉冲
// ---------------------------------------------------------------------------
class BarsVisualizer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: true });
    this.palette = 'aurora';
    this.showCore = true;
    this.showTrails = true;
    this.count = 0;
    this.spin = 0;
    this.smooth = new Float32Array(72);
    this.resize();
  }

  resize() {
    const dpr = Math.min((typeof window !== 'undefined' && window.devicePixelRatio) || 1, 2);
    const rect = this.canvas.getBoundingClientRect();
    this.w = Math.max(1, rect.width);
    this.h = Math.max(1, rect.height);
    this.canvas.width = Math.round(this.w * dpr);
    this.canvas.height = Math.round(this.h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.cx = this.w / 2;
    this.cy = this.h / 2;
    this.unit = Math.min(this.w, this.h);
  }

  setCount() {}
  setPalette(name) { if (PALETTES_ALT[name]) this.palette = name; }
  onBeat() {}

  frame(audio, dtMs) {
    const ctx = this.ctx;
    const t = Math.min(50, dtMs) / 1000;
    const pal = PALETTES_ALT[this.palette] || PALETTES_ALT.aurora;
    const centroid = audio?.centroid ?? 0.5;
    const hue = pal.hueLow + (pal.hueHigh - pal.hueLow) * centroid;
    const level = audio?.level ?? 0;
    const bass = audio?.bass ?? 0;
    const freq = audio?.frequencyData || audio?.freqData;
    const active = audio?.active ?? false;

    ctx.clearRect(0, 0, this.w, this.h);
    drawBackdrop(ctx, this.cx, this.cy, this.unit, hue, pal, 0);
    ctx.globalCompositeOperation = 'lighter';
    this.spin += t * 0.12;

    const N = this.smooth.length;
    const innerR = this.unit * 0.19;
    const maxLen = this.unit * 0.22;
    for (let i = 0; i < N; i++) {
      // 对数映射频段
      const frac = Math.pow(i / (N - 1), 1.55);
      let v = 0;
      if (freq && active && freq.length) {
        const idx = Math.min(freq.length - 1, Math.floor(frac * freq.length * 0.7));
        v = freq[idx] / 255;
      } else {
        v = 0.05 + 0.03 * Math.sin(i * 0.5 + this.spin * 4);
      }
      const k = v > this.smooth[i] ? 0.5 : 0.14;
      this.smooth[i] += (v - this.smooth[i]) * k;
      const e = this.smooth[i];

      const ang = (i / N) * Math.PI * 2 - Math.PI / 2 + this.spin;
      const len = 4 + e * maxLen;
      const cos = Math.cos(ang), sin = Math.sin(ang);
      const x1 = this.cx + cos * innerR;
      const y1 = this.cy + sin * innerR;
      const x2 = this.cx + cos * (innerR + len);
      const y2 = this.cy + sin * (innerR + len);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.strokeStyle = hsl(hue + (i / N) * (pal.hueHigh - pal.hueLow), pal.sat, pal.light + 6, 0.35 + e * 0.6);
      ctx.lineWidth = Math.max(1.2, this.unit * 0.009);
      ctx.lineCap = 'round';
      ctx.stroke();
    }

    // 内圈细线
    ctx.beginPath();
    ctx.arc(this.cx, this.cy, innerR - 4, 0, Math.PI * 2);
    ctx.strokeStyle = hsl(hue, pal.sat, pal.light, 0.2 + level * 0.3);
    ctx.lineWidth = 1;
    ctx.stroke();

    // 中心脉冲球
    if (this.showCore) {
      const cr = this.unit * 0.085 * (1 + bass * 0.95 + level * 0.35);
      const [r0, g0, b0] = pal.core;
      const g = ctx.createRadialGradient(this.cx, this.cy, 0, this.cx, this.cy, cr * 2.1);
      g.addColorStop(0, `rgba(255,255,255,${0.55 + level * 0.3})`);
      g.addColorStop(0.28, `rgba(${r0},${g0},${b0},0.42)`);
      g.addColorStop(1, `rgba(${r0},${g0},${b0},0)`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(this.cx, this.cy, cr * 2.1, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalCompositeOperation = 'source-over';
  }
}

if (typeof window !== 'undefined') {
  window.RingVisualizer = RingVisualizer;
  window.BarsVisualizer = BarsVisualizer;
}
