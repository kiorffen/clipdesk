<p align="center">
  <img src="./public/logo.png" width="110" height="110" alt="ClipDesk Logo" />
</p>

<h1 align="center">ClipDesk</h1>

<p align="center">
  <strong>轻量级 macOS 一站式「4K 分轨录屏 + 多轨剪辑 + 云端自动字幕」桌面工作台</strong>
</p>

<p align="center">
  基于 <strong>Tauri v2 (Rust)</strong> · <strong>macOS ScreenCaptureKit &amp; AVFoundation</strong> · <strong>React 19</strong> · <strong>FFmpeg (VideoToolbox)</strong> 构建
</p>

<p align="center">
  <a href="./README.md">English</a> | <strong>简体中文</strong>
</p>

<p align="center">
  <a href="https://github.com/kiorffen/clipdesk/releases"><img src="https://img.shields.io/github/v/release/kiorffen/clipdesk?style=flat-square&color=38bdf8" alt="Release" /></a>
  <img src="https://img.shields.io/badge/macOS%20DMG-4.72%20MiB-34d399?style=flat-square" alt="安装包体积" />
  <img src="https://img.shields.io/badge/macOS-14.0%2B%20Apple%20Silicon-60a5fa?style=flat-square" alt="运行平台" />
  <img src="https://img.shields.io/badge/云端字幕-通义百炼%20%7C%20火山引擎-fbbf24?style=flat-square" alt="云端 ASR" />
  <img src="https://img.shields.io/badge/Tauri%20v2-Rust%20%2B%20ObjC-f97316?style=flat-square" alt="Tauri v2" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-a78bfa?style=flat-square" alt="MIT License" /></a>
</p>

---

## 为什么做 ClipDesk？

在 macOS 上录一段带讲解和字幕的软件演示或教程，往往要在 **OBS**（配置繁琐、系统内录需装虚拟声卡）、**重型剪辑软件**（动辄数 GB）以及第三方字幕工具之间来回切换。

**ClipDesk 把「录屏 + 剪辑 + 云端自动字幕 + 硬件导出」整合成一个仅 ~4.7 MiB 的原生 macOS 客户端**：不塞任何笨重的本地大模型，原生调用 Apple `ScreenCaptureKit` 4K 分轨录制、零卡顿硬件解码剪辑，并支持用户自由配置自己的阿里云百炼（通义）或火山引擎 API Key 一键出字幕。

---

## 快速安装（macOS 14.0+ Apple Silicon）

> **前置依赖**：ClipDesk 使用 `ffmpeg` / `ffprobe` 进行媒体探测、音频抽取和 Apple VideoToolbox 硬件导出，如尚未安装请先执行：
> ```bash
> brew install ffmpeg
> ```

### 方式一：终端一行命令安装（推荐，自动免弹窗拦截）
自动拉取 GitHub Release 最新 DMG、安装到 `/Applications` 并清除 macOS 下载隔离属性：

```bash
curl -fsSL https://raw.githubusercontent.com/kiorffen/clipdesk/main/install.sh | bash
```

### 方式二：手动下载 DMG 安装
1. 前往 [GitHub Releases](https://github.com/kiorffen/clipdesk/releases/latest) 下载最新的 `ClipDesk_*_aarch64.dmg`，拖入「应用程序 (Applications)」。
2. 由于开源版采用本地临时签名（未经过 Apple 付费开发者公证），通过浏览器下载首次打开时 macOS 可能提示「无法验证是否包含恶意软件」。在终端执行一次以下命令即可正常打开：
   ```bash
   xattr -cr /Applications/ClipDesk.app
   ```

---

## 核心特性

### 1. 录制与剪辑一体但彻底解耦
- 顶部极简切换 **「录制」/「剪辑」**，两者绝不强绑定：你可以直接进入剪辑台选择或拖入本地 `.mp4` / `.mov` / `.mkv` / `.webm` 视频直接剪辑加字幕，也可以随时发起新录屏。
- 录屏点击 **「结束并剪辑」** 时，若当前剪辑台已有旧项目，会**自动把旧项目归档到草稿箱**并为新录屏开启独立空白时间轴，绝不把两段毫不相干的录屏强行混在一起；点击 **「保存续录」** 则仅存库不打断连录。

### 2. macOS 原生 4K 分轨录屏（ScreenCaptureKit + AVFoundation）
- **支持跨全屏 Space 应用与单窗口采集**：原生枚举显示器（物理 4K HiDPI 分辨率）与所有桌面/独立全屏应用窗口，自动识别并跳过全屏自动隐藏顶栏占位与窗口阴影，彻底消除顶部/侧边白边。
- **实时取景预览 + 硬件级自由裁剪**：选定窗口后画布实时回显画面，支持四边自由拖拽裁剪框及「一键去浏览器地址栏」，底层通过 `SCStreamConfiguration.sourceRect` 在 GPU 采集期直接裁切（零黑边无损）。
- **真分轨无损落盘**：同步独立保存 `screen.mp4`（最高 4K 60fps 24Mbps）、`camera.mp4`、`mic.m4a`（48kHz 标准 PCM → AAC）与 `system.m4a`（原生系统内录，无需安装虚拟声卡），后期可随时开关/移动摄像头画中画与调节音量。
- **悬浮录制胶囊 + 防录入呼吸红框**：开录后主窗收起为置顶磨砂胶囊条（计时、麦克风电平、暂停/继续、高光打点、录中窗口/裁剪徽标），屏幕外缘显示 `NSWindowSharingNone` 防录入高亮红框（人眼可见、鼠标穿透、绝不录进成片）。

### 3. 流畅多轨剪辑与自动保存草稿箱
- **零卡顿硬件播放**：Rust 内置 `127.0.0.1` HTTP/1.1 Keep-Alive `206 Partial Content` 媒体流服务，配合 `<video>` 硬件主时钟同步，拖拽 Seek 与循环播放丝滑不卡顿。
- **高效多轨剪辑**：支持分割（`⌘B`）、删除（`Delete` / `Backspace`，**自动磁吸裁剪并前移字幕轨**，不再音画错位）、入出点微调、倍速（`0.5x–2.0x`）、音量增益（`0–200%`）、片段调序、摄像头画中画圆角/圆形与四角停靠、完整撤销/重做（`⌘Z` / `⌘⇧Z`）。
- **自动保存草稿与磁盘清理**：剪辑状态 500ms 防抖自动落盘，重启无损恢复；素材库支持「仅从列表移除」或「安全移入 macOS 废纸篓」释放磁盘空间。

### 4. 纯云端自定义自动字幕（免 OSS / 免 TOS）
无需下载几个 GB 的本地语音模型，配置自己的 API Key 即填即用（密钥仅以 `0600` 权限保存在本机配置目录，绝不打印日志或外传）：
- **阿里云百炼（通义）**：WebSocket 直推 `16kHz` PCM 音频流，支持 `paraformer-realtime-v2`（推荐）与 `fun-asr-realtime`，**无需开通 OSS**。
- **火山引擎（豆包语音）**：Flash API Base64 直传轻量化 MP3（`volc.bigasr.auc_turbo`），兼容 `X-Api-Key` 与 `App ID + Access Token`，**无需开通 TOS**。
- **单行语音同步分句 + 9 套高质感样式**：基于字级时间戳与标点智能断句，拒绝整段铺屏；提供 **9 套哑光/抖音/电影/综艺/科技风格** + 字号与底部高度调节，支持行内校对、导出 `.srt`，以及基于 macOS 原生 CoreGraphics 透明 PNG 的高清硬烧录（不依赖 FFmpeg `libass`）。

### 5. Apple Silicon 硬件加速导出
- 自动将多轨时间轴、分轨混音、摄像头画中画与 CoreGraphics 字幕 PNG 编译为 FFmpeg `filter_complex` 管线，调用 **`h264_videotoolbox` / `hevc_videotoolbox`** 硬编码极速导出 1080p / 4K（30 / 60 fps）成片。

---

## 系统架构概览

```mermaid
flowchart LR
  subgraph FE["前端工作台 (React 19 + TypeScript + Tailwind v4 + Zustand)"]
    RecUI["录制工作台 / 置顶悬浮胶囊"]
    EditUI["多轨剪辑台 / 自动保存草稿箱"]
    SetUI["云端 ASR 设置 / 导出面板"]
  end

  subgraph BE["后端引擎 (Tauri v2 · Rust + 进程内 Objective-C 桥接)"]
    Bridge["native/capture_bridge.m\n(ScreenCaptureKit + AVFoundation + CoreGraphics PNG)"]
    MediaSrv["本地 HTTP/1.1 媒体流服务\n(127.0.0.1 · Token 鉴权 · 206 Range · MJPEG)"]
    AsrMgr["云端 ASR 引擎\n(通义 WebSocket / 火山 Flash + 智能断句)"]
    Ffmpeg["FFmpeg 硬件管线\n(ffprobe + filter_complex + VideoToolbox)"]
    Store["本地安全存储\n(0600 settings.json + 原子 drafts.json)"]
  end

  RecUI <-->|Tauri IPC / Events| Bridge
  EditUI -->|硬件 Range 流播放| MediaSrv
  RecUI -->|实时 MJPEG 取景| MediaSrv
  EditUI <-->|一键识别 IPC| AsrMgr
  EditUI <-->|探测 / 导出 IPC| Ffmpeg
  SetUI <-->|密钥安全读写| Store
```

---

## 本地源码构建

### 环境要求
- macOS 14.0+（推荐 Apple Silicon）
- Node.js 20+ 与 npm
- Rust 工具链（`rustup` / `cargo`）
- Xcode Command Line Tools（含 macOS 14+ SDK 的 `clang`）
- FFmpeg（`brew install ffmpeg`）

### 构建命令
```bash
# 1. 安装前端依赖
npm install

# 2. 启动开发模式
MACOSX_DEPLOYMENT_TARGET=14.0 npm run tauri:dev

# 3. 运行 Rust 单元测试
MACOSX_DEPLOYMENT_TARGET=14.0 cargo test --manifest-path src-tauri/Cargo.toml

# 4. 构建 macOS .app 与 .dmg 安装包
MACOSX_DEPLOYMENT_TARGET=14.0 npm run tauri:build
```

打包产物位于 `src-tauri/target/release/bundle/dmg/`。

---

## 开源协议

本项目基于 [MIT License](./LICENSE) 开源。
