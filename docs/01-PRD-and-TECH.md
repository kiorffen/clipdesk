# ClipDesk 产品需求与技术架构方案（macOS v0.1 MVP）

> **目标平台**：macOS 14+（Apple Silicon arm64 优先）  
> **技术栈**：Tauri v2 + Rust + Objective-C (`ScreenCaptureKit` / `AVFoundation`) + React 19 + TypeScript + Vite + Tailwind CSS v4 + Zustand + FFmpeg (VideoToolbox)

---

## 一、产品定位与核心设计原则

ClipDesk 是一款面向 macOS 的**轻量一站式「录屏 + 剪辑 + 云端自动字幕」桌面工具**，核心遵循三条设计原则：

1. **双模式一体但彻底解耦**：
   - 顶部极简分段切换 **「录制 (Record)」/「剪辑 (Edit)」**（拍板方案 A）。
   - **录制与剪辑非强绑定**：用户可直接进入剪辑工作台导入本地任意视频（`.mp4` / `.mov` / `.mkv` / `.webm`）剪辑与加字幕；也可以先录屏，录完既可「直达剪辑」，也可「存入素材库继续录下一段」，录屏分轨素材与本地导入视频可在同一条时间轴自由混剪。
2. **分轨无损录屏**：
   - 录屏阶段屏幕画面、摄像头画面、麦克风人声、系统音频**分轨同步落盘**，后期剪辑可随时调整/隐藏摄像头画中画及独立调节音量。
3. **纯云端可自定义 ASR（零本地大模型包袱）**：
   - 不内置、不下载任何本地 Whisper/ONNX 模型，保持 App 本体轻巧（`< 30MB`）。
   - 支持用户按需在设置中配置自有 API Key，首版原生支持 **阿里云百炼（通义）** 与 **火山引擎（豆包语音）**，且均采用**免 OSS / 免 TOS 直传协议**，填完 Key 即可用。

---

## 二、MVP 功能清单

### 1. 录制模块（类似精简版 OBS）
- **采集源选择**：全屏（支持多显示器）/ 指定应用窗口列表（基于 macOS 原生 `ScreenCaptureKit`）。
- **音频采集**：系统内录音频开关（原生支持，无需第三方虚拟声卡）+ 麦克风选择与实时音量电平表。
- **摄像头画中画**：开关、圆形/圆角矩形形态、预览画布四角位置切换。
- **录中交互**：开始录制后主窗收起，弹出置顶磨砂**悬浮录制胶囊条**（计时器、麦克风实时波动、暂停/继续、高光打点标记、存库继续录 / 结束并去剪辑）。
- **权限自检**：首次使用自动检测 macOS 屏幕录制 / 摄像头 / 麦克风权限并提供一键直达系统设置引导。

### 2. 剪辑模块（类似精简版剪映）
- **独立素材导入**：支持文件选择弹窗 & 拖拽导入本地视频（`.mp4` / `.mov` / `.mkv` / `.webm`）；通过 `ffprobe` 自动提取时长、分辨率、帧率与封面缩略图。
- **统一素材库与多轨时间轴**：
  - 轨道构成：💬 字幕轨 + 🎞 主视频轨（支持录屏与本地视频混剪）+ 📷 摄像头画中画轨（自动匹配分轨录屏片段）+ 🎙/🔊 音轨。
  - 核心编辑：点击/拖拽播放头精准 Seek、空格播放/暂停、**分割 (`⌘B`)**、裁剪首尾、删除片段（磁吸前移）、倍速（`0.5x–2.0x`）、撤销/重做（`⌘Z / ⌘⇧Z`）。
- **画中画后期调节**：针对分轨录屏片段无损开关摄像头、切换圆角/圆形与四角停靠位置。

### 3. 云端自动字幕（自定义通义 / 火山）
- **统一 `AsrProvider` 抽象层**：用户可在设置中配置并切换默认服务商，提供「测试连接」按钮。
- **阿里云百炼（通义）接入方案（免 OSS）**：
  - 后端调用 `ffmpeg` 将时间轴音频抽取为 `16kHz / 16-bit / mono PCM`。
  - 通过 Rust `tokio-tungstenite` 连接 DashScope WebSocket 推理端点（`wss://dashscope.aliyuncs.com/api-ws/v1/inference/`），支持 `paraformer-realtime-v2` / `fun-asr-realtime` 等模型，分片推流并解析带毫秒级 `begin_time` / `end_time` 的分句字幕。
- **火山引擎（豆包语音）接入方案（免 TOS）**：
  - 后端将音频压缩为 `16kHz / 64kbps mono MP3`（1 小时仅约 28MB），通过 HTTP POST 调用火山引擎大模型录音文件极速版（Flash API，`volc.bigasr.auc_turbo`），以 Base64 直传音频，解析 `utterances`（`start_time` / `end_time` / `text`）。
  - 鉴权兼容 `X-Api-Key` 与 `App ID + Access Token` 两种控制台凭据模式。
- **字幕校对与样式**：点击字幕跳转播放头、行内实时改错别字、3 套哑光/抖音/电影风格预设、一键导出 `.srt`。
- **凭据安全**：API Key 仅保存在本机应用配置目录（权限 `0600`），严禁写入日志、工程文件或 Git 仓库。

### 4. 硬件加速导出
- Rust 后端将时间轴工程 JSON 编译为 **FFmpeg `filter_complex` + `.ass` 字幕烧录**管线，优先启用 Apple Silicon **`h264_videotoolbox` / `hevc_videotoolbox`** 硬编码。
- 导出配置：1080p / 4K 分辨率、30 / 60 fps、字幕硬烧录或同步输出 `.srt`，并通过 Tauri Event 实时回传渲染进度百分比。

---

## 三、关键系统架构与避坑设计

```mermaid
flowchart LR
  subgraph FE["React 19 + Zustand (WKWebView)"]
    RecUI["录制工作台 / 悬浮胶囊窗"]
    EditUI["剪辑工作台 (素材库 / Canvas 预览 / 时间轴)"]
    SetUI["云端 ASR 设置 (通义 / 火山)"]
  end

  subgraph BE["Rust Backend (Tauri v2)"]
    SCK["macOS Capture Bridge\n(ScreenCaptureKit + AVFoundation)"]
    MediaSrv["本地环回 HTTP 媒体流服务\n(127.0.0.1:PORT · 206 Byte-Range)"]
    AsrMgr["AsrProvider Manager\n(DashScope WS / Volcengine Flash)"]
    ExportEng["FFmpeg 导出引擎\n(filter_complex + VideoToolbox)"]
    Store["工程与密钥配置存储"]
  end

  RecUI <-->|Tauri IPC / Events| SCK
  EditUI -->|HTTP Range 流畅播放| MediaSrv
  EditUI <-->|时间轴 / 导入 / 导出 IPC| ExportEng
  SetUI <-->|密钥读写 / 测试连接| AsrMgr
  EditUI <-->|一键云端识别| AsrMgr
```

### 核心避坑策略
1. **WKWebView 视频播放与 Seek 卡顿**：严禁走 `asset://` 播放大体积视频；由 Rust 启动本地 `127.0.0.1` 轻量 HTTP 服务（仅允许本机访问 + 随机 Token 校验 + 完整 `Accept-Ranges: bytes` / `206 Partial Content`），前端 `<video>` 直连走 WebKit 原生硬件解码管道。
2. **macOS 原生录屏桥接方式**：利用本机已安装的 Swift 工具链，编译一个极轻量的内置原生采集模块（或 `screencapturekit` Rust crate）处理 `SCShareableContent` + `SCStream` + `AVCaptureSession` 分轨录制，通过标准 JSON/IPC 与 Rust 协同，规避纯 Rust 绑定 macOS 15 新 API 的兼容风险。
3. **预览与导出字幕对齐**：统一以 1080p 逻辑坐标系计算字幕字号与底部安全边距，前端按画布缩放比渲染，后端生成等比例 `.ass` 样式交由 FFmpeg 烧录。

---

## 四、项目目录规划

```text
ClipDesk/
├── docs/
│   ├── 01-PRD-and-TECH.md          # 本文档（产品需求 + 架构决策）
│   └── ARCHITECTURE_NOTES.md       # 长期架构与交互决策笔记
├── src/                            # React 19 + TypeScript + Tailwind v4 前端
│   ├── components/
│   │   ├── layout/                 # 顶部双模式栏、悬浮胶囊视图
│   │   ├── recorder/               # 录制取景器、采集源选择器、电平表
│   │   ├── editor/                 # 素材库、实时预览播放器、多轨时间轴、字幕校对
│   │   └── settings/               # 通义 / 火山 ASR 配置与导出弹窗
│   ├── stores/                     # Zustand 状态（projectStore / recorderStore / settingsStore）
│   └── services/                   # Tauri invoke/event 封装
├── src-tauri/                      # Rust 后端（Tauri v2）
│   ├── src/
│   │   ├── main.rs / lib.rs
│   │   ├── commands/               # 前端暴露命令（capture / media / asr / export / settings）
│   │   ├── media_server.rs         # 本地环回 HTTP Byte-Range 视频流服务
│   │   ├── capture/                # macOS ScreenCaptureKit + AVFoundation 录制管理
│   │   ├── asr/                    # AsrProvider Trait + dashscope.rs + volcengine.rs
│   │   ├── ffmpeg/                 # ffprobe 探测 + filter_complex / ASS / VideoToolbox 导出
│   │   └── settings.rs             # 本地安全配置持久化
│   └── swift-helper/               # 轻量 macOS 原生 ScreenCaptureKit + 摄像头采集助手
└── package.json
```

---

## 五、分阶段开发里程碑

- **Phase 1：工程骨架 + 独立剪辑与本地视频导入底座**
  - 初始化 Tauri v2 + React 19 + Tailwind v4 + Zustand 项目，落地双模式主界面与磨砂暗色主题。
  - 实现 Rust 本地 HTTP Byte-Range 媒体流服务 + `ffprobe` 探测 + 本地视频导入/拖拽 + 素材库 + 基础多轨时间轴（播放/Seek/分割/删除/倍速/撤销）。
- **Phase 2：云端自定义 ASR（通义百炼 & 火山引擎）+ 字幕校对与硬编导出**
  - 实现设置弹窗（通义 / 火山 API Key 安全存储 + 测试连接）。
  - 打通通义 WebSocket 推流识别与火山 Flash Base64 识别，实现字幕时间轴、行内改字、预设样式、`.srt` 导出与 FFmpeg VideoToolbox 硬件加速 MP4 导出。
- **Phase 3：macOS 原生分轨录屏 + 悬浮胶囊条**
  - 实现 macOS 权限检测与引导、ScreenCaptureKit 屏幕/窗口 + 系统音采集、AVFoundation 摄像头/麦克风分轨落盘。
  - 落地 Tauri 置顶透明悬浮录制胶囊窗口，以及录完「存库继续录 / 一键进剪辑」无缝联动。
- **Phase 4：联调打磨与知识库手册沉淀**
  - 全链路端到端验证（独立导入剪辑、录屏混剪、通义/火山字幕、VideoToolbox 导出），同步产出仓库与 Obsidian 项目手册。
