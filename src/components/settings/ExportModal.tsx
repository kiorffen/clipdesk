import { useEffect, useState } from "react";
import { Cpu, Download, Loader2, X } from "lucide-react";
import {
  exportVideo,
  onExportProgress,
  pickExportVideoPath,
} from "../../services/tauri";
import { useAppStore } from "../../stores/appStore";

export function ExportModal() {
  const open = useAppStore((s) => s.exportModalOpen);
  const setOpen = useAppStore((s) => s.setExportModalOpen);
  const clips = useAppStore((s) => s.clips);
  const subtitles = useAppStore((s) => s.subtitles);
  const subtitleStyle = useAppStore((s) => s.subtitleStyle);
  const subtitleFontSize = useAppStore((s) => s.subtitleFontSize);
  const subtitleBottomPos = useAppStore((s) => s.subtitleBottomPos);
  const pip = useAppStore((s) => s.pip);
  const showToast = useAppStore((s) => s.showToast);

  const [resolution, setResolution] = useState<"1080p" | "4k">("1080p");
  const [fps, setFps] = useState<30 | 60>(60);
  const [codec, setCodec] = useState<"h264" | "hevc">("h264");
  const [burnSubtitles, setBurnSubtitles] = useState(true);
  const [exportSrt, setExportSrt] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [progress, setProgress] = useState(0);
  const [statusText, setStatusText] = useState("");

  useEffect(() => {
    if (!open) return;
    let unlisten: (() => void) | null = null;
    onExportProgress((ev) => {
      setProgress(ev.percent);
      setStatusText(ev.status);
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      unlisten?.();
    };
  }, [open]);

  if (!open) return null;

  const handleStartExport = async () => {
    if (clips.length === 0) return;
    const defaultName = `ClipDesk_${resolution}_${fps}fps.mp4`;
    const outputPath = await pickExportVideoPath(defaultName);
    if (!outputPath) return;

    setExporting(true);
    setProgress(2);
    setStatusText("准备 Apple VideoToolbox 硬编码渲染...");
    try {
      const saved = await exportVideo({
        clips,
        subtitles,
        subtitleStyle,
        subtitleFontSize,
        subtitleBottomPos,
        burnSubtitles,
        exportSrt,
        pip,
        resolution,
        fps,
        codec,
        outputPath,
      });
      showToast(`导出完成：${saved}`);
      setOpen(false);
    } catch (err) {
      showToast(`导出失败：${String(err)}`);
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm">
      <div className="w-full max-w-md rounded-xl border border-white/12 bg-[#151923] shadow-2xl overflow-hidden">
        <div className="px-4 py-3 border-b border-white/[0.08] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Cpu className="w-4 h-4 text-sky-400" />
            <span className="text-sm font-semibold text-slate-100">
              导出成片（Apple VideoToolbox 硬件加速）
            </span>
          </div>
          <button
            onClick={() => !exporting && setOpen(false)}
            className="w-7 h-7 rounded-md flex items-center justify-center text-slate-400 hover:bg-white/10"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3.5 text-xs">
          <div className="flex items-center justify-between">
            <span className="text-slate-400">输出分辨率</span>
            <div className="flex gap-1.5">
              {(["1080p", "4k"] as const).map((r) => (
                <button
                  key={r}
                  disabled={exporting}
                  onClick={() => setResolution(r)}
                  className={`h-7 px-3 rounded-md uppercase ${
                    resolution === r ? "matte-btn-active" : "matte-btn"
                  }`}
                >
                  {r}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-between">
            <span className="text-slate-400">帧率</span>
            <div className="flex gap-1.5">
              {([30, 60] as const).map((f) => (
                <button
                  key={f}
                  disabled={exporting}
                  onClick={() => setFps(f)}
                  className={`h-7 px-3 rounded-md mono ${
                    fps === f ? "matte-btn-active" : "matte-btn"
                  }`}
                >
                  {f} fps
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center justify-between">
            <span className="text-slate-400">硬件编码器</span>
            <div className="flex gap-1.5">
              <button
                disabled={exporting}
                onClick={() => setCodec("h264")}
                className={`h-7 px-3 rounded-md ${
                  codec === "h264" ? "matte-btn-active" : "matte-btn"
                }`}
              >
                H.264 (通用)
              </button>
              <button
                disabled={exporting}
                onClick={() => setCodec("hevc")}
                className={`h-7 px-3 rounded-md ${
                  codec === "hevc" ? "matte-btn-active" : "matte-btn"
                }`}
              >
                HEVC (高压缩)
              </button>
            </div>
          </div>

          <div className="pt-2 border-t border-white/[0.07] space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-slate-300">
                字幕硬烧录进画面（当前 {subtitles.length} 条）
              </span>
              <button
                disabled={exporting || subtitles.length === 0}
                onClick={() => setBurnSubtitles((v) => !v)}
                className={`h-7 px-3 rounded-md ${
                  burnSubtitles && subtitles.length > 0 ? "matte-btn-active" : "matte-btn"
                } disabled:opacity-40`}
              >
                {burnSubtitles ? "开启" : "关闭"}
              </button>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-300">同时在同目录输出 .srt 字幕文件</span>
              <button
                disabled={exporting || subtitles.length === 0}
                onClick={() => setExportSrt((v) => !v)}
                className={`h-7 px-3 rounded-md ${
                  exportSrt && subtitles.length > 0 ? "matte-btn-active" : "matte-btn"
                } disabled:opacity-40`}
              >
                {exportSrt ? "开启" : "关闭"}
              </button>
            </div>
          </div>

          {exporting && (
            <div className="pt-2 space-y-1.5">
              <div className="flex justify-between text-[11px] mono text-slate-300">
                <span className="truncate">{statusText}</span>
                <span>{Math.round(progress)}%</span>
              </div>
              <div className="h-1.5 rounded-full bg-[#242a3a] overflow-hidden">
                <div
                  className="h-full rounded-full bg-sky-400 transition-all duration-150"
                  style={{ width: `${Math.min(100, progress)}%` }}
                />
              </div>
            </div>
          )}
        </div>

        <div className="px-4 py-3 border-t border-white/[0.08] bg-[#12161f] flex justify-end gap-2">
          <button
            onClick={() => setOpen(false)}
            disabled={exporting}
            className="h-8 px-3 rounded-lg text-xs matte-btn disabled:opacity-40"
          >
            取消
          </button>
          <button
            onClick={handleStartExport}
            disabled={exporting}
            className="h-8 px-4 rounded-lg text-xs font-semibold bg-sky-400 hover:bg-sky-300 text-slate-950 flex items-center gap-1.5 disabled:opacity-60"
          >
            {exporting ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Download className="w-3.5 h-3.5" />
            )}
            <span>{exporting ? "渲染中..." : "选择保存路径并导出"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
