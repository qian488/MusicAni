'use strict';

/**
 * AudioEngine — 统一音频输入与实时特征提取
 *
 * 支持三种输入源：
 *   file   : 本地音频文件（<audio> + MediaElementSource）
 *   mic    : 麦克风
 *   system : 系统音频（getDisplayMedia 音频轨道）
 *
 * 每帧 analyze() 输出：
 *   level / bass / mid / treble / bands[5] / centroid / beat / beatStrength / waveform
 *   pitch / midi / note / clarity —— YIN 基频检测（音高）
 */
class AudioEngine {
  constructor() {
    this.ctx = null;
    this.analyser = null;
    this.freqData = null;
    this.timeData = null;
    this.source = null;
    this.stream = null;
    this.audioEl = null;
    this.mode = 'idle';
    this.sensitivity = 1;
    this.volume = 0.8;

    this.smoothed = { level: 0, bass: 0, mid: 0, treble: 0, centroid: 0.5 };
    this.pitchDetector = null;
    this.pitch = 0;          // Hz
    this.midi = 0;           // 音高序号
    this.note = '';          // 音名，如 A4
    this.clarity = 0;        // 0~1
    this._pitchSmooth = 0;   // 平滑后的 midi（浮点）
    this._pitchFrame = 0;
    this.bands = new Float32Array(5);
    this.bassHistory = [];
    this.lastBeat = 0;
    this.beatStrength = 0;
    this.beat = false;
    this._lastTime = performance.now();

    this.onStateChange = null;
    this.onError = null;
    this.onEnded = null;
    // 原生 loopback 钩子，由 app.js 注入（Electron 环境）
    this.loopbackHooks = null;
  }

  setLoopbackHooks(hooks) { this.loopbackHooks = hooks; }

  /** Tauri 版：由 Rust WASAPI 采集的 PCM 数据喂入分析链 */
  setPcmSource(sampleRate, channels) {
    this.stop();
    this.ensureContext();
    this.mode = 'system';
    this._pcmRate = sampleRate || this.ctx.sampleRate;
    this._pcmChannels = channels || 1;
    this._pcmResampleAcc = 0; // 重采样累加相位
    // 用 ScriptProcessor 作为 PCM 注入节点：把收到的样本写入 analyser
    const bufSize = 2048;
    this._pcmNode = this.ctx.createScriptProcessor(bufSize, 1, 2);
    this._pcmQueue = [];
    this._pcmNode.onaudioprocess = (e) => {
      const out = e.outputBuffer;
      const L = out.getChannelData(0), R = out.getChannelData(1);
      L.fill(0); R.fill(0);
      let idx = 0;
      while (idx < L.length && this._pcmQueue.length) {
        const chunk = this._pcmQueue[0];
        const need = L.length - idx;
        const take = Math.min(need, chunk.length - chunk.offset);
        for (let i = 0; i < take; i++) {
          const v = chunk.data[chunk.offset + i];
          L[idx + i] = v;
          R[idx + i] = v;
        }
        idx += take;
        chunk.offset += take;
        if (chunk.offset >= chunk.length) this._pcmQueue.shift();
      }
      // 队列堆积过多时丢弃旧数据，避免延迟
      if (this._pcmQueue.length > 24) this._pcmQueue.splice(0, this._pcmQueue.length - 24);
    };
    this.source = this._pcmNode;
    this._pcmNode.connect(this.analyser);
    // ScriptProcessor 需要连到 destination 才会被驱动；用静音 gain 隔离
    this._pcmSink = this.ctx.createGain();
    this._pcmSink.gain.value = 0;
    this._pcmNode.connect(this._pcmSink);
    this._pcmSink.connect(this.ctx.destination);
    // WebView2 自动播放策略可能让 AudioContext 处于 suspended，需用户手势唤醒
    this._armResumeOnGesture();
    this._emit('playing', { name: '系统音频' });
  }

  /** 无用户手势时 AudioContext 可能被挂起：挂一次性监听，首次交互即唤醒 */
  _armResumeOnGesture() {
    if (!this.ctx || this.ctx.state === 'running') return;
    const resume = () => {
      this.ctx.resume().catch(() => {});
    };
    resume();
    ['pointerdown', 'keydown'].forEach((ev) => {
      window.addEventListener(ev, resume, { once: true, passive: true });
    });
  }

  /** 接收 Rust 端发来的 PCM（单声道 Float32），按需重采样到上下文采样率 */
  pushPcm(pcm) {
    if (!this._pcmQueue || this.mode !== 'system') return;
    let data = pcm instanceof Float32Array ? pcm : new Float32Array(pcm);
    if (!data.length) return;

    const target = this.ctx.sampleRate;
    const src = this._pcmRate || target;
    if (Math.abs(src - target) > 1) {
      // 线性插值重采样：设备 44.1k → 上下文 48k 之类的场景，否则会变调
      const ratio = src / target;
      const outLen = Math.max(1, Math.floor(data.length / ratio));
      const out = new Float32Array(outLen);
      for (let i = 0; i < outLen; i++) {
        const pos = i * ratio;
        const i0 = Math.floor(pos);
        const frac = pos - i0;
        const a = data[i0] ?? 0;
        const b = data[i0 + 1] ?? a;
        out[i] = a + (b - a) * frac;
      }
      data = out;
    }
    this._pcmQueue.push({ data, offset: 0, length: data.length });
  }

  _emit(state, detail) {
    if (this.onStateChange) this.onStateChange(state, detail);
  }

  _fail(err, where) {
    const names = {
      NotSupportedError: '当前系统或浏览器不支持此音频功能',
      NotAllowedError: '权限被拒绝，请在弹窗中允许访问',
      NotFoundError: '未找到可用的音频设备',
      NotReadableError: '音频设备被占用或无法读取',
      AbortError: '已取消操作',
      SecurityError: '安全策略阻止了访问',
    };
    const msg = names[err?.name] || err?.message || String(err);
    console.error(`[AudioEngine:${where}]`, err);
    if (this.onError) this.onError(msg, where);
    throw err;
  }

  async ensureContext() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) throw new Error('当前环境不支持 Web Audio API');
      this.ctx = new AC({ latencyHint: 'interactive' });
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 2048;
      this.analyser.smoothingTimeConstant = 0.72;
      this.analyser.minDecibels = -92;
      this.analyser.maxDecibels = -18;
      this.freqData = new Uint8Array(this.analyser.frequencyBinCount);
      this.timeData = new Uint8Array(this.analyser.fftSize);
      if (window.PitchDetector) {
        this.pitchDetector = new PitchDetector(this.ctx.sampleRate, { minFreq: 65, maxFreq: 1200, downsample: 4 });
      }
    }
    // 注意：WebView2 下 resume() 可能因自动播放策略一直 pending，不能无限等待
    if (this.ctx.state === 'suspended') {
      await Promise.race([
        this.ctx.resume().catch(() => {}),
        new Promise((r) => setTimeout(r, 300)),
      ]);
    }
    return this.ctx;
  }

  /** 断开并释放当前所有输入源 */
  stop() {
    if (this.audioEl) {
      this.audioEl.pause();
      this.audioEl.removeAttribute('src');
      this.audioEl.load();
      this.audioEl = null;
    }
    if (this.source) {
      try { this.source.disconnect(); } catch (_) {}
      this.source = null;
    }
    if (this.stream) {
      this.stream.getTracks().forEach((t) => t.stop());
      this.stream = null;
    }
    if (this._pcmNode) {
      try { this._pcmNode.disconnect(); } catch (_) {}
      this._pcmNode.onaudioprocess = null;
      this._pcmNode = null;
    }
    if (this._pcmSink) {
      try { this._pcmSink.disconnect(); } catch (_) {}
      this._pcmSink = null;
    }
    this._pcmQueue = null;
    this.mode = 'idle';
    this.bassHistory.length = 0;
    this.pitchDetector?.reset();
    this._emit('idle');
  }

  /** 加载本地音频文件（file:// URL） */
  async loadFile(url, name = '') {
    try {
      await this.ensureContext();
      this.stop();
      await this.ensureContext();

      const audio = new Audio();
      audio.preload = 'auto';
      audio.loop = true;
      audio.volume = this.volume;
      audio.src = url;
      this.audioEl = audio;

      this.source = this.ctx.createMediaElementSource(audio);
      this.source.connect(this.analyser);
      this.analyser.connect(this.ctx.destination);

      audio.addEventListener('ended', () => this.onEnded?.());
      await new Promise((resolve, reject) => {
        audio.addEventListener('canplay', resolve, { once: true });
        audio.addEventListener('error', () => reject(new Error('音频文件无法解码')), { once: true });
      });
      await audio.play();

      this.mode = 'file';
      this._emit('playing', { name });
    } catch (e) {
      this._fail(e, 'loadFile');
    }
  }

  async togglePlay() {
    if (!this.audioEl) return false;
    if (this.audioEl.paused) {
      await this.ctx.resume();
      await this.audioEl.play();
      this._emit('playing');
      return true;
    }
    this.audioEl.pause();
    this._emit('paused');
    return false;
  }

  /** 麦克风输入 */
  async useMic() {
    try {
      await this.ensureContext();
      this.stop();
      await this.ensureContext();
      let stream = null;
      let lastErr = null;
      for (const constraints of [
        { audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }, video: false },
        { audio: true, video: false },
      ]) {
        try {
          stream = await navigator.mediaDevices.getUserMedia(constraints);
          break;
        } catch (err) {
          lastErr = err;
          if (err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError') break;
        }
      }
      if (!stream) throw lastErr || new Error('无法访问麦克风');
      try { this.analyser.disconnect(this.ctx.destination); } catch (_) {}
      this.stream = stream;
      this.source = this.ctx.createMediaStreamSource(stream);
      this.source.connect(this.analyser);
      // 不连 destination，避免啸叫
      this.mode = 'mic';
      this._emit('playing', { name: '麦克风' });
    } catch (e) {
      this._fail(e, 'useMic');
    }
  }

  /** 系统音频（屏幕共享音频轨道） */
  async useSystemAudio() {
    try {
      await this.ensureContext();
      this.stop();
      await this.ensureContext();
      if (!navigator.mediaDevices?.getDisplayMedia) {
        throw new Error('当前环境不支持屏幕音频捕获');
      }

      // 优先启用原生 loopback（electron-audio-loopback，免弹窗、跨平台）
      const useNative = this.loopbackHooks?.hasNative?.() && this.loopbackHooks?.enable;
      if (useNative) {
        try { await this.loopbackHooks.enable(); }
        catch (e) { console.warn('[AudioEngine] 原生 loopback 启用失败，降级到默认捕获:', e.message); }
      }

      // Electron / Chromium 各版本对约束支持不一致，逐级降级尝试
      const attempts = [
        { video: true, audio: true },
        { video: true, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } },
        { audio: true, video: true, systemAudio: 'include', suppressLocalAudioPlayback: false },
      ];
      let stream = null;
      let lastErr = null;
      for (const constraints of attempts) {
        try {
          stream = await navigator.mediaDevices.getDisplayMedia(constraints);
          break;
        } catch (err) {
          lastErr = err;
          if (err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError') break;
        }
      }
      // 捕获到流后恢复 getDisplayMedia 默认行为（下次文件模式等不受影响）
      if (useNative && this.loopbackHooks?.disable) {
        try { await this.loopbackHooks.disable(); } catch (_) {}
      }
      if (!stream) throw lastErr || new Error('无法启动屏幕音频捕获');

      let audioTracks = stream.getAudioTracks();
      if (!audioTracks.length) {
        stream.getTracks().forEach((t) => t.stop());
        throw new Error('未获取到系统音频轨道：请在共享弹窗中勾选「分享系统音频」或「共享整个屏幕」，然后重新点击「系统音频」');
      }
      // 仅保留音频轨道，视频轨道立即停止
      stream.getVideoTracks().forEach((t) => t.stop());
      try { this.analyser.disconnect(this.ctx.destination); } catch (_) {}
      const audioStream = new MediaStream(audioTracks);
      this.stream = audioStream;
      this.source = this.ctx.createMediaStreamSource(audioStream);
      this.source.connect(this.analyser);
      this.mode = 'system';
      audioTracks[0].addEventListener('ended', () => {
        this.stop();
        this._emit('idle');
      });
      this._emit('playing', { name: '系统音频' });
    } catch (e) {
      // 异常时确保恢复 getDisplayMedia 默认行为
      if (this.loopbackHooks?.disable) {
        try { await this.loopbackHooks.disable(); } catch (_) {}
      }
      this._fail(e, 'useSystemAudio');
    }
  }

  setSensitivity(v) { this.sensitivity = v; }
  setVolume(v) {
    this.volume = v;
    if (this.audioEl) this.audioEl.volume = v;
  }

  _bandAvg(fromHz, toHz) {
    const binHz = this.ctx.sampleRate / this.analyser.fftSize;
    const from = Math.max(1, Math.floor(fromHz / binHz));
    const to = Math.min(this.freqData.length - 1, Math.ceil(toHz / binHz));
    let sum = 0;
    for (let i = from; i <= to; i++) sum += this.freqData[i];
    return sum / ((to - from + 1) * 255);
  }

  /** 每帧调用，返回结构化音频特征 */
  analyze() {
    const now = performance.now();
    const dt = Math.min(100, now - this._lastTime);
    this._lastTime = now;

    if (!this.analyser || this.mode === 'idle') {
      // 空闲时缓慢衰减，留给粒子系统做待机动画
      for (const k in this.smoothed) this.smoothed[k] *= 0.94;
      this.beat = false;
      this.beatStrength *= 0.9;
      return {
        level: this.smoothed.level, bass: this.smoothed.bass,
        mid: this.smoothed.mid, treble: this.smoothed.treble,
        bands: this.bands, centroid: this.smoothed.centroid,
        beat: false, beatStrength: this.beatStrength,
        waveform: null, frequencyData: null, active: false,
        pitch: 0, midi: 0, note: '', clarity: 0,
      };
    }

    this.analyser.getByteFrequencyData(this.freqData);
    this.analyser.getByteTimeDomainData(this.timeData);

    const s = this.sensitivity;

    // RMS 音量
    let sq = 0;
    for (let i = 0; i < this.timeData.length; i += 2) {
      const v = (this.timeData[i] - 128) / 128;
      sq += v * v;
    }
    const rms = Math.sqrt(sq / (this.timeData.length / 2));
    const rawLevel = Math.min(1, rms * 3.4 * s);

    const rawBass = Math.min(1, this._bandAvg(20, 250) * 1.35 * s);
    const lowMid = this._bandAvg(250, 500);
    const rawMid = Math.min(1, (this._bandAvg(500, 2000) * 0.75 + lowMid * 0.25) * 1.7 * s);
    const rawTreble = Math.min(1, (this._bandAvg(2000, 6000) * 0.7 + this._bandAvg(6000, 14000) * 0.3) * 2.4 * s);

    // 频谱质心：决定色相
    let weighted = 0, total = 0;
    const binHz = this.ctx.sampleRate / this.analyser.fftSize;
    for (let i = 1; i < this.freqData.length; i += 2) {
      const m = this.freqData[i] / 255;
      weighted += i * binHz * m;
      total += m;
    }
    const centroidHz = total > 0.0001 ? weighted / total : 0;
    const rawCentroid = Math.min(1, Math.log10(1 + centroidHz) / Math.log10(1 + 9000));

    // 音高检测（YIN）：每隔几帧算一次以控制开销，用低频能量门控避免噪声误判
    this._pitchFrame++;
    if (this.pitchDetector && this._pitchFrame % 3 === 0) {
      const detected = this.pitchDetector.detect(this.timeData);
      if (detected.freq > 0 && detected.clarity > 0.55 && rawLevel > 0.02) {
        // 八度纠错：YIN 偶尔锁定谐波，用频谱质心做粗校验
        let midi = detected.midi;
        const centroidMidi = centroidHz > 0 ? 69 + 12 * Math.log2(centroidHz / 440) : midi;
        if (midi - centroidMidi > 7) midi -= 12;
        else if (centroidMidi - midi > 12) midi += 12;

        // 用上一帧结果平滑，抑制跳变
        if (this._pitchSmooth && Math.abs(midi - this._pitchSmooth) > 24) midi = this._pitchSmooth;
        this._pitchSmooth = this._pitchSmooth
          ? this._pitchSmooth * 0.6 + midi * 0.4
          : midi;

        this.midi = Math.round(this._pitchSmooth);
        this.pitch = 440 * Math.pow(2, (this.midi - 69) / 12);
        this.note = window.PitchDetector.noteName(this.midi);
        this.clarity = detected.clarity;
      } else {
        this.clarity *= 0.9;
        if (this.clarity < 0.2) { this.midi = 0; this.pitch = 0; this.note = ''; this._pitchSmooth = 0; }
      }
    }

    // 指数平滑（快攻慢放，呼吸感）
    const smooth = (cur, target, attack, release) => {
      const k = target > cur ? attack : release;
      return cur + (target - cur) * k;
    };
    this.smoothed.level = smooth(this.smoothed.level, rawLevel, 0.45, 0.09);
    this.smoothed.bass = smooth(this.smoothed.bass, rawBass, 0.52, 0.12);
    this.smoothed.mid = smooth(this.smoothed.mid, rawMid, 0.42, 0.10);
    this.smoothed.treble = smooth(this.smoothed.treble, rawTreble, 0.48, 0.14);
    this.smoothed.centroid = smooth(this.smoothed.centroid, rawCentroid, 0.12, 0.05);

    // 五段频谱（给粒子分层用）——按对数间隔划分，各频段视觉权重更均衡
    // 边界：20-80 / 80-320 / 320-1280 / 1280-5120 / 5120-14000 Hz
    this.bands[0] = Math.min(1, this._bandAvg(20, 80) * 1.5 * s);
    this.bands[1] = Math.min(1, this._bandAvg(80, 320) * 1.7 * s);
    this.bands[2] = Math.min(1, this._bandAvg(320, 1280) * 1.9 * s);
    this.bands[3] = Math.min(1, this._bandAvg(1280, 5120) * 2.2 * s);
    this.bands[4] = Math.min(1, this._bandAvg(5120, 14000) * 2.6 * s);

    // 节拍检测：基于低频能量的局部均值 + 方差
    const beatEnergy = rawBass * 0.72 + lowMid * s * 0.28;
    this.bassHistory.push(beatEnergy);
    if (this.bassHistory.length > 50) this.bassHistory.shift();
    let mean = 0;
    for (const v of this.bassHistory) mean += v;
    mean /= this.bassHistory.length || 1;
    let variance = 0;
    for (const v of this.bassHistory) variance += (v - mean) ** 2;
    variance /= this.bassHistory.length || 1;
    const std = Math.sqrt(variance);
    const threshold = mean + Math.max(0.035, std * 1.25);

    this.beat = false;
    if (this.bassHistory.length > 12 && beatEnergy > threshold && beatEnergy > 0.12 && now - this.lastBeat > 170) {
      this.beat = true;
      this.lastBeat = now;
      this.beatStrength = Math.min(1, (beatEnergy - threshold) / Math.max(0.05, threshold) + 0.35);
    } else {
      this.beatStrength *= Math.pow(0.94, dt / 16.67);
    }

    return {
      level: this.smoothed.level,
      bass: this.smoothed.bass,
      mid: this.smoothed.mid,
      treble: this.smoothed.treble,
      bands: this.bands,
      centroid: this.smoothed.centroid,
      beat: this.beat,
      beatStrength: this.beatStrength,
      waveform: this.timeData,
      frequencyData: this.freqData,
      active: this.mode !== 'idle',
      pitch: this.pitch,
      midi: this.midi,
      note: this.note,
      clarity: this.clarity,
    };
  }
}

window.AudioEngine = AudioEngine;
