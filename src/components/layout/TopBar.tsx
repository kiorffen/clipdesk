import { Download, Film, Radio, Settings } from "lucide-react";
import { isAsrConfigured, useAppStore } from "../../stores/appStore";

export function TopBar() {
  const mode = useAppStore((s) => s.mode);
  const setMode = useAppStore((s) => s.setMode);
  const settings = useAppStore((s) => s.settings);
  const clips = useAppStore((s) => s.clips);
  const setSettingsModalOpen = useAppStore((s) => s.setSettingsModalOpen);
  const setExportModalOpen = useAppStore((s) => s.setExportModalOpen);

  const asrReady = isAsrConfigured(settings);
  const providerName =
    settings.asr.activeProvider === "dashscope" ? "通义百炼" : "火山引擎";

  return (
    <header
      data-tauri-drag-region
      className="h-11 shrink-0 px-3.5 flex items-center justify-between border-b border-white/[0.08] bg-[#131720]"
    >
      {/* 左侧：为 macOS 红绿灯留出安全距离 */}
      <div data-tauri-drag-region className="flex items-center gap-2 pl-[68px]">
        <svg
          width="20"
          height="20"
          viewBox="0 0 32 32"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          className="shrink-0"
        >
          <rect
            x="1.5"
            y="1.5"
            width="29"
            height="29"
            rx="7.5"
            fill="#161C2B"
            stroke="rgba(255,255,255,0.14)"
            strokeWidth="1.2"
          />
          {/* V1 极简取景框 */}
          <path
            d="M8 12V10C8 8.895 8.895 8 10 8H12M20 8H22C23.105 8 24 8.895 24 10V12M24 20V22C24 23.105 23.105 24 22 24H20M12 24H10C8.895 24 8 23.105 8 22V20"
            stroke="#38BDF8"
            strokeWidth="2"
            strokeLinecap="round"
          />
          {/* V1 上方珊瑚红录制点 */}
          <circle cx="16" cy="11.5" r="2.4" fill="#EF4444" />
          {/* V1 居中时间轴片段与切割播放头 */}
          <rect x="9.5" y="16.5" width="5.3" height="3.8" rx="1.2" fill="#38BDF8" />
          <rect x="17.2" y="16.5" width="5.3" height="3.8" rx="1.2" fill="#38BDF8" />
          <line x1="16" y1="15.2" x2="16" y2="21.5" stroke="#38BDF8" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
        <span className="text-xs font-semibold tracking-wide text-slate-200">
          ClipDesk
        </span>
      </div>

      {/* 居中：方案 A 双模式解耦切换器 */}
      <div className="flex items-center p-0.5 rounded-lg bg-[#0c0f16] border border-white/[0.08] text-xs">
        <button
          onClick={() => setMode("record")}
          className={`px-3.5 py-1 rounded-md flex items-center gap-1.5 font-medium transition ${
            mode === "record"
              ? "matte-btn-active"
              : "text-slate-400 hover:text-slate-200"
          }`}
        >
          <Radio className="w-3.5 h-3.5 text-red-400" />
          <span>录制</span>
        </button>
        <button
          onClick={() => setMode("edit")}
          className={`px-3.5 py-1 rounded-md flex items-center gap-1.5 font-medium transition ${
            mode === "edit"
              ? "matte-btn-active"
              : "text-slate-400 hover:text-slate-200"
          }`}
        >
          <Film className="w-3.5 h-3.5 text-sky-400" />
          <span>剪辑</span>
        </button>
      </div>

      {/* 右侧：云端字幕引擎状态 + 导出 + 设置 */}
      <div className="flex items-center gap-2">
        <button
          onClick={() => setSettingsModalOpen(true)}
          title="配置通义百炼 / 火山引擎云端字幕 API Key"
          className="h-7 px-2.5 rounded-lg text-[11px] matte-btn flex items-center gap-1.5"
        >
          <span
            className={`w-1.5 h-1.5 rounded-full ${
              asrReady ? "bg-emerald-400" : "bg-amber-400"
            }`}
          />
          <span>{asrReady ? providerName : "配置字幕 API"}</span>
        </button>

        {mode === "edit" && (
          <button
            onClick={() => setExportModalOpen(true)}
            disabled={clips.length === 0}
            className="h-7 px-3 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition bg-sky-400 text-slate-950 hover:bg-sky-300 disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <Download className="w-3.5 h-3.5" />
            <span>导出</span>
          </button>
        )}

        <button
          onClick={() => setSettingsModalOpen(true)}
          title="设置 (Settings)"
          className="w-7 h-7 rounded-lg matte-btn flex items-center justify-center"
        >
          <Settings className="w-3.5 h-3.5" />
        </button>
      </div>
    </header>
  );
}
