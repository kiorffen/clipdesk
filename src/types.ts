export type WorkspaceMode = "record" | "edit";
export type EditorLeftTab = "media" | "subtitles" | "pip";
export type SubtitleStyleKey =
  | "matte"
  | "douyin"
  | "cinema"
  | "variety"
  | "yellowpill"
  | "cyber"
  | "warm"
  | "clean"
  | "letterbox";
export type SubtitleFontSize = "sm" | "md" | "lg";
export type SubtitleBottomPos = "low" | "md" | "high";
export type PipShape = "rounded" | "circle";
export type PipCorner = "tl" | "tr" | "bl" | "br";
export type AsrProviderKey = "dashscope" | "volcengine";

export interface DashScopeAsrConfig {
  apiKey: string;
  model: string;
  endpoint: string;
}

export interface VolcengineAsrConfig {
  authMode: "apikey" | "token";
  apiKey: string;
  appId: string;
  accessToken: string;
  resourceId: string;
  endpoint: string;
}

export interface AsrSettings {
  activeProvider: AsrProviderKey;
  dashscope: DashScopeAsrConfig;
  volcengine: VolcengineAsrConfig;
}

export interface AppSettings {
  asr: AsrSettings;
  recordingsDir: string;
  defaultExportDir: string;
}

export interface MediaMetadata {
  path: string;
  fileName: string;
  duration: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  fileSize: number;
}

export interface RegisteredMedia {
  mediaId: string;
  streamUrl: string;
  metadata: MediaMetadata;
}

export interface RecordedBundle {
  sessionId: string;
  name: string;
  screenPath: string;
  cameraPath?: string | null;
  micPath?: string | null;
  sysAudioPath?: string | null;
  duration: number;
  markers: number[];
}

export interface RegisteredRecording {
  bundle: RecordedBundle;
  screen: RegisteredMedia;
  cameraStreamUrl?: string | null;
  micStreamUrl?: string | null;
  sysAudioStreamUrl?: string | null;
}

/** 统一素材库条目（解耦：同时支持本地导入视频与 ClipDesk 分轨录屏） */
export interface MediaAsset {
  id: string;
  name: string;
  kind: "local" | "recorded";
  videoPath: string;
  streamUrl: string;
  cameraPath?: string | null;
  cameraStreamUrl?: string | null;
  micPath?: string | null;
  micStreamUrl?: string | null;
  sysAudioPath?: string | null;
  sysAudioStreamUrl?: string | null;
  duration: number;
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  markers: number[];
  createdAt: number;
}

/** 时间轴上的视频片段（支持裁剪、分割、倍速、音量） */
export interface TimelineClip {
  id: string;
  assetId: string;
  name: string;
  kind: "local" | "recorded";
  videoPath: string;
  streamUrl: string;
  cameraPath?: string | null;
  cameraStreamUrl?: string | null;
  micPath?: string | null;
  micStreamUrl?: string | null;
  sysAudioPath?: string | null;
  sysAudioStreamUrl?: string | null;
  hasAudio: boolean;
  /** 源素材总时长 */
  sourceDuration: number;
  /** 在源素材中的裁剪入点（秒） */
  trimStart: number;
  /** 在源素材中的裁剪出点（秒） */
  trimEnd: number;
  /** 倍速 0.5 ~ 2.0 */
  speed: number;
  /** 音量 0 ~ 2.0 */
  volume: number;
}

export interface SubtitleItem {
  id: string;
  start: number;
  end: number;
  text: string;
}

export interface PipConfig {
  enabled: boolean;
  shape: PipShape;
  corner: PipCorner;
  scale: number;
}

export interface DraftRecord {
  id: string;
  name: string;
  updatedAt: number;
  clips: TimelineClip[];
  subtitles: SubtitleItem[];
  subtitleStyle: SubtitleStyleKey;
  subtitleFontSize: SubtitleFontSize;
  subtitleBottomPos: SubtitleBottomPos;
  pip: PipConfig;
}

export interface DraftsStore {
  activeDraftId: string;
  drafts: DraftRecord[];
}

export interface PermissionStatus {
  screenRecording: boolean;
  camera: string;
  microphone: string;
}

export interface DisplaySource {
  id: number;
  name: string;
  width: number;
  height: number;
}

export interface WindowSource {
  id: number;
  title: string;
  appName: string;
  width: number;
  height: number;
  isFullScreen?: boolean;
}

export interface CropRegion {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DeviceSource {
  id: string;
  name: string;
}

export interface CaptureSources {
  displays: DisplaySource[];
  windows: WindowSource[];
  cameras: DeviceSource[];
  microphones: DeviceSource[];
}

export interface RecordingStatusEvent {
  recording: boolean;
  paused: boolean;
  elapsedSec: number;
  micLevel: number;
  markers: number[];
  sourceLabel?: string;
  cropped?: boolean;
}

export interface AsrTestResult {
  ok: boolean;
  provider: string;
  message: string;
  latencyMs: number;
}

export interface AsrProgressEvent {
  percent: number;
  message: string;
}

export interface ExportProgressEvent {
  percent: number;
  status: string;
}
