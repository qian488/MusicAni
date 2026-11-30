'use strict';
/**
 * Tauri 运行时适配层：提供与 Electron preload 中 window.petAPI 完全一致的接口。
 * 仅在 Tauri 环境（window.__TAURI_INTERNALS__ 存在）时注入，不影响 Electron 版。
 */
(function () {
  if (!window.__TAURI_INTERNALS__) return;
  if (window.petAPI) return;

  const internals = window.__TAURI_INTERNALS__;
  const invoke = internals.invoke;

  function call(cmd, args) {
    return invoke(cmd, args || {});
  }

  // 注意：Tauri 2 的 __TAURI_INTERNALS__ 只暴露 invoke/transformCallback 等，
  // 并没有 listen/emit（那是 @tauri-apps/api 封装出来的）。这里直接用 event 插件
  // 命令实现，否则 listen 为 undefined 会抛错并中断整个前端初始化。
  const listeners = [];
  function on(name, cb) {
    const id = internals.transformCallback((event) => cb(event.payload), false);
    invoke('plugin:event|listen', {
      event: name,
      target: { kind: 'Any' },
      handler: id,
    })
      .then(() => {
        listeners.push(() => invoke('plugin:event|unlisten', { event: name, eventId: id }));
      })
      .catch((e) => console.error('[MusicAni] 事件订阅失败:', name, e));
  }

  function emitEvent(name, payload) {
    return invoke('plugin:event|emit', { event: name, payload });
  }

  window.petAPI = {
    getConfig: () => call('get_config'),
    setConfig: (patch) => call('set_config', { patch }),

    hide: () => call('hide_window'),
    show: () => call('show_window'),
    quit: () => call('quit_app'),
    toggleClickThrough: () => call('toggle_click_through'),
    toggleAlwaysOnTop: () => call('toggle_always_on_top'),
    center: () => call('center_window'),
    moveBy: (dx, dy) => call('move_by', { dx, dy }),
    resizeBy: (dw, dh) => call('resize_by', { dw, dh }),
    snapEdge: () => call('snap_edge'),
    collapse: (edge) => call('collapse', { edge }),
    isCollapsed: () => call('is_collapsed'),

    showContextMenu: () => call('show_context_menu'),

    enableLoopbackAudio: () => call('enable_loopback_audio'),
    disableLoopbackAudio: () => call('disable_loopback_audio'),
    reconnectAudio: () => call('reconnect_audio'),
    currentAudioDevice: () => call('current_audio_device').catch(() => ''),
    hasNativeLoopback: () => call('has_native_loopback').then(Boolean),

    onAudioPcm: (cb) => on('audio:pcm', cb),

    openAudioDialog: () => new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'audio/*,.mp3,.wav,.flac,.ogg,.m4a,.aac';
      input.onchange = () => {
        const file = input.files && input.files[0];
        if (!file) { resolve(null); return; }
        // 浏览器 file 对象直接转 blob URL，不需要路径
        const url = URL.createObjectURL(file);
        window.__petFileUrl = url;
        resolve(url);
      };
      input.click();
    }),
    toFileURL: (filePath) => call('file_to_url', { path: filePath }),
    readAudio: (filePath) => call('read_audio', { path: filePath }),

    onConfig: (cb) => on('config:init', cb),
    onToggleSettings: (cb) => on('ui:toggle-settings', cb),
    onResized: (cb) => on('window:resized', cb),
    onSourceAction: (cb) => on('action:source', cb),
    onPaletteAction: (cb) => on('action:palette', cb),
    onToggleClickThrough: (cb) => on('action:toggle-clickthrough', cb),
    onToggleOnTop: (cb) => on('action:toggle-ontop', cb),
  };

  // 窗口拖动：Tauri 用原生 startDragging，Electron 版用 IPC 逐帧移动
  window.__petRuntime = 'tauri';
  window.__petEmit = emitEvent;
})();
