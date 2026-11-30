'use strict';

/** 配色方案：低/高频对应的色相区间，以及核心光球颜色 */
const PALETTES = {
  aurora: { hueLow: 168, hueHigh: 292, sat: 88, light: 64, core: [130, 255, 214], name: '极光' },
  ember: { hueLow: 6, hueHigh: 54, sat: 96, light: 62, core: [255, 168, 92], name: '余烬' },
  ocean: { hueLow: 198, hueHigh: 268, sat: 92, light: 66, core: [112, 196, 255], name: '深海' },
  neon: { hueLow: 306, hueHigh: 186, sat: 94, light: 66, core: [255, 120, 224], name: '霓虹' },
  mono: { hueLow: 0, hueHigh: 0, sat: 12, light: 82, core: [226, 236, 255], name: '月白' },
  prism: { hueLow: 0, hueHigh: 360, sat: 92, light: 66, core: [255, 236, 180], name: '棱镜' },
};

class ParticleSystem {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d', { alpha: true });
    this.particles = [];
    this.shockwaves = [];
    this.time = 0;
    this.count = 640;
    this.palette = 'aurora';
    this.showCore = true;
    this.showTrails = true;
    this.coreGlow = 0;
    this.spin = 0;

    this.resize();
    this.build();
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const rect = this.canvas.getBoundingClientRect();
    this.w = Math.max(1, rect.width);
    this.h = Math.max(1, rect.height);
    this.canvas.width = Math.round(this.w * dpr);
    this.canvas.height = Math.round(this.h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.cx = this.w / 2;
    this.cy = this.h / 2;
    this.unit = Math.min(this.w, this.h);
    this.coreRadius = this.unit * 0.105;
    // 半径变化后重新分配基础轨道
    for (const p of this.particles) p.baseRadius = p.orbit * this.unit;
  }

  setCount(n) {
    const next = Math.max(80, Math.min(1600, Math.round(n)));
    if (next === this.count && this.particles.length) return;
    this.count = next;
    this.build();
  }

  setPalette(name) {
    if (PALETTES[name]) this.palette = name;
  }

  build() {
    const rnd = () => Math.random();
    this.particles = [];
    for (let i = 0; i < this.count; i++) {
      // 五频段分层：低频粒子靠内且大，高频粒子靠外且小
      const band = Math.floor(Math.pow(rnd(), 1.35) * 5);
      const t = band / 4;
      const orbit = 0.18 + t * 0.24 + rnd() * 0.105;
      const p = {
        band,
        orbit,
        baseRadius: orbit * this.unit,
        radius: orbit * this.unit,
        angle: rnd() * Math.PI * 2,
        // 弧度/秒：约 12~40 秒转一圈，慢到能看清律动
        speed: (0.14 + rnd() * 0.30) * (rnd() < 0.22 ? -1 : 1) * (1 - t * 0.20),
        flatten: 0.55 + rnd() * 0.42,
        tilt: rnd() * Math.PI,
        size: (2.7 - t * 1.5) * (0.55 + rnd() * 0.9),
        hueOffset: (rnd() - 0.5) * (34 + t * 70),
        phase: rnd() * Math.PI * 2,
        wobble: 0.6 + rnd() * 2.4,
        noiseAmp: (0.004 + rnd() * 0.02) * this.unit,
        noiseSpeed: 0.25 + rnd() * 0.9,
        kick: 0,
        x: this.cx,
        y: this.cy,
        px: this.cx,
        py: this.cy,
        bright: rnd() < 0.16,
      };
      this.particles.push(p);
    }
  }

  onBeat(strength) {
    const s = Math.max(0.15, Math.min(1, strength));
    this.shockwaves.push({
      r: this.coreRadius * 0.9,
      alpha: 0.55 * s,
      speed: this.unit * (0.42 + 0.32 * s),
      width: 1 + s * 2.4,
    });
    if (this.shockwaves.length > 6) this.shockwaves.shift();
    this.coreGlow = Math.min(1.4, this.coreGlow + s * 0.85);
    for (const p of this.particles) {
      if (p.band <= 2) p.kick = Math.min(1, p.kick + s * (0.25 + Math.random() * 0.5));
    }
  }

  _paletteHue(centroid) {
    const pal = PALETTES[this.palette];
    return pal.hueLow + (pal.hueHigh - pal.hueLow) * centroid;
  }

  /** 音高 → 附加色相角：midi 0~127 映射到 -40°~+40°，仅在清晰度高时生效 */
  _pitchHue(audio) {
    if (!audio.midi || audio.clarity < 0.5) return 0;
    return ((audio.midi % 12) / 11 - 0.5) * 80 * audio.clarity;
  }

  update(audio, dt) {
    // 空闲时给一个极缓慢的「待机呼吸」
    let a = audio;
    if (!audio.active) {
      const idle = 0.09 + 0.045 * Math.sin(this.time * 1.35);
      a = {
        level: idle,
        bass: idle * 0.75,
        mid: idle * 0.6,
        treble: idle * 0.45,
        bands: [idle * 0.8, idle * 0.6, idle * 0.5, idle * 0.4, idle * 0.3],
        centroid: 0.46 + 0.12 * Math.sin(this.time * 0.34),
        beat: false,
        beatStrength: 0,
        active: false,
      };
    }

    // 统一用「秒」作为时间基准，避免帧率影响运动速度
    const t = dt / 1000;
    this.time += t;
    this.spin += t * (0.06 + a.mid * 0.14);
    if (a.beat) this.onBeat(a.beatStrength);
    this.coreGlow *= Math.pow(0.88, t * 60);

    // 全局呼吸：低频主导，幅度明显但不夸张
    const breathe = 1 + a.bass * 0.26 + a.level * 0.14;
    const ca = Math.cos(this.spin * 0.5), sa = Math.sin(this.spin * 0.5);

    // 音高 → 垂直偏移：高音把粒子场往上推，低音往下压
    const pitchLift = a.midi && a.clarity > 0.5
      ? ((a.midi - 60) / 48) * this.unit * 0.10 * a.clarity
      : 0;
    this.pitchLift = (this.pitchLift ?? 0) + (pitchLift - (this.pitchLift ?? 0)) * Math.min(1, t * 3);

    for (const p of this.particles) {
      p.px = p.x;
      p.py = p.y;

      const e = a.bands[p.band] || 0;
      // 角速度保持缓慢，音乐只做轻微加速；律动主要靠半径与亮度体现
      p.angle += p.speed * t * (0.9 + e * 0.5 + a.level * 0.15);

      const wobble = Math.sin(this.time * p.wobble * 0.35 + p.phase) * this.unit * 0.007;
      p.kick *= Math.pow(0.90, t * 60);
      // 半径 = 基础轨道 × (呼吸 + 频段能量 + 节拍冲击)，跟随稍慢以形成「涌动」感
      const target = p.baseRadius * (breathe + e * 0.50 + p.kick * 0.55) + wobble;
      p.radius += (target - p.radius) * Math.min(1, t * 5.5);

      const rx = Math.cos(p.angle) * p.radius;
      const ry = Math.sin(p.angle) * p.radius * p.flatten;
      const nx = Math.sin(this.time * p.noiseSpeed * 0.4 + p.phase) * p.noiseAmp;
      const ny = Math.cos(this.time * p.noiseSpeed * 0.33 + p.phase) * p.noiseAmp;
      p.x = this.cx + (rx * ca - ry * sa) + nx;
      p.y = this.cy + (rx * sa + ry * ca) + ny - this.pitchLift;
      p.energy = e;
      p.sizeNow = p.size * (0.70 + e * 1.20 + a.level * 0.22 + p.kick * 0.55);
      p.alpha = Math.min(1, 0.20 + e * 0.75 + (p.bright ? 0.18 : 0));
    }

    for (let i = this.shockwaves.length - 1; i >= 0; i--) {
      const w = this.shockwaves[i];
      w.r += w.speed * t;
      w.alpha *= Math.pow(0.965, t * 60);
      if (w.alpha < 0.012) this.shockwaves.splice(i, 1);
    }
  }

  draw() {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.w, this.h);

    const pal = PALETTES[this.palette];
    const hue = this._paletteHue(this._lastCentroid ?? 0.5) + (this._lastPitchHue ?? 0);

    // 柔和暗底：保证在浅色壁纸上也能看清粒子，同时保持窗口通透
    const bgR = this.unit * 0.47;
    const bg = ctx.createRadialGradient(this.cx, this.cy, 0, this.cx, this.cy, bgR);
    bg.addColorStop(0, 'rgba(6,12,26,0.58)');
    bg.addColorStop(0.55, 'rgba(6,12,26,0.30)');
    bg.addColorStop(1, 'rgba(6,12,26,0)');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, this.w, this.h);

    ctx.globalCompositeOperation = 'lighter';

    // 背景氛围光晕
    const ambR = this.unit * (0.34 + this.coreGlow * 0.08);
    const amb = ctx.createRadialGradient(this.cx, this.cy, 0, this.cx, this.cy, ambR);
    amb.addColorStop(0, `hsla(${hue}, ${pal.sat}%, ${pal.light}%, ${0.055 + this.coreGlow * 0.035})`);
    amb.addColorStop(0.55, `hsla(${hue + 20}, ${pal.sat}%, ${pal.light}%, 0.018)`);
    amb.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = amb;
    ctx.fillRect(0, 0, this.w, this.h);

    // 冲击波
    for (const w of this.shockwaves) {
      ctx.beginPath();
      ctx.arc(this.cx, this.cy, w.r, 0, Math.PI * 2);
      ctx.strokeStyle = `hsla(${hue + 12}, ${pal.sat}%, ${pal.light + 10}%, ${w.alpha})`;
      ctx.lineWidth = w.width;
      ctx.stroke();
    }

    // 粒子拖尾
    if (this.showTrails) {
      ctx.lineCap = 'round';
      for (const p of this.particles) {
        if (p.alpha < 0.08) continue;
        ctx.beginPath();
        ctx.moveTo(p.px, p.py);
        ctx.lineTo(p.x, p.y);
        ctx.strokeStyle = `hsla(${hue + p.hueOffset + p.band * 12}, ${pal.sat}%, ${pal.light}%, ${p.alpha * 0.18})`;
        ctx.lineWidth = Math.max(0.5, p.sizeNow * 0.42);
        ctx.stroke();
      }
    }

    // 粒子本体
    for (const p of this.particles) {
      const r = Math.max(0.4, p.sizeNow);
      ctx.beginPath();
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
      ctx.fillStyle = `hsla(${hue + p.hueOffset + p.band * 12}, ${pal.sat}%, ${Math.min(92, pal.light + p.energy * 18)}%, ${p.alpha})`;
      ctx.fill();

      if (p.bright) {
        ctx.beginPath();
        ctx.arc(p.x, p.y, r * 2.8, 0, Math.PI * 2);
        ctx.fillStyle = `hsla(${hue + p.hueOffset}, ${pal.sat}%, ${pal.light}%, ${p.alpha * 0.10})`;
        ctx.fill();
      }
    }

    // 核心光球
    if (this.showCore) {
      const level = this._lastLevel ?? 0.1;
      const bass = this._lastBass ?? 0.1;
      const r = this.coreRadius * (1 + level * 0.85 + bass * 0.42 + this.coreGlow * 0.22);
      const coreY = this.cy - (this.pitchLift ?? 0);
      const [cr, cg, cb] = pal.core;

      const glow = ctx.createRadialGradient(this.cx, coreY, 0, this.cx, coreY, r * 2.3);
      glow.addColorStop(0, `rgba(255,255,255,${0.55 + this.coreGlow * 0.25})`);
      glow.addColorStop(0.18, `rgba(${cr},${cg},${cb},${0.42 + level * 0.22})`);
      glow.addColorStop(0.5, `rgba(${cr},${cg},${cb},${0.14 + level * 0.10})`);
      glow.addColorStop(1, `rgba(${cr},${cg},${cb},0)`);
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(this.cx, coreY, r * 2.3, 0, Math.PI * 2);
      ctx.fill();

      // 两道缓慢反向旋转的光弧
      const ringR = r * 1.32;
      ctx.lineWidth = Math.max(0.8, this.unit * 0.0035);
      ctx.strokeStyle = `hsla(${hue + 40}, ${pal.sat}%, 80%, ${0.10 + level * 0.24})`;
      ctx.beginPath();
      ctx.arc(this.cx, coreY, ringR, this.spin * 1.6, this.spin * 1.6 + Math.PI * 0.75);
      ctx.stroke();
      ctx.strokeStyle = `hsla(${hue - 30}, ${pal.sat}%, 78%, ${0.08 + level * 0.18})`;
      ctx.beginPath();
      ctx.arc(this.cx, coreY, ringR * 1.18, -this.spin * 1.1, -this.spin * 1.1 + Math.PI * 0.55);
      ctx.stroke();
    }

    ctx.globalCompositeOperation = 'source-over';
  }

  frame(audio, dtMs) {
    this._lastCentroid = audio.centroid;
    this._lastLevel = audio.level;
    this._lastBass = audio.bass;
    this._lastPitchHue = this._pitchHue(audio);
    this.update(audio, Math.min(50, dtMs));
    this.draw();
  }
}

window.ParticleSystem = ParticleSystem;
window.PALETTES = PALETTES;
