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

  // 文件
  openAudioDialog: () => ipcRenderer.invoke('dialog:open-audio'),
  toFileURL: (filePath) => ipcRenderer.invoke('file:to-url', filePath),
  readAudio: (filePath) => ipcRenderer.invoke('file:read-audio', filePath),

  // 主进程 → 渲染进程事件
  onConfig: (cb) => ipcRenderer.on('config:init', (_e, cfg) => cb(cfg)),
  onToggleSettings: (cb) => ipcRenderer.on('ui:toggle-settings', () => cb()),
  onResized: (cb) => ipcRenderer.on('window:resized', () => cb()),
});
