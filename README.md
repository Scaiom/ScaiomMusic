<div align="center">

# ScaiomMusic

**基于 Tauri 2 + Rust + React 19 的 QQ 音乐 / 网易云音乐双平台桌面端客户端**

[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](./LICENSE)
[![Tauri](https://img.shields.io/badge/Tauri-v2-24C8DB?logo=tauri&logoColor=white)](https://tauri.app/)
[![Rust](https://img.shields.io/badge/Rust-Native%20Backend-DEA584?logo=rust&logoColor=black)](https://www.rust-lang.org/)
[![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)

*纯 Rust 原生双平台协议实现 · 双源队列混播 · 多布局与双剧场逐字歌词舞台 · Web Audio 声场与均衡器工作台 · 本地音乐库与自托管听歌档案同步*

![ScaiomMusic 首页实机截图](docs/screenshots/01-home.png)

</div>

---

## 目录

- [项目简介与定位](#项目简介与定位)
- [功能概览与实机截图](#功能概览与实机截图)
  - [1. 双平台原生接入与「双平台同开」](#1-双平台原生接入与双平台同开)
  - [2. 发现广场、个人音乐库与 3D 唱片书脊](#2-发现广场个人音乐库与-3d-唱片书脊)
  - [3. 双平台聚合搜索与排序策略](#3-双平台聚合搜索与排序策略)
  - [4. 全屏播放舞台：三套经典布局 × 两套剧场引擎](#4-全屏播放舞台三套经典布局--两套剧场引擎)
  - [5. 流光工坊（Scaiom Studio）：演唱会声场、10 段 EQ、物理白噪音与海报档案](#5-流光工坊scaiom-studio演唱会声场10-段-eq物理白噪音与海报档案)
  - [6. 自定义壁纸工作室与深浅双主题](#6-自定义壁纸工作室与深浅双主题)
  - [7. 命令面板、桌面原生集成与云端听歌档案同步](#7-命令面板桌面原生集成与云端听歌档案同步)
- [快捷键与手势速查](#快捷键与手势速查)
- [技术架构与目录结构](#技术架构与目录结构)
- [本地开发、测试与构建](#本地开发测试与构建)
- [当前限制与说明](#当前限制与说明)
- [开源项目署名与致谢](#开源项目署名与致谢)
- [合规声明](#合规声明)
- [开源协议](#开源协议)

---

## 项目简介与定位

ScaiomMusic 是一个面向桌面端（目前主要在 Windows 10 / 11 上测试与验证）的第三方音乐播放器客户端，使用 **Tauri v2 + Rust** 负责网络协议、本地 HTTP Range 流代理与系统原生能力，使用 **React 19 + TypeScript + Tailwind CSS + Framer Motion** 构建界面。

项目的设计目标比较明确：

1. **减少外部运行依赖**：QQ 音乐协议（`zzc_sign`、QRC 歌词解密、QMC2 内存流式解码）与网易云音乐协议（EAPI AES-128-ECB + MD5、YRC 逐字解析）全部在 Rust 后端直接实现，不额外拉起 Node.js 代理进程。
2. **在一个窗口内管理常用音源**：支持 QQ 音乐与网易云音乐双账号独立常驻、跨平台队列混播，以及本地无损/常规音频文件夹扫描播放。
3. **提供可定制的歌词与声场体验**：除常见的双栏、AMLL 风格与居中全屏歌词外，集成了 JIZURA 与 Folia 两套动态排版剧场视图，并在 Web Audio 管线中提供 10 段参数均衡器、演唱会声场模拟和本地程序合成环境音。

> 本文档中展示的全部截图均来自当前开源版本在 `1600×960` 视口下的实机渲染（演示曲库数据），未做后期修图或拼贴。

---

## 功能概览与实机截图

### 1. 双平台原生接入与「双平台同开」

- **独立账号持久化**：支持 QQ / 微信扫码登录、网易云 App 扫码及 `MUSIC_U` Cookie 登录。两套凭据独立保存在本机应用数据目录中，互不覆盖。
- **平台切换与跨源队列**：可在侧栏左下角快速切换当前浏览音源；播放队列允许 QQ 音乐与网易云歌曲混合排列，切换浏览源时不会中断当前播放。
- **红心操作按原平台路由**：每首歌曲保留原始来源平台标识，收藏或取消收藏时会直接同步回该曲目所属平台的「我喜欢」列表。
- **双平台同开模式**：默认状态下为单平台视图，界面不显示多余来源徽标；在设置页开启「双平台同开」后，首页、发现、曲库与我喜欢会同屏分区呈现两个平台的内容，并提供 `全部 / QQ / 网易云` 筛选切换。

![偏好设置中的双平台账号与双平台同开开关](docs/screenshots/16-settings-hub.png)

开启「双平台同开」后，首页并列展示 QQ 音乐与网易云每日推荐，以及双源私人漫游 FM（下图同时展示浅色模式界面）：

![浅色主题下的双平台同开首页](docs/screenshots/19-light-theme.png)

---

### 2. 发现广场、个人音乐库与 3D 唱片书脊

#### 独立「发现」音乐广场

将个人推荐（首页）与公共内容（发现）分离。发现页提供双平台排行榜（每张榜卡内置 Top 3 曲目预览与一键播放）、按场景/语种划分的歌单分类以及新专上架入口。

![独立发现广场与排行榜预览](docs/screenshots/02-discover.png)

#### 个人音乐库与本地音乐扫描

曲库页分为「概览 / 歌单 / 专辑 / 歌手 / 本地音乐」五个标签：
- **概览页**：左侧以近期收藏封面拼贴展示红心歌单入口，右侧列出最近收藏的 6 首曲目，下方展开自建/收藏歌单与专辑墙。
- **本地音乐库（Rust 后端 `lofty` 驱动）**：可添加本机常规音频文件夹（支持 `.flac`、`.mp3`、`.wav`、`.m4a`、`.ogg`、`.aac`、`.opus`），增量扫描音频元数据、提取内嵌或同目录封面与 `.lrc` / 内嵌歌词，并在重启后通过本地白名单稳定恢复播放流。

![个人音乐库概览页](docs/screenshots/03-library.png)

#### 3D 唱片书脊陈列架（Spine Shelf）

在曲库「专辑」标签中，除了常规封面网格外，还提供「3D 书骨架」视图：专辑以竖立书脊形式按封面主色排列，点击某张书脊后以抽屉形式展开封面与曲目列表，并支持键盘方向键切换和 `Esc` 收起。

![3D 立体唱片书脊陈列架展开状态](docs/screenshots/04-library-spine.png)

---

### 3. 双平台聚合搜索与排序策略

搜索页提供 `QQ 音乐 | 网易云 | 双平台聚合` 三态切换，并发检索单曲、歌单、专辑与歌手，同时附带热门搜索与本地历史记录。

针对中英文艺名与别名混搜（例如搜索 `JAY`、`Eason` 或 `歌手 + 曲名`）做了专门的排序与 Top Match 匹配策略：根据别名拆分与曲库结果共识确定最佳匹配卡片，并避免将冷门同名条目误置顶；单曲列表内置 15 秒片段试听以及 `SQ 无损 / 非 VIP / 过滤伴奏与翻唱` 快捷筛选。

![QQ 音乐与网易云双平台聚合搜索页](docs/screenshots/05-search-dual.png)

---

### 4. 全屏播放舞台：三套经典布局 × 两套剧场引擎

全屏播放页支持 WebGL 专辑封面四色流体动态背景（含抗色带胶片噪点与可选的音频低频律动），通过底部样式面板可在**三套经典歌词布局**、**三套歌词排版样式**、**六种滚动/逐字动效预设**以及**两套独立剧场渲染引擎**间自由切换。

#### 三套经典歌词布局与排版组合

1. **Apple Music / AMLL 风格 + 苹果光晕歌词**
   - 左控右词排版，包含独立歌手行与专辑行（长文本边缘羽化滚动）、顶部抓手与柔和显隐的窗口控制按钮；支持 QRC / YRC / TTML 毫秒级逐字推进、双人对唱左右对齐、背景和声副行以及非当前行景深虚化。

![Apple Music / AMLL 风格全屏播放页](docs/screenshots/06-stage-amll.png)

2. **杂志左封双栏 + 黑胶衬线歌词**
   - 左侧展示微倾大尺寸专辑封面，顶部胶囊可切换「正在播放 / 评论 / 播放队列 / 相似歌曲」；搭配衬线字体（`Playfair Display` + `Noto Serif SC`）与暖色调逐字高亮扫光。

![杂志左封双栏与黑胶衬线逐字歌词](docs/screenshots/07-stage-editorial-serif.png)

3. **Lyricify 全屏居中 + 主题色流光大字**
   - 隐藏左侧封面，宽幅居中呈现歌词主体，采用专辑主色渐变高亮，底部缩减为细条播控栏。

![Lyricify 全屏居中舞台与主题色流光歌词](docs/screenshots/08-stage-lyricify-aurora.png)

#### 两套剧场模式（JIZURA 与 Folia）

当希望以更具视觉表现力的方式欣赏单曲时，可在舞台样式选择器顶部切换至以下两种剧场模式（均支持独立分辨率/帧率档位调节以及后台休眠降帧以控制 GPU 占用）：

1. **JIZURA 动效排版剧场（27 种 PV 风格）**
   - 集成并离线适配开源项目 [852wa/JIZURA](https://github.com/852wa/JIZURA)（MIT 协议）的动态排版渲染核心，按歌词时间轴实时生成 Canvas 2D 动效文字画面。
   - 保留 `经典 12 / 氛围 12 / 怪谈 3` 共 27 种风格，支持单曲随机抽卡重抽（快捷键 `R`）、按歌曲锁定偏好风格、底部双语胶囊字幕、与专辑流光背景半透明混合，以及 2K PNG 单帧快照导出。

![JIZURA 27 风动态排版 PV 剧场实机截图](docs/screenshots/09-stage-theater-jizura.png)

2. **Folia 诗意动效舞台（6 套原创场景）**
   - 提供 `Arc / Orbit / Lumière / Fume / Cadenza / Partita` 六套轻量级场景，结合巨幅低饱和背景词墙、几何星轨动画与逐字强调效果，支持一键切换场景（快捷键 `T`）和背景词墙开关。

![Folia 动效剧场舞台实机截图](docs/screenshots/10-stage-theater-folia.png)

#### 歌词加载、索引与内容控制机制

- **编译期内嵌 AMLL 公开索引**：内置 3,382 首 QQ 音乐（`songMid + songId` 双键）与 3,904 首网易云（数字 `songId`）索引，来源自 [amll-dev/amll-ttml-db](https://github.com/amll-dev/amll-ttml-db)。未收录曲目直接跳过外部索引查询，避免等待超时。
- **300ms 首屏稳出 + 后台静默升级**：命中 AMLL 索引时多镜像并发拉取，若 300ms 内未返回则立即展示官方逐字歌词且本轮播放不再中途跳变，后台将拉取成功的 TTML 压缩写入本地缓存供下次直接命中；同时内置海外请求熔断机制，网络异常时自动退避。
- **队列静默预取与偏移微调**：曲目开播后在空闲窗口低优先级预取队列相邻曲目歌词；每首曲目支持独立的毫秒级时间轴偏移记忆与 `Explicit / Clean`（渲染层首尾字母保留脱敏）切换。

---

### 5. 流光工坊（Scaiom Studio）：演唱会声场、10 段 EQ、物理白噪音与海报档案

点击侧栏左上角图标或按 `Ctrl + Shift + K` 打开「流光工坊」悬浮工作台（所有音效模块默认关闭，保持原声直出；支持全局 A/B 音效直通对比，快捷键 `B`），包含三个主标签：

#### Tab 1 · 声场调音（演唱会现场 / 10 段均衡器 / 空间与播控）

- **演唱会现场声场引擎与 2D 选座图**
  - 基于纯 Web Audio API 构建多级物理声学节点图，提供 **Livehouse**、**万人体育馆**、**SoFi 体育场** 三座差异化场馆及建筑分区选座图，并内置 **经典原版 / IMAX 大电影 / 观众席直拍** 三种调音风格；首次开启演唱会开关时默认进入 **SoFi 体育场 + 经典原版**。
  - 在选座图上点击或拖拽听众席位（内场 VIP / 黄金看台 / 高空全景），会实时计算到舞台的物理距离、直达声延迟与左右方位角，动态平滑调制直混比、低频冲击、空气高频衰减、哈斯效应定位与背景观众欢呼声浪，同时支持场馆临场感、低音冲击、现场声浪三个精调滑块。
  - 该声场引擎的同源独立网页工作台另行开源在 [Scaiom/LiveConcertEngine](https://github.com/Scaiom/LiveConcertEngine)。

![流光工坊演唱会现场声场与 SoFi 体育场三圈层 2D 选座图](docs/screenshots/11-studio-concert-seatmap.png)

- **10 段真实频响均衡器（EQ）**
  - 串联 10 枚真实 `BiquadFilterNode`（`31 Hz ~ 16 kHz`，`-12 dB ~ +12 dB`），自动计算前置衰减余量（Preamp Headroom）与软限幅以降低削波失真。
  - 上方画布实时绘制叠加后的真实 Biquad 频响曲线与 60fps FFT 频谱，支持直接在曲线上拖拽节点或拖动下方推子；内置 5 套基础预设，支持保存自定义预设以及导出/导入常用 EQ 配置文本（AutoEQ / EqualizerAPO / JSON）。

![流光工坊 10 段真实频响均衡器与实时频响曲线](docs/screenshots/12-studio-eq.png)

- **空间与播控子视图**：整合立体声声场展宽、歌曲淡入淡出交叉过渡（Equal-Power Crossfade）、感知音量曲线映射与睡眠定时（15 / 30 / 45 / 60 分钟，支持播完当前曲目渐弱停止）。

#### Tab 2 · 氛围白噪音混音台（纯本地物理合成）

不依赖任何外部音频链接或大体积采样包，完全由本地 Web Audio 引擎按时间片异步合成 4 轨无缝循环环境音：
- **雨声**：宽带庭院雨幕 + 微滴颗粒床 + 双非公倍风阵 LFO；
- **海浪**：互质周期双岸不对称涌浪与退沙白噪包络；
- **壁炉**：低频热对流底噪 + 火星噼啪与干木纤维瞬态爆裂；
- **黑胶**：精确 33⅓ RPM 唱盘机械底噪与微弱唱针颗粒。

支持四轨独立音量混音、预设场景一键切换（雨夜读书 / 深夜听海 / 复古唱片房）以及「播歌闪避」功能。

![流光工坊氛围白噪音四轨混音台（雨夜读书活跃态）](docs/screenshots/13-studio-ambient.png)

#### Tab 3 · 听歌档案与歌词海报（独立二级全宽工作台）

- **听歌档案**：顶部提供数据源切换（综合 / 本机 / 网易云 / QQ 音乐）及年度报告、云同步入口，主体以三项核心指标（今日听歌 / 累计听歌 / 连续收听与月度简报）、近 12 周听歌足迹热力图、双平台官方摘要及最常播放曲目/常听歌手双栏呈现。

![流光工坊听歌档案全宽工作台](docs/screenshots/14-studio-archive.png)

- **高清歌词海报**：左侧为大画布实时预览与复制/导出操作，右侧按「风格与画幅 → 挑选歌词（1–6 句或手写）→ 可折叠排版与署名细节」三步排布，支持 `流光玻璃 / Apple 卡 / 黑胶典藏 / 画报杂志 / 拍立得 / 东方诗笺` 6 套排版、5 种字体、`3:4 / 9:16 / 1:1` 三种画幅及无客户端水印导出。

![流光工坊高清歌词海报全宽工作台](docs/screenshots/14-studio-poster.png)

---

### 6. 自定义壁纸工作室与深浅双主题

常规状态下界面使用由专辑封面实时提取调色板驱动的动态流光；在设置页「个性壁纸」中，可额外开启自定义底图与专辑流光双层混合：

- 本地上传的图片会自动压缩优化并存入浏览器 `IndexedDB`，重启不丢失；
- 内置 16:9 实时预览窗口，可一键切换预览「主界面」与「全屏播放页」效果；
- 支持调整底图构图焦距、模糊度、亮度、饱和度、混合模式与专辑流光覆盖浓度，提供多套氛围预设及历史壁纸快速回切，也可随时一键恢复纯专辑流光；
- 全站适配**深色**与**浅色**两套完整设计 Token（见第 1 节浅色首页截图）。

![偏好设置中的自定义壁纸工作室与双视角实时预览](docs/screenshots/18-wallpaper-studio.png)

---

### 7. 命令面板、桌面原生集成与云端听歌档案同步

#### 全局命令面板（`Ctrl + K`）

支持拼音/关键词模糊检索，快速跳转页面、切换播放模式、调整睡眠定时、切换舞台主题、定位当前队列歌曲，并附带完整快捷键速查标签页。

![全局命令面板与模糊检索](docs/screenshots/15-command-palette.png)

#### 桌面原生集成（Windows）

- **Windows SMTC 媒体控制**：通过 Rust `souvlaki` 对接系统媒体传输控制（锁屏/任务栏缩略图切歌与封面显示）；
- **系统全局快捷键**：通过 `tauri-plugin-global-shortcut` 支持后台全局播控热键，可在设置页自定义或开关；
- **独立桌面歌词悬浮窗**：原生无边框置顶透明窗口，采用离散时钟锚点同步（无需 60fps 跨进程 IPC 轮询），支持鼠标穿透锁定与窗口位置记忆；
- **托盘驻留与会话恢复**：支持最小化到系统托盘、单实例唤醒，并原子持久化播放队列、进度、音量、窗口几何尺寸以及全站页面导航与滚动位置。

#### 自托管听歌档案云同步（REST API / WebDAV）

设置页内置多设备听歌档案同步模块，采用基于设备桶的 CRDT 合并逻辑（单调递增、可交换幂等），支持 **WebDAV**（如坚果云、Nextcloud、AList）或轻量 **REST API** 双向同步，亦支持本地 JSON 手动导入/导出备份。

仓库的 [`docs/cloud-sync-server/`](./docs/cloud-sync-server/) 目录附带了一份零第三方依赖的 Node.js 服务端参考实现与 Docker Compose 部署模板（约 25MB 内存占用，支持 Bearer Token 常数时间校验与原子写盘）。

![听歌档案云端同步配置面板（REST API / WebDAV）](docs/screenshots/17-settings-amll-cloud.png)

---

## 快捷键与手势速查

| 场景 | 操作 / 快捷键 | 说明 |
| --- | --- | --- |
| 全局播控 | `Space` | 播放 / 暂停 |
| 进度微调 | `←` / `→` | 后退 5 秒 / 快进 5 秒 |
| 切歌与音量 | `Ctrl + ← / →`、`Ctrl + ↑ / ↓` | 上一首 / 下一首、音量 ±5% |
| 全局命令面板 | `Ctrl + K` | 打开 / 关闭命令面板与快捷键速查 |
| 流光工坊 | `Ctrl + Shift + K` | 打开 / 关闭流光工坊（打开后按 `B` 切换音效 A/B 对比） |
| 歌词舞台 | `Ctrl + L` | 展开 / 收起全屏歌词舞台 |
| 搜索聚焦 | `Ctrl + F` | 聚焦顶栏搜索框 |
| 剧场模式操作 | `R` / `T` | JIZURA 重抽风格 / Folia 切换场景 |
| 页面导航 | `Alt + ←` / `Alt + →` 或 鼠标侧键 | 后退 / 前进并恢复页签、筛选条件与滚动位置 |
| 收起全屏舞台 | `Esc` / 双击背景空白 / 鼠标后退侧键 / 左边缘返回浮标 / 抓手下拉 | 多种方式收起播放舞台 |
| 音量精调 | 鼠标悬停音量条并滚动滚轮 | ±1% 步进调节并显示实时百分比 |
| 右键菜单 | 界面任意位置右键 | 上下文感知毛玻璃快捷菜单 |

---

## 技术架构与目录结构

```text
ScaiomMusic/
├── docs/
│   ├── cloud-sync-server/             # 零依赖 Node.js 听歌档案云同步服务端参考实现与 Docker 模板
│   └── screenshots/                   # 本 README 使用的 20 张实机功能截图
├── src/                               # React 19 + TypeScript + Tailwind CSS 前端
│   ├── components/
│   │   ├── AudioEngine.tsx            # 无头音频引擎、双 Deck 衔接、60fps FFT 与歌词预取
│   │   ├── AudioStudioModal.tsx       # 流光工坊（演唱会声场 / 10 段 EQ / 物理白噪音 / 档案与海报）
│   │   ├── ConcertVenueSeatMap.tsx    # 三场馆建筑级 2D 交互式选座图
│   │   ├── CommandPalette.tsx         # 全局模糊检索命令面板与快捷键速查
│   │   ├── DesktopLyricWindow.tsx     # 独立悬浮桌面歌词窗口前端
│   │   ├── LyricifyBackground.tsx     # WebGL 专辑封面四色流体动态背景
│   │   ├── LyricsStage.tsx            # 全屏播放舞台主容器
│   │   ├── LyricStreamViewport.tsx    # 逐字卡拉 OK、双人对唱、背景和声与景深虚化渲染
│   │   ├── StageStylePicker.tsx       # 经典布局 / 动效 / JIZURA / Folia 舞台样式选择器
│   │   ├── WallpaperSettingsCard.tsx  # 自定义壁纸工作室与双视角预览
│   │   ├── player-styles/             # Apple AMLL / Lyricify 全屏舞台组件
│   │   └── theater/                   # JIZURA PV Canvas 与 Folia 6 套场景舞台组件
│   ├── engines/
│   │   └── jizura/                    # JIZURA 动态排版隔离运行时、歌词桥接与风格目录（MIT）
│   ├── pages/                         # Home / Discover / Library / Favorites / Search / Playlist / Artist / Settings
│   ├── services/                      # Tauri IPC 桥接、SWR 缓存、Web Audio DSP 管线、听歌统计、云同步
│   ├── store/                         # Zustand 状态管理（播放器状态与本地音乐库状态）
│   └── utils/                         # 演唱会声场物理建模、EQ 编解码、白噪音合成、歌词运动与海报渲染
├── src-tauri/                         # Tauri v2 + 纯 Rust 后端
│   └── src/
│       ├── qq/                        # QQ 音乐协议（zzc 签名、扫码、曲库、QRC/TTML、AMLL 索引、QMC2 内存流与 axum 代理）
│       ├── netease/                   # 网易云协议（EAPI AES-128-ECB、扫码/Cookie、曲库、YRC、AMLL 索引与音流代理）
│       ├── local_library.rs           # 本地音乐文件夹增量扫描、lofty 元数据提取与本地白名单播放
│       ├── cloud_sync.rs              # REST API / WebDAV 云端同步客户端
│       ├── desktop_lyric.rs           # 桌面歌词原生窗口与离散时钟锚点状态
│       ├── media_controls.rs          # Windows SMTC（souvlaki）与全局快捷键注册
│       ├── playback_state.rs          # 播放队列/窗口几何原子持久化与单实例唤醒
│       ├── commands.rs                # Tauri IPC 命令路由层
│       └── lib.rs                     # 应用初始化、系统托盘与生命周期管理
├── LICENSE                            # GNU GPL v3.0 协议全文
└── THIRD_PARTY_NOTICES.md             # 第三方开源组件版权与许可声明
```

---

## 本地开发、测试与构建

### 环境要求

- **Node.js 20+**（Windows PowerShell 环境下若受执行策略限制，请使用 `npm.cmd` / `npx.cmd`）
- **Rust 1.80+ / Cargo**
- **Windows WebView2 Runtime**（Windows 10 / 11 通常已预装）

### 启动开发预览

```powershell
# 1. 克隆仓库并安装前端依赖
git clone https://github.com/Scaiom/ScaiomMusic.git
cd ScaiomMusic
npm.cmd install

# 2. 启动前端浏览器开发预览（内置演示曲库与逐字歌词，离线即可查看界面与交互）
npm.cmd run dev

# 3. 启动完整 Tauri 桌面端开发模式（需安装 tauri-cli）
cargo tauri dev
```

### 运行测试与独立 Release 构建

```powershell
# 前端 TypeScript 类型检查与生产构建
npx.cmd tsc --noEmit
npm.cmd run build

# 运行前端单元测试（共 16 组测试文件，覆盖歌词引擎、声场建模、EQ 编解码、搜索排序、CRDT 统计、海报与壁纸等）
Get-ChildItem -Recurse -File src -Include '*.test.ts','*.test.mjs' | ForEach-Object { node $_.FullName }

# 运行 Rust 后端单元测试（139 项测试：双平台协议与加解密、歌词解析、AMLL 索引、流代理、本地曲库、云同步、SMTC 等）
cargo test --manifest-path src-tauri/Cargo.toml

# 编译 Windows 独立单文件 Release 可执行程序（需启用 custom-protocol 以内嵌 dist/ 静态资源）
npm.cmd run build
cargo build --release --manifest-path src-tauri/Cargo.toml --features custom-protocol
```

编译完成后，独立可执行文件输出至 `src-tauri/target/release/scaiom-music.exe`。

---

## 当前限制与说明

- **平台支持**：代码结构基于跨平台框架 Tauri v2，但系统托盘、SMTC、窗口边框控制、字体枚举及资源管理器定位等特性目前主要在 **Windows 10 / 11** 下完成实机验证，macOS / Linux 尚未完成全面适配与测试。
- **性能与硬件开销**：WebGL 流体背景、JIZURA 2K 剧场和 7 级 Web Audio 演唱会声场对 GPU 或 CPU 有一定占用；低配设备或笔记本离电场景可在设置与样式面板中关闭背景律动、降低剧场分辨率/帧率（1080p / 24fps）或直通关闭音效。
- **接口可用性**：第三方客户端依赖上游音乐平台接口的既有结构，如遇上游风控、协议调整或接口变更，部分功能可能需要随之上游适配。

---

## 开源项目署名与致谢

本项目在实现过程中直接集成了部分开源组件，并参考了多个优秀社区项目的交互设计、数据规范与算法思路。在此按使用方式分类署名致谢：

### 1. 直接集成 / 适配的开源代码

| 项目 | 协议 | 使用范围与改动说明 |
| --- | :---: | --- |
| **[852wa/JIZURA](https://github.com/852wa/JIZURA)** | `MIT` | 剧场模式核心动态排版规划与 Canvas 2D 渲染引擎（`src/engines/jizura/jizuraCore.js`，Copyright (c) 2026 hakoniwa）。本项目在保留原版权与 MIT 许可的前提下，对其进行了全局命名空间隔离、离线字体回退映射、实时音频 FFT 能量接入及可选半透明专辑流光叠加适配。完整许可文本见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。 |

### 2. 开源数据与索引来源

| 项目 | 协议 | 使用范围 |
| --- | :---: | --- |
| **[amll-dev/amll-ttml-db](https://github.com/amll-dev/amll-ttml-db)** | `CC0-1.0` | 提供社区精校的 TTML 逐字歌词、双人对唱（`v1`/`v2`）与背景和声（`x-bg`）数据。本项目编译期内嵌其公开 QQ 音乐与网易云曲目索引，并支持并发拉取与设置页离线同步缓存。 |

### 3. 设计、交互与解析思路参考（独立重写，未拷贝源码）

| 项目 | 协议 | 参考点说明 |
| --- | :---: | --- |
| **[amll-dev/applemusic-like-lyrics (AMLL)](https://github.com/amll-dev/applemusic-like-lyrics)** | `AGPL-3.0` | 参考其 Apple Music 风格左控右词布局比例、逐字上浮弹性运动参数、非激活行景深虚化思路及 Clean 歌词首尾字母保留脱敏规则。 |
| **[WXRIW/Lyricify-Backgrounds](https://github.com/WXRIW/Lyricify-Backgrounds)** | `Apache-2.0` | 参考其基于专辑封面提取多色调色板驱动 WebGL 流体动态背景的渲染架构思路。 |
| **[WXRIW/Lyricify-Lyrics-Helper](https://github.com/WXRIW/Lyricify-Lyrics-Helper)** | `Apache-2.0` | 参考其双人对唱声部对齐状态机、括号背景和声启发式提取思路与居中沉浸歌词舞台交互。 |
| **[qier222/YesPlayMusic](https://github.com/qier222/YesPlayMusic)** | `GPL-3.0` | 参考其高留白桌面排版比例、卡片栅格节奏与轻量无边框顶栏交互。 |

### 4. 同源独立项目

- **[Scaiom/LiveConcertEngine](https://github.com/Scaiom/LiveConcertEngine)**：本项目中演唱会现场声场引擎的同源纯 Web Audio 独立网页工作台。

### 5. 核心依赖库与开源字体

- **桌面端与前端框架**：[Tauri v2](https://github.com/tauri-apps/tauri) (`Apache-2.0 / MIT`)、[React 19](https://github.com/facebook/react) (`MIT`)、[TypeScript](https://github.com/microsoft/TypeScript) (`Apache-2.0`)、[Vite](https://github.com/vitejs/vite) (`MIT`)、[Tailwind CSS](https://github.com/tailwindlabs/tailwindcss) (`MIT`)、[Framer Motion](https://github.com/motiondivision/motion) (`MIT`)、[Zustand](https://github.com/pmndrs/zustand) (`MIT`)、[Lucide Icons](https://github.com/lucide-icons/lucide) (`ISC`)
- **Rust 后端依赖**：[Tokio](https://github.com/tokio-rs/tokio)、[Axum](https://github.com/tokio-rs/axum)、[tower-http](https://github.com/tower-rs/tower-http)、[Reqwest](https://github.com/seanmonstar/reqwest)、[Serde](https://github.com/serde-rs/serde)、[Souvlaki](https://github.com/Sinono3/souvlaki)、[Lofty](https://github.com/Serial-ATA/lofty-rs)、[rfd](https://github.com/PolyMeilex/rfd)、[Quick-XML](https://github.com/tafia/quick-xml)、[flate2](https://github.com/rust-lang/flate2-rs)、[aes (RustCrypto)](https://github.com/RustCrypto/block-ciphers)、[qrcode-rust](https://github.com/kennytm/qrcode-rust)、[dirs](https://github.com/dirs-dev/dirs-rs)、[regex](https://github.com/rust-lang/regex)、[thiserror](https://github.com/dtolnay/thiserror)
- **开源字体（SIL OFL 1.1）**：[Google Fonts](https://fonts.google.com/) — `Inter`、`Plus Jakarta Sans`、`Noto Sans SC`、`Playfair Display`、`Noto Serif SC`

---

## 合规声明

本项目仅作为第三方桌面端交互重构与技术研究用途开源：

- **仅使用当前登录用户自有的合法账号凭据**向对应平台官方接口请求数据与授权在线音频流；
- **不绕过任何会员、数字专辑或付费墙限制**，不接入任何第三方未授权音源；
- 授权加密在线音频流仅在本地内存中按 HTTP Range 字节偏移实时流式解码供播放器播放，**不向磁盘落盘任何解密后的音频文件**，且本公开仓库不包含任何加密音频文件下载、解密导出或格式转码工具；
- 本项目与腾讯 QQ 音乐、网易云音乐、Apple Music 无任何官方隶属或商业合作关系，请支持正版音乐。

---

## 开源协议

本项目基于 **[GNU General Public License v3.0 (GPL-3.0)](./LICENSE)** 开源。使用、修改或再分发本项目代码时，请遵守 GPL-3.0 协议要求，并保留原作者署名及 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) 中的第三方许可声明。
