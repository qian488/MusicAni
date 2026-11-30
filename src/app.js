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
  };

  const canvas = $('stage');
  const particles = new ParticleSystem(canvas);
  const audio = new AudioEngine();

  let cfg = {
    sensitivity: 1, particleCount: 640, palette: 'aurora', volume: 0.8,
    showCore: true, showTrails: true, clickThrough: false, alwaysOnTop: true,
    opacity: 1, inputMode: 'idle',
  };
  let trackName = '';
  let toastTimer = null;
  let dragDepth = 0;
  let currentObjectUrl = null;
  let autoConnectFailed = false;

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
    document.querySelectorAll('.source-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.source === audio.mode);
    });
  }

  function toggleSettings(force) {
    const s = $('settings');
    const show = typeof force === 'boolean' ? force : s.classList.contains('hidden');
    s.classList.toggle('hidden', !show);
    document.body.classList.toggle('settings-open', show);
    if (show) $('settings').scrollTop = 0;
  }

  // -------------------------------------------------------------------------
  // 配置应用
  // -------------------------------------------------------------------------
  function applyConfig(patch) {
    cfg = { ...cfg, ...patch };
    audio.setSensitivity(cfg.sensitivity);
    audio.setVolume(cfg.volume);
    particles.setCount(cfg.particleCount);
    particles.setPalette(cfg.palette);
    particles.showCore = !!cfg.showCore;
    particles.showTrails = !!cfg.showTrails;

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

    document.querySelectorAll('.palette-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.palette === cfg.palette);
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
      if (mode === 'mic') await audio.useMic();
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

  $('btn-play').addEventListener('click', async () => {
    if (audio.mode !== 'file' || !audio.audioEl) {
      toast('请先载入音频文件');
      return;
    }
    await audio.togglePlay();
    updateStatus();
  });

  document.querySelectorAll('.source-btn').forEach((b) => {
    b.addEventListener('click', () => useSource(b.dataset.source));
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

  // 配色按钮
  const paletteWrap = $('palettes');
  Object.entries(PALETTES).forEach(([key, pal]) => {
    const b = document.createElement('button');
    b.className = 'palette-btn' + (key === cfg.palette ? ' active' : '');
    b.dataset.palette = key;
    b.innerHTML =
      '<span class="swatch" style="background:linear-gradient(90deg,hsl(' + pal.hueLow + ',' + pal.sat + '%,' + pal.light + '%),hsl(' + pal.hueHigh + ',' + pal.sat + '%,' + pal.light + '%))"></span>' +
      '<span>' + pal.name + '</span>';
    b.addEventListener('click', () => save({ palette: key }));
    paletteWrap.appendChild(b);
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
  let dragging = false;
  let lastScreenX = 0;
  let lastScreenY = 0;
  canvas.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    dragging = true;
    lastScreenX = e.screenX;
    lastScreenY = e.screenY;
  });
  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    const dx = e.screenX - lastScreenX;
    const dy = e.screenY - lastScreenY;
    lastScreenX = e.screenX;
    lastScreenY = e.screenY;
    if (dx || dy) api.moveBy(dx, dy);
  });
  window.addEventListener('mouseup', () => { dragging = false; });
  window.addEventListener('blur', () => { dragging = false; });

  // 右下角手柄缩放
  let resizing = false;
  let lastResizeX = 0;
  let lastResizeY = 0;
  const grip = $('resize-grip');
  grip.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    resizing = true;
    dragging = false;
    lastResizeX = e.screenX;
    lastResizeY = e.screenY;
  });
  window.addEventListener('mousemove', (e) => {
    if (!resizing) return;
    const dw = e.screenX - lastResizeX;
    const dh = e.screenY - lastResizeY;
    lastResizeX = e.screenX;
    lastResizeY = e.screenY;
    if (dw || dh) api.resizeBy(dw, dh);
  });
  window.addEventListener('mouseup', () => { resizing = false; });
  window.addEventListener('blur', () => { resizing = false; });

  // 尺寸同步
  let resizeQueued = false;
  const doResize = () => {
    if (resizeQueued) return;
    resizeQueued = true;
    requestAnimationFrame(() => { particles.resize(); resizeQueued = false; });
  };
  window.addEventListener('resize', doResize);
  api.onResized(doResize);

  // 主进程推送
  api.onConfig((c) => applyConfig(c));
  api.onToggleSettings(() => toggleSettings(true));
  api.getConfig()
    .then((c) => {
      applyConfig(c);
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
    const skipRender = quietFrames > 120 && (++skipCount % 4 !== 0);
    if (skipRender) return;
    if (quietFrames <= 120) skipCount = 0;
    particles.frame(a, dt);
    // 实时显示检测到的音名
    if (audio.mode === 'system' || audio.mode === 'mic') {
      $('status-text').textContent = a.note
        ? (audio.mode === 'system' ? '系统音频 · ' : '麦克风 · ') + a.note + '  ' + Math.round(a.pitch) + 'Hz'
        : (audio.mode === 'system' ? '系统音频捕获中' : '麦克风输入中');
    }
    const icon = $('status-icon');
    icon.style.textShadow = a.level > 0.05
      ? '0 0 ' + (6 + a.level * 14) + 'px rgba(126,240,208,' + Math.min(1, a.level * 1.5) + ')'
      : 'none';
  }
  requestAnimationFrame(tick);
})();
