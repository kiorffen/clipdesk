import { create } from "zustand";
import type {
  AppSettings,
  DraftRecord,
  DraftsStore,
  EditorLeftTab,
  MediaAsset,
  PipConfig,
  RegisteredMedia,
  RegisteredRecording,
  SubtitleBottomPos,
  SubtitleFontSize,
  SubtitleItem,
  SubtitleStyleKey,
  TimelineClip,
  WorkspaceMode,
} from "../types";

export interface ClipTimelineSlot {
  clip: TimelineClip;
  timelineStart: number;
  timelineEnd: number;
  effectiveDuration: number;
}

export interface DeleteClipResult {
  clipName: string;
  deletedDuration: number;
  removedSubCount: number;
}

/** 磁吸删除时间轴区间 [delStart, delEnd] 时，同步裁剪/前移字幕轨 */
function rippleDeleteSubtitles(
  subtitles: SubtitleItem[],
  delStart: number,
  delEnd: number,
): { nextSubtitles: SubtitleItem[]; removedCount: number } {
  const delLen = Math.max(0, delEnd - delStart);
  if (delLen <= 0.001 || subtitles.length === 0) {
    return { nextSubtitles: subtitles, removedCount: 0 };
  }

  const nextSubtitles: SubtitleItem[] = [];
  let removedCount = 0;

  for (const sub of subtitles) {
    // 1. 完全位于被删除区间之前 -> 保持不变
    if (sub.end <= delStart + 0.01) {
      nextSubtitles.push(sub);
      continue;
    }
    // 2. 完全位于被删除区间之后 -> 整体前移 delLen
    if (sub.start >= delEnd - 0.01) {
      nextSubtitles.push({
        ...sub,
        start: +Math.max(0, sub.start - delLen).toFixed(2),
        end: +Math.max(0.1, sub.end - delLen).toFixed(2),
      });
      continue;
    }
    // 3. 完全落在被删除区间内部 -> 同步移除
    if (sub.start >= delStart - 0.05 && sub.end <= delEnd + 0.05) {
      removedCount += 1;
      continue;
    }
    // 4. 跨过整个被删除区间 -> 缩短时长 delLen
    if (sub.start < delStart && sub.end > delEnd) {
      const newEnd = +(sub.end - delLen).toFixed(2);
      if (newEnd - sub.start >= 0.15) {
        nextSubtitles.push({ ...sub, end: newEnd });
      } else {
        removedCount += 1;
      }
      continue;
    }
    // 5. 仅尾部与被删除区间重叠 -> 截断尾部至 delStart
    if (sub.start < delStart && sub.end <= delEnd) {
      const newEnd = +delStart.toFixed(2);
      if (newEnd - sub.start >= 0.15) {
        nextSubtitles.push({ ...sub, end: newEnd });
      } else {
        removedCount += 1;
      }
      continue;
    }
    // 6. 仅头部与被删除区间重叠 -> 截断头部至 delEnd 并前移至 delStart
    const newStart = +delStart.toFixed(2);
    const newEnd = +Math.max(newStart, sub.end - delLen).toFixed(2);
    if (newEnd - newStart >= 0.15) {
      nextSubtitles.push({ ...sub, start: newStart, end: newEnd });
    } else {
      removedCount += 1;
    }
  }

  return { nextSubtitles, removedCount };
}

/** 计算时间轴上每个片段的起止区间（磁吸无缝拼接） */
export function computeTimelineSlots(clips: TimelineClip[]): {
  slots: ClipTimelineSlot[];
  totalDuration: number;
} {
  let cursor = 0;
  const slots: ClipTimelineSlot[] = clips.map((clip) => {
    const raw = Math.max(0.1, clip.trimEnd - clip.trimStart);
    const eff = +(raw / Math.max(0.5, Math.min(2.0, clip.speed))).toFixed(3);
    const start = +cursor.toFixed(3);
    const end = +(cursor + eff).toFixed(3);
    cursor = end;
    return { clip, timelineStart: start, timelineEnd: end, effectiveDuration: eff };
  });
  return { slots, totalDuration: +cursor.toFixed(3) };
}

export const DEFAULT_SETTINGS: AppSettings = {
  asr: {
    activeProvider: "dashscope",
    dashscope: {
      apiKey: "",
      model: "paraformer-realtime-v2",
      endpoint: "wss://dashscope.aliyuncs.com/api-ws/v1/inference/",
    },
    volcengine: {
      authMode: "apikey",
      apiKey: "",
      appId: "",
      accessToken: "",
      resourceId: "volc.bigasr.auc_turbo",
      endpoint: "https://openspeech.bytedance.com/api/v3/auc/bigmodel/recognize/flash",
    },
  },
  recordingsDir: "",
  defaultExportDir: "",
};

interface HistorySnapshot {
  clips: TimelineClip[];
  subtitles: SubtitleItem[];
}

interface AppState {
  mode: WorkspaceMode;
  leftTab: EditorLeftTab;
  settings: AppSettings;
  settingsModalOpen: boolean;
  exportModalOpen: boolean;

  // 统一素材库（本地导入 + ClipDesk 录屏完全解耦并存）
  mediaBin: MediaAsset[];
  clips: TimelineClip[];
  selectedClipId: string | null;
  playhead: number;
  seekNonce: number;
  isPlaying: boolean;

  // 草稿自动保存管理（方案 B）
  drafts: DraftRecord[];
  activeDraftId: string;
  draftsHydrated: boolean;
  draftSaveState: "idle" | "saving" | "saved";
  draftRevision: number;

  // 云端自动字幕
  subtitles: SubtitleItem[];
  subtitleStyle: SubtitleStyleKey;
  subtitleFontSize: SubtitleFontSize;
  subtitleBottomPos: SubtitleBottomPos;
  asrLoading: boolean;
  asrProgressText: string;
  asrProgressPct: number;

  // 画中画后期配置
  pip: PipConfig;

  // 撤销 / 重做历史栈
  undoStack: HistorySnapshot[];
  redoStack: HistorySnapshot[];

  // 全局 Toast
  toastMessage: string | null;

  // Actions
  setMode: (mode: WorkspaceMode) => void;
  setLeftTab: (tab: EditorLeftTab) => void;
  setSettings: (s: AppSettings) => void;
  setSettingsModalOpen: (open: boolean) => void;
  setExportModalOpen: (open: boolean) => void;

  addImportedMedia: (reg: RegisteredMedia, autoAppend?: boolean) => void;
  addRecordedMedia: (reg: RegisteredRecording, autoAppend?: boolean) => void;
  appendAssetToTimeline: (assetId: string) => void;
  renameAssetInBin: (assetId: string, name: string) => void;
  removeAssetFromBin: (assetId: string, alsoRemoveFromTimeline?: boolean) => void;

  setPlayhead: (sec: number, userSeek?: boolean) => void;
  setIsPlaying: (playing: boolean) => void;
  selectClip: (id: string | null) => void;
  splitAtPlayhead: () => boolean;
  deleteSelectedClip: () => DeleteClipResult | null;
  updateClipProps: (id: string, patch: Partial<Pick<TimelineClip, "trimStart" | "trimEnd" | "speed" | "volume">>) => void;
  moveClip: (id: string, dir: -1 | 1) => void;
  undo: () => void;
  redo: () => void;

  setSubtitles: (items: SubtitleItem[]) => void;
  updateSubtitleText: (id: string, text: string) => void;
  deleteSubtitle: (id: string) => void;
  addSubtitleAtPlayhead: () => void;
  setSubtitleStyle: (style: SubtitleStyleKey) => void;
  setSubtitleFontSize: (size: SubtitleFontSize) => void;
  setSubtitleBottomPos: (pos: SubtitleBottomPos) => void;
  setAsrLoading: (loading: boolean, pct?: number, text?: string) => void;

  // 草稿管理动作
  hydrateDrafts: (store: DraftsStore) => void;
  createNewDraft: (name?: string) => void;
  switchDraft: (draftId: string) => void;
  renameDraft: (draftId: string, name: string) => void;
  deleteDraft: (draftId: string) => void;
  setDraftSaveState: (state: "idle" | "saving" | "saved") => void;
  buildDraftsStoreSnapshot: () => DraftsStore;

  updatePip: (patch: Partial<PipConfig>) => void;
  showToast: (msg: string) => void;
}

function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

const ASSET_NAMES_KEY = "clipdesk_asset_names_v1";

function loadCustomAssetNames(): Record<string, string> {
  try {
    if (typeof localStorage === "undefined") return {};
    const raw = localStorage.getItem(ASSET_NAMES_KEY);
    return raw ? (JSON.parse(raw) as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function persistCustomAssetName(videoPath: string, name: string | null) {
  try {
    if (typeof localStorage === "undefined") return;
    const map = loadCustomAssetNames();
    if (name && name.trim()) {
      map[videoPath] = name.trim();
    } else {
      delete map[videoPath];
    }
    localStorage.setItem(ASSET_NAMES_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

/** 从录屏目录/会话 ID（rec_YYYYMMDD_HHMMSS）解析真实录制时间戳 */
function parseRecordingTimestamp(sessionId?: string, videoPath?: string): number | null {
  const candidates = [sessionId ?? "", videoPath ?? ""];
  for (const text of candidates) {
    const m = text.match(/rec_(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})/);
    if (m) {
      const [, y, mo, d, h, mi, s] = m;
      const dt = new Date(
        Number(y),
        Number(mo) - 1,
        Number(d),
        Number(h),
        Number(mi),
        Number(s),
      );
      if (!Number.isNaN(dt.getTime())) return dt.getTime();
    }
  }
  return null;
}

/** 去掉冗余 ClipDesk_ 前缀，生成清晰易读的默认录屏标题（HH:MM:SS 录屏） */
function formatRecordingTitle(ts: number): string {
  const dt = new Date(ts);
  const hh = String(dt.getHours()).padStart(2, "0");
  const mm = String(dt.getMinutes()).padStart(2, "0");
  const ss = String(dt.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss} 录屏`;
}

const DEFAULT_PIP: PipConfig = {
  enabled: true,
  shape: "rounded",
  corner: "br",
  scale: 0.22,
};

function makeEmptyDraft(name = "未命名草稿"): DraftRecord {
  return {
    id: makeId("draft"),
    name,
    updatedAt: Date.now(),
    clips: [],
    subtitles: [],
    subtitleStyle: "matte",
    subtitleFontSize: "md",
    subtitleBottomPos: "md",
    pip: { ...DEFAULT_PIP },
  };
}

const initialDraft = makeEmptyDraft("未命名草稿");

let toastTimer: ReturnType<typeof setTimeout> | null = null;

export const useAppStore = create<AppState>((set, get) => ({
  mode: "edit",
  leftTab: "media",
  settings: DEFAULT_SETTINGS,
  settingsModalOpen: false,
  exportModalOpen: false,

  mediaBin: [],
  clips: [],
  selectedClipId: null,
  playhead: 0,
  seekNonce: 0,
  isPlaying: false,

  drafts: [initialDraft],
  activeDraftId: initialDraft.id,
  draftsHydrated: false,
  draftSaveState: "idle",
  draftRevision: 0,

  subtitles: [],
  subtitleStyle: "matte",
  subtitleFontSize: "md",
  subtitleBottomPos: "md",
  asrLoading: false,
  asrProgressText: "",
  asrProgressPct: 0,

  pip: { ...DEFAULT_PIP },

  undoStack: [],
  redoStack: [],
  toastMessage: null,

  setMode: (mode) => set({ mode, isPlaying: false }),
  setLeftTab: (leftTab) => set({ leftTab }),
  setSettings: (settings) => set({ settings }),
  setSettingsModalOpen: (settingsModalOpen) => set({ settingsModalOpen }),
  setExportModalOpen: (exportModalOpen) => set({ exportModalOpen, isPlaying: false }),

  addImportedMedia: (reg, autoAppend = true) => {
    const existing = get().mediaBin.find((a) => a.videoPath === reg.metadata.path);
    if (existing) {
      if (autoAppend) get().appendAssetToTimeline(existing.id);
      return;
    }
    const customNames = loadCustomAssetNames();
    const asset: MediaAsset = {
      id: makeId("asset"),
      name: customNames[reg.metadata.path] || reg.metadata.fileName,
      kind: "local",
      videoPath: reg.metadata.path,
      streamUrl: reg.streamUrl,
      duration: Math.max(0.5, reg.metadata.duration),
      width: reg.metadata.width,
      height: reg.metadata.height,
      fps: reg.metadata.fps,
      hasAudio: reg.metadata.hasAudio,
      markers: [],
      createdAt: Date.now(),
    };
    set((st) => ({ mediaBin: [asset, ...st.mediaBin] }));
    if (autoAppend) {
      get().appendAssetToTimeline(asset.id);
    }
  },

  addRecordedMedia: (reg, autoAppend = true) => {
    const existing = get().mediaBin.find((a) => a.videoPath === reg.screen.metadata.path);
    if (existing) {
      if (autoAppend) get().appendAssetToTimeline(existing.id);
      return;
    }
    const recordedTs =
      parseRecordingTimestamp(reg.bundle.sessionId, reg.screen.metadata.path) ??
      Date.now();
    const customNames = loadCustomAssetNames();
    const displayName =
      customNames[reg.screen.metadata.path] || formatRecordingTitle(recordedTs);
    const asset: MediaAsset = {
      id: makeId("rec"),
      name: displayName,
      kind: "recorded",
      videoPath: reg.screen.metadata.path,
      streamUrl: reg.screen.streamUrl,
      cameraPath: reg.bundle.cameraPath ?? null,
      cameraStreamUrl: reg.cameraStreamUrl ?? null,
      micPath: reg.bundle.micPath ?? null,
      micStreamUrl: reg.micStreamUrl ?? null,
      sysAudioPath: reg.bundle.sysAudioPath ?? null,
      sysAudioStreamUrl: reg.sysAudioStreamUrl ?? null,
      duration: Math.max(0.5, reg.screen.metadata.duration || reg.bundle.duration),
      width: reg.screen.metadata.width,
      height: reg.screen.metadata.height,
      fps: reg.screen.metadata.fps,
      hasAudio: Boolean(reg.bundle.micPath || reg.bundle.sysAudioPath || reg.screen.metadata.hasAudio),
      markers: reg.bundle.markers ?? [],
      createdAt: recordedTs,
    };
    set((st) => ({ mediaBin: [asset, ...st.mediaBin] }));
    if (autoAppend) {
      get().appendAssetToTimeline(asset.id);
    }
  },

  appendAssetToTimeline: (assetId) => {
    const st = get();
    const asset = st.mediaBin.find((a) => a.id === assetId);
    if (!asset) return;
    const clip: TimelineClip = {
      id: makeId("clip"),
      assetId: asset.id,
      name: asset.name,
      kind: asset.kind,
      videoPath: asset.videoPath,
      streamUrl: asset.streamUrl,
      cameraPath: asset.cameraPath,
      cameraStreamUrl: asset.cameraStreamUrl,
      micPath: asset.micPath,
      micStreamUrl: asset.micStreamUrl,
      sysAudioPath: asset.sysAudioPath,
      sysAudioStreamUrl: asset.sysAudioStreamUrl,
      hasAudio: asset.hasAudio,
      sourceDuration: asset.duration,
      trimStart: 0,
      trimEnd: asset.duration,
      speed: 1.0,
      volume: 1.0,
    };
    // 若草稿仍为默认未命名且是第一段加入的素材，自动以视频文件名命名草稿
    const activeD = st.drafts.find((d) => d.id === st.activeDraftId);
    const shouldAutoRename =
      st.clips.length === 0 &&
      activeD &&
      activeD.name.startsWith("未命名草稿");
    const nextDrafts = shouldAutoRename
      ? st.drafts.map((d) =>
          d.id === st.activeDraftId
            ? { ...d, name: asset.name.replace(/\.[^.]+$/, ""), updatedAt: Date.now() }
            : d,
        )
      : st.drafts;

    set({
      undoStack: [...st.undoStack.slice(-24), { clips: st.clips, subtitles: st.subtitles }],
      redoStack: [],
      clips: [...st.clips, clip],
      selectedClipId: clip.id,
      seekNonce: st.clips.length === 0 ? st.seekNonce + 1 : st.seekNonce,
      drafts: nextDrafts,
      draftRevision: st.draftRevision + 1,
    });
  },

  renameAssetInBin: (assetId, name) => {
    const clean = name.trim();
    if (!clean) return;
    const target = get().mediaBin.find((a) => a.id === assetId);
    if (!target) return;
    persistCustomAssetName(target.videoPath, clean);
    set((st) => ({
      mediaBin: st.mediaBin.map((a) =>
        a.id === assetId ? { ...a, name: clean } : a,
      ),
      clips: st.clips.map((c) =>
        c.videoPath === target.videoPath ? { ...c, name: clean } : c,
      ),
      draftRevision: st.draftRevision + 1,
    }));
  },

  removeAssetFromBin: (assetId, alsoRemoveFromTimeline = false) =>
    set((st) => {
      const target = st.mediaBin.find((a) => a.id === assetId);
      if (target && alsoRemoveFromTimeline) {
        persistCustomAssetName(target.videoPath, null);
      }
      const nextBin = st.mediaBin.filter((a) => a.id !== assetId);
      if (!alsoRemoveFromTimeline || !target) {
        return { mediaBin: nextBin };
      }
      const nextClips = st.clips.filter((c) => c.videoPath !== target.videoPath);
      const nextDrafts = st.drafts.map((d) => ({
        ...d,
        clips: d.clips.filter((c) => c.videoPath !== target.videoPath),
      }));
      const { totalDuration } = computeTimelineSlots(nextClips);
      return {
        mediaBin: nextBin,
        clips: nextClips,
        drafts: nextDrafts,
        selectedClipId: nextClips[0]?.id ?? null,
        playhead: Math.min(st.playhead, totalDuration),
        seekNonce: st.seekNonce + 1,
        isPlaying: false,
        draftRevision: st.draftRevision + 1,
      };
    }),

  setPlayhead: (sec, userSeek = true) => {
    const { totalDuration } = computeTimelineSlots(get().clips);
    const clamped = Math.max(0, Math.min(totalDuration, sec));
    set((st) => ({
      playhead: clamped,
      seekNonce: userSeek ? st.seekNonce + 1 : st.seekNonce,
    }));
  },

  setIsPlaying: (isPlaying) => set({ isPlaying }),
  selectClip: (selectedClipId) => set({ selectedClipId }),

  splitAtPlayhead: () => {
    const st = get();
    const { slots } = computeTimelineSlots(st.clips);
    const hitIdx = slots.findIndex(
      (s) => st.playhead > s.timelineStart + 0.25 && st.playhead < s.timelineEnd - 0.25,
    );
    if (hitIdx === -1) return false;

    const slot = slots[hitIdx];
    const offsetInClip = (st.playhead - slot.timelineStart) * slot.clip.speed;
    const splitPoint = +(slot.clip.trimStart + offsetInClip).toFixed(3);
    if (splitPoint <= slot.clip.trimStart + 0.1 || splitPoint >= slot.clip.trimEnd - 0.1) {
      return false;
    }

    const left: TimelineClip = {
      ...slot.clip,
      id: makeId("clip"),
      trimEnd: splitPoint,
    };
    const right: TimelineClip = {
      ...slot.clip,
      id: makeId("clip"),
      trimStart: splitPoint,
    };

    const nextClips = [...st.clips];
    nextClips.splice(hitIdx, 1, left, right);
    set({
      undoStack: [...st.undoStack.slice(-24), { clips: st.clips, subtitles: st.subtitles }],
      redoStack: [],
      clips: nextClips,
      selectedClipId: right.id,
      draftRevision: st.draftRevision + 1,
    });
    return true;
  },

  deleteSelectedClip: () => {
    const st = get();
    if (!st.selectedClipId) return null;
    const { slots } = computeTimelineSlots(st.clips);
    const delIdx = slots.findIndex((s) => s.clip.id === st.selectedClipId);
    if (delIdx === -1) return null;

    const delSlot = slots[delIdx];
    const nextClips = st.clips.filter((c) => c.id !== st.selectedClipId);
    const { totalDuration } = computeTimelineSlots(nextClips);
    // 磁吸联动更新字幕轨：移除被删片段区间内的字幕，并将后续字幕整体前移
    const { nextSubtitles, removedCount } = rippleDeleteSubtitles(
      st.subtitles,
      delSlot.timelineStart,
      delSlot.timelineEnd,
    );
    const nextSelectedId =
      nextClips[Math.min(delIdx, nextClips.length - 1)]?.id ?? null;
    // 将播放头定位到删除接合处，并递增 seekNonce 强制主播放器刷新画面
    const nextPlayhead =
      totalDuration <= 0
        ? 0
        : delSlot.timelineStart >= totalDuration - 0.05
          ? 0
          : Math.max(0, Math.min(delSlot.timelineStart, totalDuration));

    set({
      undoStack: [...st.undoStack.slice(-24), { clips: st.clips, subtitles: st.subtitles }],
      redoStack: [],
      clips: nextClips,
      subtitles: nextSubtitles,
      selectedClipId: nextSelectedId,
      playhead: nextPlayhead,
      seekNonce: st.seekNonce + 1,
      isPlaying: false,
      draftRevision: st.draftRevision + 1,
    });

    return {
      clipName: delSlot.clip.name,
      deletedDuration: delSlot.effectiveDuration,
      removedSubCount: removedCount,
    };
  },

  updateClipProps: (id, patch) => {
    const st = get();
    const trimChanged = patch.trimStart !== undefined || patch.trimEnd !== undefined;
    const nextClips = st.clips.map((c) => {
      if (c.id !== id) return c;
      const merged = { ...c, ...patch };
      merged.trimStart = Math.max(0, Math.min(merged.trimStart, merged.trimEnd - 0.2));
      merged.trimEnd = Math.min(merged.sourceDuration, Math.max(merged.trimEnd, merged.trimStart + 0.2));
      merged.speed = Math.max(0.5, Math.min(2.0, merged.speed));
      merged.volume = Math.max(0, Math.min(2.0, merged.volume));
      return merged;
    });
    const { totalDuration } = computeTimelineSlots(nextClips);
    set({
      undoStack: [...st.undoStack.slice(-24), { clips: st.clips, subtitles: st.subtitles }],
      redoStack: [],
      clips: nextClips,
      playhead: Math.min(st.playhead, totalDuration),
      seekNonce: trimChanged ? st.seekNonce + 1 : st.seekNonce,
      draftRevision: st.draftRevision + 1,
    });
  },

  moveClip: (id, dir) => {
    const st = get();
    const idx = st.clips.findIndex((c) => c.id === id);
    const target = idx + dir;
    if (idx === -1 || target < 0 || target >= st.clips.length) return;
    const next = [...st.clips];
    const [item] = next.splice(idx, 1);
    next.splice(target, 0, item);
    set({
      undoStack: [...st.undoStack.slice(-24), { clips: st.clips, subtitles: st.subtitles }],
      redoStack: [],
      clips: next,
      isPlaying: false,
      seekNonce: st.seekNonce + 1,
      draftRevision: st.draftRevision + 1,
    });
  },

  undo: () => {
    const st = get();
    if (st.undoStack.length === 0) return;
    const prev = st.undoStack[st.undoStack.length - 1];
    const { totalDuration } = computeTimelineSlots(prev.clips);
    set({
      undoStack: st.undoStack.slice(0, -1),
      redoStack: [...st.redoStack.slice(-24), { clips: st.clips, subtitles: st.subtitles }],
      clips: prev.clips,
      subtitles: prev.subtitles,
      selectedClipId: prev.clips[0]?.id ?? null,
      playhead: Math.min(st.playhead, totalDuration),
      seekNonce: st.seekNonce + 1,
      isPlaying: false,
      draftRevision: st.draftRevision + 1,
    });
  },

  redo: () => {
    const st = get();
    if (st.redoStack.length === 0) return;
    const next = st.redoStack[st.redoStack.length - 1];
    const { totalDuration } = computeTimelineSlots(next.clips);
    set({
      redoStack: st.redoStack.slice(0, -1),
      undoStack: [...st.undoStack.slice(-24), { clips: st.clips, subtitles: st.subtitles }],
      clips: next.clips,
      subtitles: next.subtitles,
      selectedClipId: next.clips[0]?.id ?? null,
      playhead: Math.min(st.playhead, totalDuration),
      seekNonce: st.seekNonce + 1,
      isPlaying: false,
      draftRevision: st.draftRevision + 1,
    });
  },

  setSubtitles: (subtitles) => {
    const st = get();
    set({
      undoStack: [...st.undoStack.slice(-24), { clips: st.clips, subtitles: st.subtitles }],
      redoStack: [],
      subtitles,
      draftRevision: st.draftRevision + 1,
    });
  },

  updateSubtitleText: (id, text) =>
    set((st) => ({
      subtitles: st.subtitles.map((s) => (s.id === id ? { ...s, text } : s)),
      draftRevision: st.draftRevision + 1,
    })),

  deleteSubtitle: (id) =>
    set((st) => ({
      undoStack: [...st.undoStack.slice(-24), { clips: st.clips, subtitles: st.subtitles }],
      redoStack: [],
      subtitles: st.subtitles.filter((s) => s.id !== id),
      draftRevision: st.draftRevision + 1,
    })),

  addSubtitleAtPlayhead: () => {
    const st = get();
    const { totalDuration } = computeTimelineSlots(st.clips);
    if (totalDuration <= 0) return;
    const start = +Math.min(st.playhead, Math.max(0, totalDuration - 0.5)).toFixed(2);
    const end = +Math.min(totalDuration, start + 2.5).toFixed(2);
    const next = [
      ...st.subtitles,
      { id: makeId("sub"), start, end, text: "双击修改字幕文本" },
    ].sort((a, b) => a.start - b.start);
    set({
      undoStack: [...st.undoStack.slice(-24), { clips: st.clips, subtitles: st.subtitles }],
      redoStack: [],
      subtitles: next,
      draftRevision: st.draftRevision + 1,
    });
  },

  setSubtitleStyle: (subtitleStyle) =>
    set((st) => ({ subtitleStyle, draftRevision: st.draftRevision + 1 })),
  setSubtitleFontSize: (subtitleFontSize) =>
    set((st) => ({ subtitleFontSize, draftRevision: st.draftRevision + 1 })),
  setSubtitleBottomPos: (subtitleBottomPos) =>
    set((st) => ({ subtitleBottomPos, draftRevision: st.draftRevision + 1 })),
  setAsrLoading: (asrLoading, pct = 0, text = "") =>
    set({ asrLoading, asrProgressPct: pct, asrProgressText: text }),

  hydrateDrafts: (store) => {
    if (!store.drafts || store.drafts.length === 0) {
      set({ draftsHydrated: true });
      return;
    }
    const target =
      store.drafts.find((d) => d.id === store.activeDraftId) ?? store.drafts[0];
    set((st) => ({
      drafts: store.drafts,
      activeDraftId: target.id,
      clips: target.clips ?? [],
      selectedClipId: target.clips?.[0]?.id ?? null,
      subtitles: target.subtitles ?? [],
      subtitleStyle: (target.subtitleStyle as SubtitleStyleKey) || "matte",
      subtitleFontSize: (target.subtitleFontSize as SubtitleFontSize) || "md",
      subtitleBottomPos: (target.subtitleBottomPos as SubtitleBottomPos) || "md",
      pip: target.pip ?? { ...DEFAULT_PIP },
      playhead: 0,
      seekNonce: st.seekNonce + 1,
      isPlaying: false,
      undoStack: [],
      redoStack: [],
      draftsHydrated: true,
      draftSaveState: "saved",
    }));
  },

  buildDraftsStoreSnapshot: () => {
    const st = get();
    const now = Date.now();
    const updatedDrafts = st.drafts.map((d) =>
      d.id === st.activeDraftId
        ? {
            ...d,
            updatedAt: now,
            clips: st.clips,
            subtitles: st.subtitles,
            subtitleStyle: st.subtitleStyle,
            subtitleFontSize: st.subtitleFontSize,
            subtitleBottomPos: st.subtitleBottomPos,
            pip: st.pip,
          }
        : d,
    );
    return {
      activeDraftId: st.activeDraftId,
      drafts: updatedDrafts,
    };
  },

  createNewDraft: (name) => {
    const st = get();
    const snap = st.buildDraftsStoreSnapshot();
    const nextDraft = makeEmptyDraft(name || `未命名草稿 ${snap.drafts.length + 1}`);
    set({
      drafts: [nextDraft, ...snap.drafts],
      activeDraftId: nextDraft.id,
      clips: [],
      selectedClipId: null,
      subtitles: [],
      subtitleStyle: "matte",
      subtitleFontSize: "md",
      subtitleBottomPos: "md",
      pip: { ...DEFAULT_PIP },
      playhead: 0,
      seekNonce: st.seekNonce + 1,
      isPlaying: false,
      undoStack: [],
      redoStack: [],
      draftRevision: st.draftRevision + 1,
    });
  },

  switchDraft: (draftId) => {
    const st = get();
    if (draftId === st.activeDraftId) return;
    const snap = st.buildDraftsStoreSnapshot();
    const target = snap.drafts.find((d) => d.id === draftId);
    if (!target) return;
    set({
      drafts: snap.drafts,
      activeDraftId: target.id,
      clips: target.clips ?? [],
      selectedClipId: target.clips?.[0]?.id ?? null,
      subtitles: target.subtitles ?? [],
      subtitleStyle: (target.subtitleStyle as SubtitleStyleKey) || "matte",
      subtitleFontSize: (target.subtitleFontSize as SubtitleFontSize) || "md",
      subtitleBottomPos: (target.subtitleBottomPos as SubtitleBottomPos) || "md",
      pip: target.pip ?? { ...DEFAULT_PIP },
      playhead: 0,
      seekNonce: st.seekNonce + 1,
      isPlaying: false,
      undoStack: [],
      redoStack: [],
      draftRevision: st.draftRevision + 1,
    });
  },

  renameDraft: (draftId, name) => {
    const clean = name.trim();
    if (!clean) return;
    set((st) => ({
      drafts: st.drafts.map((d) =>
        d.id === draftId ? { ...d, name: clean, updatedAt: Date.now() } : d,
      ),
      draftRevision: st.draftRevision + 1,
    }));
  },

  deleteDraft: (draftId) => {
    const st = get();
    const remaining = st.drafts.filter((d) => d.id !== draftId);
    if (remaining.length === 0) {
      const fresh = makeEmptyDraft("未命名草稿");
      set({
        drafts: [fresh],
        activeDraftId: fresh.id,
        clips: [],
        selectedClipId: null,
        subtitles: [],
        subtitleStyle: "matte",
        subtitleFontSize: "md",
        subtitleBottomPos: "md",
        pip: { ...DEFAULT_PIP },
        playhead: 0,
        seekNonce: st.seekNonce + 1,
        isPlaying: false,
        draftRevision: st.draftRevision + 1,
      });
      return;
    }
    if (draftId === st.activeDraftId) {
      const next = remaining[0];
      set({
        drafts: remaining,
        activeDraftId: next.id,
        clips: next.clips ?? [],
        selectedClipId: next.clips?.[0]?.id ?? null,
        subtitles: next.subtitles ?? [],
        subtitleStyle: (next.subtitleStyle as SubtitleStyleKey) || "matte",
        subtitleFontSize: (next.subtitleFontSize as SubtitleFontSize) || "md",
        subtitleBottomPos: (next.subtitleBottomPos as SubtitleBottomPos) || "md",
        pip: next.pip ?? { ...DEFAULT_PIP },
        playhead: 0,
        seekNonce: st.seekNonce + 1,
        isPlaying: false,
        draftRevision: st.draftRevision + 1,
      });
    } else {
      set({
        drafts: remaining,
        draftRevision: st.draftRevision + 1,
      });
    }
  },

  setDraftSaveState: (draftSaveState) => set({ draftSaveState }),

  updatePip: (patch) =>
    set((st) => ({
      pip: { ...st.pip, ...patch },
      draftRevision: st.draftRevision + 1,
    })),

  showToast: (msg) => {
    if (toastTimer) clearTimeout(toastTimer);
    set({ toastMessage: msg });
    toastTimer = setTimeout(() => set({ toastMessage: null }), 2800);
  },
}));

export function isAsrConfigured(settings: AppSettings): boolean {
  const { asr } = settings;
  if (asr.activeProvider === "dashscope") {
    return asr.dashscope.apiKey.trim().length > 0;
  }
  if (asr.volcengine.authMode === "token") {
    return (
      asr.volcengine.appId.trim().length > 0 &&
      asr.volcengine.accessToken.trim().length > 0
    );
  }
  return asr.volcengine.apiKey.trim().length > 0;
}
