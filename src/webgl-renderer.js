'use strict';

/**
 * WebGL 粒子渲染器：与 ParticleSystem 接口一致，但把位置/颜色计算放进 shader，
 * 单帧两遍 POINTS 即可支撑上万粒子。
 * 无外部依赖，经典 script 标签加载后通过 window.WebGLParticleSystem 使用。
 */
class WebGLParticleSystem {
  constructor(canvas) {
    this.canvas = canvas;
    this.fallback = false; // WebGL 不可用 / shader 编译失败时置 true，所有绘制方法变为空操作
    this.shockwaves = [];
    this.time = 0;
    this.spin = 0;
    this.coreGlow = 0;
    this.kick = 0;
    this.pitchLift = 0;
    this.count = 640;
    this.palette = 'aurora';
    this.showCore = true;
    this.showTrails = true;

    this._lastCentroid = 0.5;
    this._lastLevel = 0.1;
    this._lastBass = 0.1;
    this._lastPitchHue = 0;
    this._trailDt = 0.055;
    this.bandsArr = new Float32Array(5);

    this.resize();

    try {
      const attrs = {
        alpha: true,
        premultipliedAlpha: false,
        antialias: false,
        depth: false,
        stencil: false,
        preserveDrawingBuffer: false,
        powerPreference: 'high-performance',
      };
      this.gl = canvas.getContext('webgl', attrs)
        || canvas.getContext('experimental-webgl', attrs);
      if (!this.gl) {
        this.fallback = true;
        return;
      }

      if (!this._initGL()) {
        this.fallback = true;
        return;
      }
      const range = this.gl.getParameter(this.gl.ALIASED_POINT_SIZE_RANGE);
      this.maxPoint = Math.min(1024, range && range[1] ? range[1] : 64);
      this.gl.enable(this.gl.BLEND);
      this.gl.blendFunc(this.gl.SRC_ALPHA, this.gl.ONE);
      this.gl.disable(this.gl.DEPTH_TEST);
      this.build();

      canvas.addEventListener('webglcontextlost', (e) => {
        e.preventDefault();
        this.fallback = true;
      }, false);
    } catch (err) {
      // 任何初始化异常都不应让调用方崩溃
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[WebGLParticleSystem] 初始化失败，已降级为空渲染:', err);
      }
      this.fallback = true;
      this.gl = null;
    }
  }

  // ---------------------------------------------------------------------------
  // 对外接口（与 ParticleSystem 一致）
  // ---------------------------------------------------------------------------

  resize() {
    const dpr = Math.min((typeof window !== 'undefined' && window.devicePixelRatio) || 1, 2);
    const rect = this.canvas.getBoundingClientRect ? this.canvas.getBoundingClientRect() : null;
    this.w = Math.max(1, (rect && rect.width) || this.canvas.width || 1);
    this.h = Math.max(1, (rect && rect.height) || this.canvas.height || 1);
    this.canvas.width = Math.round(this.w * dpr);
    this.canvas.height = Math.round(this.h * dpr);
    this.dpr = dpr;
    this.cx = this.w / 2;
    this.cy = this.h / 2;
    this.unit = Math.min(this.w, this.h);
    this.coreRadius = this.unit * 0.105;
    if (this.gl && !this.fallback) {
      this.gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    }
  }

  setCount(n) {
    const next = Math.max(80, Math.min(20000, Math.round(Number(n) || 0)));
    if (!next || (next === this.count && this.data)) return;
    this.count = next;
    this.build();
  }

  setPalette(name) {
    const palettes = (typeof window !== 'undefined' && window.PALETTES) || {};
    if (palettes[name]) this.palette = name;
  }

  onBeat(strength) {
    const s = Math.max(0.15, Math.min(1, Number(strength) || 0));
    this.shockwaves.push({
      r: this.coreRadius * 0.9,
      alpha: 0.55 * s,
      speed: this.unit * (0.42 + 0.32 * s),
      width: 1 + s * 2.4,
    });
    if (this.shockwaves.length > 6) this.shockwaves.shift();
    this.coreGlow = Math.min(1.4, this.coreGlow + s * 0.85);
    this.kick = Math.min(1, this.kick + s * 0.6);
  }

  update(audio, dtMs) {
    // 空闲时给一个极缓慢的「待机呼吸」，与 2D 版本一致
    let a = audio;
    if (!a || !a.active) {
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

    const t = Math.max(0, Math.min(0.05, (Number(dtMs) || 0) / 1000));
    this.time += t;
    this.spin += t * (0.06 + (a.mid || 0) * 0.14);
    if (a.beat) this.onBeat(a.beatStrength);
    this.coreGlow *= Math.pow(0.88, t * 60);
    this.kick *= Math.pow(0.90, t * 60);

    // 音高 → 垂直偏移：高音把粒子场往上推，低音往下压（带平滑）
    let pitchLift = 0;
    if (a.midi && a.clarity > 0.5) {
      pitchLift = ((a.midi - 60) / 48) * this.unit * 0.10 * a.clarity;
    }
    this.pitchLift += (pitchLift - this.pitchLift) * Math.min(1, t * 3);

    const bands = a.bands || [];
    for (let i = 0; i < 5; i++) this.bandsArr[i] = bands[i] || 0;

    for (let i = this.shockwaves.length - 1; i >= 0; i--) {
      const w = this.shockwaves[i];
      w.r += w.speed * t;
      w.alpha *= Math.pow(0.965, t * 60);
      if (w.alpha < 0.012) this.shockwaves.splice(i, 1);
    }
  }

  draw() {
    const gl = this.gl;
    if (this.fallback || !gl) return;

    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    const pal = this._palette();
    const level = Math.max(0, Math.min(1, this._lastLevel || 0));
    const hue = pal.hueLow + (pal.hueHigh - pal.hueLow) * this._lastCentroid + this._lastPitchHue;
    const sat = pal.sat / 100;
    const light = pal.light / 100;
    const breathe = 1 + (this._lastBass || 0) * 0.26 + level * 0.14;

    // 1) 柔和暗底 + 背景氛围光晕（预乘色 + ONE,ONE，保留画布透明度）
    gl.blendFunc(gl.ONE, gl.ONE);
    this._drawBackdrop(hue, sat, light, breathe);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE);

    // 2) 冲击波（环形）
    for (const w of this.shockwaves) {
      const c = hslToRgb(hue + 12, sat, Math.min(0.92, light + 0.10));
      this._drawRing(this.cx, this.cy, w.r, w.width, c, w.alpha, 0, Math.PI * 2);
    }

    // 3) 粒子拖尾：同一批粒子用更早的时间再画一遍（shader 实现，无需 CPU 存上一帧坐标）
    if (this.showTrails && this.data && this.count) {
      this._drawParticles({
        timeOff: -this._trailDt,
        alphaScale: 0.22,
        sizeScale: 0.55,
        hue, sat, light, breathe,
      });
    }

    // 4) 粒子本体
    if (this.data && this.count) {
      this._drawParticles({
        timeOff: 0,
        alphaScale: 1,
        sizeScale: 1,
        hue, sat, light, breathe,
      });
    }

    // 5) 核心光球与两道反向光弧
    if (this.showCore) {
      const coreR = this.coreRadius * (1 + level * 0.85 + (this._lastBass || 0) * 0.42 + this.coreGlow * 0.22);
      const coreY = this.cy - this.pitchLift;
      this._drawCore(this.cx, coreY, coreR * 2.3, pal.core, level, this.coreGlow);

      const ringR = coreR * 1.32;
      const ringWidth = Math.max(0.8, this.unit * 0.0035);
      let c = hslToRgb(hue + 40, sat, 0.80);
      this._drawRing(this.cx, coreY, ringR, ringWidth, c, 0.10 + level * 0.24,
        this.spin * 1.6, Math.PI * 0.75);
      c = hslToRgb(hue - 30, sat, 0.78);
      this._drawRing(this.cx, coreY, ringR * 1.18, ringWidth, c, 0.08 + level * 0.18,
        -this.spin * 1.1, Math.PI * 0.55);
    }
  }

  frame(audio, dtMs) {
    this._lastCentroid = audio && audio.centroid != null ? audio.centroid : 0.5;
    this._lastLevel = (audio && audio.level) || 0;
    this._lastBass = (audio && audio.bass) || 0;
    this._lastPitchHue = this._pitchHue(audio);
    this.update(audio, Math.min(50, Number(dtMs) || 0));
    this.draw();
  }

  // ---------------------------------------------------------------------------
  // 粒子属性（参数生成逻辑对应 2D 版 build()）
  // ---------------------------------------------------------------------------

  build() {
    const n = Math.max(0, this.count | 0);
    const data = new Float32Array(n * FLOAT_COUNT);
    for (let i = 0; i < n; i++) {
      const o = i * FLOAT_COUNT;
      const band = Math.floor(Math.pow(Math.random(), 1.35) * 5);
      const t = band / 4;
      data[o + F.angle] = Math.random() * Math.PI * 2;
      data[o + F.speed] = (0.14 + Math.random() * 0.30)
        * (Math.random() < 0.22 ? -1 : 1) * (1 - t * 0.20);
      // orbit / noiseAmp 存成 unit 的比例，resize 时无需重建 buffer
      data[o + F.orbit] = 0.18 + t * 0.24 + Math.random() * 0.105;
      data[o + F.flatten] = 0.55 + Math.random() * 0.42;
      data[o + F.tilt] = Math.random() * Math.PI;
      data[o + F.size] = (2.7 - t * 1.5) * (0.55 + Math.random() * 0.9);
      data[o + F.hueOffset] = (Math.random() - 0.5) * (34 + t * 70);
      data[o + F.phase] = Math.random() * Math.PI * 2;
      data[o + F.wobble] = 0.6 + Math.random() * 2.4;
      data[o + F.noiseAmp] = 0.004 + Math.random() * 0.02;
      data[o + F.noiseSpeed] = 0.25 + Math.random() * 0.9;
      data[o + F.band] = band;
      data[o + F.bright] = Math.random() < 0.16 ? 1 : 0;
    }
    this.data = data;
    if (this.gl && !this.fallback) {
      const gl = this.gl;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.particleBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    }
  }

  // ---------------------------------------------------------------------------
  // WebGL 初始化 / 着色器
  // ---------------------------------------------------------------------------

  _initGL() {
    const gl = this.gl;

    this.progParticles = this._link(SHADERS.particleVS, SHADERS.particleFS, PARTICLE_ATTRS);
    this.progBackdrop = this._link(SHADERS.quadVS, SHADERS.backdropFS, ['a_quad']);
    this.progCore = this._link(SHADERS.quadVS, SHADERS.coreFS, ['a_quad']);
    this.progRing = this._link(SHADERS.quadVS, SHADERS.ringFS, ['a_quad']);
    if (!this.progParticles || !this.progBackdrop || !this.progCore || !this.progRing) return false;

    this.attr = {};
    PARTICLE_ATTRS.forEach((name, i) => { this.attr[name] = i; });
    this.quadLoc = gl.getAttribLocation(this.progBackdrop, 'a_quad');

    this.uParticles = this._locations(this.progParticles, [
      'u_resolution', 'u_center', 'u_unit', 'u_time', 'u_timeOff', 'u_spin',
      'u_breathe', 'u_pitchLift', 'u_level', 'u_kick', 'u_bands[0]',
      'u_dpr', 'u_maxPoint', 'u_alphaScale', 'u_sizeScale',
      'u_hue', 'u_sat', 'u_light',
    ]);
    this.uBackdrop = this._locations(this.progBackdrop, [
      'u_resolution', 'u_center', 'u_halfSize', 'u_unit', 'u_hue', 'u_sat', 'u_light', 'u_coreGlow',
    ]);
    this.uCore = this._locations(this.progCore, [
      'u_resolution', 'u_center', 'u_halfSize', 'u_outerR', 'u_coreColor', 'u_level', 'u_coreGlow',
    ]);
    this.uRing = this._locations(this.progRing, [
      'u_resolution', 'u_center', 'u_halfSize', 'u_radius', 'u_width',
      'u_color', 'u_alpha', 'u_arcStart', 'u_arcLen',
    ]);

    this.quadBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
      -1, -1, 1, -1, -1, 1, 1, 1,
    ]), gl.STATIC_DRAW);

    this.particleBuffer = gl.createBuffer();
    return true;
  }

  _locations(prog, names) {
    const m = {};
    for (const n of names) m[n] = this.gl.getUniformLocation(prog, n);
    return m;
  }

  _compile(type, src) {
    const gl = this.gl;
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[WebGLParticleSystem] shader 编译失败:', gl.getShaderInfoLog(sh));
      }
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  }

  _link(vsSrc, fsSrc, attribs) {
    const gl = this.gl;
    const vs = this._compile(gl.VERTEX_SHADER, vsSrc);
    const fs = this._compile(gl.FRAGMENT_SHADER, fsSrc);
    if (!vs || !fs) return null;
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    attribs.forEach((name, i) => gl.bindAttribLocation(prog, i, name));
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[WebGLParticleSystem] program 链接失败:', gl.getProgramInfoLog(prog));
      }
      gl.deleteProgram(prog);
      return null;
    }
    return prog;
  }

  // ---------------------------------------------------------------------------
  // 绘制子过程
  // ---------------------------------------------------------------------------

  _bindQuad(prog, u, center, halfW, halfH) {
    const gl = this.gl;
    gl.useProgram(prog);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quadBuffer);
    gl.enableVertexAttribArray(this.quadLoc);
    gl.vertexAttribPointer(this.quadLoc, 2, gl.FLOAT, false, 0, 0);
    gl.uniform2f(u.u_resolution, this.w, this.h);
    gl.uniform2f(u.u_center, center[0], center[1]);
    gl.uniform2f(u.u_halfSize, halfW, halfH);
  }

  _drawBackdrop(hue, sat, light, breathe) {
    const gl = this.gl;
    const u = this.uBackdrop;
    this._bindQuad(this.progBackdrop, u,
      [this.cx, this.cy], this.w / 2 + 2, this.h / 2 + 2);
    gl.uniform1f(u.u_unit, this.unit);
    gl.uniform1f(u.u_hue, hue);
    gl.uniform1f(u.u_sat, sat);
    gl.uniform1f(u.u_light, light);
    gl.uniform1f(u.u_coreGlow, this.coreGlow);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.disableVertexAttribArray(this.quadLoc);
  }

  _drawParticles(o) {
    const gl = this.gl;
    const u = this.uParticles;
    gl.useProgram(this.progParticles);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.particleBuffer);

    for (let i = 0; i < PARTICLE_ATTRS.length; i++) {
      const loc = this.attr[PARTICLE_ATTRS[i]];
      if (loc < 0) continue;
      gl.enableVertexAttribArray(loc);
      gl.vertexAttribPointer(loc, 1, gl.FLOAT, false, FLOAT_COUNT * 4, ATTR_OFFSETS[i] * 4);
    }

    gl.uniform2f(u.u_resolution, this.w, this.h);
    gl.uniform2f(u.u_center, this.cx, this.cy);
    gl.uniform1f(u.u_unit, this.unit);
    gl.uniform1f(u.u_time, this.time);
    gl.uniform1f(u.u_timeOff, o.timeOff);
    gl.uniform1f(u.u_spin, this.spin);
    gl.uniform1f(u.u_breathe, o.breathe);
    gl.uniform1f(u.u_pitchLift, this.pitchLift);
    gl.uniform1f(u.u_level, this._lastLevel || 0);
    gl.uniform1f(u.u_kick, this.kick);
    gl.uniform1fv(u['u_bands[0]'], this.bandsArr);
    gl.uniform1f(u.u_dpr, this.dpr);
    gl.uniform1f(u.u_maxPoint, this.maxPoint);
    gl.uniform1f(u.u_alphaScale, o.alphaScale);
    gl.uniform1f(u.u_sizeScale, o.sizeScale);
    gl.uniform1f(u.u_hue, o.hue);
    gl.uniform1f(u.u_sat, o.sat);
    gl.uniform1f(u.u_light, o.light);

    gl.drawArrays(gl.POINTS, 0, this.count);

    // 只保留 0 号属性（quad 复用），避免遗留的 enabled array 干扰后续绘制
    for (let i = 1; i < PARTICLE_ATTRS.length; i++) {
      if (this.attr[PARTICLE_ATTRS[i]] >= 0) gl.disableVertexAttribArray(this.attr[PARTICLE_ATTRS[i]]);
    }
  }

  _drawCore(cx, cy, outerR, coreColor, level, coreGlow) {
    const gl = this.gl;
    const u = this.uCore;
    this._bindQuad(this.progCore, u, [cx, cy], outerR + 2, outerR + 2);
    gl.uniform1f(u.u_outerR, outerR);
    gl.uniform3f(u.u_coreColor, coreColor[0] / 255, coreColor[1] / 255, coreColor[2] / 255);
    gl.uniform1f(u.u_level, level);
    gl.uniform1f(u.u_coreGlow, coreGlow);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.disableVertexAttribArray(this.quadLoc);
  }

  _drawRing(cx, cy, radius, width, color, alpha, arcStart, arcLen) {
    if (radius <= 0 || alpha <= 0) return;
    const gl = this.gl;
    const u = this.uRing;
    const half = radius + width + 3;
    this._bindQuad(this.progRing, u, [cx, cy], half, half);
    gl.uniform1f(u.u_radius, radius);
    gl.uniform1f(u.u_width, width);
    gl.uniform3f(u.u_color, color[0], color[1], color[2]);
    gl.uniform1f(u.u_alpha, Math.min(1, alpha));
    gl.uniform1f(u.u_arcStart, arcStart);
    gl.uniform1f(u.u_arcLen, arcLen);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.disableVertexAttribArray(this.quadLoc);
  }

  // ---------------------------------------------------------------------------
  // 工具
  // ---------------------------------------------------------------------------

  _palette() {
    const palettes = (typeof window !== 'undefined' && window.PALETTES) || {};
    return palettes[this.palette] || {
      hueLow: 168, hueHigh: 292, sat: 88, light: 64, core: [130, 255, 214],
    };
  }

  /** 音高 → 附加色相角：midi 0~127 映射到 -40°~+40°，仅在清晰度高时生效 */
  _pitchHue(audio) {
    if (!audio || !audio.midi || !(audio.clarity >= 0.5)) return 0;
    return ((audio.midi % 12) / 11 - 0.5) * 80 * audio.clarity;
  }
}

// 粒子属性在交错 buffer 中的布局：13 个 float / 粒子
const F = {
  angle: 0, speed: 1, orbit: 2, flatten: 3, tilt: 4, size: 5, hueOffset: 6,
  phase: 7, wobble: 8, noiseAmp: 9, noiseSpeed: 10, band: 11, bright: 12,
};
const PARTICLE_ATTRS = [
  'a_angle', 'a_speed', 'a_orbit', 'a_flatten', 'a_tilt', 'a_size', 'a_hueOffset',
  'a_phase', 'a_wobble', 'a_noiseAmp', 'a_noiseSpeed', 'a_band', 'a_bright',
];
const ATTR_OFFSETS = PARTICLE_ATTRS.map((name) => {
  const key = name.slice(2);
  for (const k in F) if (k === key) return F[k];
  return 0;
});
const FLOAT_COUNT = PARTICLE_ATTRS.length;

/** JS 侧 HSL→RGB，用于环形/弧形着色器的 u_color（返回 0~1 的 rgb） */
function hslToRgb(h, s, l) {
  h = ((h % 360) + 360) % 360 / 360;
  s = Math.max(0, Math.min(1, s));
  l = Math.max(0, Math.min(1, l));
  if (s === 0) return [l, l, l];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const channel = (t) => {
    t = (t + 1) % 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [channel(h + 1 / 3), channel(h), channel(h - 1 / 3)];
}

const PRECISION = '#ifdef GL_FRAGMENT_PRECISION_HIGH\nprecision highp float;\n#else\nprecision mediump float;\n#endif\n';

const HSL_GLSL = `
vec3 hsl2rgb(float h, float s, float l) {
  h = fract(h / 360.0);
  vec3 c = clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
  return l + s * (c - 0.5) * (1.0 - abs(2.0 * l - 1.0));
}
`;

const SHADERS = {
  // ---- 粒子：顶点着色器计算椭圆轨道 / 倾斜 / 噪声 / 呼吸 / 冲击 ----
  particleVS: `
precision highp float;
attribute float a_angle;
attribute float a_speed;
attribute float a_orbit;
attribute float a_flatten;
attribute float a_tilt;
attribute float a_size;
attribute float a_hueOffset;
attribute float a_phase;
attribute float a_wobble;
attribute float a_noiseAmp;
attribute float a_noiseSpeed;
attribute float a_band;
attribute float a_bright;

uniform vec2 u_resolution;
uniform vec2 u_center;
uniform float u_unit;
uniform float u_time;
uniform float u_timeOff;
uniform float u_spin;
uniform float u_breathe;
uniform float u_pitchLift;
uniform float u_level;
uniform float u_kick;
uniform float u_bands[5];
uniform float u_dpr;
uniform float u_maxPoint;
uniform float u_alphaScale;
uniform float u_sizeScale;
uniform float u_hue;
uniform float u_sat;
uniform float u_light;

varying float v_hue;
varying float v_light;
varying float v_alpha;
varying float v_coreFrac;

void main() {
  float t = u_time + u_timeOff;
  int bi = int(a_band + 0.5);
  float e = 0.0;
  if (bi == 0) e = u_bands[0];
  else if (bi == 1) e = u_bands[1];
  else if (bi == 2) e = u_bands[2];
  else if (bi == 3) e = u_bands[3];
  else e = u_bands[4];

  // 低频粒子在节拍时获得额外推力（对应 2D 版 p.kick）
  float kick = u_kick * (a_band <= 2.5 ? 1.0 : 0.0);

  float angle = a_angle + a_speed * t * (0.9 + e * 0.5 + u_level * 0.15);
  float wobble = sin(t * a_wobble * 0.35 + a_phase) * u_unit * 0.007;
  float radius = a_orbit * u_unit * (u_breathe + e * 0.50 + kick * 0.55) + wobble;

  float rx = cos(angle) * radius;
  float ry = sin(angle) * radius * a_flatten;
  float rot = u_spin + a_tilt * 0.12;
  float ca = cos(rot), sa = sin(rot);
  float nx = sin(t * a_noiseSpeed * 0.4 + a_phase) * a_noiseAmp * u_unit;
  float ny = cos(t * a_noiseSpeed * 0.33 + a_phase) * a_noiseAmp * u_unit;

  vec2 pos = u_center + vec2(rx * ca - ry * sa + nx, rx * sa + ry * ca + ny - u_pitchLift);
  vec2 clip = (pos / u_resolution) * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);

  float sizeNow = a_size * (0.70 + e * 1.20 + u_level * 0.22 + kick * 0.55) * u_sizeScale;
  float boost = a_bright > 0.5 ? 2.8 : 1.0;
  gl_PointSize = min(max(1.0, sizeNow) * 2.0 * u_dpr * boost, u_maxPoint);
  v_coreFrac = 1.0 / boost;
  v_alpha = min(1.0, 0.20 + e * 0.75 + (a_bright > 0.5 ? 0.18 : 0.0)) * u_alphaScale;
  v_hue = u_hue + a_hueOffset + a_band * 12.0;
  v_light = min(92.0, u_light * 100.0 + e * 18.0) / 100.0;
}
`,

  // ---- 粒子：圆形柔光片元着色器 ----
  particleFS: PRECISION + `
uniform float u_sat;
varying float v_hue;
varying float v_light;
varying float v_alpha;
varying float v_coreFrac;
` + HSL_GLSL + `
void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  if (d > 1.0) discard;
  float disc = 1.0 - smoothstep(0.55, 1.0, d / v_coreFrac);
  float halo = exp(-d * d * 2.2) * (1.0 - v_coreFrac) * 0.28;
  float a = v_alpha * (disc + halo);
  if (a <= 0.002) discard;
  vec3 rgb = hsl2rgb(v_hue, u_sat, v_light);
  gl_FragColor = vec4(rgb, min(1.0, a));
}
`,

  // ---- 通用四边形顶点着色器（背景 / 核心 / 环形）----
  quadVS: `
precision highp float;
attribute vec2 a_quad;
uniform vec2 u_resolution;
uniform vec2 u_center;
uniform vec2 u_halfSize;
varying vec2 v_pos;
void main() {
  v_pos = u_center + a_quad * u_halfSize;
  vec2 clip = (v_pos / u_resolution) * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
}
`,

  // ---- 暗底 + 氛围光晕 ----
  backdropFS: PRECISION + `
varying vec2 v_pos;
uniform vec2 u_center;
uniform float u_unit;
uniform float u_hue;
uniform float u_sat;
uniform float u_light;
uniform float u_coreGlow;
` + HSL_GLSL + `
void main() {
  float dDark = length(v_pos - u_center) / (u_unit * 0.47);
  float darkA = mix(0.58, 0.30, smoothstep(0.0, 0.55, dDark)) * (1.0 - smoothstep(0.55, 1.0, dDark));
  vec3 dark = vec3(6.0, 12.0, 26.0) / 255.0;

  float dAmb = length(v_pos - u_center) / (u_unit * (0.34 + u_coreGlow * 0.08));
  float ambA = (0.055 + u_coreGlow * 0.035) * (1.0 - smoothstep(0.0, 0.55, dAmb))
             + 0.018 * (1.0 - smoothstep(0.55, 1.0, dAmb));
  vec3 amb = hsl2rgb(u_hue + 20.0, u_sat, u_light);

  gl_FragColor = vec4(dark * darkA + amb * ambA, clamp(darkA + ambA, 0.0, 1.0));
}
`,

  // ---- 核心光球：径向渐变（白心 → 核心色 → 透明）----
  coreFS: PRECISION + `
varying vec2 v_pos;
uniform vec2 u_center;
uniform float u_outerR;
uniform vec3 u_coreColor;
uniform float u_level;
uniform float u_coreGlow;
void main() {
  float d = length(v_pos - u_center) / u_outerR;
  vec3 col;
  float a;
  if (d < 0.18) {
    float k = d / 0.18;
    col = mix(vec3(1.0), u_coreColor, k);
    a = mix(0.55 + u_coreGlow * 0.25, 0.42 + u_level * 0.22, k);
  } else if (d < 0.5) {
    float k = (d - 0.18) / 0.32;
    col = u_coreColor;
    a = mix(0.42 + u_level * 0.22, 0.14 + u_level * 0.10, k);
  } else {
    float k = clamp((d - 0.5) / 0.5, 0.0, 1.0);
    col = u_coreColor;
    a = (0.14 + u_level * 0.10) * (1.0 - k);
  }
  if (a <= 0.002) discard;
  gl_FragColor = vec4(col, a);
}
`,

  // ---- 环形 / 圆弧：距离场描边 + 角度裁剪 ----
  ringFS: PRECISION + `
varying vec2 v_pos;
uniform vec2 u_center;
uniform float u_radius;
uniform float u_width;
uniform vec3 u_color;
uniform float u_alpha;
uniform float u_arcStart;
uniform float u_arcLen;
void main() {
  vec2 dv = v_pos - u_center;
  float d = length(dv);
  float halfW = max(0.5, u_width * 0.5);
  float band = 1.0 - smoothstep(halfW, halfW + 1.2, abs(d - u_radius));
  if (band <= 0.002) discard;
  float ang = atan(dv.y, dv.x);
  float a01 = ang < 0.0 ? ang + 6.2831853 : ang;
  float rel = mod(a01 - u_arcStart + 6.2831853, 6.2831853);
  float arc = 1.0 - smoothstep(u_arcLen - 0.015, u_arcLen + 0.015, rel);
  float a = u_alpha * band * arc;
  if (a <= 0.002) discard;
  gl_FragColor = vec4(u_color, a);
}
`,
};

if (typeof window !== 'undefined') window.WebGLParticleSystem = WebGLParticleSystem;
