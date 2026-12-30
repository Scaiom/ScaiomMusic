# ScaiomMusic

> **一款基于 Tauri 2 + Rust + React 19 构建的 QQ 音乐 × 网易云音乐双平台流光毛玻璃桌面客户端。**

---

## 开源致谢（Acknowledgements）

**ScaiomMusic** 的视觉美学、动效物理学、歌词生态与工程实现深受以下优秀开源项目与社区的启发与滋养，在此向各位原作者与贡献者致以最诚挚的敬意与感谢：

- **[amll-dev/amll-ttml-db](https://github.com/amll-dev/amll-ttml-db)**（`CC0-1.0`）：提供高质量社区人工精校 TTML 逐字歌词、双人对唱（`v1`/`v2`）与背景和声（`x-bg`）数据。本项目内置其公开 QQ / 网易云双平台曲目索引，在命中时并发拉取并支持在设置页一键离线同步缓存。
- **[amll-dev/applemusic-like-lyrics (AMLL)](https://github.com/amll-dev/applemusic-like-lyrics)**（`AGPL-3.0`）：本项目 Apple Music / AMLL 播放页左控右词排版、逐字弹性物理动效、光学景深虚化以及 Clean 歌词首尾保留打星策略的设计灵感来源（全部为本项目从零独立重写，未拷贝其源代码）。
- **[WXRIW/Lyricify-Backgrounds](https://github.com/WXRIW/Lyricify-Backgrounds)**（`Apache-2.0`）：本项目 WebGL 专辑封面四色流体动态背景的渲染架构灵感来源。
- **[WXRIW/Lyricify-Lyrics-Helper](https://github.com/WXRIW/Lyricify-Lyrics-Helper)**（`Apache-2.0`）：本项目双人对唱声部状态机、背景和声启发式识别与 Lyricify 沉浸播放页交互的灵感来源。
- **[qier222/YesPlayMusic](https://github.com/qier222/YesPlayMusic)**（`GPL-3.0`）：本项目极简高留白桌面排版与轻量顶栏交互的设计灵感来源。
- **核心开源生态**：感谢 [Tauri](https://github.com/tauri-apps/tauri)、[React](https://github.com/facebook/react)、[Framer Motion](https://github.com/motiondivision/motion)、[Zustand](https://github.com/pmndrs/zustand)、[Tailwind CSS](https://github.com/tailwindlabs/tailwindcss)、[Lucide](https://github.com/lucide-icons/lucide)、[Tokio](https://github.com/tokio-rs/tokio)、[Axum](https://github.com/tokio-rs/axum)、[Reqwest](https://github.com/seanmonstar/reqwest)、[Quick-XML](https://github.com/tafia/quick-xml)、[qrcode-rust](https://github.com/kennytm/qrcode-rust) 以及 [Google Fonts](https://fonts.google.com/)（`Inter`、`Plus Jakarta Sans`、`Noto Sans SC`、`Playfair Display`、`Noto Serif SC`，SIL OFL 1.1）等众多优秀开源项目。

---

## 核心特性

### 1. QQ 音乐 × 网易云音乐纯 Rust 原生双平台
- **零外部后端进程**：QQ 音乐与网易云音乐（EAPI AES-128-ECB + MD5）全套协议均以纯 Rust 原生编写，无需部署额外 Node.js 服务，打包后为单一轻量桌面可执行文件。
- **双账号常驻与无感切源**：支持 QQ / 微信扫码、网易云 App 扫码与 `MUSIC_U` Cookie 快捷登录，双账号独立持久化互不顶号；侧栏左下角头像上方一键切换当前平台。
- **双源混播不断歌 & 红心精准归属**：播放队列天然支持 QQ 与网易云曲目自由混排，切换平台浏览歌单绝不中断当前播放；点击红心始终严格路由回该曲目原属平台账号，永不串台。
- **三态聚合搜索 & 双平台同开模式**：搜索页支持 `QQ 音乐 | 网易云 | 双平台聚合` 一键切换；设置页提供「**双平台同开模式**」，开启后可在首页、发现、曲库与我喜欢页面同屏融合展示双平台曲库与歌单，并支持顶部 `全部 | QQ | 网易云` 弹性快筛。

### 2. 毫秒级逐字歌词引擎与三套沉浸舞台
- **三种播放页布局**：`Apple Music / AMLL`（左控右词、暂停态封面与抓手条同参弹簧缩放、左边缘磁吸返回浮标 + 双击空白 + 鼠标侧键 + 下拉阻尼手势）、`杂志左封双栏` 与 `Lyricify 全屏沉浸`，三款顶栏均支持全宽拖动、双击最大化与柔和显隐窗口三键。
- **三套截然不同的歌词样式**：**苹果光晕**（SF Pro / HarmonyOS Sans 光学景深）、**诗意黑胶衬线**（Playfair Display + Noto Serif SC 暖象牙金柔光与斜体译文）、**主题色流光大字**（纯 GPU 零回流连续缩放弹簧 + 实时专辑主题色渐变扫光），并支持系统字体自定义与 **Explicit / Clean** 纯净开关。
- **秒开歌词与双键离线加速**：编译期内嵌 **3,382 首 QQ 双键（`songMid + songId`）索引** 与 **3,904 首网易云索引**；未收录曲目 0ms 跳过海外直出官方 QRC / YRC 逐字歌词，命中曲目采用 3 镜像并发 + 300ms 零中途跳变窗口 + 双层持久缓存 + 队列相邻曲目静默预取，并支持在设置页一键离线同步全量 AMLL 歌词库。

### 3. 流光毛玻璃美学、自定义壁纸与流光工坊
- **自定义底图 + 专辑流光双层叠加**：支持本地上传壁纸、最近 12 张历史壁纸墙秒切回、生效范围选择（全部 / 主界面 / 播放页），模糊度 / 亮度 / 饱和度 / 专辑渐变覆盖浓度独立调节，并在设置页内置 16:9 主界面/播放页双视角实时预览窗。
- **流光工坊（Scaiom Studio）**：点击左上角星芒即可呼出——内置真实 **10 段 Web Audio 图形均衡器**（5 档预设 + 60fps 实时频谱 + 睡眠定时渐弱）、**4 轨 100% 本地程序合成零外链氛围白噪音混音台**（细雨 / 海浪 / 暖炉 / 黑胶底噪），以及本地听歌统计档案与 `1080×1440` 高清 Canvas 歌词海报生成器（一键复制剪贴板 / 导出 PNG）。
- **全站流体宽屏与完整交互打磨**：全站采用 `max-w-[min(96%,2040px)]` 流体宽画布（2K / 4K 动态扩展至 7–8 列）、居中通透毛玻璃悬浮播放栏、独立「发现」广场、宽幅「私人音乐大厅」曲库、全站 6 大专辑场景实时在播动效、严格官方专辑曲序、全站历史导航视图状态与滚动位置记忆（含鼠标侧键与 `Alt+←/→`）、SWR 极速切页与系统托盘/窗口记忆。

---

## 合规声明（Disclaimer）

本项目严格作为第三方桌面端交互体验重构与开源技术学习项目发布：

- **仅使用当前登录用户自有合法账号凭据**向对应平台官方接口请求数据与授权音频流；
- **绝不绕过任何会员或付费墙**，不接入任何第三方盗版或未授权音源；
- 授权加密在线音频流仅在本地内存中按字节偏移实时流式解码供播放器播放，**不向磁盘落盘任何解密后的音频文件**，且本公开仓库不含任何本地加密音频文件解密导出工具；
- 本项目与腾讯 QQ 音乐、网易云音乐、Apple Music 无任何官方隶属关系，请支持正版音乐。

---

## 开发与构建

### 环境要求

- **Node.js** 20+（Windows PowerShell 如受执行策略限制请使用 `npm.cmd` / `npx.cmd`）
- **Rust** 1.80+ / Cargo
- **Windows WebView2 Runtime**（Windows 10/11 通常已自带）

### 安装依赖与本地预览

```powershell
# 安装前端依赖
npm.cmd install

# 启动前端浏览器预览（内置演示曲库与逐字歌词，离线也可体验 UI）
npm.cmd run dev

# 类型检查与前端生产构建
npx.cmd tsc --noEmit
npm.cmd run build
```

### 运行测试与打包独立 Release 可执行文件

```powershell
# 运行全量 Rust 单元测试
cargo test --manifest-path src-tauri/Cargo.toml

# 运行歌词 Explicit/Clean 边界单元测试
node src/utils/lyricCensor.test.ts

# 构建前端并编译独立单文件 Release（启用 custom-protocol 内嵌静态资源）
npm.cmd run build
cargo build --release --manifest-path src-tauri/Cargo.toml --features custom-protocol
```

编译产物位于 `src-tauri/target/release/scaiom-music.exe`，可直接双击运行。

---

## 开源协议（License）

本项目采用 **[GNU General Public License v3.0 (GPL-3.0)](./LICENSE)** 开源发布。在遵循 GPL-3.0 协议的前提下，你可以自由使用、学习、修改和分发本项目代码；如对外分发基于本项目的修改版本，请同样以 GPL-3.0 协议开源并保留原作者署名与上述致谢。
