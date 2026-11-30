# 音乐可视化同类实现调研笔记

> 调研时间：2026-11-30 · 目的：为 MusicAni 寻找可借鉴的算法与交互设计

## 一、调研对象

| 项目 | 类型 | 核心特点 |
| --- | --- | --- |
| [shader-playground](https://github.com/omkar-yelpale/shader-playground) | React + Three.js + Web Audio | 8 段频谱、spectral flux 节拍检测、自动增益归一化、粒子系统（10,000+ 粒子） |
| [Accordo](https://github.com/CiccioBro17/accordo) | 纯 JS PWA 调音器 | YIN 音高检测；带通滤波 22Hz–1600Hz；300ms 中值滤波 + 指数平滑；±5 音分稳定判定 |
| [PitchDetect](https://github.com/cwilso/PitchDetect) | 纯 JS 音高检测 | 经典 ACF2+ 自相关；RMS 静音门控 + 信号裁剪 + 抛物线插值 |
| [YinPitchTracker](https://github.com/AleksandraPetrukova/YinPitchTracker) | TypeScript | 完整 YIN 实现；噪声门 → 归一化 → YIN → 中值滤波 → 音名转换 |
| [zigscene desktop-pet](https://github.com/ngynkvn/zigscene/blob/main/docs/desktop-pet.md) | 桌面宠物可视化 | 400×400 无边框窗口、开机自动系统音频捕获、WASAPI loopback、右键菜单、拖文件切换源 |
| [Sound Wave Visualizer](https://adityarya.vercel.app/projects/sound-visualizer) | C++ Windows 桌面覆盖层 | WASAPI loopback + KissFFT + GLSL；**对数分频**；节拍对比滚动均值；静音降到 15fps；全局热键移动/缩放 |
| [CAVA](https://github.com/karlstav/cava) / [bava](https://github.com/dekuraan/bava/) | Rust 音频可视化 | 对数分频、WASAPI/PulseAudio/CoreAudio 多后端 |
| [Monstercat Visualizer](https://github.com/monstercat/Monstercat-Visualizer) | Rainmeter 皮肤 | Update=20ms(50fps)、FFTSize=1024、BarCount=64 的性能平衡参数 |

## 二、关键发现

### 1. 音高检测（YIN 是主流选择）
- YIN（累积均值归一化差分）比原始自相关更抗谐波导致的八度误判，置信度 `1 - d'(τ)` 可直接使用
- 必备三件套：**噪声门控**（静音时直接返回）、**中值滤波**（抑制毛刺）、**抛物线插值**（亚采样精度）
- Web Worker 可把检测移出主线程，避免阻塞渲染（本项目暂未采用，因每 3 帧算一次开销已可控）

### 2. 对数分频是可视化标配
- 人耳对频率的感知是对数的；线性分频导致低频挤在少数 bin、高频占据大半屏幕
- CAVA / Sound Wave Visualizer 都用对数间隔分频，本项目已据此调整五段边界

### 3. 节拍检测的演进路线
- 初级：能量对比滚动均值（本项目方案）
- 中级：加入局部方差自适应阈值（本项目已做）
- 高级：**spectral flux**（频谱通量，对 onset 更敏感）+ **BPM 跟踪**（预测下一拍）
- Rainmeter 常用 30 帧滚动均值，本项目用 50 帧 + 1.25×标准差

### 4. 桌面宠物交互惯例
- 开机自动捕获系统音频，无需用户操作（zigscene 做法，本项目已对齐）
- 透明无边框置顶 + 点击穿透 + 全局热键
- 拖入音频文件临时切换源，快捷键切回系统音频
- 静音时降帧省资源（Sound Wave Visualizer 做法，本项目已采用）

## 三、已吸收到 MusicAni 的改进

1. **YIN 音高检测**（`src/pitch-detector.js`）：降采样 + 能量门控 + 抛物线插值 + 5 帧中值滤波 + 频谱质心八度纠错；音高映射到色相偏移与粒子场上下浮动，状态栏显示音名
2. **对数分频**（`src/audio-engine.js`）：五段边界改为 20/80/320/1280/5120/14000Hz
3. **静音降帧**（`src/app.js`）：连续静音约 2 秒后降到约 15fps
4. 此前已具备的自适应节拍检测、系统音频自动捕获、窗口缩放、点击穿透均与此方向一致

## 四、第二轮补强（2026-11-30 下午）

用户要求把全部建议落地，已实现：

| 建议 | 落地方式 |
| --- | --- |
| 打包成 exe | electron-builder NSIS 安装包 + 便携版，256×256 图标 |
| 系统音频免弹窗 | 集成 `electron-audio-loopback` 原生回环（内部接管 `setDisplayMediaRequestHandler` 并加 Chromium feature flags），失败时降级到自建 handler |
| 右键快捷菜单 | 主进程 `menu:context` IPC，含输入源/配色/穿透/置顶/设置/隐藏/退出 |
| 多视觉模式 | 粒子流 / 波形环 / 频谱条三种，设置面板切换，配置持久化 |
| 配置预设 | 静谧/律动/狂野/自定义，一键切换灵敏度+粒子数+配色+拖尾 |
| 窗口贴边吸附 | 拖动到边缘吸附，双击收起成 6px 细线，鼠标移入展开 |
| WebGL 渲染 | `src/webgl-renderer.js`，原生 WebGL POINTS，支持上万粒子（作为可选后端保留） |
| BPM 节拍预测 | `src/bpm-detector.js`：频谱通量 onset + 峰值间隔自相关 + 对数高斯先验八度纠错，输出 BPM/置信度/相位，预测拍点触发冲击波 |
| 测试与 CI | Node test runner 单元测试（YIN + BPM），GitHub Actions CI |

另加了退出原因日志（`before-quit` / `quit` 事件）以排查此前观察到的意外退出。

## 五、仍未采纳

- **Web Worker 音高检测**：当前每 3 帧算一次且降采样，主线程开销很小；引入 Worker 会增加复杂度
- **专辑封面取色动态配色**（bava 做法）：系统音频模式无元数据可用
- **WebGL 作为默认后端**：保留为可选，Canvas 2D 在 640 粒子下已流畅且兼容性更好

## 五、参考链接汇总

- https://github.com/omkar-yelpale/shader-playground
- https://github.com/CiccioBro17/accordo/blob/main/.wiki/How-It-Works.md
- https://caml.music.mcgill.ca/~gary/courses/projects/307_2025/Ha_307FinalReport.pdf
- https://github.com/cwilso/PitchDetect
- https://github.com/AleksandraPetrukova/YinPitchTracker
- https://github.com/ngynkvn/zigscene/blob/main/docs/desktop-pet.md
- https://adityarya.vercel.app/projects/sound-visualizer
- https://github.com/dekuraan/bava/
- https://github.com/karlstav/cava
