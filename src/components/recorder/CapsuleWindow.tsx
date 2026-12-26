import { useEffect, useState } from "react";
import { Bookmark, Pause, Play, Save, Scissors, Square } from "lucide-react";
import {
  addRecordingMarker,
  onRecordingStatus,
  stopScreenRecording,
  toggleRecordingPause,
} from "../../services/tauri";

function fmtClock(sec: number): string {
  const s = Math.max(0, Math.floor(sec));
  const m = String(Math.floor(s / 60)).padStart(2, "0");
  const rem = String(s % 60).padStart(2, "0");
  return `${m}:${rem}`;
}

export function CapsuleWindow() {
  const [elapsed, setElapsed] = useState(0);
  const [paused, setPaused] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [markerCount, setMarkerCount] = useState(0);
  const [sourceLabel, setSourceLabel] = useState("屏幕录制");
  const [cropped, setCropped] = useState(false);
  const [stopping, setStopping] = useState(false);

  useEffect(() => {
    document.documentElement.classList.add("capsule-mode");
    let unlisten: (() => void) | null = null;
    onRecordingStatus((ev) => {
      setElapsed(ev.elapsedSec);
      setPaused(ev.paused);
      setMicLevel(ev.micLevel);
      setMarkerCount(ev.markers.length);
      if (ev.sourceLabel) setSourceLabel(ev.sourceLabel);
      if (typeof ev.cropped === "boolean") setCropped(ev.cropped);
    }).then((fn) => {
      unlisten = fn;
    });

    // 兜底本地秒表递增，避免静音或无麦克风时计时器跳动不平滑
    const timer = setInterval(() => {
      setElapsed((prev) => (paused ? prev : prev + 1));
    }, 1000);

    return () => {
      clearInterval(timer);
      unlisten?.();
      document.documentElement.classList.remove("capsule-mode");
    };
  }, [paused]);

  const handlePause = async () => {
    try {
      const next = await toggleRecordingPause();
      setPaused(next);
    } catch {
      // ignore
    }
  };

  const handleMarker = async () => {
    try {
      const list = await addRecordingMarker();
      setMarkerCount(list.length);
    } catch {
      // ignore
    }
  };

  const handleStop = async (action: "edit" | "save") => {
    if (stopping) return;
    setStopping(true);
    try {
      await stopScreenRecording(action);
    } catch {
      setStopping(false);
    }
  };

  return (
    <div className="w-full h-full flex items-center justify-center p-1 bg-transparent">
      <div
        data-tauri-drag-region
        className="w-full h-12 px-3.5 rounded-full border border-white/15 bg-[#131722]/95 shadow-2xl flex items-center justify-between gap-2.5 text-xs text-slate-100"
      >
        {/* 左侧：状态灯 + 计时 + 实时电平 + 当前录制源徽标 */}
        <div
          data-tauri-drag-region
          className="flex items-center gap-2 pr-2 border-r border-white/10 min-w-0"
        >
          <span
            className={`w-2.5 h-2.5 rounded-full shrink-0 ${
              paused ? "bg-amber-400" : "bg-red-500 rec-dot"
            }`}
          />
          <span className="mono font-semibold text-xs w-10 shrink-0">
            {fmtClock(elapsed)}
          </span>
          <div className="w-10 h-1.5 rounded-full bg-[#262d3f] overflow-hidden shrink-0">
            <div
              className="h-full rounded-full bg-emerald-400 transition-all duration-100"
              style={{ width: `${Math.min(100, Math.round(micLevel * 100))}%` }}
            />
          </div>
          <div
            data-tauri-drag-region
            title={`正在录制：${sourceLabel}`}
            className="flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/[0.06] border border-white/[0.08] max-w-[165px] min-w-0"
          >
            <span className="text-[11px] text-sky-200 truncate">{sourceLabel}</span>
            {cropped && (
              <Scissors className="w-2.5 h-2.5 text-sky-400 shrink-0" />
            )}
          </div>
        </div>

        {/* 右侧：快捷操作按钮 */}
        <div className="flex items-center gap-1.5">
          <button
            onClick={handleMarker}
            disabled={stopping}
            title="记录高光时间点"
            className="h-7 px-2.5 rounded-full matte-btn flex items-center gap-1 text-[11px]"
          >
            <Bookmark className="w-3 h-3 text-amber-300" />
            <span>{markerCount > 0 ? markerCount : "标记"}</span>
          </button>

          <button
            onClick={handlePause}
            disabled={stopping}
            className="h-7 px-2.5 rounded-full matte-btn flex items-center gap-1 text-[11px]"
          >
            {paused ? (
              <>
                <Play className="w-3 h-3" />
                <span>继续</span>
              </>
            ) : (
              <>
                <Pause className="w-3 h-3" />
                <span>暂停</span>
              </>
            )}
          </button>

          <button
            onClick={() => handleStop("save")}
            disabled={stopping}
            title="自动保存文件并留在录制页继续录下一段"
            className="h-7 px-2.5 rounded-full matte-btn flex items-center gap-1 text-[11px]"
          >
            <Save className="w-3 h-3 text-sky-400" />
            <span>保存续录</span>
          </button>

          <button
            onClick={() => handleStop("edit")}
            disabled={stopping}
            className="h-7 px-3 rounded-full bg-red-500 hover:bg-red-400 text-white font-semibold flex items-center gap-1 text-[11px] transition disabled:opacity-50"
          >
            <Square className="w-2.5 h-2.5 fill-current" />
            <span>{stopping ? "保存中..." : "结束并剪辑"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
