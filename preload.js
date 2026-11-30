'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('petAPI', {
  // 配置
  getConfig: () => ipcRenderer.invoke('config:get'),
  setConfig: (patch) => ipcRenderer.invoke('config:set', patch),

  // 窗口
  hide: () => ipcRenderer.invoke('window:hide'),
  show: () => ipcRenderer.invoke('window:show'),
  quit: () => ipcRenderer.invoke('app:quit'),
  toggleClickThrough: () => ipcRenderer.invoke('window:toggle-clickthrough'),
  toggleAlwaysOnTop: () => ipcRenderer.invoke('window:toggle-ontop'),
  center: () => ipcRenderer.invoke('window:center'),
  moveBy: (dx, dy) => ipcRenderer.send('window:move-by', dx, dy),
  resizeBy: (dw, dh) => ipcRenderer.send('window:resize-by', dw, dh),
  snapEdge: () => ipcRenderer.invoke('window:snap-edge'),
  collapse: (edge) => ipcRenderer.invoke('window:collapse', edge),
  isCollapsed: () => ipcRenderer.invoke('window:is-collapsed'),

  // 菜单
  showContextMenu: () => ipcRenderer.invoke('menu:context'),

  // 原生系统音频回环（electron-audio-loopback 注册的通道）
  enableLoopbackAudio: () => ipcRenderer.invoke('enable-loopback-audio'),
  disableLoopbackAudio: () => ipcRenderer.invoke('disable-loopback-audio'),
  hasNativeLoopback: () => ipcRenderer.invoke('has-native-loopback'),

  // 文件
  openAudioDialog: () => ipcRenderer.invoke('dialog:open-audio'),
  toFileURL: (filePath) => ipcRenderer.invoke('file:to-url', filePath),
  readAudio: (filePath) => ipcRenderer.invoke('file:read-audio', filePath),

  // 主进程 → 渲染进程事件
  onConfig: (cb) => ipcRenderer.on('config:init', (_e, cfg) => cb(cfg)),
  onToggleSettings: (cb) => ipcRenderer.on('ui:toggle-settings', () => cb()),
  onResized: (cb) => ipcRenderer.on('window:resized', () => cb()),
  onSourceAction: (cb) => ipcRenderer.on('action:source', (_e, mode) => cb(mode)),
  onPaletteAction: (cb) => ipcRenderer.on('action:palette', (_e, key) => cb(key)),
  onToggleClickThrough: (cb) => ipcRenderer.on('action:toggle-clickthrough', () => cb()),
  onToggleOnTop: (cb) => ipcRenderer.on('action:toggle-ontop', () => cb()),
});
