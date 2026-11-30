'use strict';

const {
  app,
  BrowserWindow,
  ipcMain,
  Menu,
  Tray,
  screen,
  nativeImage,
  globalShortcut,
  dialog,
} = require('electron');
const path = require('path');
const fs = require('fs');

// 原生系统音频回环（免 getDisplayMedia 弹窗），必须在 app ready 前初始化
let audioLoopback = null;
try {
  audioLoopback = require('electron-audio-loopback');
  audioLoopback.initMain();
  console.log('[MusicAni] 原生音频回环已初始化');
} catch (e) {
  console.warn('[MusicAni] 音频回环模块加载失败，将降级到 getDisplayMedia:', e.message);
}

const isDev = process.argv.includes('--dev');

// 配色名称（主进程右键菜单用，与 src/particle-system.js 的 PALETTES 对应）
const PALETTES_MAIN = {
  aurora: '极光', ember: '余烬', ocean: '深海',
  neon: '霓虹', mono: '月白', prism: '棱镜',
};

// 允许无用户手势时启动 AudioContext / 媒体捕获（桌面宠物开机即用所需）
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

// ---------------------------------------------------------------------------
// 单实例锁
// ---------------------------------------------------------------------------
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
}

// ---------------------------------------------------------------------------
// 配置持久化
// ---------------------------------------------------------------------------
const configPath = path.join(app.getPath('userData'), 'musicani-config.json');

const DEFAULT_CONFIG = {
  bounds: null,
  clickThrough: false,
  alwaysOnTop: true,
  opacity: 1,
  sensitivity: 1.0,
  particleCount: 640,
  palette: 'aurora',
  showCore: true,
  showTrails: true,
  statusAlways: false,
  inputMode: 'idle',
  volume: 0.8,
};

function loadConfig() {
  try {
    if (fs.existsSync(configPath)) {
      return { ...DEFAULT_CONFIG, ...JSON.parse(fs.readFileSync(configPath, 'utf8')) };
    }
  } catch (e) {
    console.warn('[MusicAni] 读取配置失败:', e.message);
  }
  return { ...DEFAULT_CONFIG };
}

function saveConfig(cfg) {
  try {
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, JSON.stringify(cfg, null, 2));
  } catch (e) {
    console.warn('[MusicAni] 保存配置失败:', e.message);
  }
}

let config = loadConfig();

// ---------------------------------------------------------------------------
// 窗口
// ---------------------------------------------------------------------------
let win = null;
let tray = null;

function createWindow() {
  const display = screen.getPrimaryDisplay();
  const area = display.workArea;
  const saved = config.bounds;

  const width = saved?.width ?? 420;
  const height = saved?.height ?? 420;
  const x = saved
    ? Math.min(Math.max(saved.x, area.x), area.x + area.width - width)
    : area.x + area.width - width - 36;
  const y = saved
    ? Math.min(Math.max(saved.y, area.y), area.y + area.height - height)
    : area.y + area.height - height - 36;

  win = new BrowserWindow({
    width,
    height,
    x,
    y,
    minWidth: 240,
    minHeight: 240,
    transparent: true,
    frame: false,
    resizable: true,
    movable: true,
    hasShadow: false,
    backgroundColor: '#00000000',
    skipTaskbar: false,
    alwaysOnTop: config.alwaysOnTop,
    icon: getIconPath(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  win.setAlwaysOnTop(config.alwaysOnTop, 'screen-saver');
  applyClickThrough(config.clickThrough);
  win.setOpacity(config.opacity);

  win.loadFile(path.join(__dirname, 'index.html'));
  if (isDev) win.webContents.openDevTools({ mode: 'detach' });

  win.on('close', (e) => {
    // 保存位置；关闭等同于退出（托盘可重新打开）
    saveCurrentBounds();
    if (app.quitting) return;
  });

  win.on('closed', () => {
    win = null;
  });

  win.on('resize', () => {
    if (!win || win.isMinimized()) return;
    // 让渲染层同步画布尺寸（防抖交给渲染层）
    win.webContents.send('window:resized');
  });

  win.webContents.on('console-message', (event) => {
    const { level, message, lineNumber, sourceId } = event;
    if (level >= 2 || isDev) {
      console.log(`[renderer:${level}] ${message} (${sourceId}:${lineNumber})`);
    }
  });
  win.webContents.on('render-process-gone', (_e, details) => {
    console.error('[MusicAni] 渲染进程退出:', details.reason, details.exitCode);
  });

  win.webContents.on('did-finish-load', () => {
    win.webContents.send('config:init', config);
  });
}

// 冒烟测试模式：渲染 2.5 秒后截图并退出
if (process.argv.includes('--smoke')) {
  setTimeout(async () => {
    try {
      const img = await win.webContents.capturePage();
      const out = path.join(__dirname, 'smoke-screenshot.png');
      fs.writeFileSync(out, img.toPNG());
      console.log('[smoke] 截图已保存:', out);

      win.webContents.send('ui:toggle-settings');
      await new Promise((r) => setTimeout(r, 450));
      const img2 = await win.webContents.capturePage();
      const out2 = path.join(__dirname, 'smoke-settings.png');
      fs.writeFileSync(out2, img2.toPNG());
      console.log('[smoke] 设置面板截图已保存:', out2);
    } catch (e) {
      console.error('[smoke] 截图失败:', e);
    }
    app.quitting = true;
    app.quit();
  }, 2500);
}

function getIconPath() {
  const p = path.join(__dirname, 'assets', 'icon.png');
  return fs.existsSync(p) ? p : undefined;
}

function saveCurrentBounds() {
  if (!win || win.isDestroyed()) return;
  const b = win.getBounds();
  config.bounds = b;
  saveConfig(config);
}

function applyClickThrough(enabled) {
  if (!win || win.isDestroyed()) return;
  win.setIgnoreMouseEvents(enabled, { forward: true });
  if (!enabled) win.focus();
}

function showWindow() {
  if (!win || win.isDestroyed()) {
    createWindow();
  } else {
    win.show();
    win.focus();
  }
}

// ---------------------------------------------------------------------------
// 托盘
// ---------------------------------------------------------------------------
function buildTray() {
  let icon;
  const iconPath = getIconPath();
  if (iconPath) {
    icon = nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 });
  } else {
    icon = nativeImage.createEmpty();
  }
  tray = new Tray(icon);
  tray.setToolTip('MusicAni · 音乐粒子桌宠');
  refreshTrayMenu();
  tray.on('double-click', showWindow);
}

function refreshTrayMenu() {
  if (!tray) return;
  const menu = Menu.buildFromTemplate([
    { label: 'MusicAni  ♪ ' + app.getVersion(), enabled: false },
    { type: 'separator' },
    { label: '显示 / 隐藏', click: () => (win?.isVisible() ? win.hide() : showWindow()) },
    { label: '打开设置面板', click: () => { showWindow(); win?.webContents.send('ui:toggle-settings'); } },
    { type: 'separator' },
    {
      label: '鼠标穿透',
      type: 'checkbox',
      checked: config.clickThrough,
      click: (item) => {
        config.clickThrough = item.checked;
        applyClickThrough(item.checked);
        saveConfig(config);
        win?.webContents.send('config:init', config);
      },
    },
    {
      label: '窗口置顶',
      type: 'checkbox',
      checked: config.alwaysOnTop,
      click: (item) => {
        config.alwaysOnTop = item.checked;
        win?.setAlwaysOnTop(item.checked, 'screen-saver');
        saveConfig(config);
        win?.webContents.send('config:init', config);
      },
    },
    { type: 'separator' },
    { label: '退出', click: () => { app.quitting = true; app.quit(); } },
  ]);
  tray.setContextMenu(menu);
}

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------
function registerIPC() {
  ipcMain.handle('config:get', () => config);

  ipcMain.handle('config:set', (_e, patch) => {
    config = { ...config, ...patch };
    saveConfig(config);
    if (typeof patch.opacity === 'number') win?.setOpacity(patch.opacity);
    if (typeof patch.clickThrough === 'boolean') applyClickThrough(patch.clickThrough);
    if (typeof patch.alwaysOnTop === 'boolean') {
      win?.setAlwaysOnTop(patch.alwaysOnTop, 'screen-saver');
    }
    refreshTrayMenu();
    return config;
  });

  ipcMain.handle('window:hide', () => win?.hide());
  ipcMain.handle('window:show', () => showWindow());
  ipcMain.handle('app:quit', () => { app.quitting = true; app.quit(); });

  // 窗口右键菜单
  ipcMain.handle('menu:context', () => {
    if (!win || win.isDestroyed()) return;
    const menu = Menu.buildFromTemplate([
      {
        label: '输入源', submenu: [
          { label: '系统音频', click: () => win.webContents.send('action:source', 'system') },
          { label: '麦克风', click: () => win.webContents.send('action:source', 'mic') },
          { label: '音频文件…', click: () => win.webContents.send('action:source', 'file') },
        ],
      },
      {
        label: '配色', submenu: Object.entries(PALETTES_MAIN).map(([key, name]) => ({
          label: name, click: () => win.webContents.send('action:palette', key),
        })),
      },
      { type: 'separator' },
      { label: '鼠标穿透', type: 'checkbox', checked: config.clickThrough, click: () => win.webContents.send('action:toggle-clickthrough') },
      { label: '窗口置顶', type: 'checkbox', checked: config.alwaysOnTop, click: () => win.webContents.send('action:toggle-ontop') },
      { type: 'separator' },
      { label: '设置…', click: () => win.webContents.send('ui:toggle-settings') },
      { label: '隐藏', click: () => win.hide() },
      { label: '退出', click: () => { app.quitting = true; app.quit(); } },
    ]);
    menu.popup({ window: win });
  });

  ipcMain.handle('window:toggle-clickthrough', () => {
    config.clickThrough = !config.clickThrough;
    applyClickThrough(config.clickThrough);
    saveConfig(config);
    refreshTrayMenu();
    return config.clickThrough;
  });

  ipcMain.handle('window:toggle-ontop', () => {
    config.alwaysOnTop = !config.alwaysOnTop;
    win?.setAlwaysOnTop(config.alwaysOnTop, 'screen-saver');
    saveConfig(config);
    refreshTrayMenu();
    return config.alwaysOnTop;
  });

  // 系统音频捕获：优先用 electron-audio-loopback（内部已注册 handler + 跨平台 feature flags）
  // 若库不可用则降级到自建的 desktopCapturer loopback handler
  if (!audioLoopback) {
    const { desktopCapturer, session: sessionModule } = require('electron');
    if (sessionModule.defaultSession.setDisplayMediaRequestHandler) {
      sessionModule.defaultSession.setDisplayMediaRequestHandler(async (_request, callback) => {
        try {
          const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 1, height: 1 } });
          const screen = sources[0];
          if (!screen) { callback({}); return; }
          callback({ video: screen, audio: 'loopback' });
        } catch (e) {
          console.error('[MusicAni] 屏幕源枚举失败:', e);
          callback({});
        }
      });
    }
  }

  ipcMain.on('window:move-by', (_e, dx, dy) => {
    if (!win || win.isDestroyed()) return;
    const [x, y] = win.getPosition();
    win.setPosition(Math.round(x + dx), Math.round(y + dy));
  });

  // 右下角手柄拖拽缩放（按屏幕坐标增量调整尺寸）
  ipcMain.on('window:resize-by', (_e, dw, dh) => {
    if (!win || win.isDestroyed()) return;
    const [w, h] = win.getSize();
    win.setSize(Math.max(240, Math.round(w + dw)), Math.max(240, Math.round(h + dh)));
  });

  ipcMain.handle('window:center', () => {
    if (!win) return;
    const area = screen.getPrimaryDisplay().workArea;
    const [w, h] = win.getSize();
    win.setPosition(area.x + (area.width - w) / 2, area.y + (area.height - h) / 2);
  });

  // 贴边吸附：检测窗口是否靠近屏幕边缘，返回吸附到的边缘
  ipcMain.handle('window:snap-edge', () => {
    if (!win || win.isDestroyed()) return null;
    const area = screen.getPrimaryDisplay().workArea;
    const [x, y] = win.getPosition();
    const [w, h] = win.getSize();
    const threshold = 40;
    let edge = null;
    if (x - area.x < threshold) edge = 'left';
    else if (area.x + area.width - (x + w) < threshold) edge = 'right';
    else if (y - area.y < threshold) edge = 'top';
    else if (area.y + area.height - (y + h) < threshold) edge = 'bottom';
    if (edge) config.snapEdge = edge;
    else config.snapEdge = null;
    saveConfig(config);
    return edge;
  });

  // 吸附后收起/展开：收起时把窗口移到屏幕外只留 6px，展开恢复原位置
  ipcMain.handle('window:collapse', (_e, edge) => {
    if (!win || win.isDestroyed()) return;
    const area = screen.getPrimaryDisplay().workArea;
    const [x, y] = win.getPosition();
    const [w, h] = win.getSize();
    if (win._expandedBounds) {
      win.setBounds(win._expandedBounds);
      win._expandedBounds = null;
      return false;
    }
    win._expandedBounds = { x, y, width: w, height: h };
    const peek = 6;
    let nx = x, ny = y;
    if (edge === 'left') nx = area.x - w + peek;
    else if (edge === 'right') nx = area.x + area.width - peek;
    else if (edge === 'top') ny = area.y - h + peek;
    else if (edge === 'bottom') ny = area.y + area.height - peek;
    win.setPosition(Math.round(nx), Math.round(ny));
    return true;
  });

  ipcMain.handle('window:is-collapsed', () => !!win?._expandedBounds);

  ipcMain.handle('has-native-loopback', () => !!audioLoopback);

  ipcMain.handle('dialog:open-audio', async () => {
    const result = await dialog.showOpenDialog(win, {
      title: '选择音频文件',
      filters: [
        { name: '音频文件', extensions: ['mp3', 'wav', 'ogg', 'm4a', 'flac', 'aac', 'webm'] },
        { name: '所有文件', extensions: ['*'] },
      ],
      properties: ['openFile'],
    });
    return result.canceled ? null : result.filePaths[0];
  });

  // 放行媒体与屏幕捕获权限（file:// 页面默认会被拒绝）
  const { session } = require('electron');
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback) => {
    callback(['media', 'display-capture', 'mediaKeySystem'].includes(permission));
  });

  const { pathToFileURL } = require('url');
  ipcMain.handle('file:to-url', (_e, filePath) => pathToFileURL(filePath).href);

  // 以字节流交给渲染层生成 blob: URL，避免 file:// 被 Web Audio 判定为跨域而输出静音
  ipcMain.handle('file:read-audio', async (_e, filePath) => {
    try {
      return await fs.promises.readFile(filePath);
    } catch (e) {
      throw new Error('无法读取音频文件：' + e.message);
    }
  });
}

// ---------------------------------------------------------------------------
// 生命周期
// ---------------------------------------------------------------------------
app.whenReady().then(() => {
  createWindow();
  buildTray();
  registerIPC();

  // 全局快捷键
  globalShortcut.register('CommandOrControl+Alt+M', () => {
    if (win?.isVisible()) win.hide();
    else showWindow();
  });
  globalShortcut.register('CommandOrControl+Alt+P', () => {
    config.clickThrough = !config.clickThrough;
    applyClickThrough(config.clickThrough);
    refreshTrayMenu();
    win?.webContents.send('config:init', config);
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('before-quit', (e) => {
  // 退出诊断：记录是谁触发的退出（便于排查意外退出）
  const stack = new Error().stack || '';
  console.log('[MusicAni] before-quit, app.quitting =', !!app.quitting);
  if (isDev) console.log(stack.split('\n').slice(1, 5).join('\n'));
  app.quitting = true;
  saveCurrentBounds();
});

app.on('quit', (_e, exitCode) => {
  console.log('[MusicAni] 应用退出，exitCode =', exitCode);
});

app.on('window-all-closed', () => {
  // 桌面宠物常驻，不因关窗退出
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
});
