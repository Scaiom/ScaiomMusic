<div align="center">

# ScaiomMusic 由Gemini构建

**一款基于 Tauri 2 + Rust + React 19 构建的 QQ 音乐 × 网易云音乐双平台流光毛玻璃桌面客户端**

[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](./LICENSE)
[![Tauri](https://img.shields.io/badge/Tauri-v2-24C8DB?logo=tauri&logoColor=white)](https://tauri.app/)
[![Rust](https://img.shields.io/badge/Rust-Pure%20Native%20Protocol-DEA584?logo=rust&logoColor=black)](https://www.rust-lang.org/)
[![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)

*纯 Rust 原生双平台协议 · 零 Node.js 外挂进程 · 毫秒级逐字歌词 · 10 段真 EQ 与白噪音工坊 · 自定义壁纸双层流光*

![ScaiomMusic 首页实机截图](docs/screenshots/01-home.png)

</div>

---

## 开源致谢（Acknowledgements）

**ScaiomMusic** 的视觉美学、动效物理学、歌词生态与工程实现深受以下优秀开源项目与社区的启发与滋养，在此向各位原作者与贡献者致以最诚挚的敬意与感谢：

| 开源项目 | 协议 | 致谢与致敬点 |
| --- | :---: | --- |
| **[amll-dev/amll-ttml-db](https://github.com/amll-dev/amll-ttml-db)** | `CC0-1.0` | 提供高质量社区人工精校 TTML 逐字歌词、双人对唱（`v1`/`v2`）与背景和声（`x-bg`）数据；本项目内置其公开 QQ / 网易云双平台索引并支持并发拉取与设置页一键离线同步 |
| **[amll-dev/applemusic-like-lyrics (AMLL)](https://github.com/amll-dev/applemusic-like-lyrics)** | `AGPL-3.0` | Apple Music / AMLL 播放页左控右词布局、逐字上浮弹性物理参数、光学景深虚化与 Clean 歌词首尾保留打星策略的设计灵感来源（本项目全部从零独立重写，未拷贝源码） |
| **[WXRIW/Lyricify-Backgrounds](https://github.com/WXRIW/Lyricify-Backgrounds)** | `Apache-2.0` | WebGL 专辑封面四色流体动态背景（Apple Music iOS 流体质感）的渲染架构灵感来源 |
| **[WXRIW/Lyricify-Lyrics-Helper](https://github.com/WXRIW/Lyricify-Lyrics-Helper)** | `Apache-2.0` | 双人对唱声部状态机、背景和声启发式提取与 Lyricify 沉浸播放页交互的灵感来源 |
| **[qier222/YesPlayMusic](https://github.com/qier222/YesPlayMusic)** | `GPL-3.0` | 极简高留白桌面排版、呼吸感歌单卡片与轻量无边框顶栏的视觉灵感来源 |

同时衷心感谢以下构成软件骨架的优秀开源基础库与字体项目：
- **桌面与前端**：[Tauri v2](https://github.com/tauri-apps/tauri)、[React 19](https://github.com/facebook/react)、[Framer Motion](https://github.com/motiondivision/motion)、[Zustand](https://github.com/pmndrs/zustand)、[Tailwind CSS](https://github.com/tailwindlabs/tailwindcss)、[Vite](https://github.com/vitejs/vite)、[Lucide Icons](https://github.com/lucide-icons/lucide)
- **Rust 后端**：[Tokio](https://github.com/tokio-rs/tokio)、[Axum](https://github.com/tokio-rs/axum)、[Reqwest](https://github.com/seanmonstar/reqwest)、[Quick-XML](https://github.com/tafia/quick-xml)、[flate2](https://github.com/rust-lang/flate2-rs)、[aes](https://github.com/RustCrypto/block-ciphers)、[qrcode-rust](https://github.com/kennytm/qrcode-rust)
- **开源字体（SIL OFL 1.1）**：[Google Fonts](https://fonts.google.com/) — `Inter`、`Plus Jakarta Sans`、`Noto Sans SC`、`Playfair Display`、`Noto Serif SC`

---

## 功能全景与实机展示

### 1. QQ 音乐 × 网易云音乐 · 纯 Rust 原生双平台与「双平台同开」

无需安装两个官方客户端，也无需运行额外的 Node.js 代理服务——**QQ 音乐与网易云音乐（EAPI AES-128-ECB + MD5）全套协议均由纯 Rust 原生实现**，编译后为单一轻量桌面程序：

- **双账号独立常驻**：支持 QQ / 微信官方扫码、网易云 App 官方扫码及 `MUSIC_U` Cookie 快捷登录，双账号凭据独立持久化至本地应用数据目录，互不顶号。
- **极简切源 & 双源混播不断歌**：侧栏左下角头像正上方一键切换当前平台（顶栏零冗余控件）；播放队列天然支持 QQ 与网易云歌曲自由混排，切换平台逛歌单绝不中断正在播放的音乐。
- **红心精准归属原平台**：每首歌严格携带来源平台标记，无论当前停留在哪个视图，给 QQ 歌点红心永远同步进 QQ「我喜欢」，给网易云歌点红心永远同步进网易云「我喜欢」，绝不串台。
- **双平台同开模式（设置页一键启停）**：默认单平台极简浏览（零多余来源标签）；开启「双平台同开模式」后，首页、发现、私人曲库与我喜欢将**同屏融合分组呈现**，并在顶部提供 `全部 | QQ | 网易云` 弹性滑动快筛。

![双平台账号、默认音源与双平台同开模式设置](docs/screenshots/09-settings-dual-platform.png)

- **三态聚合搜索**：搜索页支持 `QQ 音乐 | 网易云 | 双平台聚合` 弹性三段切换，并发跨平台检索单曲、歌单、专辑与歌手，仅在聚合/混播场景下展示极克制的淡绿 `QQ` / 淡红 `网易` 来源微标。

![QQ 音乐与网易云双平台聚合搜索](docs/screenshots/04-search-dual.png)

---

### 2. 三款全屏沉浸舞台 × 三套迥异歌词样式 + 毫秒级歌词引擎

#### 三套播放页布局与三套差异化歌词视觉（自由交叉组合）

1. **Apple Music / AMLL 风格 + 苹果光晕歌词**
   - 精准还原左控右词黄金比例，暂停时封面与顶部小白条抓手**同参弹簧同步下移缩放**，左侧边缘配备静默微光磁吸「返回主界面」浮标，完整拆出**独立歌手行（至少完整展示 6 位，超 6 位 `+N` 磨砂展开）**与**独立专辑行（超长边缘羽化平滑跑马灯）**，顶栏全宽可拖拽并内置柔和显隐完整窗口三键（`— / □ / ×`）。

![Apple Music / AMLL 全屏播放页与苹果光晕歌词](docs/screenshots/06-stage-amll.png)

2. **杂志左封双栏 + 诗意黑胶衬线歌词**
   - 左侧微倾质感大封面，顶部胶囊可无缝切换「正在播放 / 评论 / 播放队列 / 相似歌曲」；搭配全新**诗意黑胶衬线**样式（`Playfair Display` + `Noto Serif SC` 典雅衬线体、温润暖象牙金柔光、轻盈斜体副译文与胶片暖雾散景）。

![杂志左封双栏与诗意黑胶衬线歌词](docs/screenshots/07-stage-editorial-serif.png)

3. **Lyricify 全屏沉浸 + 主题色流光大字歌词**
   - 极简无 Logo 宽幅居中大字舞台，底边贴合超细发光进度条与高潮点标记；搭配全新**主题色流光大字**样式（纯 GPU 零回流 `0.60 ↔ 1.0` 连续大字弹簧 + 动态提取专辑高光主色极光渐变扫光）。

![Lyricify 全屏沉浸舞台与主题色流光大字歌词](docs/screenshots/08-stage-lyricify-aurora.png)

#### 毫秒级逐字歌词加速体系与 Explicit / Clean 控制
- **双平台内嵌 AMLL 索引（零无效海外等待）**：编译期内嵌 **3,382 首 QQ 双键（`songMid + songId`）索引** 与 **3,904 首网易云数字 ID 索引**；未收录曲目 0ms 直接跳过海外请求，走平台官方直连 ~100ms 秒出 QRC / YRC 逐字歌词。
- **300ms 零中途变词护航 + 队列静默预取**：命中 AMLL 索引时采用 3 路 CDN 镜像真并发竞速，超过 300ms 立即稳出官方逐字歌词且本轮全程绝不跳变，后台静默合并落盘供下次 `<5ms` 一步直出；开播 1.5s 后自动低优先级预取队列上下曲，切歌真正 0 延迟；设置页支持一键刷新在线索引与**一键离线同步全量 AMLL 歌词库**。
- **纯净 Explicit / Clean 开关**：默认 `Explicit` 原版不和谐；开启 `Clean` 后在渲染层以 AMLL 风格保留首尾字母星号脱敏（`fuck → f**k`，支持跨音节逐字精准对齐且绝不误伤正常词），全站界面零多余 `[E]` 徽章。
- **全站零闪蓝紫背景切换**：24 条同步 LRU 封面纹理与调色板缓存，打开全屏播放页第 0 帧即命中当前专辑色系。

---

### 3. 自定义底图 + 专辑流光双层叠加工作室

> 以下两张实机截图专门演示「自定义底图 + 专辑流光双层叠加」功能（常规页面与舞台默认使用原生纯专辑封面动态流光，仅在开启本功能后叠加个人壁纸）。

- **双层混合美学**：底层渲染你本地上传的高清壁纸（自动缩放优化至 1920px 并安全存入 IndexedDB，重开不丢，防高模糊露白边），上层将原有专辑动态 WebGL 流光渐变按设定浓度覆盖叠加，兼具个性化画面与专辑沉浸光感。
- **所见即所得双视角预览**：设置页内置 16:9 实时预览窗（一键切换预览「主界面 / 全屏播放页」），支持 **底图模糊度（0–40px）/ 亮度 / 饱和度 / 流光渐变浓度（0–100%）** 毫秒级联动与 4 套氛围预设、生效范围三选一（全部界面 / 仅主界面 / 仅播放页），以及**最近 12 张历史壁纸墙**一键秒切回或一键恢复纯专辑流光。

![设置页自定义壁纸工作室与 16:9 双视角实时预览](docs/screenshots/10-wallpaper-studio.png)

![自定义壁纸叠加专辑动态流光的实景效果](docs/screenshots/11-wallpaper-overlay-preview.png)

---

### 4. 左上角「流光工坊 · Scaiom Studio」

点击侧栏左上角星芒按钮（或按 `Ctrl + K`）呼出三标签悬浮毛玻璃音频工坊：

- **Tab 1 · 声场调音（真实 Web Audio 10 段 EQ & 睡眠定时）**：真实串联 10 枚 `BiquadFilterNode`（`31Hz ~ 16kHz`，`-12dB ~ +12dB`）与软限幅防削波，内置 5 档调音预设（原声直出 / 现场 Live / 深夜暖低音 / 清澈人声 / 空间通透）、60fps 实时频谱柱叠加 EQ 响应曲线，以及 15/30/45/60 分或播完本首渐弱停止的睡眠定时。
- **Tab 2 · 氛围白噪音混音台（100% 纯本地程序合成，零外链）**：独立 Web Audio 引擎实时合成 **细雨落窗 / 深夜海浪 / 暖炉噼啪 / 黑胶底噪** 四轨环境音，支持多轨同时开启独立调音，与音乐自由混音，并与睡眠定时同步渐弱关闭。
- **Tab 3 · 听歌档案 & 高清歌词海报工坊**：自动持久化记录今日听歌时长、累计时长与常听 Top 5 曲目/歌手；支持挑选当前歌曲 1–4 句精选歌词，一键渲染 `1080×1440` 高清艺术海报并**复制到剪贴板**或**导出保存 PNG**。

![流光工坊 10 段真实均衡器与实时频谱](docs/screenshots/05-audio-studio.png)

---

### 5. 独立发现广场、私人音乐大厅与全站精细打磨

- **独立「发现」音乐广场**：彻底分离于专注私人定制的首页，聚合 QQ 音乐与网易云**官方巅峰排行榜（每榜带 Top 3 预览与一键开播）**、多分类场景歌单广场与新专首发雷达。

![独立发现广场与双平台官方巅峰排行榜](docs/screenshots/02-discover.png)

- **全新宽幅「私人音乐大厅」曲库**：采用 `max-w-[min(96%,2040px)]` 全站流体宽画布（2K / 4K 动态扩展至 7–8 列）；首屏采用真实收藏多封面动态拼贴红心主卡 + 6 首最近红心大行列表，下方舒展铺开歌单画廊、黑胶露边专辑墙与圆形常听歌手墙。

![宽幅私人音乐大厅曲库](docs/screenshots/03-library.png)

- **更多高频细节打磨**：
  - **全站专辑在播动效**：在歌手页「全部专辑」、曲库黑胶墙、我喜欢、发现新专、搜索专辑与专辑详情页中，实时为当前播放歌曲所属专辑点亮主题呼吸光环、纯 GPU 4 柱律动音波「正在播放」徽标与黑胶碟片优雅慢旋。
  - **严格官方专辑曲目顺序**：修复 QQ 音乐专辑接口默认乱序与超百首截断问题，QQ（`order=2` + `(index_cd, index_album)`）与网易云（`(cd, no)`）均严格按官方碟片与曲目号排序。
  - **全站历史导航状态与滚位记忆**：点进专辑再返回歌手页精准回到「全部专辑 + 原分类筛选 + 排序 + 滚动位置」，完整覆盖全部 8 大页面及鼠标侧键 / `Alt+←/→`。
  - **居中精致毛玻璃悬浮播放栏**：`min(92%, 1200px) × 76px` 克制 `20px` 建筑圆角通透浮岛，含副歌/桥段高潮点跳转与 1% 精准滚轮调音量。
  - **高可靠多 CDN 无损音频代理**：纯 Rust `axum` 本地代理，支持 `SQ 无损 FLAC / HQ 320k / STD 标准` 三档自动择优、64B Range 探活防幽灵 404、`media_mid` 失真自动反查、多 CDN `sip` 节点自动故障转移、凭据过期静默续签与完整 CORS/Range 拖动，同时自带系统托盘驻留、关闭最小化到托盘与窗口几何/播放进度持久化记忆。

---

## 快捷键与手势速查

| 场景 | 操作 / 快捷键 | 效果 |
| --- | --- | --- |
| 全局播控 | `Space` | 播放 / 暂停 |
| 全局进度 | `←` / `→` | 快退 5 秒 / 快进 5 秒 |
| 全局流光工坊 | `Ctrl + K` | 打开 / 关闭「流光工坊」 |
| 主界面导航 | `Alt + ←` / `Alt + →` 或 鼠标侧键（后退/前进） | 后退 / 前进并精准还原页签、筛选与滚动位置 |
| 全屏播放页收起 | `Esc` / 双击空白背景 / 鼠标后退侧键 / 左边缘磁吸浮标 / 抓手下拉 | 五种零瞄准方式丝滑返回主界面 |
| 窗口操控 | 双击顶栏空白处（主界面及三款全屏播放页通用） | 最大化 / 还原窗口 |
| 音量精调 | 鼠标悬停音量条滚轮上下滚动 | 精准 ±1% 步进调节并弹出实时百分比 HUD |
| 右键菜单 | 界面任意位置右键 | 全站自定义毛玻璃快捷菜单（替代原生浏览器菜单） |

---

## 项目架构概览

```text
ScaiomMusic/
├── index.html                      # 入口页面与 Google Fonts 开源字体加载
├── src/                            # React 19 + TypeScript + Tailwind CSS 前端
│   ├── components/
│   │   ├── player-styles/          # AppleAmllStage / LyricifyImmersiveStage
│   │   ├── lyricify/               # WebGL Apple Music iOS 流体背景着色器与网格引擎
│   │   ├── AudioEngine.tsx         # 无头音频引擎、60fps FFT、10段EQ接入与歌词预取
│   │   ├── AudioStudioModal.tsx    # 流光工坊（EQ / 4轨白噪音 / 听歌档案 / 歌词海报）
│   │   ├── LyricStreamViewport.tsx # 逐字卡拉OK、三套歌词样式、双人对唱与景深渲染
│   │   ├── WallpaperSettingsCard.tsx # 自定义底图双视角预览与 12 张历史壁纸管理
│   │   ├── PlayerBar.tsx           # 居中通透毛玻璃悬浮播放栏
│   │   ├── Sidebar.tsx             # 窄磨砂导航栏、layoutId 弹性滑块与左下角极简切源
│   │   └── StageWindowControls.tsx # 三款播放页通用顶栏拖拽与柔和显隐窗口三键
│   ├── pages/                      # Home / Discover / Library / Favorites / Search / Playlist / Artist / Settings
│   ├── services/                   # Tauri IPC 桥接、SWR 缓存、Web Audio 音效、听歌统计与封面 LRU
│   ├── store/                      # Zustand 全局状态、双平台凭据隔离与全站历史导航栈
│   └── utils/                      # AMLL 歌词运动物理、Explicit/Clean 边界脱敏、高潮段落分析
└── src-tauri/                      # Tauri v2 + 纯 Rust 后端
    └── src/
        ├── qq/                     # QQ 音乐协议（zzc 签名、扫码、曲库、QRC/TTML 歌词、AMLL 双键索引、QMC2 内存流解密与 axum 多 CDN 代理）
        ├── netease/                # 网易云音乐协议（纯 Rust EAPI 加密、扫码/Cookie、曲库、YRC 逐字、AMLL 索引与音流代理）
        ├── commands.rs             # 统一双平台 Tauri IPC 命令路由层
        ├── playback_state.rs       # 播放队列/进度/音量/窗口几何原子持久化与单实例唤醒
        └── lib.rs                  # Tauri 应用组装、系统托盘与生命周期管理
```

---

## 本地开发与构建指南

### 环境要求

- **Node.js 20+**（Windows PowerShell 如遇脚本策略限制请使用 `npm.cmd` / `npx.cmd`）
- **Rust 1.80+ / Cargo**
- **Windows WebView2 Runtime**（Windows 10 / 11 通常已内置）

### 快速启动（支持纯浏览器离线 UI 预览）

```powershell
# 1. 克隆仓库并安装前端依赖
git clone https://github.com/Scaiom/ScaiomMusic.git
cd ScaiomMusic
npm.cmd install

# 2. 启动前端浏览器开发预览（内置演示曲库、双平台数据与逐字歌词，离线也可体验完整 UI）
npm.cmd run dev

# 3. 完整运行桌面端开发模式（需已安装 Tauri CLI）
cargo tauri dev
```

### 运行全量测试与打包独立单文件 Release

```powershell
# 前端类型检查与生产构建
npx.cmd tsc --noEmit
npm.cmd run build

# 运行歌词 Explicit/Clean 边界单元测试（10 项）
node src/utils/lyricCensor.test.ts

# 运行全量 Rust 单元测试（98 项：双平台加密/协议/歌词/AMLL索引/QMC2内存流/多CDN代理）
cargo test --manifest-path src-tauri/Cargo.toml

# 编译独立单文件 Release 可执行文件（启用 custom-protocol 内嵌 dist/ 静态资源，无黑窗）
npm.cmd run build
cargo build --release --manifest-path src-tauri/Cargo.toml --features custom-protocol
```

编译完成后，独立可执行文件位于 `src-tauri/target/release/scaiom-music.exe`，可直接双击运行。

---

## 合规声明（Disclaimer）

本项目严格作为第三方桌面端交互体验重构与开源技术学习交流项目发布：

- **仅使用当前登录用户自有合法账号凭据**向对应平台官方接口请求数据与授权在线音频流；
- **绝不绕过任何会员、数字专辑或付费墙限制**，不接入任何第三方盗版或未授权音源；
- 授权加密在线音频流仅在本地内存中按精确 HTTP Range 字节偏移实时流式解码供播放器播放，**不向磁盘落盘任何解密后的音频文件**，且本开源仓库不包含任何本地加密音频文件导出/解密工具；
- 本项目与腾讯 QQ 音乐、网易云音乐、Apple Music 无任何官方隶属或商业合作关系，请支持正版音乐。

---

## 开源协议（License）

本项目采用 **[GNU General Public License v3.0 (GPL-3.0)](./LICENSE)** 开源发布。在遵守 GPL-3.0 协议的前提下，你可以自由使用、学习、修改与分发本项目代码；如对外分发基于本项目的修改版本，请同样以 GPL-3.0 协议开源，并保留原作者署名与上述开源致谢。
