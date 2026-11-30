'use strict';
/**
 * Tauri 运行时适配层：提供与 Electron preload 中 window.petAPI 完全一致的接口。
 * 仅在 Tauri 环境（window.__TAURI_INTERNALS__ 存在）时注入，不影响 Electron 版。
 */
(function () {
  if (!window.__TAURI_INTERNALS__) return;
  if (window.petAPI) return;

  const invoke = window.__TAURI_INTERNALS__.invoke;
  const listen = window.__TAURI_INTERNALS__.listen;
  const emit = window.__TAURI_INTERNALS__.emit;

  function call(cmd, args) {
    return invoke(cmd, args || {});
  }

  // 事件监听：Tauri 事件名与 Electron IPC 通道名保持一致
  const listeners = [];
  function on(name, cb) {
    listen(name, (event) => cb(event.payload)).then((unlisten) => listeners.push(unlisten));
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
    hasNativeLoopback: () => call('has_native_loopback').then(Boolean),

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
  window.__petEmit = emit;
})();
