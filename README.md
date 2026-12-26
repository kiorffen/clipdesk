<p align="center">
  <img src="./public/logo.png" width="110" height="110" alt="ClipDesk Logo" />
</p>

<h1 align="center">ClipDesk</h1>

<p align="center">
  <strong>A featherweight, all-in-one macOS screen recorder, multi-track video editor, and cloud auto-subtitle studio.</strong>
</p>

<p align="center">
  Built with <strong>Tauri v2 (Rust)</strong> · <strong>macOS ScreenCaptureKit &amp; AVFoundation</strong> · <strong>React 19</strong> · <strong>FFmpeg (VideoToolbox)</strong>
</p>

<p align="center">
  <strong>English</strong> | <a href="./README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <a href="https://github.com/kiorffen/clipdesk/releases"><img src="https://img.shields.io/github/v/release/kiorffen/clipdesk?style=flat-square&color=38bdf8" alt="Release" /></a>
  <img src="https://img.shields.io/badge/macOS%20DMG-4.72%20MiB-34d399?style=flat-square" alt="Bundle Size" />
  <img src="https://img.shields.io/badge/macOS-14.0%2B%20Apple%20Silicon-60a5fa?style=flat-square" alt="Platform" />
  <img src="https://img.shields.io/badge/Cloud%20ASR-DashScope%20%7C%20Volcengine-fbbf24?style=flat-square" alt="Cloud ASR" />
  <img src="https://img.shields.io/badge/Tauri%20v2-Rust%20%2B%20ObjC-f97316?style=flat-square" alt="Tauri v2" />
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-a78bfa?style=flat-square" alt="MIT License" /></a>
</p>

---

## Why ClipDesk?

Recording a clean product demo or tutorial on macOS usually forces you to juggle **OBS** (heavy setup + virtual audio drivers), **CapCut / Premiere** (gigabyte-sized installs), and third-party subtitle generators.

**ClipDesk packs the entire workflow into a single ~4.7 MiB native macOS app** — zero local AI model bloat, native 4K Retina `ScreenCaptureKit` multi-track recording, butter-smooth hardware-decoded editing, and Bring-Your-Own-Key (BYOK) cloud auto-subtitles.

---

## Quick Install (macOS 14.0+ Apple Silicon)

> **Prerequisite**: ClipDesk uses `ffmpeg` / `ffprobe` for media inspection, audio extraction, and Apple VideoToolbox hardware export. Install via Homebrew if you haven't already:
> ```bash
> brew install ffmpeg
> ```

### Option 1: One-Line Installer (Recommended — No Gatekeeper Warning)
Automatically downloads the latest DMG from GitHub Releases, installs `ClipDesk.app` to `/Applications`, and clears the macOS download quarantine attribute:

```bash
curl -fsSL https://raw.githubusercontent.com/kiorffen/clipdesk/main/install.sh | bash
```

### Option 2: Manual DMG Download
1. Download `ClipDesk_*_aarch64.dmg` from [GitHub Releases](https://github.com/kiorffen/clipdesk/releases/latest) and drag **ClipDesk** into **Applications**.
2. Because this open-source build is ad-hoc signed without a paid Apple Developer ID notarization, macOS Gatekeeper may display *"Apple could not verify ClipDesk"* on first launch. Clear the quarantine flag once in Terminal:
   ```bash
   xattr -cr /Applications/ClipDesk.app
   ```

---

## Key Features

### 1. Decoupled Dual-Mode Workspace (`Record` / `Edit`)
- Recording and editing are **never tightly coupled**: open the **Edit** workbench directly to import any local `.mp4` / `.mov` / `.mkv` / `.webm` file (via picker or drag-and-drop), or switch to **Record** to create a fresh multi-track screen capture.
- Finishing a recording with **Stop & Edit** automatically archives your previous editing project into the **Drafts Box** and opens a clean timeline for the new clip — while **Save & Continue** adds it straight to the Media Bin for multi-take workflows.

### 2. Native macOS 4K Multi-Track Recording (`ScreenCaptureKit` + `AVFoundation`)
- **Cross-Space Full-Screen & Window Capture**: Enumerates displays (native 4K HiDPI pixel resolution) and app windows across **independent macOS Full-Screen Spaces**, automatically stripping macOS hidden full-screen top-bar offsets and window drop-shadow borders for zero-white-edge frames.
- **Live Viewfinder & Hardware Region Crop**: Real-time MJPEG preview with interactive 4-edge drag handles and a one-click **"Trim Browser Address Bar"** preset mapped directly to `SCStreamConfiguration.sourceRect` on the GPU.
- **True Multi-Track Disk Capture**: Records `screen.mp4` (up to 4K 60fps @ 24Mbps), `camera.mp4`, `mic.m4a` (48kHz PCM → AAC), and `system.m4a` (native system audio without BlackHole/virtual drivers) separately so you can toggle/reposition Camera PiP or rebalance audio in post.
- **Floating Recording Capsule & Invisible Red Border**: Minimizes the main window into an always-on-top frosted capsule (timer, live mic meter, pause/resume, highlight markers, source/crop badge) paired with a click-through `NSWindowSharingNone` recording border overlay — visible to you, 100% invisible in the recorded video.

### 3. Smooth Multi-Track Editor & Auto-Saving Drafts
- **Zero-Stutter Hardware Playback**: Powered by an internal loopback HTTP/1.1 Keep-Alive `206 Partial Content` Byte-Range media server and native `<video>` master-clock sync.
- **Precision Timeline Editing**: Split (`⌘B`), Ripple Delete (`Delete` / `Backspace` — automatically trims/shifts subtitles in sync!), trim in/out, playback speed (`0.5x–2.0x`), volume gain (`0–200%`), clip reorder, Camera PiP shape/corner controls, and full Undo/Redo (`⌘Z` / `⌘⇧Z`).
- **Auto-Saving Drafts & Disk Cleanup**: Edits auto-save atomically every 500ms; remove unused media from the Media Bin or safely move multi-track bundles to the macOS Trash with confirmation.

### 4. BYOK Cloud Auto-Subtitles (Zero Local Models, No OSS/TOS Required)
Configure your own API Key once (stored locally with `0600` file permissions, never logged or uploaded elsewhere):
- **Alibaba Cloud DashScope (通义百炼)**: Streams `16kHz` PCM audio directly over WebSocket (`paraformer-realtime-v2` / `fun-asr-realtime`) — **no OSS bucket required**.
- **Volcengine Doubao Speech (火山引擎豆包语音)**: Uploads compact MP3 via Flash API (`volc.bigasr.auc_turbo`, supports both `X-Api-Key` and `App ID + Access Token`) — **no TOS bucket required**.
- **Smart Sentence Sync & 9 Visual Styles**: Word-level timestamp + punctuation segmentation keeps captions punchy and voice-synced. Pick from **9 matte/social/cinema presets** plus font size & vertical position controls, edit text inline, export `.srt`, or burn crisp antialiased subtitles directly into video via native macOS CoreGraphics PNG overlay (zero `libass` dependency!).

### 5. Apple Silicon Hardware-Accelerated Export
- Compiles the timeline, multi-track audio mix, Camera PiP overlay, and CoreGraphics subtitle PNGs into an FFmpeg `filter_complex` pipeline accelerated by **`h264_videotoolbox` / `hevc_videotoolbox`** (1080p / 4K, 30 / 60 fps) with real-time progress reporting.

---

## Architecture Overview

```mermaid
flowchart LR
  subgraph FE["Frontend (React 19 + TypeScript + Tailwind v4 + Zustand)"]
    RecUI["Recorder Studio & Floating Capsule"]
    EditUI["Multi-Track Editor & Draft Manager"]
    SetUI["Cloud ASR & Export Settings"]
  end

  subgraph BE["Backend (Tauri v2 · Rust + In-Process Objective-C Bridge)"]
    Bridge["native/capture_bridge.m\n(ScreenCaptureKit + AVFoundation + CoreGraphics PNG)"]
    MediaSrv["Loopback HTTP/1.1 Media Server\n(127.0.0.1 · Token Auth · 206 Byte-Range · MJPEG)"]
    AsrMgr["Cloud ASR Engine\n(DashScope WS / Volcengine Flash + Smart Splitter)"]
    Ffmpeg["FFmpeg Pipeline\n(ffprobe + filter_complex + VideoToolbox)"]
    Store["Local Storage\n(0600 settings.json + atomic drafts.json)"]
  end

  RecUI <-->|Tauri IPC / Events| Bridge
  EditUI -->|Hardware Range Stream| MediaSrv
  RecUI -->|Live MJPEG Viewfinder| MediaSrv
  EditUI <-->|ASR / Export IPC| AsrMgr
  EditUI <-->|Probe / Render IPC| Ffmpeg
  SetUI <-->|Local Key Storage| Store
```

---

## Build From Source

### Requirements
- macOS 14.0+ (Apple Silicon recommended)
- Node.js 20+ & npm
- Rust toolchain (`rustup` / `cargo`)
- Xcode Command Line Tools (`clang` with macOS 14+ SDK)
- FFmpeg (`brew install ffmpeg`)

### Commands
```bash
# 1. Install frontend dependencies
npm install

# 2. Run in development mode
MACOSX_DEPLOYMENT_TARGET=14.0 npm run tauri:dev

# 3. Run Rust unit tests
MACOSX_DEPLOYMENT_TARGET=14.0 cargo test --manifest-path src-tauri/Cargo.toml

# 4. Build macOS .app & .dmg installer
MACOSX_DEPLOYMENT_TARGET=14.0 npm run tauri:build
```

Built artifacts are emitted to `src-tauri/target/release/bundle/dmg/`.

---

## License

Released under the [MIT License](./LICENSE).
