'use strict';

(function () {
  const $ = (id) => document.getElementById(id);
  const api = window.petAPI || {
    getConfig: async () => ({}), setConfig: async () => {},
    hide: async () => {}, quit: async () => {},
    toggleClickThrough: async () => false, toggleAlwaysOnTop: async () => true,
    openAudioDialog: async () => null, toFileURL: async (p) => p,
    readAudio: async () => { throw new Error('浏览器预览模式不支持读取本地文件'); },
    onConfig: () => {}, onToggleSettings: () => {}, onResized: () => {},
    moveBy: () => {}, resizeBy: () => {},
    snapEdge: async () => null, collapse: async () => false, isCollapsed: async () => false,
    showContextMenu: async () => {},
    enableLoopbackAudio: async () => {}, disableLoopbackAudio: async () => {}, hasNativeLoopback: async () => false,
    reconnectAudio: async () => 0, currentAudioDevice: async () => '',
    onSourceAction: () => {}, onPaletteAction: () => {}, onToggleClickThrough: () => {}, onToggleOnTop: () => {},
  };

  const canvas = $('stage');
  let renderer2D = new ParticleSystem(canvas);
  let rendererGL = null; // 惰性创建 WebGL 渲染器（粒子模式的 GPU 后端）
  let activeRenderer = renderer2D;
  const audio = new AudioEngine();
  const bpmTracker = (window.BPMTracker) ? new BPMTracker({ bpmRange: [60, 180], historySeconds: 12 }) : null;
  let prevFreqSnapshot = null;
  let bpmInfo = { bpm: 0, confidence: 0, phase: 0, beats: false };

  // 当前渲染模式：particles(2D) / particles-gl(WebGL) / ring / bars
  function setVisualMode(mode) {
    const wantGL = false; // 粒子模式默认用 Canvas 2D，WebGL 作为可选高性能后端
    if (mode === 'ring') activeRenderer = new RingVisualizer(canvas);
    else if (mode === 'bars') activeRenderer = new BarsVisualizer(canvas);
    else {
      if (wantGL && window.WebGLParticleSystem) {
        if (!rendererGL) {
          try { rendererGL = new WebGLParticleSystem(canvas); }
          catch (e) { console.warn('WebGL 初始化失败，使用 2D:', e.message); }
        }
        activeRenderer = rendererGL || renderer2D;
      } else {
        activeRenderer = renderer2D;
      }
    }
    activeRenderer.setPalette(cfg.palette);
    activeRenderer.resize();
    if (activeRenderer.setCount) activeRenderer.setCount(cfg.particleCount);
    activeRenderer.showCore = cfg.showCore;
    activeRenderer.showTrails = cfg.showTrails;
  }

  // 注入原生 loopback 钩子
  let nativeLoopbackAvailable = false;
  if (window.petAPI?.hasNativeLoopback) {
    Promise.resolve(api.hasNativeLoopback()).then((v) => { nativeLoopbackAvailable = !!v; }).catch(() => {});
  }
  audio.setLoopbackHooks({
    has: () => nativeLoopbackAvailable,
    enable: () => api.enableLoopbackAudio(),
    disable: () => api.disableLoopbackAudio(),
  });

  // Tauri 版：Rust WASAPI 采集的 PCM 通过事件推给分析链
  if (window.__petRuntime === 'tauri') {
    api.onAudioPcm((payload) => {
      // Rust 端推送的是单声道 Float32 数组；兼容旧格式 { data: [...] }
      if (Array.isArray(payload)) audio.pushPcm(payload);
      else if (ArrayBuffer.isView(payload)) audio.pushPcm(payload);
      else if (payload && payload.data) audio.pushPcm(payload.data);
    });
  }

  let cfg = {
    sensitivity: 1, particleCount: 640, palette: 'aurora', volume: 0.8,
    showCore: true, showTrails: true, clickThrough: false, alwaysOnTop: true, statusAlways: false,
    opacity: 1, inputMode: 'idle', visualMode: 'particles', preset: 'custom', snapEdge: null,
  };
  let trackName = '';
  let toastTimer = null;
  let dragDepth = 0;
  let currentObjectUrl = null;
  let autoConnectFailed = false;

  // 风格预设：一键切换整套参数
  const PRESETS = {
    calm:   { label: '静谧', sensitivity: 0.7, particleCount: 420, palette: 'ocean', showTrails: false, showCore: true },
    groove: { label: '律动', sensitivity: 1.0, particleCount: 640, palette: 'aurora', showTrails: true, showCore: true },
    wild:   { label: '狂野', sensitivity: 1.6, particleCount: 1100, palette: 'ember', showTrails: true, showCore: true },
    custom: { label: '自定义', },
  };

  // -------------------------------------------------------------------------
  // 通用 UI
  // -------------------------------------------------------------------------
  function toast(msg, error = false) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.toggle('error', error);
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
  }

  function setStatus(text, icon) {
    $('status-text').textContent = text;
    if (icon) $('status-icon').textContent = icon;
  }

  function updateStatus() {
    if (audio.mode === 'file') {
      if (audio.audioEl?.paused) setStatus('已暂停 · ' + trackName, '⏸');
      else setStatus('♪  ' + trackName, '♪');
    } else if (audio.mode === 'mic') {
      setStatus('麦克风输入中', '●');
    } else if (audio.mode === 'system') {
      setStatus(audio.note ? '系统音频 · ' + audio.note : '系统音频捕获中', '◉');
    } else {
      setStatus(autoConnectFailed ? '系统音频未连接 · 点击「系统音频」重试' : '正在连接系统音频…', '◌');
    }
    const playing = audio.mode !== 'idle' && !audio.audioEl?.paused;
    $('btn-play').classList.toggle('active', playing);
    $('btn-play').textContent = playing ? '❚❚' : '▶';
    document.querySelectorAll('.source-btn[data-source]').forEach((b) => {
      b.classList.toggle('active', b.dataset.source === audio.mode);
    });
  }

  function toggleSettings(force) {
    const s = $('settings');
    const show = typeof force === 'boolean' ? force : s.classList.contains('hidden');
    s.classList.toggle('hidden', !show);
    document.body.classList.toggle('settings-open', show);
    if (show) {
      $('settings').scrollTop = 0;
      refreshAudioDevice();
    }
  }

  // 显示当前绑定的输出设备，便于判断音乐是不是从别的设备放出来的
  function refreshAudioDevice() {
    const el = $('audio-device');
    if (!el) return;
    if (window.__petRuntime !== 'tauri' || !api.currentAudioDevice) {
      el.textContent = '';
      return;
    }
    api.currentAudioDevice()
      .then((name) => { el.textContent = name ? '当前输出设备：' + name : '当前输出设备：未绑定'; })
      .catch(() => { el.textContent = ''; });
  }

  // -------------------------------------------------------------------------
  // 配置应用
  // -------------------------------------------------------------------------
  function applyConfig(patch) {
    cfg = { ...cfg, ...patch };
    audio.setSensitivity(cfg.sensitivity);
    audio.setVolume(cfg.volume);
    if (activeRenderer.setCount) activeRenderer.setCount(cfg.particleCount);
    activeRenderer.setPalette(cfg.palette);
    activeRenderer.showCore = !!cfg.showCore;
    activeRenderer.showTrails = !!cfg.showTrails;

    const setVal = (id, v) => { const el = $(id); if (el) el.value = v; };
    setVal('sensitivity', cfg.sensitivity);
    setVal('count', cfg.particleCount);
    setVal('volume', cfg.volume);
    setVal('opacity', cfg.opacity);
    $('val-sensitivity').textContent = Number(cfg.sensitivity).toFixed(2);
    $('val-count').textContent = cfg.particleCount;
    $('val-volume').textContent = Math.round(cfg.volume * 100) + '%';
    $('val-opacity').textContent = Math.round(cfg.opacity * 100) + '%';

    $('show-core').checked = !!cfg.showCore;
    $('show-trails').checked = !!cfg.showTrails;
    $('click-through').checked = !!cfg.clickThrough;
    $('always-on-top').checked = !!cfg.alwaysOnTop;
    $('status-always').checked = !!cfg.statusAlways;
    document.body.classList.toggle('status-always', !!cfg.statusAlways);

    document.querySelectorAll('.palette-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.palette === cfg.palette);
    });
    document.querySelectorAll('.source-btn[data-mode]').forEach((b) => {
      b.classList.toggle('active', b.dataset.mode === (cfg.visualMode || 'particles'));
    });
    document.querySelectorAll('.preset-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.preset === (cfg.preset || 'custom'));
    });
    updateStatus();
  }

  function save(patch) {
    cfg = { ...cfg, ...patch };
    api.setConfig(patch).catch(() => {});
    applyConfig(patch);
  }

  // -------------------------------------------------------------------------
  // 音频载入
  // -------------------------------------------------------------------------
  function fileNameFromUrl(url) {
    try {
      const p = new URL(url).pathname.split('/').pop();
      return decodeURIComponent(p) || '音频';
    } catch (_) { return '音频'; }
  }

  async function loadFromUrl(url, name) {
    try {
      setStatus('正在解码音频…', '◌');
      if (currentObjectUrl && currentObjectUrl !== url) URL.revokeObjectURL(currentObjectUrl);
      currentObjectUrl = url.startsWith('blob:') ? url : null;
      trackName = name || fileNameFromUrl(url);
      $('track-name').textContent = trackName;
      await audio.loadFile(url, trackName);
      save({ inputMode: 'file' });
      updateStatus();
      toast('已载入：' + trackName);
    } catch (e) {
      toast('载入失败：' + e.message, true);
      updateStatus();
    }
  }

  async function loadFileObject(file) {
    await loadFromUrl(URL.createObjectURL(file), file.name);
  }

  function mimeFor(name) {
    const ext = (name.split('.').pop() || '').toLowerCase();
    return ({
      mp3: 'audio/mpeg', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg',
      m4a: 'audio/mp4', mp4: 'audio/mp4', flac: 'audio/flac',
      aac: 'audio/aac', webm: 'audio/webm',
    })[ext] || 'audio/mpeg';
  }

  async function pickFile() {
    const path = await api.openAudioDialog();
    if (!path) return;
    // Tauri 版：file input 直接返回 blob: URL
    if (path.startsWith('blob:')) {
      await loadFromUrl(path, fileNameFromUrl(path));
      return;
    }
    const name = path.split(/[\\/]/).pop();
    try {
      const bytes = await api.readAudio(path);
      await loadFromUrl(URL.createObjectURL(new Blob([bytes], { type: mimeFor(name) })), name);
    } catch (e) {
      toast('读取失败：' + e.message, true);
    }
  }

  async function useSource(mode) {
    try {
      if (mode === 'file') {
        await pickFile();
        return;
      }
      setStatus('正在请求音频权限…', '◌');
      if (mode === 'system' && window.__petRuntime === 'tauri') {
        const rate = await api.enableLoopbackAudio();
        if (!rate) throw new Error('系统音频采集启动失败（未找到输出设备或驱动不支持）');
        audio.setPcmSource(rate, 1);
      } else if (mode === 'mic') await audio.useMic();
      else if (mode === 'system') await audio.useSystemAudio();
      save({ inputMode: mode });
      updateStatus();
      toast(mode === 'mic' ? '麦克风已连接' : '系统音频已连接');
    } catch (e) {
      if (mode === 'system') autoConnectFailed = true;
      toast('连接失败：' + e.message, true);
      updateStatus();
    }
  }

  // -------------------------------------------------------------------------
  // 事件绑定
  // -------------------------------------------------------------------------
  audio.onError = (msg) => { toast(msg, true); updateStatus(); };
  audio.onStateChange = () => updateStatus();

  $('btn-settings').addEventListener('click', () => toggleSettings());
  $('settings-close').addEventListener('click', () => toggleSettings(false));
  $('btn-hide').addEventListener('click', () => api.hide());
  $('btn-close').addEventListener('click', () => api.quit());
  $('btn-open-file').addEventListener('click', pickFile);

  // 切换耳机 / 播放设备后，旧 loopback 流会一直静音，用它重新绑定
  $('btn-reconnect-audio').addEventListener('click', async () => {
    const btn = $('btn-reconnect-audio');
    btn.disabled = true;
    setStatus('正在重新连接音频…', '◌');
    try {
      if (window.__petRuntime === 'tauri') {
        const rate = await api.reconnectAudio();
        if (!rate) throw new Error('未找到可用的输出设备');
        audio.setPcmSource(rate, 1);
      } else {
        audio.stop();
        await audio.useSystemAudio();
      }
      save({ inputMode: 'system' });
      updateStatus();
      refreshAudioDevice();
      toast('已重新连接系统音频');
    } catch (e) {
      toast('重连失败：' + e.message, true);
      updateStatus();
    } finally {
      setTimeout(() => { btn.disabled = false; }, 1200);
    }
  });

  $('btn-play').addEventListener('click', async () => {
    if (audio.mode !== 'file' || !audio.audioEl) {
      toast('请先载入音频文件');
      return;
    }
    await audio.togglePlay();
    updateStatus();
  });

  document.querySelectorAll('.source-btn[data-source]').forEach((b) => {
    b.addEventListener('click', () => useSource(b.dataset.source));
  });

  // 窗口尺寸预设：拖动右下角不方便时可直接选档
  document.querySelectorAll('.source-btn[data-size]').forEach((b) => {
    b.addEventListener('click', () => {
      const target = Number(b.dataset.size);
      const dw = target - Math.round(window.innerWidth);
      const dh = target - Math.round(window.innerHeight);
      if (dw || dh) api.resizeBy(dw, dh);
      toast('窗口尺寸 ' + target + 'px');
    });
  });

  const slider = (id, key, format, after) => {
    $(id).addEventListener('input', (e) => {
      const v = Number(e.target.value);
      $('val-' + id).textContent = format(v);
      save({ [key]: v });
      after?.(v);
    });
  };
  slider('sensitivity', 'sensitivity', (v) => v.toFixed(2));
  slider('count', 'particleCount', (v) => String(v));
  slider('volume', 'volume', (v) => Math.round(v * 100) + '%');
  slider('opacity', 'opacity', (v) => Math.round(v * 100) + '%');

  $('show-core').addEventListener('change', (e) => save({ showCore: e.target.checked }));
  $('show-trails').addEventListener('change', (e) => save({ showTrails: e.target.checked }));
  $('click-through').addEventListener('change', (e) => save({ clickThrough: e.target.checked }));
  $('always-on-top').addEventListener('change', (e) => save({ alwaysOnTop: e.target.checked }));
  $('status-always').addEventListener('change', (e) => save({ statusAlways: e.target.checked }));

  // 配色按钮
  const paletteWrap = $('palettes');
  Object.entries(PALETTES).forEach(([key, pal]) => {
    const b = document.createElement('button');
    b.className = 'palette-btn' + (key === cfg.palette ? ' active' : '');
    b.dataset.palette = key;
    b.innerHTML =
      '<span class="swatch" style="background:linear-gradient(90deg,hsl(' + pal.hueLow + ',' + pal.sat + '%,' + pal.light + '%),hsl(' + pal.hueHigh + ',' + pal.sat + '%,' + pal.light + '%))"></span>' +
      '<span>' + pal.name + '</span>';
    b.addEventListener('click', () => save({ palette: key, preset: 'custom' }));
    paletteWrap.appendChild(b);
  });

  // 预设按钮
  const presetWrap = $('presets');
  Object.entries(PRESETS).forEach(([key, p]) => {
    const b = document.createElement('button');
    b.className = 'preset-btn' + (key === cfg.preset ? ' active' : '');
    b.dataset.preset = key;
    b.textContent = p.label;
    b.addEventListener('click', () => {
      const patch = { ...p, preset: key };
      delete patch.label;
      save(patch);
      toast('已切换预设：' + p.label);
    });
    presetWrap.appendChild(b);
  });

  // 视觉模式按钮
  document.querySelectorAll('.source-btn[data-mode]').forEach((b) => {
    b.addEventListener('click', () => {
      save({ visualMode: b.dataset.mode });
      if (setVisualMode) setVisualMode(b.dataset.mode);
    });
  });

  // 拖放音频
  const overlay = $('drop-overlay');
  document.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragDepth++;
    overlay.classList.add('show');
  });
  document.addEventListener('dragleave', (e) => {
    e.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (!dragDepth) overlay.classList.remove('show');
  });
  document.addEventListener('dragover', (e) => {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  });
  document.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    overlay.classList.remove('show');
    const files = Array.from(e.dataTransfer?.files || []);
    const file = files.find((f) => f.type.startsWith('audio/') || /\.(mp3|wav|ogg|m4a|flac|aac|webm)$/i.test(f.name));
    if (!file) { toast('请拖入音频文件', true); return; }
    loadFileObject(file);
  });

  // 键盘
  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { toggleSettings(false); return; }
    if (e.code === 'Space' && !['INPUT', 'TEXTAREA', 'BUTTON'].includes(document.activeElement?.tagName)) {
      e.preventDefault();
      $('btn-play').click();
    }
  });

  // 拖动窗口（渲染层实现，避免 app-region:drag 吞掉文件拖放事件）
  // 带 3px 阈值：控制条隐藏时误点一下不会把窗口拖走
  let dragging = false;
  let dragReady = false;
  let dragStartX = 0;
  let dragStartY = 0;
  let lastScreenX = 0;
  let lastScreenY = 0;
  canvas.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    dragReady = true;
    dragging = false;
    dragStartX = e.screenX;
    dragStartY = e.screenY;
    lastScreenX = e.screenX;
    lastScreenY = e.screenY;
  });
  window.addEventListener('mousemove', (e) => {
    if (dragReady && !dragging) {
      if (Math.hypot(e.screenX - dragStartX, e.screenY - dragStartY) < 3) return;
      dragging = true;
      lastScreenX = e.screenX;
      lastScreenY = e.screenY;
      return;
    }
    if (!dragging) return;
    const dx = e.screenX - lastScreenX;
    const dy = e.screenY - lastScreenY;
    lastScreenX = e.screenX;
    lastScreenY = e.screenY;
    if (dx || dy) api.moveBy(dx, dy);
  });
  window.addEventListener('mouseup', () => { dragging = false; dragReady = false; });
  window.addEventListener('blur', () => { dragging = false; dragReady = false; });

  // 拖拽结束时检测贴边吸附
  window.addEventListener('mouseup', async () => {
    if (window.petAPI) {
      const edge = await api.snapEdge();
      if (edge && !cfg.snapLatched) {
        cfg.snapLatched = true;
        save({ snapEdge: edge });
        toast('已吸附到' + { left: '左', right: '右', top: '上', bottom: '下' }[edge] + '边缘');
      } else if (!edge) {
        cfg.snapLatched = false;
      }
    }
  });

  // 右键菜单：Tauri 环境用前端 HTML 菜单（Rust 端不弹原生菜单）
  if (window.__petRuntime === 'tauri') {
    const ctx = document.createElement('div');
    ctx.id = 'ctx-menu';
    ctx.className = 'hidden';
    document.body.appendChild(ctx);
    const ctxItems = [
      ['系统音频', () => useSource('system')],
      ['麦克风', () => useSource('mic')],
      ['本地文件…', () => pickFile()],
      ['—', null],
      ['切换鼠标穿透', () => save({ clickThrough: !cfg.clickThrough })],
      ['切换置顶', () => save({ alwaysOnTop: !cfg.alwaysOnTop })],
      ['设置…', () => toggleSettings(true)],
      ['—', null],
      ['隐藏窗口', () => api.hide()],
      ['退出', () => api.quit()],
    ];
    for (const [label, fn] of ctxItems) {
      if (label === '—') {
        const sep = document.createElement('div');
        sep.className = 'ctx-sep';
        ctx.appendChild(sep);
        continue;
      }
      const item = document.createElement('button');
      item.textContent = label;
      item.addEventListener('click', () => { ctx.classList.add('hidden'); fn(); });
      ctx.appendChild(item);
    }
    window.addEventListener('click', () => ctx.classList.add('hidden'));
    canvas.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      ctx.style.left = Math.min(e.clientX, innerWidth - 180) + 'px';
      ctx.style.top = Math.min(e.clientY, innerHeight - 320) + 'px';
      ctx.classList.remove('hidden');
    });
  } else {
    canvas.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      api.showContextMenu();
    });
  }
  api.onSourceAction((mode) => useSource(mode));
  api.onPaletteAction((key) => save({ palette: key }));
  api.onToggleClickThrough(() => {
    const next = !cfg.clickThrough;
    save({ clickThrough: next });
  });
  api.onToggleOnTop(() => {
    const next = !cfg.alwaysOnTop;
    save({ alwaysOnTop: next });
  });

  // 贴边收起 / 悬停展开：双击粒子区切换；收起后鼠标移入自动展开
  let collapsedState = false;
  canvas.addEventListener('dblclick', async () => {
    if (!window.petAPI) return;
    const edge = cfg.snapEdge;
    if (!edge) { toast('先将窗口拖到屏幕边缘'); return; }
    collapsedState = await api.collapse(edge);
    canvas.style.cursor = collapsedState ? 'default' : 'move';
  });
  canvas.addEventListener('mouseenter', async () => {
    if (collapsedState && window.petAPI) {
      await api.collapse(cfg.snapEdge);
      collapsedState = false;
      canvas.style.cursor = 'move';
    }
  });

  // 右下角手柄缩放（用 pointer capture，鼠标移出窗口也不会中断）
  let resizing = false;
  let lastResizeX = 0;
  let lastResizeY = 0;
  const grip = $('resize-grip');
  grip.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    resizing = true;
    dragging = false;
    lastResizeX = e.screenX;
    lastResizeY = e.screenY;
    try { grip.setPointerCapture(e.pointerId); } catch (_) {}
  });
  grip.addEventListener('pointermove', (e) => {
    if (!resizing) return;
    const dw = e.screenX - lastResizeX;
    const dh = e.screenY - lastResizeY;
    if (!dw && !dh) return;
    lastResizeX = e.screenX;
    lastResizeY = e.screenY;
    api.resizeBy(dw, dh);
  });
  const endResize = (e) => {
    if (!resizing) return;
    resizing = false;
    try { grip.releasePointerCapture(e?.pointerId); } catch (_) {}
  };
  grip.addEventListener('pointerup', endResize);
  grip.addEventListener('pointercancel', endResize);
  grip.addEventListener('lostpointercapture', () => { resizing = false; });
  window.addEventListener('blur', () => { resizing = false; });

  // Ctrl + 滚轮：连续缩放窗口（等比，围绕当前左上角）
  window.addEventListener('wheel', (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    const step = e.deltaY > 0 ? -24 : 24;
    api.resizeBy(step, step);
  }, { passive: false });

  // 控制条 / 缩放手柄自动显隐：指针进入窗口或移动时淡入，静止约 2 秒后淡出
  const dock = $('dock');
  let idleTimer = 0;
  const sleepUI = () => {
    // 指针停在控制条或手柄上时保持可见
    if (dock?.matches(':hover') || grip?.matches(':hover')) {
      idleTimer = setTimeout(sleepUI, 1200);
      return;
    }
    document.body.classList.remove('ui-awake');
  };
  const wakeUI = () => {
    document.body.classList.add('ui-awake');
    clearTimeout(idleTimer);
    idleTimer = setTimeout(sleepUI, 2000);
  };
  ['pointermove', 'pointerdown', 'pointerenter'].forEach((t) =>
    window.addEventListener(t, wakeUI, { passive: true }));
  window.addEventListener('pointerleave', () => {
    clearTimeout(idleTimer);
    document.body.classList.remove('ui-awake');
  });
  wakeUI();

  // 尺寸同步
  let resizeQueued = false;
  const doResize = () => {
    if (resizeQueued) return;
    resizeQueued = true;
    requestAnimationFrame(() => { activeRenderer.resize(); resizeQueued = false; });
  };
  window.addEventListener('resize', doResize);
  api.onResized(doResize);

  // 主进程推送
  api.onConfig((c) => applyConfig(c));
  api.onToggleSettings(() => toggleSettings(true));
  api.getConfig()
    .then((c) => {
      applyConfig(c);
      if (c.visualMode && c.visualMode !== 'particles') setVisualMode(c.visualMode);
      // 默认输入源：系统音频。启动即自动捕获，无需手动拖入文件。
      setTimeout(() => {
        if (audio.mode === 'idle') useSource('system');
      }, 400);
    })
    .catch(() => {
      applyConfig({});
      setTimeout(() => { if (audio.mode === 'idle') useSource('system'); }, 400);
    });

  // -------------------------------------------------------------------------
  // 主循环（静音时自动降帧，参考桌面可视化工具的省电做法）
  // -------------------------------------------------------------------------
  let last = performance.now();
  let quietFrames = 0;
  let skipCount = 0;
  function tick(now) {
    requestAnimationFrame(tick);
    const dt = Math.min(50, now - last);

    // 静音降帧：连续低音量时每 4 帧渲染 1 次（约 15fps），有声音立即恢复满帧
    if (audio.mode === 'idle' || audio.smoothed.level < 0.012) quietFrames++;
    else quietFrames = 0;
    last = now;
    // 跳帧时仍分析音频（否则听不到声音恢复），只是跳过渲染
    const a = audio.analyze();

    // BPM 跟踪：用频谱通量作为 onset 强度
    if (bpmTracker && a.frequencyData) {
      const flux = window.computeSpectralFlux(a.frequencyData, prevFreqSnapshot);
      bpmInfo = bpmTracker.update(flux, now);
      if (!prevFreqSnapshot) prevFreqSnapshot = new Uint8Array(a.frequencyData.length);
      prevFreqSnapshot.set(a.frequencyData);
      // 预测的拍点也可触发一次冲击波（比能量检测更早）
      if (bpmInfo.beats && bpmInfo.confidence > 0.5 && activeRenderer.onBeat) {
        activeRenderer.onBeat(0.35);
      }
    }

    const skipRender = quietFrames > 120 && (++skipCount % 4 !== 0);
    if (skipRender) return;
    if (quietFrames <= 120) skipCount = 0;
    activeRenderer.frame(a, dt);
    // 实时显示检测到的音名与 BPM
    if (audio.mode === 'system' || audio.mode === 'mic') {
      const bpmText = bpmInfo.bpm ? '  ' + Math.round(bpmInfo.bpm) + 'BPM' : '';
      $('status-text').textContent = a.note
        ? (audio.mode === 'system' ? '系统音频 · ' : '麦克风 · ') + a.note + '  ' + Math.round(a.pitch) + 'Hz' + bpmText
        : (audio.mode === 'system' ? '系统音频捕获中' : '麦克风输入中') + bpmText;
    }
    const icon = $('status-icon');
    icon.style.textShadow = a.level > 0.05
      ? '0 0 ' + (6 + a.level * 14) + 'px rgba(126,240,208,' + Math.min(1, a.level * 1.5) + ')'
      : 'none';
  }
  requestAnimationFrame(tick);
})();
