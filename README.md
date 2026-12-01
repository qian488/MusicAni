# MusicAni · 音乐呼吸粒子桌宠

一个常驻桌面的透明粒子流：核心光球跟着音量「呼吸」，三频粒子轨道随频率起伏，鼓点触发冲击波，配色随频谱质心流动。支持系统音频、本地音频文件、麦克风三种输入源，开箱即用。

| 粒子效果（待机） | 设置面板 |
| --- | --- |
| ![粒子效果](preview/particle.png) | ![设置面板](preview/settings.png) |

## 下载安装包

到 [Releases](https://github.com/qian488/MusicAni/releases) 下载：

| 版本 | 安装包 | 体积 | 说明 |
| --- | --- | --- | --- |
| **Tauri 版（推荐）** | `MusicAni_1.0.0_x64-setup.exe` | 约 2.1 MB | 复用系统 WebView2，体积极小 |
| **Tauri 版（MSI）** | `MusicAni_1.0.0_x64_en-US.msi` | 约 3.3 MB | 适合域环境 / 批量部署 |
| Electron 版 | `MusicAni Setup 1.0.0.exe` | 约 108 MB | 自带浏览器内核，兼容性最好 |
| Electron 便携版 | `MusicAni 1.0.0.exe` | 约 98 MB | 免安装，双击即用 |

两版功能一致、共用同一套前端，任选其一。Windows 11 默认已带 WebView2；Windows 10 若缺失，Tauri 安装包会自动引导安装。

## 源码运行

```bash
npm install

npm start              # Electron 版
npm run tauri:dev      # Tauri 版（需 Rust 环境）
```

开发模式（Electron）：`npm run dev` · 冒烟测试：`npm run smoke` · 单元测试：`npm test`

## 打包

```bash
npm run build:win       # Electron：NSIS 安装包 + 便携版（输出到 dist/）
npm run tauri:build     # Tauri：MSI + NSIS（输出到 src-tauri/target/release/bundle/）
```

前端代码是单一来源：`npm run web:sync` 会把 `index.html`、`styles.css`、`src/` 同步到 `web/` 供 Tauri 使用，两个版本共用同一套渲染与音频分析逻辑。改动前端后如果只跑 `cargo build`，记得先同步一次，否则用的是旧镜像。

> 注意：单独执行 `cargo build --release` 时必须带 `--features custom-protocol`，
> 否则二进制会被判定为 dev 模式去连 `http://localhost:1420`，出现「localhost 拒绝连接」白屏。
> 用 `npm run tauri:build`（即 `tauri build`）会自动带上该 feature。

### 关于包体积

Electron 版安装包约 108 MB、安装后目录约 311 MB，因为整套 Chromium 和图形驱动、ICU 数据都打进了包里。
项目自身代码只有约 200 KB，占不到 0.07%，体积是 Electron 的固定成本，与功能复杂度无关。
`scripts/after-pack.js` 会在打包后裁剪掉 55 种语言包中的 52 种（省约 47 MB），并排除内部记录与测试截图。
`build.files` 另外排除了 `src-tauri/`（含 Rust 编译产物）、`web/` 镜像与 `scripts/`，避免把 Tauri 的
`target/` 目录误装进 Electron 包——早期版本就因此涨到过 672 MB。

**Tauri 版只有约 2.1 MB**，因为它复用系统的 WebView2，不再打包浏览器内核。
`src-tauri/src/` 下是 Rust 写的窗口管理、托盘、全局快捷键、贴边吸附与 WASAPI 系统音频回环，前端与 Electron 版完全共用。

## 使用

| 操作 | 说明 |
| --- | --- |
| **默认系统音频** | 启动即自动捕获电脑正在播放的声音，原生 loopback 免弹窗、无需手动操作 |
| **拖入音频文件** | 也可把 mp3 / wav / flac 等文件拖到窗口上切换为文件播放 |
| **调整大小** | 拖动窗口右下角的斜角手柄连续缩放；也可在设置面板选 320 / 420 / 560；或按住 `Ctrl` 滚轮缩放。尺寸会记住 |
| **拖动窗口** | 按住粒子区域拖动，位移超过 3px 才判定为拖动，避免误碰打断按钮点击；窗口会记住上次位置 |
| **悬浮控制条** | 右上角一排按钮平时隐藏，鼠标在窗口内移动时淡入，静止约 2 秒自动淡出，不遮挡粒子 |
| **状态条** | 底部音高 / BPM 状态条与控制条同步显隐；设置 →「行为 → 状态条常驻」可改为常显 |
| **切换耳机后没声音** | 设置 →「音频来源 → 重新连接」，重新绑定当前默认输出设备；面板上会显示正在采集哪块设备 |
| **设置面板** | 点击右上角 `⚙`，可切换风格预设、视觉模式、输入源、灵敏度 / 粒子数 / 音量 / 透明度、窗口尺寸、配色、状态条常驻 |
| **风格预设** | 静谧 / 律动 / 狂野 / 自定义，一键切换整套参数 |
| **视觉模式** | 粒子流（Canvas 2D）/ 波形环 / 频谱条，设置面板切换 |
| **贴边吸附** | 窗口拖到屏幕边缘会吸附；双击粒子区收起成细线，鼠标移入自动展开（需先贴边） |
| **右键菜单** | 窗口上右键：切输入源、选配色、穿透、置顶、设置、隐藏、退出 |
| **空格** | 播放 / 暂停 |
| **Esc** | 关闭设置面板 |
| **Ctrl+Alt+M** | 显示 / 隐藏窗口（两版一致） |
| **Ctrl+Alt+P** | 切换鼠标穿透（穿透后粒子不挡鼠标，可用托盘菜单恢复） |
| **托盘图标** | 双击显示/隐藏，右键菜单含设置、穿透、置顶、退出 |

### Electron 版与 Tauri 版的差异

两版共用同一套前端（`src/` 单一来源，`npm run web:sync` 同步到 `web/`），操作方式、快捷键、显隐行为与视觉表现都一致。底层实现的差异：

| 项 | Electron 版 | Tauri 版 |
| --- | --- | --- |
| 体积 | 约 108 MB（安装后 311 MB） | 约 2.1 MB（用系统 WebView2） |
| 系统音频 | `electron-audio-loopback`（Chromium 回环），不可用时降级 `getDisplayMedia` | Rust + cpal / WASAPI loopback 采集，PCM 经事件推给前端 |
| 右键菜单 | 原生菜单 | 窗口内的 HTML 菜单（受窗口边界限制，窗口较小时可能被裁切） |
| 全局快捷键 | `globalShortcut` | Win32 `RegisterHotKey`（同样支持 Ctrl+Alt+M / Ctrl+Alt+P） |
| 选择音频文件 | 原生文件对话框 | 隐藏的 `<input type=file>` |
| 配置存放 | `%APPDATA%\musicani\musicani-config.json` | `%APPDATA%\com.musicani.desktop\config.json` |

### 三种音频来源

- **系统音频**：默认来源。Electron 版优先用 `electron-audio-loopback` 原生回环捕获（Windows/macOS/Linux 均无需虚拟声卡、无共享弹窗），模块不可用时降级到 Chromium 的 `getDisplayMedia`；Tauri 版走 Rust + cpal 的 WASAPI 回环，直接读取默认渲染端点的混音输出。
- **音频文件**：本地文件循环播放，走 Web Audio 分析链。
- **麦克风**：直接读取麦克风输入，不回放以避免啸叫。

Tauri 版的采集链路：cpal 回调内下混为单声道写入缓冲区，独立线程每 20ms（50Hz）批量向前端推一次 PCM，静音时（峰值 < 0.0005）不推送以省电；启动日志写在 `%TEMP%\musicani-audio.log`，可用来确认实际采样率与设备名。

> 系统音频回环绑定的是**启动那一刻**的默认输出端点。中途切换蓝牙耳机 / 拔插 USB 声卡后，原端点会失效导致「在放歌但没有律动」，
> 日志里会看到 `音频采集错误: The requested device is no longer available`，
> 此时点设置里的「重新连接」即可（内部会停流 → 等待 400ms → 重新绑定默认设备）。

### 实时映射关系

| 音频特征 | 视觉表现 |
| --- | --- |
| RMS 音量 | 核心光球半径与整体呼吸幅度 |
| 低频 20–250 Hz | 内层粒子膨胀、节拍检测、冲击波 |
| 中频 500–2000 Hz | 粒子公转速度与光弧旋转 |
| 高频 2–14 kHz | 外层粒子亮度与抖动 |
| 频谱质心 | 整体色相（低频偏暖、高频偏冷，取决于配色方案） |
| 音高（YIN 基频检测） | 音符决定附加色相偏移；高音把粒子场上推、低音下压；状态栏实时显示音名与频率 |

### 音高检测

采用 YIN 算法（de Cheveigné & Kawahara, 2002），比简单自相关更不易出现八度误判：

- 输入降采样 4 倍（48kHz → 12kHz），检测范围 65–1200Hz，每 3 帧计算一次以控制开销
- 噪声门控（RMS < 0.008 直接返回无音高）+ 清晰度和音量双重门控，静音/噪声不误报
- 5 帧中值滤波 + 指数平滑 + 频谱质心八度纠错，抑制音高跳变
- 合成音测试：110–880Hz 误差均在 2 音分以内；带谐波的复合音（模拟乐器）也能正确识别基频

### 稳定性与性能

- **对数分频**：五段频谱按对数间隔划分（20/80/320/1280/5120/14000Hz），低频不再挤在一起，各频段视觉权重更均衡
- **静音降帧**：连续静音约 2 秒后自动降到约 15fps，有声音立即恢复满帧（参考桌面可视化工具的省电做法）
- **静音不推流**：系统音频采集侧同样做静音门控，避免空数据持续占用 IPC
- **重采样**：采集采样率与 AudioContext 不一致时（如 44.1kHz 设备 + 48kHz 上下文）做线性插值重采样，不改变音高与节奏

## 目录结构

```
MusicAni/
├── main.js                  Electron 主进程：透明置顶窗口、托盘、快捷键、配置持久化
├── preload.js               安全 IPC 桥
├── index.html / styles.css  渲染层 UI（设置面板、控制条、状态条、缩放手柄）
├── src-tauri/                Tauri 版（Rust）
│   ├── src/lib.rs           窗口、托盘、全局快捷键、右键菜单、IPC、贴边吸附、配置
│   ├── src/audio.rs         WASAPI 系统音频回环采集（cpal）
│   ├── tauri.conf.json      窗口透明/置顶等配置
│   └── capabilities/        权限声明
├── src/
│   ├── audio-engine.js      音频输入与特征提取（频段/RMS/节拍/质心/重采样）
│   ├── pitch-detector.js    YIN 音高检测
│   ├── bpm-detector.js      BPM 跟踪 + 频谱通量 onset
│   ├── particle-system.js   Canvas 2D 粒子渲染与配色方案
│   ├── alt-renderers.js     波形环 / 频谱条渲染器
│   ├── webgl-renderer.js    WebGL 粒子渲染器（可选高性能后端）
│   ├── tauri-api.js         Tauri 版的 petAPI 适配层（含事件订阅封装）
│   └── app.js               交互与配置粘合层（显隐、缩放、拖动、来源切换）
├── web/                     Tauri 用的前端镜像（由 web:sync 生成，勿手改）
├── tests/audio.test.js      算法单元测试（Node test runner）
├── docs/                    设计与调研笔记
├── preview/                 README 截图
├── .github/workflows/ci.yml GitHub Actions CI
└── scripts/                 图标生成、打包后处理、前端同步、窗口截图工具
```

配置保存在：Electron 版 `%APPDATA%\musicani\musicani-config.json`，Tauri 版 `%APPDATA%\com.musicani.desktop\config.json`。
两个版本都会在启动时做一次字段迁移（旧版 `snake_case` → 前端使用的 `camelCase`），升级后设置不会回到默认值。

## 测试

```bash
npm test   # Node 内置 test runner，无需额外依赖
```

覆盖：YIN 音高检测（纯音精度、谐波复合音、静音、噪声误报）与 BPM 跟踪（周期性 onset 估计 120 BPM）。CI 在 GitHub Actions 上每次 push/PR 自动运行。

## 常见问题

- 执行 `npm start` 后没有出现窗口、而是直接打印 Node 信息：说明环境变量 `ELECTRON_RUN_AS_NODE` 被设成了 `1`。用 `ELECTRON_RUN_AS_NODE= npm start`（PowerShell：`$env:ELECTRON_RUN_AS_NODE=''; npm start`）启动即可。
- 首次运行需要下载 Electron 运行时（约 150 MB），后续启动直接使用缓存。
- `npm run smoke` 会在项目根目录生成两张渲染截图并自动退出，用于快速验证渲染链路。
- **在放音乐但粒子不动**：先看设置面板「音频来源」里显示的设备名是不是当前实际输出设备。切换过耳机就点「重新连接」；采集日志见 `%TEMP%\musicani-audio.log`。
- **Tauri 版白屏并提示 localhost 拒绝连接**：说明二进制是 dev 模式编译的，重新用 `npm run tauri:build` 打包，或手动加 `--features custom-protocol`。
- **改了 `src/` 但 Tauri 版没变化**：`web/` 是镜像目录，需要 `npm run web:sync`（`tauri:dev` / `tauri:build` 会自动执行）。
- **Ctrl+Alt+M 没反应**：快捷键被其他软件（截图工具、输入法）占用时会注册失败，可从托盘菜单显示/隐藏。

## 说明

- 粒子数量默认 640，可在 120–1400 间调节；建议低配机器调低。
- 粒子轨道半径会超出窗口大小，因此 `#stage` 加了径向遮罩：靠近窗口边界时画面渐隐到全透明，
  不会被窗口矩形硬切出直边。粒子流 / 波形环 / 频谱条三种模式、Electron 与 Tauri 两版共用同一份样式。
- 鼠标穿透开启后窗口不接收任何鼠标事件，只能通过托盘菜单或 `Ctrl+Alt+P` 恢复。
- 界面元素（控制条、状态条、缩放手柄）默认全部隐藏，鼠标移动时才出现——这是刻意的，桌宠要尽量不打扰桌面。
- 系统音频捕获：Electron 版走 `electron-audio-loopback` 原生回环，Tauri 版走 Rust/WASAPI 回环，
  都不依赖「共享屏幕并勾选音频」那套弹窗流程。
