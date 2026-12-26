import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { open, save } from "@tauri-apps/plugin-dialog";
import type {
  AppSettings,
  AsrProgressEvent,
  AsrSettings,
  AsrTestResult,
  CaptureSources,
  CropRegion,
  DraftsStore,
  ExportProgressEvent,
  PermissionStatus,
  PipConfig,
  RecordingStatusEvent,
  RegisteredMedia,
  RegisteredRecording,
  SubtitleItem,
  TimelineClip,
} from "../types";

export function isTauriEnv(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export async function loadSettings(): Promise<AppSettings> {
  return invoke<AppSettings>("load_settings");
}

export async function saveSettings(settingsData: AppSettings): Promise<void> {
  return invoke("save_settings", { settingsData });
}

export async function loadDraftsStore(): Promise<DraftsStore> {
  return invoke<DraftsStore>("load_drafts_store");
}

export async function saveDraftsStore(store: DraftsStore): Promise<void> {
  return invoke("save_drafts_store", { store });
}

export async function testAsrConnection(asrSettings: AsrSettings): Promise<AsrTestResult> {
  return invoke<AsrTestResult>("test_asr_connection", { asrSettings });
}

export async function transcribeTimelineAsr(
  asrSettings: AsrSettings,
  clips: TimelineClip[],
): Promise<SubtitleItem[]> {
  return invoke<SubtitleItem[]>("transcribe_timeline_asr", {
    asrSettings,
    clips: clips.map((c) => ({
      videoPath: c.videoPath,
      cameraPath: c.cameraPath ?? null,
      micPath: c.micPath ?? null,
      sysAudioPath: c.sysAudioPath ?? null,
      trimStart: c.trimStart,
      trimEnd: c.trimEnd,
      speed: c.speed,
      volume: c.volume,
      hasAudio: c.hasAudio,
    })),
  });
}

export async function pickLocalVideoFiles(): Promise<string[]> {
  const selected = await open({
    multiple: true,
    title: "选择本地视频导入 ClipDesk",
    filters: [
      {
        name: "视频文件",
        extensions: ["mp4", "mov", "mkv", "webm", "m4v"],
      },
    ],
  });
  if (!selected) return [];
  return Array.isArray(selected) ? selected : [selected];
}

export async function importLocalMedia(path: string): Promise<RegisteredMedia> {
  return invoke<RegisteredMedia>("import_local_media", { path });
}

export async function pickExportVideoPath(defaultName: string): Promise<string | null> {
  const target = await save({
    title: "导出成片 MP4",
    defaultPath: defaultName,
    filters: [{ name: "MP4 视频", extensions: ["mp4"] }],
  });
  return target ?? null;
}

export async function pickSaveSrtPath(defaultName: string): Promise<string | null> {
  const target = await save({
    title: "导出 SRT 字幕文件",
    defaultPath: defaultName,
    filters: [{ name: "SRT 字幕", extensions: ["srt"] }],
  });
  return target ?? null;
}

export async function saveSrtFile(path: string, subtitles: SubtitleItem[]): Promise<void> {
  return invoke("save_srt_file", { path, subtitles });
}

export async function revealInFinder(path: string): Promise<void> {
  return invoke("reveal_in_finder", { path });
}

export async function trashMediaOnDisk(
  videoPath: string,
  kind: "local" | "recorded",
): Promise<void> {
  return invoke("trash_media_on_disk", { videoPath, kind });
}

export async function listSavedRecordings(): Promise<RegisteredRecording[]> {
  return invoke<RegisteredRecording[]>("list_saved_recordings");
}

export async function exportVideo(params: {
  clips: TimelineClip[];
  subtitles: SubtitleItem[];
  subtitleStyle: string;
  subtitleFontSize: string;
  subtitleBottomPos: string;
  burnSubtitles: boolean;
  exportSrt: boolean;
  pip: PipConfig;
  resolution: string;
  fps: number;
  codec: string;
  outputPath: string;
}): Promise<string> {
  return invoke<string>("export_video", {
    request: {
      clips: params.clips.map((c) => ({
        videoPath: c.videoPath,
        cameraPath: c.cameraPath ?? null,
        micPath: c.micPath ?? null,
        sysAudioPath: c.sysAudioPath ?? null,
        trimStart: c.trimStart,
        trimEnd: c.trimEnd,
        speed: c.speed,
        volume: c.volume,
        hasAudio: c.hasAudio,
      })),
      subtitles: params.subtitles,
      subtitleStyle: params.subtitleStyle,
      subtitleFontSize: params.subtitleFontSize,
      subtitleBottomPos: params.subtitleBottomPos,
      burnSubtitles: params.burnSubtitles,
      exportSrt: params.exportSrt,
      pip: params.pip,
      resolution: params.resolution,
      fps: params.fps,
      codec: params.codec,
      outputPath: params.outputPath,
    },
  });
}

export async function checkCapturePermissions(request = false): Promise<PermissionStatus> {
  return invoke<PermissionStatus>("check_capture_permissions", { request });
}

export async function listCaptureSources(): Promise<CaptureSources> {
  return invoke<CaptureSources>("list_capture_sources");
}

export async function openMacPrivacySettings(pane: "screen" | "camera" | "microphone"): Promise<void> {
  return invoke("open_macos_privacy_settings", { pane });
}

export async function startSourcePreview(
  sourceType: "display" | "window",
  sourceId: number,
): Promise<string> {
  return invoke<string>("start_source_preview", { sourceType, sourceId });
}

export async function stopSourcePreview(): Promise<void> {
  return invoke("stop_source_preview");
}

export async function startScreenRecording(config: {
  sourceType: "display" | "window";
  sourceId: number;
  sourceLabel?: string;
  fps: number;
  recordSystemAudio: boolean;
  microphoneId?: string | null;
  cameraId?: string | null;
  crop?: CropRegion | null;
  showBorder?: boolean;
}): Promise<string> {
  return invoke<string>("start_screen_recording", { config });
}

export async function toggleRecordingPause(): Promise<boolean> {
  return invoke<boolean>("toggle_recording_pause");
}

export async function addRecordingMarker(): Promise<number[]> {
  return invoke<number[]>("add_recording_marker");
}

export async function stopScreenRecording(action: "edit" | "save"): Promise<RegisteredRecording> {
  return invoke<RegisteredRecording>("stop_screen_recording", { action });
}

export function onAsrProgress(cb: (ev: AsrProgressEvent) => void): Promise<UnlistenFn> {
  return listen<AsrProgressEvent>("asr-progress", (e) => cb(e.payload));
}

export function onExportProgress(cb: (ev: ExportProgressEvent) => void): Promise<UnlistenFn> {
  return listen<ExportProgressEvent>("export-progress", (e) => cb(e.payload));
}

export function onRecordingStatus(cb: (ev: RecordingStatusEvent) => void): Promise<UnlistenFn> {
  return listen<RecordingStatusEvent>("recording-status", (e) => cb(e.payload));
}

export function onRecordingCompleted(
  cb: (payload: { action: "edit" | "save"; recording: RegisteredRecording }) => void,
): Promise<UnlistenFn> {
  return listen<{ action: "edit" | "save"; recording: RegisteredRecording }>(
    "recording-completed",
    (e) => cb(e.payload),
  );
}
