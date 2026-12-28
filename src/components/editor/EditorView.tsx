import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Cloud,
  Download,
  FileText,
  Film,
  FolderOpen,
  FolderPlus,
  Loader2,
  Pause,
  Pencil,
  Play,
  Plus,
  Radio,
  Redo2,
  Scissors,
  Sliders,
  Sparkles,
  Trash2,
  Undo2,
  Video,
} from "lucide-react";
import {
  importLocalMedia,
  isTauriEnv,
  onAsrProgress,
  pickLocalVideoFiles,
  pickSaveSrtPath,
  revealInFinder,
  saveSrtFile,
  transcribeTimelineAsr,
  trashMediaOnDisk,
} from "../../services/tauri";
import {
  computeTimelineSlots,
  isAsrConfigured,
  useAppStore,
} from "../../stores/appStore";
import type {
  MediaAsset,
  SubtitleBottomPos,
  SubtitleFontSize,
  SubtitleStyleKey,
} from "../../types";

function fmtTime(sec: number): string {
  const s = Math.max(0, sec);
  const m = String(Math.floor(s / 60)).padStart(2, "0");
  const rem = String(Math.floor(s % 60)).padStart(2, "0");
  const d = Math.floor((s % 1) * 10);
  return `${m}:${rem}.${d}`;
}

function fmtShortClock(ts: number): string {
  const dt = new Date(ts);
  const hh = String(dt.getHours()).padStart(2, "0");
  const mm = String(dt.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

function fmtFullDateTime(ts: number): string {
  const dt = new Date(ts);
  const mo = String(dt.getMonth() + 1).padStart(2, "0");
  const da = String(dt.getDate()).padStart(2, "0");
  const hh = String(dt.getHours()).padStart(2, "0");
  const mm = String(dt.getMinutes()).padStart(2, "0");
  const ss = String(dt.getSeconds()).padStart(2, "0");
  return `${dt.getFullYear()}-${mo}-${da} ${hh}:${mm}:${ss}`;
}

function getDayGroupLabel(ts: number): string {
  const dt = new Date(ts);
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const targetStart = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate()).getTime();
  const diffDays = Math.round((todayStart - targetStart) / 86400000);
  const mo = String(dt.getMonth() + 1).padStart(2, "0");
  const da = String(dt.getDate()).padStart(2, "0");
  if (diffDays === 0) return `今天 · ${mo}-${da}`;
  if (diffDays === 1) return `昨天 · ${mo}-${da}`;
  return `${dt.getFullYear()}-${mo}-${da}`;
}

interface SubPresetMeta {
  id: SubtitleStyleKey;
  name: string;
  tag: string;
  fullBar?: boolean;
  style: React.CSSProperties;
}

const SUB_PRESETS_LIST: SubPresetMeta[] = [
  {
    id: "matte",
    name: "极简磨砂",
    tag: "常用",
    style: {
      background: "rgba(12, 15, 22, 0.84)",
      border: "1px solid rgba(255, 255, 255, 0.14)",
      color: "#f1f5f9",
      fontWeight: 500,
      borderRadius: 6,
      padding: "4px 12px",
    },
  },
  {
    id: "douyin",
    name: "抖音黄字",
    tag: "常用",
    style: {
      color: "#fcd34d",
      fontWeight: 800,
      textShadow:
        "0 2px 6px rgba(0,0,0,0.95), -1.5px -1.5px 0 #000, 1.5px -1.5px 0 #000, -1.5px 1.5px 0 #000, 1.5px 1.5px 0 #000",
      padding: "2px 6px",
    },
  },
  {
    id: "cinema",
    name: "电影白字",
    tag: "常用",
    style: {
      color: "#ffffff",
      fontWeight: 600,
      letterSpacing: "0.08em",
      textShadow: "0 2px 6px rgba(0,0,0,0.95)",
      padding: "2px 6px",
    },
  },
  {
    id: "variety",
    name: "综艺蓝边",
    tag: "轻快",
    style: {
      color: "#ffffff",
      fontWeight: 800,
      textShadow:
        "0 2px 5px #0f172a, -1.5px -1.5px 0 #0284c7, 1.5px -1.5px 0 #0284c7, -1.5px 1.5px 0 #0284c7, 1.5px 1.5px 0 #0284c7",
      padding: "2px 6px",
    },
  },
  {
    id: "yellowpill",
    name: "高亮黄条",
    tag: "强调",
    style: {
      background: "#facc15",
      color: "#0f172a",
      fontWeight: 800,
      borderRadius: 6,
      padding: "4px 12px",
    },
  },
  {
    id: "cyber",
    name: "青蓝科技",
    tag: "教程",
    style: {
      background: "rgba(14, 116, 144, 0.36)",
      border: "1px solid rgba(56, 189, 248, 0.58)",
      color: "#e0f2fe",
      fontWeight: 600,
      textShadow: "0 1px 3px rgba(0,0,0,0.8)",
      borderRadius: 8,
      padding: "4px 12px",
    },
  },
  {
    id: "warm",
    name: "暖橙活力",
    tag: "Vlog",
    style: {
      color: "#fffbeb",
      fontWeight: 700,
      textShadow:
        "0 2px 4px #451a03, -1.5px -1.5px 0 #b45309, 1.5px -1.5px 0 #b45309, -1.5px 1.5px 0 #b45309, 1.5px 1.5px 0 #b45309",
      padding: "2px 6px",
    },
  },
  {
    id: "clean",
    name: "极简无底",
    tag: "纯净",
    style: {
      color: "#f8fafc",
      fontWeight: 400,
      textShadow: "0 1px 3px rgba(0,0,0,0.9)",
      padding: "2px 6px",
    },
  },
  {
    id: "letterbox",
    name: "通栏黑带",
    tag: "正式",
    fullBar: true,
    style: {
      background: "rgba(6, 8, 14, 0.84)",
      border: "1px solid rgba(255, 255, 255, 0.1)",
      color: "#f8fafc",
      fontWeight: 500,
      borderRadius: 4,
      padding: "5px 24px",
    },
  },
];

const SUB_PRESET_MAP: Record<SubtitleStyleKey, SubPresetMeta> = Object.fromEntries(
  SUB_PRESETS_LIST.map((p) => [p.id, p]),
) as Record<SubtitleStyleKey, SubPresetMeta>;

export function EditorView() {
  const leftTab = useAppStore((s) => s.leftTab);
  const setLeftTab = useAppStore((s) => s.setLeftTab);
  const setMode = useAppStore((s) => s.setMode);
  const settings = useAppStore((s) => s.settings);
  const setSettingsModalOpen = useAppStore((s) => s.setSettingsModalOpen);

  const mediaBin = useAppStore((s) => s.mediaBin);
  const clips = useAppStore((s) => s.clips);
  const selectedClipId = useAppStore((s) => s.selectedClipId);
  const playhead = useAppStore((s) => s.playhead);
  const seekNonce = useAppStore((s) => s.seekNonce);
  const isPlaying = useAppStore((s) => s.isPlaying);

  const subtitles = useAppStore((s) => s.subtitles);
  const subtitleStyle = useAppStore((s) => s.subtitleStyle);
  const subtitleFontSize = useAppStore((s) => s.subtitleFontSize);
  const subtitleBottomPos = useAppStore((s) => s.subtitleBottomPos);
  const drafts = useAppStore((s) => s.drafts);
  const activeDraftId = useAppStore((s) => s.activeDraftId);
  const draftSaveState = useAppStore((s) => s.draftSaveState);
  const asrLoading = useAppStore((s) => s.asrLoading);
  const asrProgressPct = useAppStore((s) => s.asrProgressPct);
  const asrProgressText = useAppStore((s) => s.asrProgressText);
  const pip = useAppStore((s) => s.pip);
  const undoCount = useAppStore((s) => s.undoStack.length);
  const redoCount = useAppStore((s) => s.redoStack.length);

  const addImportedMedia = useAppStore((s) => s.addImportedMedia);
  const appendAssetToTimeline = useAppStore((s) => s.appendAssetToTimeline);
  const renameAssetInBin = useAppStore((s) => s.renameAssetInBin);
  const removeAssetFromBin = useAppStore((s) => s.removeAssetFromBin);
  const setPlayhead = useAppStore((s) => s.setPlayhead);
  const setIsPlaying = useAppStore((s) => s.setIsPlaying);
  const selectClip = useAppStore((s) => s.selectClip);
  const splitAtPlayhead = useAppStore((s) => s.splitAtPlayhead);
  const deleteSelectedClip = useAppStore((s) => s.deleteSelectedClip);
  const updateClipProps = useAppStore((s) => s.updateClipProps);
  const moveClip = useAppStore((s) => s.moveClip);
  const undo = useAppStore((s) => s.undo);
  const redo = useAppStore((s) => s.redo);

  const setSubtitles = useAppStore((s) => s.setSubtitles);
  const updateSubtitleText = useAppStore((s) => s.updateSubtitleText);
  const deleteSubtitle = useAppStore((s) => s.deleteSubtitle);
  const addSubtitleAtPlayhead = useAppStore((s) => s.addSubtitleAtPlayhead);
  const setSubtitleStyle = useAppStore((s) => s.setSubtitleStyle);
  const setSubtitleFontSize = useAppStore((s) => s.setSubtitleFontSize);
  const setSubtitleBottomPos = useAppStore((s) => s.setSubtitleBottomPos);
  const createNewDraft = useAppStore((s) => s.createNewDraft);
  const switchDraft = useAppStore((s) => s.switchDraft);
  const deleteDraft = useAppStore((s) => s.deleteDraft);
  const setAsrLoading = useAppStore((s) => s.setAsrLoading);
  const updatePip = useAppStore((s) => s.updatePip);
  const showToast = useAppStore((s) => s.showToast);

  // 方案 B 专属状态：字幕悬浮样式浮层开关 + 素材库草稿箱折叠开关 + 删除素材确认弹窗
  const [stylePopoverOpen, setStylePopoverOpen] = useState(false);
  const [draftsCollapsed, setDraftsCollapsed] = useState(false);
  const [pendingDeleteAsset, setPendingDeleteAsset] = useState<MediaAsset | null>(null);
  const [deletingDisk, setDeletingDisk] = useState(false);

  // 方案 A 素材库状态：筛选 / 排序 / 行内重命名
  const [assetFilter, setAssetFilter] = useState<"all" | "recorded" | "local">("all");
  const [assetSort, setAssetSort] = useState<"desc" | "asc">("desc");
  const [renamingAssetId, setRenamingAssetId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const camVideoRef = useRef<HTMLVideoElement | null>(null);
  const micAudioRef = useRef<HTMLAudioElement | null>(null);
  const sysAudioRef = useRef<HTMLAudioElement | null>(null);
  const playheadLineRef = useRef<HTMLDivElement | null>(null);
  const timecodeRef = useRef<HTMLDivElement | null>(null);
  const livePlayheadRef = useRef<number>(playhead);
  const [liveSubId, setLiveSubId] = useState<string | null>(null);

  const { slots, totalDuration } = useMemo(() => computeTimelineSlots(clips), [clips]);

  // 当前播放头命中的片段槽位索引
  const activeSlotIndex = useMemo(() => {
    if (slots.length === 0) return -1;
    const idx = slots.findIndex(
      (s) => playhead >= s.timelineStart && playhead < s.timelineEnd,
    );
    return idx === -1 ? slots.length - 1 : idx;
  }, [slots, playhead]);

  const activeSlot = activeSlotIndex >= 0 ? slots[activeSlotIndex] : null;
  const activeClipId = activeSlot?.clip.id ?? null;

  const selectedClip = useMemo(
    () => clips.find((c) => c.id === selectedClipId) ?? clips[0] ?? null,
    [clips, selectedClipId],
  );

  const activeSub = useMemo(() => {
    if (isPlaying && liveSubId !== null) {
      return subtitles.find((s) => s.id === liveSubId) ?? null;
    }
    return subtitles.find((s) => playhead >= s.start && playhead <= s.end) ?? null;
  }, [isPlaying, liveSubId, playhead, subtitles]);

  // 方案 A：计算真实时间顺序号（#1, #2, #3 / 最新）并按日期分组
  const mediaDisplayData = useMemo(() => {
    const chrono = [...mediaBin].sort((a, b) => a.createdAt - b.createdAt);
    const seqMap: Record<string, number> = {};
    chrono.forEach((a, i) => {
      seqMap[a.id] = i + 1;
    });
    const latestId = chrono[chrono.length - 1]?.id ?? null;

    const filtered = mediaBin
      .filter((a) => assetFilter === "all" || a.kind === assetFilter)
      .sort((a, b) =>
        assetSort === "desc" ? b.createdAt - a.createdAt : a.createdAt - b.createdAt,
      );

    const groups: { label: string; items: MediaAsset[] }[] = [];
    const groupMap = new Map<string, MediaAsset[]>();
    for (const item of filtered) {
      const label = getDayGroupLabel(item.createdAt);
      const bucket = groupMap.get(label);
      if (bucket) {
        bucket.push(item);
      } else {
        const next = [item];
        groupMap.set(label, next);
        groups.push({ label, items: next });
      }
    }

    return { groups, seqMap, latestId, filteredCount: filtered.length };
  }, [assetFilter, assetSort, mediaBin]);

  const commitAssetRename = useCallback(
    (assetId: string) => {
      const clean = renameDraft.trim();
      if (clean) {
        renameAssetInBin(assetId, clean);
        showToast(`已重命名为「${clean}」`);
      }
      setRenamingAssetId(null);
      setRenameDraft("");
    },
    [renameAssetInBin, renameDraft, showToast],
  );

  // 监听云端 ASR 进度事件
  useEffect(() => {
    if (!isTauriEnv()) return;
    let unlisten: (() => void) | null = null;
    onAsrProgress((ev) => {
      setAsrLoading(true, ev.percent, ev.message);
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, [setAsrLoading]);

  // 仅在「切换片段」或「用户主动 Seek」时定位底层 <video> 与辅助轨（播放期间绝不反向强行 Seek！）
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !activeSlot) return;

    const curTimelinePos = useAppStore.getState().playhead;
    livePlayheadRef.current = curTimelinePos;
    const targetSrcTime = Math.max(
      activeSlot.clip.trimStart,
      Math.min(
        activeSlot.clip.trimEnd,
        activeSlot.clip.trimStart +
          (curTimelinePos - activeSlot.timelineStart) * activeSlot.clip.speed,
      ),
    );

    const seekElement = (el: HTMLMediaElement, target: number) => {
      if (el.readyState >= 1) {
        if (Math.abs(el.currentTime - target) > 0.05) {
          el.currentTime = target;
        }
      } else {
        const onLoaded = () => {
          el.currentTime = target;
          if (useAppStore.getState().isPlaying) {
            el.play().catch(() => {});
          }
        };
        el.addEventListener("loadedmetadata", onLoaded, { once: true });
      }
    };

    const srcChanged = v.src !== activeSlot.clip.streamUrl;
    if (srcChanged) {
      v.src = activeSlot.clip.streamUrl;
      v.preload = "auto";
    }
    v.playbackRate = activeSlot.clip.speed;
    const hasSeparateAudio = Boolean(
      activeSlot.clip.micStreamUrl || activeSlot.clip.sysAudioStreamUrl,
    );
    v.muted = hasSeparateAudio;
    v.volume = Math.min(1, activeSlot.clip.volume);
    seekElement(v, targetSrcTime);

    const syncAuxOnSeek = (el: HTMLMediaElement | null, url?: string | null) => {
      if (!el) return;
      if (!url) {
        el.pause();
        if (el.src) el.removeAttribute("src");
        return;
      }
      if (el.src !== url) {
        el.src = url;
        el.preload = "auto";
      }
      el.playbackRate = activeSlot.clip.speed;
      el.volume = Math.min(1, activeSlot.clip.volume);
      seekElement(el, targetSrcTime);
    };

    syncAuxOnSeek(camVideoRef.current, pip.enabled ? activeSlot.clip.cameraStreamUrl : null);
    syncAuxOnSeek(micAudioRef.current, activeSlot.clip.micStreamUrl);
    syncAuxOnSeek(sysAudioRef.current, activeSlot.clip.sysAudioStreamUrl);

    if (useAppStore.getState().isPlaying && v.readyState >= 1) {
      if (v.paused) v.play().catch(() => {});
      if (pip.enabled && activeSlot.clip.cameraStreamUrl && camVideoRef.current?.paused) {
        camVideoRef.current.play().catch(() => {});
      }
      if (activeSlot.clip.micStreamUrl && micAudioRef.current?.paused) {
        micAudioRef.current.play().catch(() => {});
      }
      if (activeSlot.clip.sysAudioStreamUrl && sysAudioRef.current?.paused) {
        sysAudioRef.current.play().catch(() => {});
      }
    }
    // 故意只监听片段切换与主动 Seek，绝不监听高频 playhead
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeClipId, activeSlot?.clip.streamUrl, seekNonce, pip.enabled]);

  // 实时更新倍速与音量，不打断当前播放
  useEffect(() => {
    if (!activeSlot) return;
    const spd = activeSlot.clip.speed;
    const vol = Math.min(1, activeSlot.clip.volume);
    if (videoRef.current) {
      videoRef.current.playbackRate = spd;
      videoRef.current.volume = vol;
    }
    if (camVideoRef.current) camVideoRef.current.playbackRate = spd;
    if (micAudioRef.current) {
      micAudioRef.current.playbackRate = spd;
      micAudioRef.current.volume = vol;
    }
    if (sysAudioRef.current) {
      sysAudioRef.current.playbackRate = spd;
      sysAudioRef.current.volume = vol;
    }
  }, [activeSlot?.clip.speed, activeSlot?.clip.volume, activeSlot]);

  // 播放 / 暂停开关 + 以 <video> 原生硬件时钟作为唯一 Master Clock（零 React 60fps 全量重渲染！）
  useEffect(() => {
    const v = videoRef.current;
    if (!v || !activeSlot) return;

    if (!isPlaying) {
      v.pause();
      camVideoRef.current?.pause();
      micAudioRef.current?.pause();
      sysAudioRef.current?.pause();
      // 暂停时把精确时间同步回 store（不触发硬 Seek）
      if (Math.abs(livePlayheadRef.current - useAppStore.getState().playhead) > 0.02) {
        setPlayhead(livePlayheadRef.current, false);
      }
      return;
    }

    if (v.paused) v.play().catch(() => {});
    if (pip.enabled && activeSlot.clip.cameraStreamUrl && camVideoRef.current?.paused) {
      camVideoRef.current.play().catch(() => {});
    }
    if (activeSlot.clip.micStreamUrl && micAudioRef.current?.paused) {
      micAudioRef.current.play().catch(() => {});
    }
    if (activeSlot.clip.sysAudioStreamUrl && sysAudioRef.current?.paused) {
      sysAudioRef.current.play().catch(() => {});
    }

    let raf = 0;
    let lastSubId: string | null = null;
    let lastAuxSyncAt = performance.now();

    const tick = () => {
      const curSrcTime = v.currentTime;
      const trimStart = activeSlot.clip.trimStart;
      const trimEnd = activeSlot.clip.trimEnd;
      const speed = activeSlot.clip.speed;

      // 播放到达当前片段出点 -> 自动无缝切入下一个片段或结束归零
      if (curSrcTime >= trimEnd - 0.03 || v.ended) {
        const nextSlot = slots[activeSlotIndex + 1];
        if (nextSlot) {
          livePlayheadRef.current = nextSlot.timelineStart;
          setPlayhead(nextSlot.timelineStart, true);
        } else {
          v.pause();
          camVideoRef.current?.pause();
          micAudioRef.current?.pause();
          sysAudioRef.current?.pause();
          livePlayheadRef.current = 0;
          setIsPlaying(false);
          setPlayhead(0, true);
        }
        return;
      }

      const tl = Math.max(
        activeSlot.timelineStart,
        Math.min(
          activeSlot.timelineEnd,
          activeSlot.timelineStart + (curSrcTime - trimStart) / speed,
        ),
      );
      livePlayheadRef.current = tl;

      // 直接操作 DOM 更新红线和时间码，彻底避免 60fps React 全量重渲染
      if (playheadLineRef.current && totalDuration > 0) {
        playheadLineRef.current.style.left = `${(tl / totalDuration) * 100}%`;
      }
      if (timecodeRef.current) {
        timecodeRef.current.textContent = `${fmtTime(tl)} / ${fmtTime(totalDuration)}`;
      }

      // 仅在字幕切换瞬间触发极轻量状态更新
      const subs = useAppStore.getState().subtitles;
      const hit = subs.find((s) => tl >= s.start && tl <= s.end)?.id ?? null;
      if (hit !== lastSubId) {
        lastSubId = hit;
        setLiveSubId(hit);
      }

      // 辅助音轨/摄像头同步增加 1.5s 冷却与 0.55s 宽容阈值，杜绝频繁 Seek 造成循环播几次后声音卡顿
      const nowMs = performance.now();
      if (nowMs - lastAuxSyncAt >= 1500) {
        const gentleSync = (aux: HTMLMediaElement | null, active: boolean) => {
          if (!aux || !active || aux.readyState < 2) return;
          if (Math.abs(aux.currentTime - curSrcTime) > 0.55) {
            aux.currentTime = curSrcTime;
            lastAuxSyncAt = nowMs;
          }
        };
        gentleSync(camVideoRef.current, Boolean(pip.enabled && activeSlot.clip.cameraStreamUrl));
        gentleSync(micAudioRef.current, Boolean(activeSlot.clip.micStreamUrl));
        gentleSync(sysAudioRef.current, Boolean(activeSlot.clip.sysAudioStreamUrl));
      }

      raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [
    isPlaying,
    activeClipId,
    activeSlot,
    activeSlotIndex,
    slots,
    totalDuration,
    pip.enabled,
    setIsPlaying,
    setPlayhead,
  ]);

  // 非播放态同步 DOM 红线与时间码显示
  useEffect(() => {
    if (isPlaying) return;
    livePlayheadRef.current = playhead;
    if (playheadLineRef.current && totalDuration > 0) {
      playheadLineRef.current.style.left = `${(playhead / totalDuration) * 100}%`;
    }
    if (timecodeRef.current) {
      timecodeRef.current.textContent = `${fmtTime(playhead)} / ${fmtTime(totalDuration)}`;
    }
  }, [playhead, totalDuration, isPlaying]);

  const handleSplitNow = useCallback(() => {
    if (useAppStore.getState().isPlaying) {
      setPlayhead(livePlayheadRef.current, false);
    }
    if (splitAtPlayhead()) {
      showToast("✂️ 已在播放头位置分割片段（点击要删的片段后点「删除」或按 Delete）");
    } else {
      showToast("请先将红色播放头移至某个片段中间再分割");
    }
  }, [setPlayhead, showToast, splitAtPlayhead]);

  const handleDeleteSelectedClip = useCallback(() => {
    const res = deleteSelectedClip();
    if (!res) {
      showToast("请先在时间轴点击选中要删除的视频片段");
      return;
    }
    const subHint =
      res.removedSubCount > 0 ? `，同步移除 ${res.removedSubCount} 条字幕` : "";
    showToast(
      `🗑 已删除片段（时长 ${res.deletedDuration.toFixed(1)}s${subHint}）· ⌘Z 可撤销`,
    );
  }, [deleteSelectedClip, showToast]);

  const handleTogglePlay = useCallback(() => {
    if (clips.length === 0) return;
    const st = useAppStore.getState();
    if (!st.isPlaying && totalDuration > 0 && st.playhead >= totalDuration - 0.05) {
      setPlayhead(0, true);
    }
    setIsPlaying(!st.isPlaying);
  }, [clips.length, setIsPlaying, setPlayhead, totalDuration]);

  // 键盘快捷键（Space / ⌘B / Delete / ⌘Z / ⌘⇧Z）
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || target?.isContentEditable) return;

      if (e.code === "Space") {
        e.preventDefault();
        handleTogglePlay();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "b") {
        e.preventDefault();
        handleSplitNow();
      } else if (e.key === "Backspace" || e.key === "Delete") {
        if (useAppStore.getState().selectedClipId) {
          e.preventDefault();
          handleDeleteSelectedClip();
        }
      } else if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === "z") {
        e.preventDefault();
        redo();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        undo();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleDeleteSelectedClip, handleSplitNow, handleTogglePlay, redo, undo]);

  // 独立导入本地视频（与录屏完全解耦）
  const handleImportVideos = useCallback(async () => {
    if (!isTauriEnv()) {
      showToast("请在桌面端（npm run tauri:dev）中导入本地视频文件");
      return;
    }
    try {
      const paths = await pickLocalVideoFiles();
      if (paths.length === 0) return;
      for (const p of paths) {
        const reg = await importLocalMedia(p);
        addImportedMedia(reg, true);
      }
      showToast(`已导入 ${paths.length} 个本地视频并加入时间轴`);
    } catch (err) {
      showToast(`导入视频失败：${String(err)}`);
    }
  }, [addImportedMedia, showToast]);

  // 云端自动字幕（通义百炼 / 火山引擎）
  const handleRunCloudAsr = async () => {
    if (clips.length === 0) {
      showToast("请先导入本地视频或录制一段素材");
      return;
    }
    if (!isAsrConfigured(settings)) {
      showToast("请先配置阿里云百炼（通义）或火山引擎 API Key");
      setSettingsModalOpen(true);
      return;
    }
    setLeftTab("subtitles");
    setAsrLoading(true, 10, "正在抽取时间轴对齐音轨...");
    try {
      const result = await transcribeTimelineAsr(settings.asr, clips);
      setSubtitles(result);
      showToast(
        result.length > 0
          ? `云端识别完成：共生成 ${result.length} 条带时间戳字幕`
          : "云端未识别到有效人声，请检查视频音轨是否静音",
      );
    } catch (err) {
      showToast(`云端自动字幕失败：${String(err)}`);
    } finally {
      setAsrLoading(false, 0, "");
    }
  };

  const handleExportSrtOnly = async () => {
    if (subtitles.length === 0) return;
    try {
      const target = await pickSaveSrtPath("clipdesk_subtitles.srt");
      if (!target) return;
      await saveSrtFile(target, subtitles);
      showToast(`已导出 SRT 字幕：${target}`);
    } catch (err) {
      showToast(`导出 SRT 失败：${String(err)}`);
    }
  };

  const handleTimelineSeek = (e: React.MouseEvent<HTMLDivElement>) => {
    if (totalDuration <= 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    setPlayhead(ratio * totalDuration);
  };

  const cornerClass = {
    tl: "top-3 left-3",
    tr: "top-3 right-3",
    bl: "bottom-3 left-3",
    br: "bottom-3 right-3",
  }[pip.corner];

  const subPreset = SUB_PRESET_MAP[subtitleStyle] ?? SUB_PRESET_MAP.matte;
  const previewSubFontPx =
    subtitleFontSize === "sm" ? 13 : subtitleFontSize === "lg" ? 20 : 16;
  const previewSubBottomPx =
    subtitleBottomPos === "low" ? 14 : subtitleBottomPos === "high" ? 58 : 30;

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-[#0f1219]">
      {/* 上半部：左侧统一素材库/字幕/画中画 + 右侧主预览画布 */}
      <div className="flex-1 flex min-h-0 overflow-hidden">
        {/* 左侧 272px 固定宽度面板（细化 A1） */}
        <aside className="w-[272px] shrink-0 border-r border-white/[0.08] bg-[#13161f] flex flex-col min-h-0">
          <div className="h-9 px-2 flex items-center gap-1 border-b border-white/[0.08] text-xs shrink-0">
            <button
              onClick={() => setLeftTab("media")}
              className={`flex-1 py-1 rounded-md transition ${
                leftTab === "media" ? "matte-btn-active" : "text-slate-400 hover:bg-white/5"
              }`}
            >
              素材库
            </button>
            <button
              onClick={() => setLeftTab("subtitles")}
              className={`flex-1 py-1 rounded-md transition ${
                leftTab === "subtitles" ? "matte-btn-active" : "text-slate-400 hover:bg-white/5"
              }`}
            >
              云端字幕
            </button>
            <button
              onClick={() => setLeftTab("pip")}
              className={`flex-1 py-1 rounded-md transition ${
                leftTab === "pip" ? "matte-btn-active" : "text-slate-400 hover:bg-white/5"
              }`}
            >
              属性/画中画
            </button>
          </div>

          <div className="flex-1 overflow-y-auto thin-sb p-2.5 space-y-2.5 text-xs">
            {/* TAB 1：方案 B 统一素材库 + 顶部折叠自动保存草稿箱 */}
            {leftTab === "media" && (
              <>
                {/* 顶部自动保存草稿箱分组 */}
                <div className="rounded-lg border border-white/[0.08] bg-[#171b25] overflow-hidden">
                  <div className="h-8 px-2.5 flex items-center justify-between border-b border-white/[0.06]">
                    <button
                      onClick={() => setDraftsCollapsed((v) => !v)}
                      className="flex items-center gap-1.5 text-[11px] font-medium text-slate-200"
                    >
                      <FileText className="w-3.5 h-3.5 text-sky-400" />
                      <span>草稿箱 ({drafts.length})</span>
                      {draftsCollapsed ? (
                        <ChevronDown className="w-3 h-3 text-slate-400" />
                      ) : (
                        <ChevronUp className="w-3 h-3 text-slate-400" />
                      )}
                    </button>

                    <div className="flex items-center gap-2">
                      <span
                        className={`text-[10px] ${
                          draftSaveState === "saving"
                            ? "text-amber-300"
                            : "text-emerald-400"
                        }`}
                      >
                        {draftSaveState === "saving" ? "● 保存中" : "● 已保存"}
                      </span>
                      <button
                        onClick={() => {
                          createNewDraft();
                          showToast("已新建空白草稿（原草稿已自动保存）");
                        }}
                        className="text-[11px] text-sky-400 hover:underline font-medium"
                      >
                        + 新建
                      </button>
                    </div>
                  </div>

                  {!draftsCollapsed && (
                    <div className="p-1.5 space-y-1 max-h-36 overflow-y-auto thin-sb">
                      {drafts.map((dr) => {
                        const isCur = dr.id === activeDraftId;
                        return (
                          <div
                            key={dr.id}
                            onClick={() => switchDraft(dr.id)}
                            className={`h-10 px-2 rounded-md border flex items-center justify-between gap-1.5 cursor-pointer transition ${
                              isCur
                                ? "bg-sky-500/12 border-sky-400/40"
                                : "bg-[#1b202c] border-transparent hover:border-white/10"
                            }`}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="text-[11px] text-slate-100 truncate font-medium">
                                {dr.name}
                              </div>
                              <div className="text-[10px] text-slate-500 mono truncate">
                                {isCur
                                  ? `${clips.length} 片段 · ${subtitles.length} 字幕`
                                  : `${dr.clips.length} 片段 · ${dr.subtitles.length} 字幕`}
                              </div>
                            </div>
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                deleteDraft(dr.id);
                                showToast("已删除草稿");
                              }}
                              title="删除该草稿"
                              className="w-6 h-6 rounded hover:bg-white/10 flex items-center justify-center text-slate-500 hover:text-red-400 shrink-0"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                <button
                  onClick={handleImportVideos}
                  className="w-full h-9 rounded-lg border border-dashed border-sky-400/45 bg-sky-500/[0.06] hover:bg-sky-500/[0.12] text-sky-300 font-medium flex items-center justify-center gap-1.5 transition"
                >
                  <FolderPlus className="w-3.5 h-3.5" />
                  <span>导入本地视频 (MP4 / MOV)</span>
                </button>

                {mediaBin.length === 0 ? (
                  <div className="p-3 rounded-lg bg-[#181c26] border border-white/[0.06] text-[11px] text-slate-400 leading-relaxed space-y-1.5">
                    <div>素材库暂无视频。</div>
                    <div>
                      你可以直接<strong>点击上方按钮或拖入本地视频</strong>，也可以切到顶部「录制」新建分轨录屏。
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2">
                    {/* 方案 A：自定义哑光筛选 + 排序开关（无原生 select） */}
                    <div className="flex items-center justify-between gap-1 text-[11px]">
                      <div className="flex items-center gap-1">
                        {(
                          [
                            ["all", `全部 ${mediaBin.length}`],
                            ["recorded", "录屏"],
                            ["local", "本地"],
                          ] as const
                        ).map(([k, label]) => (
                          <button
                            key={k}
                            type="button"
                            onClick={() => setAssetFilter(k)}
                            className={`h-6 px-2 rounded-md text-[10px] transition ${
                              assetFilter === k
                                ? "matte-btn-active font-medium"
                                : "matte-btn text-slate-400"
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setAssetSort((s) => (s === "desc" ? "asc" : "desc"))
                        }
                        title="按真实录制/导入时间切换先后顺序"
                        className="h-6 px-2 rounded-md matte-btn text-[10px] mono shrink-0"
                      >
                        {assetSort === "desc" ? "最新 ↓" : "最早 ↑"}
                      </button>
                    </div>

                    {mediaDisplayData.filteredCount === 0 ? (
                      <div className="p-3 rounded-lg border border-dashed border-white/[0.08] text-center text-[11px] text-slate-500">
                        当前筛选下暂无素材
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {mediaDisplayData.groups.map((grp) => (
                          <div key={grp.label} className="space-y-1">
                            <div className="px-1 flex items-center justify-between text-[10px] text-slate-400">
                              <span className="font-medium">{grp.label}</span>
                              <span className="mono text-slate-500">{grp.items.length} 段</span>
                            </div>
                            {grp.items.map((asset) => {
                              const isLatest = asset.id === mediaDisplayData.latestId;
                              const isRenaming = renamingAssetId === asset.id;
                              return (
                                <div
                                  key={asset.id}
                                  title={`${asset.name} · ${fmtFullDateTime(asset.createdAt)} · ${asset.width}×${asset.height}（双击快速加入时间轴）`}
                                  onDoubleClick={() => {
                                    if (isRenaming) return;
                                    appendAssetToTimeline(asset.id);
                                    showToast(`已将「${asset.name}」追加到时间轴`);
                                  }}
                                  className="group relative h-[54px] px-2.5 rounded-lg border border-white/[0.07] bg-[#191d28] hover:border-sky-400/40 flex flex-col justify-center overflow-hidden transition-colors cursor-pointer"
                                >
                                  {/* 第一行：类型标签 + 完整标题 + 顺序标号/最新 */}
                                  <div className="flex items-center gap-1.5 min-w-0">
                                    <span
                                      className={`text-[10px] px-1.5 py-0.5 rounded shrink-0 ${
                                        asset.kind === "local"
                                          ? "bg-amber-500/15 text-amber-300"
                                          : "bg-sky-500/15 text-sky-300"
                                      }`}
                                    >
                                      {asset.kind === "local" ? "本地" : "录屏"}
                                    </span>
                                    {isRenaming ? (
                                      <input
                                        type="text"
                                        autoFocus
                                        value={renameDraft}
                                        onClick={(e) => e.stopPropagation()}
                                        onDoubleClick={(e) => e.stopPropagation()}
                                        onChange={(e) => setRenameDraft(e.target.value)}
                                        onKeyDown={(e) => {
                                          if (e.key === "Enter") commitAssetRename(asset.id);
                                          if (e.key === "Escape") {
                                            setRenamingAssetId(null);
                                            setRenameDraft("");
                                          }
                                        }}
                                        onBlur={() => commitAssetRename(asset.id)}
                                        className="flex-1 min-w-0 h-5 px-1.5 rounded matte-input text-[11px]"
                                      />
                                    ) : (
                                      <>
                                        <span className="text-xs font-medium text-slate-100 truncate flex-1">
                                          {asset.name}
                                        </span>
                                        <span
                                          className={`mono text-[10px] shrink-0 ${
                                            isLatest
                                              ? "text-emerald-400 font-medium"
                                              : "text-slate-500"
                                          }`}
                                        >
                                          {isLatest
                                            ? "最新"
                                            : `#${mediaDisplayData.seqMap[asset.id]}`}
                                        </span>
                                      </>
                                    )}
                                  </div>

                                  {/* 第二行：时长 · 时刻 · 分辨率 · 含摄 */}
                                  <div className="text-[10px] mono text-slate-400/90 mt-0.5 truncate">
                                    {fmtTime(asset.duration)} · {fmtShortClock(asset.createdAt)} ·{" "}
                                    {asset.width}×{asset.height}
                                    {asset.cameraPath ? " · 含摄" : ""}
                                  </div>

                                  {/* 悬停浮层操作栏（绝对定位 + 透明度渐变，零布局晃动） */}
                                  {!isRenaming && (
                                    <div
                                      style={{
                                        background:
                                          "linear-gradient(90deg, rgba(25,29,40,0) 0%, #191d28 24%, #191d28 100%)",
                                      }}
                                      className="absolute inset-y-0 right-0 pl-8 pr-1.5 flex items-center gap-1 opacity-0 pointer-events-none group-hover:opacity-100 group-hover:pointer-events-auto group-focus-within:opacity-100 group-focus-within:pointer-events-auto transition-opacity duration-120"
                                    >
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setRenamingAssetId(asset.id);
                                          setRenameDraft(asset.name);
                                        }}
                                        title="重命名素材"
                                        className="h-7 w-7 rounded-md matte-btn flex items-center justify-center"
                                      >
                                        <Pencil className="w-3 h-3 text-slate-300" />
                                      </button>
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          revealInFinder(asset.videoPath).catch(() => {});
                                        }}
                                        title="在访达中查看文件位置"
                                        className="h-7 w-7 rounded-md matte-btn flex items-center justify-center"
                                      >
                                        <FolderOpen className="w-3.5 h-3.5 text-slate-300" />
                                      </button>
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setPendingDeleteAsset(asset);
                                        }}
                                        title="移除素材或从磁盘移入废纸篓"
                                        className="h-7 w-7 rounded-md matte-btn flex items-center justify-center hover:text-red-400"
                                      >
                                        <Trash2 className="w-3.5 h-3.5" />
                                      </button>
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          appendAssetToTimeline(asset.id);
                                          showToast(`已将「${asset.name}」追加到时间轴`);
                                        }}
                                        title="追加到时间轴"
                                        className="h-7 px-2 rounded-md matte-btn-active text-[11px] flex items-center gap-0.5 font-medium"
                                      >
                                        <Plus className="w-3 h-3" />
                                        <span>轨</span>
                                      </button>
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </>
            )}

            {/* TAB 2：云端字幕面板 */}
            {leftTab === "subtitles" && (
              <>
                <div className="p-2.5 rounded-lg border border-white/[0.08] bg-[#181c26] space-y-2">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-slate-400 flex items-center gap-1">
                      <Cloud className="w-3.5 h-3.5 text-sky-400" />
                      <span>
                        {settings.asr.activeProvider === "dashscope"
                          ? "通义百炼"
                          : "火山引擎"}
                      </span>
                    </span>
                    <button
                      onClick={() => setSettingsModalOpen(true)}
                      className="text-sky-400 hover:underline"
                    >
                      {isAsrConfigured(settings) ? "配置 API" : "去配置 Key"}
                    </button>
                  </div>

                  {asrLoading ? (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between text-[11px] text-sky-300">
                        <span className="flex items-center gap-1.5 truncate">
                          <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                          <span className="truncate">{asrProgressText || "识别中..."}</span>
                        </span>
                        <span className="mono">{Math.round(asrProgressPct)}%</span>
                      </div>
                      <div className="h-1.5 rounded-full bg-[#252b3b] overflow-hidden">
                        <div
                          className="h-full bg-sky-400 transition-all duration-150"
                          style={{ width: `${Math.min(100, asrProgressPct)}%` }}
                        />
                      </div>
                    </div>
                  ) : (
                    <button
                      onClick={handleRunCloudAsr}
                      disabled={clips.length === 0}
                      className="w-full h-8 rounded-lg bg-sky-400 hover:bg-sky-300 text-slate-950 font-semibold flex items-center justify-center gap-1.5 transition disabled:opacity-40"
                    >
                      <Sparkles className="w-3.5 h-3.5" />
                      <span>一键云端识别字幕</span>
                    </button>
                  )}
                </div>

                {/* 方案 B：单行自定义哑光悬浮下拉样式浮层（共 9 套 + 字号/位置微调，不推挤列表） */}
                <div className="space-y-1.5 relative">
                  <div className="flex items-center justify-between text-[11px] text-slate-400">
                    <span>字幕样式（预览与导出一致）</span>
                    <span className="text-[10px] text-slate-500">
                      {subtitleFontSize === "sm" ? "小字" : subtitleFontSize === "lg" ? "大字" : "标准"}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setStylePopoverOpen((v) => !v)}
                    className="w-full h-9 px-2.5 rounded-lg matte-btn flex items-center justify-between text-xs"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="text-[10px] shrink-0"
                        style={{
                          ...subPreset.style,
                          padding: "1px 6px",
                          fontSize: 10,
                        }}
                      >
                        Aa
                      </span>
                      <span className="text-slate-100 font-medium truncate">
                        {subPreset.name}
                      </span>
                    </div>
                    <span className="text-[10px] text-slate-400 flex items-center gap-1 shrink-0">
                      <span>共 {SUB_PRESETS_LIST.length} 套</span>
                      {stylePopoverOpen ? (
                        <ChevronUp className="w-3.5 h-3.5" />
                      ) : (
                        <ChevronDown className="w-3.5 h-3.5" />
                      )}
                    </span>
                  </button>

                  {stylePopoverOpen && (
                    <div className="absolute left-0 right-0 top-full mt-1.5 z-40 rounded-xl border border-white/14 bg-[#181d29] p-2.5 shadow-2xl space-y-2.5 max-h-[340px] overflow-y-auto thin-sb">
                      <div className="grid grid-cols-2 gap-1.5">
                        {SUB_PRESETS_LIST.map((preset) => {
                          const isAct = subtitleStyle === preset.id;
                          return (
                            <button
                              key={preset.id}
                              type="button"
                              onClick={() => {
                                setSubtitleStyle(preset.id);
                                setStylePopoverOpen(false);
                              }}
                              className={`p-1.5 rounded-lg text-left flex flex-col gap-1 transition ${
                                isAct ? "matte-btn-active" : "matte-btn"
                              }`}
                            >
                              <div className="h-7 rounded bg-[#0d1018] flex items-center justify-center overflow-hidden px-1">
                                <span
                                  style={{
                                    ...preset.style,
                                    padding: "1px 6px",
                                    fontSize: 10,
                                  }}
                                >
                                  字幕预览
                                </span>
                              </div>
                              <div className="flex items-center justify-between text-[10px]">
                                <span className="text-slate-200 font-medium truncate">
                                  {preset.name}
                                </span>
                                <span className="text-[9px] text-slate-500 shrink-0">
                                  {preset.tag}
                                </span>
                              </div>
                            </button>
                          );
                        })}
                      </div>

                      {/* 字号与底部高度微调 */}
                      <div className="pt-2 border-t border-white/[0.08] space-y-2 text-[11px]">
                        <div className="flex items-center justify-between">
                          <span className="text-slate-400">字号大小</span>
                          <div className="flex gap-1">
                            {(
                              [
                                ["sm", "小"],
                                ["md", "标准"],
                                ["lg", "大"],
                              ] as [SubtitleFontSize, string][]
                            ).map(([k, label]) => (
                              <button
                                key={k}
                                type="button"
                                onClick={() => setSubtitleFontSize(k)}
                                className={`h-6 px-2 rounded ${
                                  subtitleFontSize === k ? "matte-btn-active" : "matte-btn"
                                }`}
                              >
                                {label}
                              </button>
                            ))}
                          </div>
                        </div>

                        <div className="flex items-center justify-between">
                          <span className="text-slate-400">底部高度</span>
                          <div className="flex gap-1">
                            {(
                              [
                                ["low", "偏低"],
                                ["md", "标准"],
                                ["high", "偏高"],
                              ] as [SubtitleBottomPos, string][]
                            ).map(([k, label]) => (
                              <button
                                key={k}
                                type="button"
                                onClick={() => setSubtitleBottomPos(k)}
                                className={`h-6 px-2 rounded ${
                                  subtitleBottomPos === k ? "matte-btn-active" : "matte-btn"
                                }`}
                              >
                                {label}
                              </button>
                            ))}
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                {/* 字幕列表与行内编辑 */}
                <div className="flex items-center justify-between text-[11px] text-slate-400 pt-1">
                  <span>共 {subtitles.length} 条字幕</span>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={addSubtitleAtPlayhead}
                      disabled={clips.length === 0}
                      className="text-slate-300 hover:text-white disabled:opacity-40"
                    >
                      + 手动添加
                    </button>
                    {subtitles.length > 0 && (
                      <button
                        onClick={handleExportSrtOnly}
                        className="text-sky-400 hover:underline flex items-center gap-0.5"
                      >
                        <Download className="w-3 h-3" />
                        <span>SRT</span>
                      </button>
                    )}
                  </div>
                </div>

                <div className="space-y-1.5">
                  {subtitles.map((sub) => {
                    const isAct = isPlaying
                      ? liveSubId === sub.id
                      : playhead >= sub.start && playhead <= sub.end;
                    return (
                      <div
                        key={sub.id}
                        onClick={() => setPlayhead(sub.start + 0.05)}
                        className={`p-2 rounded-lg border cursor-pointer transition space-y-1 ${
                          isAct
                            ? "bg-sky-500/10 border-sky-400/50"
                            : "bg-[#191d28] border-white/[0.06] hover:border-white/15"
                        }`}
                      >
                        <div className="flex items-center justify-between text-[10px] mono text-slate-400">
                          <span>
                            {fmtTime(sub.start)} → {fmtTime(sub.end)}
                          </span>
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              deleteSubtitle(sub.id);
                            }}
                            className="text-slate-500 hover:text-red-400"
                          >
                            删除
                          </button>
                        </div>
                        <input
                          type="text"
                          value={sub.text}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => updateSubtitleText(sub.id, e.target.value)}
                          className="w-full bg-transparent text-xs text-slate-100 outline-none border-b border-transparent focus:border-sky-400/50 pb-0.5"
                        />
                      </div>
                    );
                  })}
                </div>
              </>
            )}

            {/* TAB 3：片段倍速/音量/裁剪 + 录屏摄像头画中画 */}
            {leftTab === "pip" && (
              <div className="space-y-4">
                {selectedClip ? (
                  <div className="p-2.5 rounded-lg border border-white/[0.07] bg-[#181c26] space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-slate-200 flex items-center gap-1.5 truncate">
                        <Sliders className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                        <span className="truncate">{selectedClip.name}</span>
                      </span>
                    </div>

                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px] text-slate-400">
                        <span>播放倍速</span>
                        <span className="mono text-slate-200">{selectedClip.speed.toFixed(2)}x</span>
                      </div>
                      <input
                        type="range"
                        min={0.5}
                        max={2.0}
                        step={0.05}
                        value={selectedClip.speed}
                        onChange={(e) =>
                          updateClipProps(selectedClip.id, {
                            speed: parseFloat(e.target.value),
                          })
                        }
                        className="w-full accent-sky-400"
                      />
                    </div>

                    <div className="space-y-1">
                      <div className="flex justify-between text-[11px] text-slate-400">
                        <span>音量增益</span>
                        <span className="mono text-slate-200">
                          {Math.round(selectedClip.volume * 100)}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={2.0}
                        step={0.05}
                        value={selectedClip.volume}
                        onChange={(e) =>
                          updateClipProps(selectedClip.id, {
                            volume: parseFloat(e.target.value),
                          })
                        }
                        className="w-full accent-sky-400"
                      />
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <div className="space-y-1">
                        <label className="text-[10px] text-slate-400">入点裁剪 (秒)</label>
                        <input
                          type="number"
                          step={0.1}
                          min={0}
                          max={selectedClip.trimEnd - 0.2}
                          value={Number(selectedClip.trimStart.toFixed(1))}
                          onChange={(e) =>
                            updateClipProps(selectedClip.id, {
                              trimStart: parseFloat(e.target.value) || 0,
                            })
                          }
                          className="w-full h-7 px-2 rounded mono text-xs matte-input"
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-[10px] text-slate-400">出点裁剪 (秒)</label>
                        <input
                          type="number"
                          step={0.1}
                          min={selectedClip.trimStart + 0.2}
                          max={selectedClip.sourceDuration}
                          value={Number(selectedClip.trimEnd.toFixed(1))}
                          onChange={(e) =>
                            updateClipProps(selectedClip.id, {
                              trimEnd: parseFloat(e.target.value) || selectedClip.sourceDuration,
                            })
                          }
                          className="w-full h-7 px-2 rounded mono text-xs matte-input"
                        />
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 pt-1">
                      <button
                        onClick={() => moveClip(selectedClip.id, -1)}
                        className="flex-1 h-7 rounded-md matte-btn flex items-center justify-center gap-1 text-[11px]"
                      >
                        <ArrowLeft className="w-3 h-3" />
                        <span>左移顺序</span>
                      </button>
                      <button
                        onClick={() => moveClip(selectedClip.id, 1)}
                        className="flex-1 h-7 rounded-md matte-btn flex items-center justify-center gap-1 text-[11px]"
                      >
                        <span>右移顺序</span>
                        <ArrowRight className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="text-[11px] text-slate-500">请先在时间轴选中一个视频片段</div>
                )}

                {/* 分轨录屏画中画设置 */}
                <div className="p-2.5 rounded-lg border border-white/[0.07] bg-[#181c26] space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-200 font-medium">录屏摄像头画中画</span>
                    <button
                      onClick={() => updatePip({ enabled: !pip.enabled })}
                      className={`h-6 px-2.5 rounded text-[11px] ${
                        pip.enabled ? "matte-btn-active" : "matte-btn"
                      }`}
                    >
                      {pip.enabled ? "显示" : "隐藏"}
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      onClick={() => updatePip({ shape: "rounded" })}
                      className={`h-7 rounded-md ${
                        pip.shape === "rounded" ? "matte-btn-active" : "matte-btn"
                      }`}
                    >
                      圆角矩形
                    </button>
                    <button
                      onClick={() => updatePip({ shape: "circle" })}
                      className={`h-7 rounded-md ${
                        pip.shape === "circle" ? "matte-btn-active" : "matte-btn"
                      }`}
                    >
                      圆形头像
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-1.5">
                    {(
                      [
                        ["tl", "↖ 左上角"],
                        ["tr", "↗ 右上角"],
                        ["bl", "↙ 左下角"],
                        ["br", "↘ 右下角"],
                      ] as const
                    ).map(([k, label]) => (
                      <button
                        key={k}
                        onClick={() => updatePip({ corner: k })}
                        className={`h-7 rounded-md ${
                          pip.corner === k ? "matte-btn-active" : "matte-btn"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </div>
        </aside>

        {/* 右侧主画布区：空状态独立导入引导 / 真实 HTTP Range 播放器 */}
        <main className="flex-1 min-w-0 min-h-0 p-3 flex flex-col">
          {clips.length === 0 ? (
            <div className="flex-1 rounded-xl border border-white/[0.08] bg-[#0b0e14] flex items-center justify-center p-6">
              <div className="w-full max-w-md rounded-2xl border-2 border-dashed border-slate-600/40 bg-[#131722] p-8 text-center space-y-4">
                <div className="w-12 h-12 mx-auto rounded-xl bg-sky-500/10 border border-sky-400/25 flex items-center justify-center">
                  <Film className="w-6 h-6 text-sky-400" />
                </div>
                <div className="space-y-1.5">
                  <h2 className="text-sm font-semibold text-slate-100">
                    导入本地视频，直接开始剪辑与加字幕
                  </h2>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    剪辑与录制完全解耦：直接选择或拖入任意本地 MP4 / MOV / MKV 视频即可剪切与调用通义/火山自动字幕，也可随时切到「录制」新建屏幕录制。
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  <button
                    onClick={handleImportVideos}
                    className="h-9 px-4 rounded-lg bg-sky-400 hover:bg-sky-300 text-slate-950 text-xs font-semibold flex items-center gap-1.5 transition"
                  >
                    <FolderPlus className="w-4 h-4" />
                    <span>选择本地视频导入</span>
                  </button>
                  <button
                    onClick={() => setMode("record")}
                    className="h-9 px-3.5 rounded-lg matte-btn text-xs flex items-center gap-1.5"
                  >
                    <Radio className="w-3.5 h-3.5 text-red-400" />
                    <span>去录制一段屏幕</span>
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="flex-1 rounded-xl border border-white/[0.08] bg-[#0a0d13] flex items-center justify-center p-2 overflow-hidden relative">
              <div className="relative w-full h-full bg-black rounded-lg overflow-hidden border border-white/[0.08] flex items-center justify-center">
                <video
                  ref={videoRef}
                  playsInline
                  className="w-full h-full object-contain"
                />

                {/* 独立分轨摄像头叠加 */}
                {pip.enabled && activeSlot?.clip.cameraStreamUrl && (
                  <div
                    className={`absolute ${cornerClass} z-20 overflow-hidden border border-white/20 shadow-2xl bg-black`}
                    style={{
                      width: pip.shape === "circle" ? "18%" : "24%",
                      aspectRatio: pip.shape === "circle" ? "1 / 1" : "16 / 10",
                      borderRadius: pip.shape === "circle" ? 9999 : 10,
                    }}
                  >
                    <video
                      ref={camVideoRef}
                      muted
                      playsInline
                      className="w-full h-full object-cover"
                    />
                  </div>
                )}

                {/* 隐藏的独立麦克风与系统音轨播放器 */}
                <audio ref={micAudioRef} className="hidden" />
                <audio ref={sysAudioRef} className="hidden" />

                {/* 实时字幕渲染层（与 9 套样式 + 字号 + 底部高度 1:1 同步） */}
                {activeSub && (
                  <div
                    style={{ bottom: previewSubBottomPx }}
                    className="absolute left-6 right-6 z-30 flex justify-center pointer-events-none"
                  >
                    <span
                      className={subPreset.fullBar ? "w-[90%] text-center" : "text-center"}
                      style={{
                        ...subPreset.style,
                        fontSize: previewSubFontPx,
                      }}
                    >
                      {activeSub.text}
                    </span>
                  </div>
                )}
              </div>
            </div>
          )}
        </main>
      </div>

      {/* 底部多轨时间轴 */}
      <section className="h-[212px] shrink-0 border-t border-white/[0.08] bg-[#12151d] flex flex-col">
        {/* 工具条 */}
        <div className="h-9 px-3 flex items-center justify-between border-b border-white/[0.07] bg-[#161a24] text-xs shrink-0">
          <div className="flex items-center gap-1.5">
            <button
              onClick={handleTogglePlay}
              disabled={clips.length === 0}
              className={`h-6 px-2.5 rounded-md flex items-center gap-1 font-medium disabled:opacity-40 ${
                isPlaying ? "matte-btn-active" : "matte-btn"
              }`}
            >
              {isPlaying ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
              <span>{isPlaying ? "暂停" : "播放"}</span>
            </button>

            <button
              onClick={handleSplitNow}
              disabled={clips.length === 0}
              title="分割片段 (⌘B)"
              className="h-6 px-2.5 rounded-md matte-btn flex items-center gap-1 disabled:opacity-40"
            >
              <Scissors className="w-3 h-3" />
              <span>分割</span>
            </button>

            <button
              onClick={handleDeleteSelectedClip}
              disabled={!selectedClipId}
              title="删除选中片段 (Delete / Backspace)"
              className="h-6 px-2 rounded-md matte-btn flex items-center gap-1 disabled:opacity-40"
            >
              <Trash2 className="w-3 h-3" />
              <span>删除</span>
            </button>

            <button
              onClick={undo}
              disabled={undoCount === 0}
              title="撤销 (⌘Z)"
              className="h-6 w-6 rounded-md matte-btn flex items-center justify-center disabled:opacity-35"
            >
              <Undo2 className="w-3 h-3" />
            </button>

            <button
              onClick={redo}
              disabled={redoCount === 0}
              title="重做 (⌘⇧Z)"
              className="h-6 w-6 rounded-md matte-btn flex items-center justify-center disabled:opacity-35"
            >
              <Redo2 className="w-3 h-3" />
            </button>

            <button
              onClick={handleRunCloudAsr}
              disabled={clips.length === 0 || asrLoading}
              className="h-6 px-2.5 rounded-md border border-sky-400/35 bg-sky-500/10 hover:bg-sky-500/20 text-sky-300 flex items-center gap-1 font-medium disabled:opacity-40"
            >
              <Sparkles className="w-3 h-3" />
              <span>云端自动字幕</span>
            </button>
          </div>

          <div ref={timecodeRef} className="mono text-[11px] text-slate-300">
            {fmtTime(playhead)} / {fmtTime(totalDuration)}
          </div>
        </div>

        {/* 多轨渲染主体 */}
        <div className="flex-1 flex min-h-0 overflow-hidden">
          <div className="w-24 shrink-0 border-r border-white/[0.07] bg-[#141821] text-[11px] text-slate-400 flex flex-col pt-6">
            <div className="h-8 px-2.5 flex items-center truncate">💬 字幕轨</div>
            <div className="h-11 px-2.5 flex items-center truncate">🎞 主视频</div>
            <div className="h-8 px-2.5 flex items-center truncate">📷 摄像头</div>
            <div className="h-7 px-2.5 flex items-center truncate">🎙 音轨</div>
          </div>

          <div
            onClick={handleTimelineSeek}
            className="relative flex-1 cursor-pointer px-2.5 overflow-hidden"
          >
            {/* 刻度尺 */}
            <div className="h-6 flex items-center justify-between mono text-[10px] text-slate-500 border-b border-white/[0.06]">
              <span>00:00.0</span>
              <span>{fmtTime(totalDuration * 0.25)}</span>
              <span>{fmtTime(totalDuration * 0.5)}</span>
              <span>{fmtTime(totalDuration * 0.75)}</span>
              <span>{fmtTime(totalDuration)}</span>
            </div>

            {/* 1. 字幕轨 */}
            <div className="relative h-8 flex items-center">
              {totalDuration > 0 && subtitles.length > 0 ? (
                subtitles.map((sub) => {
                  const l = (sub.start / totalDuration) * 100;
                  const w = Math.max(1.2, ((sub.end - sub.start) / totalDuration) * 100);
                  return (
                    <div
                      key={sub.id}
                      onClick={(e) => {
                        e.stopPropagation();
                        setPlayhead(sub.start + 0.05);
                        setLeftTab("subtitles");
                      }}
                      style={{ left: `${l}%`, width: `${w}%` }}
                      className="absolute h-5 px-1.5 rounded text-[10px] leading-5 truncate border border-amber-400/45 bg-amber-400/15 text-amber-200"
                    >
                      {sub.text}
                    </div>
                  );
                })
              ) : (
                <span className="text-[10px] text-slate-600">
                  点击上方「云端自动字幕」通过通义百炼或火山引擎一键生成
                </span>
              )}
            </div>

            {/* 2. 主视频轨（琥珀色 = 本地导入，天蓝色 = 录屏分轨） */}
            <div className="relative h-11 flex items-center">
              {totalDuration > 0 &&
                slots.map(({ clip, timelineStart, effectiveDuration }) => {
                  const l = (timelineStart / totalDuration) * 100;
                  const w = (effectiveDuration / totalDuration) * 100;
                  const sel = clip.id === selectedClipId;
                  const isLocal = clip.kind === "local";
                  const isTrimmed =
                    clip.trimStart > 0.05 ||
                    clip.trimEnd < clip.sourceDuration - 0.05;
                  return (
                    <div
                      key={clip.id}
                      title={`${clip.name} · 素材区间 ${fmtTime(clip.trimStart)}–${fmtTime(clip.trimEnd)}（时长 ${effectiveDuration.toFixed(1)}s）`}
                      onClick={(e) => {
                        e.stopPropagation();
                        selectClip(clip.id);
                      }}
                      style={{
                        left: `calc(${l}% + 1px)`,
                        width: `calc(${w}% - 2px)`,
                      }}
                      className={`absolute h-9 px-2 rounded-md border flex items-center justify-between gap-1.5 overflow-hidden text-[11px] transition ${
                        isLocal
                          ? sel
                            ? "bg-amber-500/25 border-amber-400 text-amber-100"
                            : "bg-amber-500/12 border-amber-500/35 text-amber-200/90"
                          : sel
                            ? "bg-sky-500/25 border-sky-400 text-sky-100"
                            : "bg-sky-500/12 border-sky-500/35 text-sky-200/90"
                      }`}
                    >
                      <span className="flex items-center gap-1 min-w-0 truncate">
                        <Video className="w-3 h-3 shrink-0 opacity-80" />
                        <span className="truncate">{clip.name}</span>
                      </span>
                      <span className="flex items-center gap-1 shrink-0 mono text-[9px] opacity-85">
                        {isTrimmed && w >= 22 && (
                          <span className="px-1 py-0.5 rounded bg-black/30">
                            {fmtTime(clip.trimStart)}–{fmtTime(clip.trimEnd)}
                          </span>
                        )}
                        {w >= 10 && (
                          <span className="px-1 py-0.5 rounded bg-black/25">
                            {effectiveDuration.toFixed(1)}s
                          </span>
                        )}
                        {clip.speed !== 1 && (
                          <span className="px-1 py-0.5 rounded bg-black/35">
                            {clip.speed}x
                          </span>
                        )}
                      </span>
                    </div>
                  );
                })}
            </div>

            {/* 3. 摄像头分轨（仅录屏带摄像头区间高亮） */}
            <div className="relative h-8 flex items-center">
              {totalDuration > 0 &&
                slots
                  .filter((s) => Boolean(s.clip.cameraPath))
                  .map(({ clip, timelineStart, effectiveDuration }) => {
                    const l = (timelineStart / totalDuration) * 100;
                    const w = (effectiveDuration / totalDuration) * 100;
                    return (
                      <div
                        key={`cam-${clip.id}`}
                        style={{ left: `${l}%`, width: `${w}%` }}
                        className={`absolute h-5 px-2 rounded text-[10px] leading-5 truncate border ${
                          pip.enabled
                            ? "bg-purple-500/20 border-purple-400/45 text-purple-200"
                            : "bg-slate-600/15 border-slate-600/35 text-slate-500"
                        }`}
                      >
                        📷 摄像头画中画（{pip.enabled ? "开启" : "已隐藏"}）
                      </div>
                    );
                  })}
            </div>

            {/* 4. 音轨示意 */}
            <div className="relative h-7 flex items-center">
              {totalDuration > 0 &&
                slots
                  .filter((s) => s.clip.hasAudio)
                  .map(({ clip, timelineStart, effectiveDuration }) => {
                    const l = (timelineStart / totalDuration) * 100;
                    const w = (effectiveDuration / totalDuration) * 100;
                    return (
                      <div
                        key={`aud-${clip.id}`}
                        style={{
                          left: `calc(${l}% + 1px)`,
                          width: `calc(${w}% - 2px)`,
                        }}
                        className="absolute h-5 px-2 rounded border border-emerald-500/30 bg-emerald-500/12 text-[10px] leading-5 text-emerald-300/90 truncate"
                      >
                        {clip.micPath ? "🎙 独立麦克风 + 系统音" : "🔊 视频原声音轨"}
                      </div>
                    );
                  })}
            </div>

            {/* 红色播放头 */}
            {totalDuration > 0 && (
              <div
                ref={playheadLineRef}
                style={{ left: `${(playhead / totalDuration) * 100}%` }}
                className="absolute top-0 bottom-0 w-0.5 bg-rose-500 pointer-events-none z-30"
              >
                <div className="w-2.5 h-2.5 -ml-[4px] rounded-b-sm bg-rose-500" />
              </div>
            )}
          </div>
        </div>
      </section>
      {/* 素材库删除 / 磁盘移入废纸篓二次确认弹窗 */}
      {pendingDeleteAsset && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-xl border border-white/12 bg-[#151923] shadow-2xl overflow-hidden">
            <div className="px-4 py-3 border-b border-white/[0.08] flex items-center justify-between">
              <span className="text-sm font-semibold text-slate-100">
                移除或清理视频素材
              </span>
              <button
                disabled={deletingDisk}
                onClick={() => setPendingDeleteAsset(null)}
                className="w-6 h-6 rounded hover:bg-white/10 text-slate-400 text-xs"
              >
                ✕
              </button>
            </div>
            <div className="p-4 space-y-2.5 text-xs">
              <div className="text-slate-200 font-medium break-all">
                {pendingDeleteAsset.kind === "recorded" ? "🖥 " : "🎞 "}
                {pendingDeleteAsset.name}
              </div>
              <div className="p-2 rounded-lg bg-[#10131b] border border-white/[0.06] mono text-[10px] text-slate-400 break-all">
                {pendingDeleteAsset.videoPath}
              </div>
              <p className="text-[11px] text-slate-400 leading-relaxed">
                {pendingDeleteAsset.kind === "recorded"
                  ? "选择「移到废纸篓」会把本次录屏的整套分轨文件（屏幕/摄像头/麦克风/系统音）安全移入 macOS 废纸篓以释放磁盘空间。"
                  : "选择「仅从列表移除」不会动硬盘原文件；选择「移到废纸篓」会将原视频安全移入 macOS 废纸篓（可在废纸篓放回原处）。"}
              </p>
            </div>
            <div className="px-4 py-3 border-t border-white/[0.08] bg-[#12161f] flex flex-wrap items-center justify-end gap-2 text-xs">
              <button
                disabled={deletingDisk}
                onClick={() => setPendingDeleteAsset(null)}
                className="h-8 px-3 rounded-lg matte-btn"
              >
                取消
              </button>
              <button
                disabled={deletingDisk}
                onClick={() => {
                  removeAssetFromBin(pendingDeleteAsset.id, false);
                  showToast(`已从素材库移除「${pendingDeleteAsset.name}」（保留原文件）`);
                  setPendingDeleteAsset(null);
                }}
                className="h-8 px-3 rounded-lg matte-btn"
              >
                仅从列表移除
              </button>
              <button
                disabled={deletingDisk}
                onClick={async () => {
                  setDeletingDisk(true);
                  try {
                    await trashMediaOnDisk(
                      pendingDeleteAsset.videoPath,
                      pendingDeleteAsset.kind,
                    );
                    removeAssetFromBin(pendingDeleteAsset.id, true);
                    showToast(`已将「${pendingDeleteAsset.name}」移入 macOS 废纸篓`);
                    setPendingDeleteAsset(null);
                  } catch (err) {
                    showToast(`移入废纸篓失败：${String(err)}`);
                  } finally {
                    setDeletingDisk(false);
                  }
                }}
                className="h-8 px-3.5 rounded-lg bg-red-500/90 hover:bg-red-500 text-white font-semibold flex items-center gap-1.5 disabled:opacity-50"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{deletingDisk ? "清理中..." : "移到废纸篓"}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
