import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  AppWindow,
  Camera,
  ChevronDown,
  Crop,
  Mic,
  MicOff,
  Monitor,
  Radio,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  SquareDashed,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  checkCapturePermissions,
  isTauriEnv,
  listCaptureSources,
  openMacPrivacySettings,
  startScreenRecording,
  startSourcePreview,
  stopSourcePreview,
} from "../../services/tauri";
import { useAppStore } from "../../stores/appStore";
import type { CaptureSources, PermissionStatus } from "../../types";

export function RecorderView() {
  const showToast = useAppStore((s) => s.showToast);
  const pip = useAppStore((s) => s.pip);
  const updatePip = useAppStore((s) => s.updatePip);

  const [perms, setPerms] = useState<PermissionStatus | null>(null);
  const [sources, setSources] = useState<CaptureSources>({
    displays: [],
    windows: [],
    cameras: [],
    microphones: [],
  });
  const [loadingSources, setLoadingSources] = useState(false);

  const [sourceType, setSourceType] = useState<"display" | "window">("display");
  const [sourceId, setSourceId] = useState<number>(0);
  const [sourceMenuOpen, setSourceMenuOpen] = useState(false);

  const [fps, setFps] = useState<30 | 60>(60);
  const [sysAudio, setSysAudio] = useState(true);
  const [selectedMicId, setSelectedMicId] = useState<string>("");
  const [micMenuOpen, setMicMenuOpen] = useState(false);
  const [selectedCamId, setSelectedCamId] = useState<string>("");
  const [camMenuOpen, setCamMenuOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  const [devicesReleased, setDevicesReleased] = useState(false);

  // 方案 A：画面自由拖拽裁剪 + 录中防录入红框开关
  const [cropEnabled, setCropEnabled] = useState(false);
  const [crop, setCrop] = useState({ top: 0, bottom: 0, left: 0, right: 0 });
  const [showRecBorder, setShowRecBorder] = useState(true);
  const previewContainerRef = useRef<HTMLDivElement | null>(null);
  const [imgNatural, setImgNatural] = useState({ w: 16, h: 9 });
  const [mediaBox, setMediaBox] = useState({ left: 0, top: 0, width: 0, height: 0 });
  const dragStateRef = useRef<{
    edge: "top" | "bottom" | "left" | "right";
    rect: { left: number; top: number; width: number; height: number };
  } | null>(null);

  // 实时 ScreenCaptureKit 窗口/显示器预览流 URL
  const [previewUrl, setPreviewUrl] = useState<string>("");
  const [previewLoaded, setPreviewLoaded] = useState(false);
  const [previewRev, setPreviewRev] = useState(0);

  // 本地摄像头取景预览 + 麦克风电平预览
  const camVideoRef = useRef<HTMLVideoElement | null>(null);
  const [micPreviewLevel, setMicPreviewLevel] = useState(0);

  const refreshDevices = useCallback(async (requestPerm = false) => {
    if (!isTauriEnv()) return;
    setLoadingSources(true);
    try {
      const p = await checkCapturePermissions(requestPerm);
      setPerms(p);
      const src = await listCaptureSources();
      setSources(src);
      if (src.displays.length > 0 && sourceId === 0) {
        setSourceType("display");
        setSourceId(src.displays[0].id);
      }
      if (src.microphones.length > 0 && !selectedMicId) {
        setSelectedMicId(src.microphones[0].id);
      }
      if (src.cameras.length > 0 && !selectedCamId && pip.enabled) {
        setSelectedCamId(src.cameras[0].id);
      }
    } catch (err) {
      showToast(`读取采集源失败: ${String(err)}`);
    } finally {
      setLoadingSources(false);
    }
  }, [pip.enabled, selectedCamId, selectedMicId, showToast, sourceId]);

  useEffect(() => {
    refreshDevices(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 选中显示器或窗口变化时，自动切换 ScreenCaptureKit 实时 MJPEG 画面预览
  useEffect(() => {
    if (!isTauriEnv() || sourceId === 0) {
      setPreviewUrl("");
      setPreviewLoaded(false);
      return;
    }
    let cancelled = false;
    setPreviewLoaded(false);

    startSourcePreview(sourceType, sourceId)
      .then((url) => {
        if (cancelled) return;
        setPreviewRev((r) => r + 1);
        setPreviewUrl(url);
      })
      .catch(() => {
        if (!cancelled) {
          setPreviewUrl("");
          setPreviewLoaded(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [sourceType, sourceId]);

  // 离开录制页面时主动停止实时预览流，释放 CPU/GPU
  useEffect(() => {
    return () => {
      if (isTauriEnv()) {
        stopSourcePreview().catch(() => {});
      }
    };
  }, []);

  // 精确计算 object-contain 后的真实画面渲染矩形，保证裁剪框 100% 严丝合缝贴合视频画面
  const recomputeMediaBox = useCallback(() => {
    const el = previewContainerRef.current;
    if (!el || imgNatural.w <= 0 || imgNatural.h <= 0) return;
    const cw = el.clientWidth;
    const ch = el.clientHeight;
    if (cw <= 0 || ch <= 0) return;
    const imgRatio = imgNatural.w / imgNatural.h;
    const boxRatio = cw / ch;
    let w = cw;
    let h = ch;
    if (imgRatio > boxRatio) {
      h = cw / imgRatio;
    } else {
      w = ch * imgRatio;
    }
    setMediaBox({
      left: (cw - w) / 2,
      top: (ch - h) / 2,
      width: w,
      height: h,
    });
  }, [imgNatural.h, imgNatural.w]);

  useEffect(() => {
    recomputeMediaBox();
    const el = previewContainerRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => recomputeMediaBox());
    ro.observe(el);
    return () => ro.disconnect();
  }, [recomputeMediaBox]);

  // 鼠标拖拽四边裁剪手柄
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      const ds = dragStateRef.current;
      if (!ds) return;
      const rx = Math.max(0, Math.min(1, (e.clientX - ds.rect.left) / ds.rect.width));
      const ry = Math.max(0, Math.min(1, (e.clientY - ds.rect.top) / ds.rect.height));
      setCrop((prev) => {
        if (ds.edge === "top") {
          return { ...prev, top: Math.min(ry, 1 - prev.bottom - 0.16) };
        }
        if (ds.edge === "bottom") {
          return { ...prev, bottom: Math.min(1 - ry, 1 - prev.top - 0.16) };
        }
        if (ds.edge === "left") {
          return { ...prev, left: Math.min(rx, 1 - prev.right - 0.16) };
        }
        return { ...prev, right: Math.min(1 - rx, 1 - prev.left - 0.16) };
      });
    };
    const onUp = () => {
      dragStateRef.current = null;
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
    return () => {
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
  }, []);

  const beginCropDrag = (edge: "top" | "bottom" | "left" | "right", e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const el = previewContainerRef.current;
    if (!el || mediaBox.width <= 0 || mediaBox.height <= 0) return;
    const containerRect = el.getBoundingClientRect();
    dragStateRef.current = {
      edge,
      rect: {
        left: containerRect.left + mediaBox.left,
        top: containerRect.top + mediaBox.top,
        width: mediaBox.width,
        height: mediaBox.height,
      },
    };
  };

  // 实时预览摄像头画中画（录屏开始前自动释放给原生 AVFoundation，防止设备抢占）
  useEffect(() => {
    let stream: MediaStream | null = null;
    let active = true;

    if (!devicesReleased && pip.enabled && selectedCamId && navigator.mediaDevices?.getUserMedia) {
      navigator.mediaDevices
        .getUserMedia({ video: true, audio: false })
        .then((s) => {
          if (!active) {
            s.getTracks().forEach((t) => t.stop());
            return;
          }
          stream = s;
          if (camVideoRef.current) {
            camVideoRef.current.srcObject = s;
          }
        })
        .catch(() => {
          // 未授予 WebView 摄像头权限时安静降级占位展示
        });
    }

    return () => {
      active = false;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [devicesReleased, pip.enabled, selectedCamId]);

  // 录前麦克风电平预览（录屏开始前自动释放，避免与原生 AVFoundation 抢占外置耳机麦）
  useEffect(() => {
    if (devicesReleased || !selectedMicId) {
      setMicPreviewLevel(0);
      return;
    }
    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    let rafId = 0;
    let active = true;

    if (navigator.mediaDevices?.getUserMedia) {
      navigator.mediaDevices
        .getUserMedia({ audio: true, video: false })
        .then((s) => {
          if (!active) {
            s.getTracks().forEach((t) => t.stop());
            return;
          }
          stream = s;
          ctx = new AudioContext();
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 256;
          ctx.createMediaStreamSource(s).connect(analyser);
          const data = new Uint8Array(analyser.frequencyBinCount);
          const tick = () => {
            if (!active) return;
            analyser.getByteTimeDomainData(data);
            let sum = 0;
            for (let i = 0; i < data.length; i++) {
              const v = (data[i] - 128) / 128;
              sum += v * v;
            }
            const rms = Math.sqrt(sum / data.length);
            setMicPreviewLevel(Math.min(100, Math.round(rms * 380)));
            rafId = requestAnimationFrame(tick);
          };
          tick();
        })
        .catch(() => setMicPreviewLevel(0));
    }

    return () => {
      active = false;
      cancelAnimationFrame(rafId);
      stream?.getTracks().forEach((t) => t.stop());
      ctx?.close();
    };
  }, [devicesReleased, selectedMicId]);

  const currentSourceLabel = (() => {
    if (sourceType === "display") {
      const d = sources.displays.find((x) => x.id === sourceId);
      return d ? d.name : "主显示器（点击选择）";
    }
    const w = sources.windows.find((x) => x.id === sourceId);
    return w ? `${w.appName} · ${w.title}` : "选择应用窗口";
  })();

  const currentMicName =
    sources.microphones.find((m) => m.id === selectedMicId)?.name ?? "已关闭麦克风";

  const currentCamName =
    pip.enabled && selectedCamId
      ? sources.cameras.find((c) => c.id === selectedCamId)?.name ?? "已开启摄像头"
      : "已关闭摄像头";

  const handleStartRecording = async () => {
    if (!isTauriEnv()) {
      showToast("请在 macOS 桌面应用（npm run tauri:dev）中运行原生录屏");
      return;
    }
    if (sourceId === 0 && sources.displays.length === 0) {
      showToast("未检测到可用采集源，请先授予屏幕录制权限并刷新");
      return;
    }
    setStarting(true);
    setDevicesReleased(true);
    try {
      // 等待 WebView 释放麦克风/摄像头句柄，避免抢占 Mac mini 外置耳机麦
      await new Promise((r) => setTimeout(r, 150));
      const targetId = sourceId || sources.displays[0]?.id || 0;
      const hasValidCrop =
        cropEnabled &&
        (crop.top > 0.002 || crop.bottom > 0.002 || crop.left > 0.002 || crop.right > 0.002);
      await startScreenRecording({
        sourceType,
        sourceId: targetId,
        sourceLabel: currentSourceLabel,
        fps,
        recordSystemAudio: sysAudio,
        microphoneId: selectedMicId || null,
        cameraId: pip.enabled && selectedCamId ? selectedCamId : null,
        crop: hasValidCrop
          ? {
              x: crop.left,
              y: crop.top,
              width: Math.max(0.15, 1 - crop.left - crop.right),
              height: Math.max(0.15, 1 - crop.top - crop.bottom),
            }
          : null,
        showBorder: showRecBorder,
      });
    } catch (err) {
      setDevicesReleased(false);
      showToast(`启动录屏失败：${String(err)}`);
    } finally {
      setStarting(false);
    }
  };

  // 录制完成回到主窗后重新恢复录前设备预览
  useEffect(() => {
    const onVis = () => {
      if (!document.hidden) setDevicesReleased(false);
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  const permMissing =
    perms &&
    (!perms.screenRecording ||
      perms.microphone !== "authorized" ||
      perms.camera === "denied");

  const cornerClass = {
    tl: "top-4 left-4",
    tr: "top-4 right-4",
    bl: "bottom-4 left-4",
    br: "bottom-4 right-4",
  }[pip.corner];

  return (
    <div className="flex-1 flex flex-col min-h-0 p-3.5 gap-3 bg-[#0f1219]">
      {/* macOS 权限状态自检提示条（仅缺权限时展示） */}
      {permMissing && (
        <div className="px-3.5 py-2 rounded-lg border border-amber-500/30 bg-amber-500/10 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
          <div className="flex items-center gap-2 text-amber-200">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>
              权限状态：屏幕录制({perms.screenRecording ? "已授权" : "未授权"}) · 麦克风({perms.microphone === "authorized" ? "已授权" : "未授权"}) — 请点右侧「请求授权」或检查系统设置
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => refreshDevices(true)}
              className="h-7 px-2.5 rounded-md matte-btn text-[11px]"
            >
              请求授权
            </button>
            <button
              onClick={() =>
                openMacPrivacySettings(perms.screenRecording ? "microphone" : "screen")
              }
              className="h-7 px-2.5 rounded-md bg-amber-400/20 border border-amber-400/40 text-amber-200 hover:bg-amber-400/30 text-[11px]"
            >
              打开系统设置 (System Settings)
            </button>
          </div>
        </div>
      )}

      {/* 中央全幅自适应实时构图预览画布 */}
      <div className="flex-1 min-h-0 rounded-xl border border-white/[0.08] bg-[#0b0e14] flex items-center justify-center p-2.5 relative overflow-hidden">
        <div className="relative w-full h-full rounded-lg border border-white/[0.08] bg-[#131722] overflow-hidden flex flex-col">
          {/* 画布顶部采集摘要 */}
          <div className="h-8 px-3 border-b border-white/[0.06] flex items-center justify-between text-[11px] bg-[#161b26]">
            <div className="flex items-center gap-2 text-sky-300 truncate">
              {sourceType === "display" ? (
                <Monitor className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <AppWindow className="w-3.5 h-3.5 shrink-0" />
              )}
              <span className="truncate">{currentSourceLabel}</span>
            </div>
            <div className="flex items-center gap-2 mono text-slate-400 shrink-0">
              {cropEnabled && (
                <>
                  <button
                    onClick={() => setCrop({ top: 0.12, bottom: 0, left: 0, right: 0 })}
                    className="h-5 px-2 rounded matte-btn text-[10px] text-sky-300 font-sans"
                  >
                    一键去地址栏
                  </button>
                  <button
                    onClick={() => setCrop({ top: 0, bottom: 0, left: 0, right: 0 })}
                    title="还原完整画面"
                    className="h-5 px-2 rounded matte-btn text-[10px] flex items-center gap-1 font-sans"
                  >
                    <RotateCcw className="w-2.5 h-2.5" />
                    <span>还原</span>
                  </button>
                  <span className="text-sky-300">
                    {Math.round(imgNatural.w * (1 - crop.left - crop.right))}×
                    {Math.round(imgNatural.h * (1 - crop.top - crop.bottom))}
                  </span>
                  <span>·</span>
                </>
              )}
              <span>{fps} fps</span>
              <span>·</span>
              <span>ScreenCaptureKit</span>
            </div>
          </div>

          {/* 画面中央实时取景流（ScreenCaptureKit MJPEG + 方案 A 自由拖拽裁剪框） */}
          <div
            ref={previewContainerRef}
            className="flex-1 relative bg-[#0b0e14] flex items-center justify-center overflow-hidden"
          >
            {previewUrl && (
              <img
                key={previewRev}
                src={`${previewUrl}&v=${previewRev}`}
                alt="实时采集画面预览"
                onLoad={(e) => {
                  const img = e.currentTarget;
                  if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                    setImgNatural({ w: img.naturalWidth, h: img.naturalHeight });
                  }
                  setPreviewLoaded(true);
                }}
                onError={() => setPreviewLoaded(false)}
                className={`w-full h-full object-contain transition-opacity duration-150 ${
                  previewLoaded ? "opacity-100" : "opacity-0"
                }`}
              />
            )}

            {/* 方案 A：精准贴合实际视频区域的四边自由拖拽裁剪框 */}
            {previewLoaded && cropEnabled && mediaBox.width > 40 && mediaBox.height > 40 && (
              <div
                style={{
                  left: mediaBox.left,
                  top: mediaBox.top,
                  width: mediaBox.width,
                  height: mediaBox.height,
                }}
                className="absolute z-20 pointer-events-none"
              >
                {/* 四周暗角遮罩 */}
                <div
                  className="absolute top-0 left-0 right-0 bg-black/70"
                  style={{ height: `${crop.top * 100}%` }}
                />
                <div
                  className="absolute bottom-0 left-0 right-0 bg-black/70"
                  style={{ height: `${crop.bottom * 100}%` }}
                />
                <div
                  className="absolute left-0 bg-black/70"
                  style={{
                    top: `${crop.top * 100}%`,
                    bottom: `${crop.bottom * 100}%`,
                    width: `${crop.left * 100}%`,
                  }}
                />
                <div
                  className="absolute right-0 bg-black/70"
                  style={{
                    top: `${crop.top * 100}%`,
                    bottom: `${crop.bottom * 100}%`,
                    width: `${crop.right * 100}%`,
                  }}
                />

                {/* 蓝色高亮裁剪选框 + 四边居中拖拽手柄 */}
                <div
                  className="absolute border-2 border-sky-400"
                  style={{
                    top: `${crop.top * 100}%`,
                    bottom: `${crop.bottom * 100}%`,
                    left: `${crop.left * 100}%`,
                    right: `${crop.right * 100}%`,
                  }}
                >
                  <div
                    onMouseDown={(e) => beginCropDrag("top", e)}
                    title="上下拖动裁掉浏览器地址栏"
                    className="pointer-events-auto absolute -top-2 left-1/2 -translate-x-1/2 w-16 h-3.5 rounded-full bg-sky-400 border border-slate-950 cursor-ns-resize flex items-center justify-center shadow"
                  >
                    <span className="w-6 h-0.5 rounded bg-slate-950" />
                  </div>
                  <div
                    onMouseDown={(e) => beginCropDrag("bottom", e)}
                    title="上下拖动裁掉底部区域"
                    className="pointer-events-auto absolute -bottom-2 left-1/2 -translate-x-1/2 w-16 h-3.5 rounded-full bg-sky-400 border border-slate-950 cursor-ns-resize flex items-center justify-center shadow"
                  >
                    <span className="w-6 h-0.5 rounded bg-slate-950" />
                  </div>
                  <div
                    onMouseDown={(e) => beginCropDrag("left", e)}
                    title="左右拖动裁掉左侧边距"
                    className="pointer-events-auto absolute -left-2 top-1/2 -translate-y-1/2 w-3.5 h-12 rounded-full bg-sky-400 border border-slate-950 cursor-ew-resize flex items-center justify-center shadow"
                  >
                    <span className="w-0.5 h-5 rounded bg-slate-950" />
                  </div>
                  <div
                    onMouseDown={(e) => beginCropDrag("right", e)}
                    title="左右拖动裁掉右侧边距"
                    className="pointer-events-auto absolute -right-2 top-1/2 -translate-y-1/2 w-3.5 h-12 rounded-full bg-sky-400 border border-slate-950 cursor-ew-resize flex items-center justify-center shadow"
                  >
                    <span className="w-0.5 h-5 rounded bg-slate-950" />
                  </div>
                </div>
              </div>
            )}

            {!previewLoaded && (
              <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center space-y-2 bg-[#131722]">
                <div className="w-11 h-11 rounded-xl bg-white/[0.04] border border-white/[0.08] flex items-center justify-center">
                  <ShieldCheck className="w-5 h-5 text-sky-400" />
                </div>
                <div className="text-sm font-medium text-slate-200">
                  {sourceId > 0
                    ? "正在连接实时预览画面..."
                    : "选择下方显示器或应用窗口即可实时预览"}
                </div>
                <p className="text-xs text-slate-400 max-w-md leading-relaxed">
                  屏幕、摄像头与音轨将独立分轨落盘；若画面未显示，请先确认已授予 macOS 屏幕录制权限。
                </p>
              </div>
            )}

            {/* 摄像头开启时，在左上角浮现轻巧的画中画位置/形状快捷调节胶囊 */}
            {pip.enabled && selectedCamId && (
              <div className="absolute top-2.5 right-2.5 z-30 flex items-center gap-1.5 text-[11px]">
                <button
                  onClick={() =>
                    updatePip({
                      corner:
                        pip.corner === "br"
                          ? "bl"
                          : pip.corner === "bl"
                            ? "tl"
                            : pip.corner === "tl"
                              ? "tr"
                              : "br",
                    })
                  }
                  className="h-6 px-2.5 rounded-md bg-[#131722]/85 border border-white/15 text-slate-200 hover:bg-[#1e2433] backdrop-blur-sm"
                >
                  切换画中画角落
                </button>
                <button
                  onClick={() =>
                    updatePip({
                      shape: pip.shape === "rounded" ? "circle" : "rounded",
                    })
                  }
                  className="h-6 px-2.5 rounded-md bg-[#131722]/85 border border-white/15 text-slate-200 hover:bg-[#1e2433] backdrop-blur-sm"
                >
                  {pip.shape === "circle" ? "圆形" : "圆角"}
                </button>
              </div>
            )}
          </div>

          {/* 实时摄像头画中画预览框（仅真正开启且选中摄像头时显示） */}
          {pip.enabled && selectedCamId && (
            <div
              className={`absolute ${cornerClass} z-20 overflow-hidden border border-white/25 shadow-2xl bg-[#1c2333] flex items-center justify-center transition-all`}
              style={{
                width: pip.shape === "circle" ? 112 : 168,
                height: pip.shape === "circle" ? 112 : 102,
                borderRadius: pip.shape === "circle" ? 9999 : 12,
              }}
            >
              <video
                ref={camVideoRef}
                autoPlay
                muted
                playsInline
                className="w-full h-full object-cover"
              />
            </div>
          )}
        </div>
      </div>

      {/* 底部 OBS 风格哑光扁平控制坞 */}
      <div className="rounded-xl border border-white/[0.08] bg-[#141822] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5 shrink-0">
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {/* 1. 自定义哑光录制源选择器 */}
          <div className="relative">
            <button
              onClick={() => {
                setSourceMenuOpen((v) => !v);
                setMicMenuOpen(false);
                setCamMenuOpen(false);
              }}
              className="h-8 px-2.5 rounded-lg matte-btn flex items-center gap-2 max-w-[230px]"
            >
              <Monitor className="w-3.5 h-3.5 text-sky-400 shrink-0" />
              <span className="truncate">{currentSourceLabel}</span>
              <ChevronDown className="w-3.5 h-3.5 opacity-60 shrink-0" />
            </button>

            {sourceMenuOpen && (
              <div className="absolute bottom-full mb-1.5 left-0 w-72 max-h-72 overflow-y-auto thin-sb rounded-lg border border-white/12 bg-[#1a1f2c] p-1.5 shadow-2xl z-40 space-y-1">
                <div className="px-2 py-1 text-[10px] font-semibold text-slate-400 uppercase tracking-wider">
                  全屏显示器
                </div>
                {sources.displays.length === 0 ? (
                  <div className="px-2 py-1.5 text-[11px] text-slate-500">
                    暂无可用显示器（请点右侧刷新或检查权限）
                  </div>
                ) : (
                  sources.displays.map((d) => (
                    <button
                      key={`d-${d.id}`}
                      onClick={() => {
                        setSourceType("display");
                        setSourceId(d.id);
                        setSourceMenuOpen(false);
                      }}
                      className={`w-full h-8 px-2 rounded-md text-left flex items-center justify-between text-xs ${
                        sourceType === "display" && sourceId === d.id
                          ? "bg-sky-500/15 text-sky-300"
                          : "text-slate-300 hover:bg-white/5"
                      }`}
                    >
                      <span className="truncate">{d.name}</span>
                    </button>
                  ))
                )}

                <div className="px-2 pt-2 pb-1 text-[10px] font-semibold text-slate-400 uppercase tracking-wider border-t border-white/[0.06]">
                  应用窗口（含独立全屏 Space 应用）
                </div>
                {sources.windows.map((w) => (
                  <button
                    key={`w-${w.id}`}
                    onClick={() => {
                      setSourceType("window");
                      setSourceId(w.id);
                      setCrop({ top: 0, bottom: 0, left: 0, right: 0 });
                      setSourceMenuOpen(false);
                    }}
                    className={`w-full h-8 px-2 rounded-md text-left flex items-center justify-between gap-2 text-xs ${
                      sourceType === "window" && sourceId === w.id
                        ? "bg-sky-500/15 text-sky-300"
                        : "text-slate-300 hover:bg-white/5"
                    }`}
                  >
                    <span className="truncate">
                      {w.appName} · {w.title}
                    </span>
                    <div className="flex items-center gap-1 shrink-0">
                      {w.isFullScreen && (
                        <span className="text-[9px] px-1.5 py-0.5 rounded bg-purple-500/20 text-purple-300">
                          全屏
                        </span>
                      )}
                      <span className="text-[10px] mono text-slate-500">
                        {w.width}×{w.height}
                      </span>
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* 刷新采集源 */}
          <button
            onClick={() => refreshDevices(false)}
            disabled={loadingSources}
            title="刷新显示器、窗口与音视频设备"
            className="w-8 h-8 rounded-lg matte-btn flex items-center justify-center"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loadingSources ? "animate-spin" : ""}`} />
          </button>

          {/* 2. 摄像头选择器 */}
          <div className="relative">
            <button
              onClick={() => {
                setCamMenuOpen((v) => !v);
                setSourceMenuOpen(false);
                setMicMenuOpen(false);
              }}
              className={`h-8 px-2.5 rounded-lg flex items-center gap-1.5 max-w-[155px] ${
                pip.enabled && selectedCamId ? "matte-btn-active" : "matte-btn"
              }`}
            >
              <Camera className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{currentCamName}</span>
            </button>

            {camMenuOpen && (
              <div className="absolute bottom-full mb-1.5 left-0 w-56 rounded-lg border border-white/12 bg-[#1a1f2c] p-1 shadow-2xl z-40 space-y-0.5">
                <button
                  onClick={() => {
                    updatePip({ enabled: false });
                    setSelectedCamId("");
                    setCamMenuOpen(false);
                  }}
                  className="w-full h-8 px-2 rounded-md text-left text-xs text-slate-300 hover:bg-white/5"
                >
                  关闭摄像头画中画
                </button>
                {sources.cameras.map((c) => (
                  <button
                    key={c.id}
                    onClick={() => {
                      updatePip({ enabled: true });
                      setSelectedCamId(c.id);
                      setCamMenuOpen(false);
                    }}
                    className={`w-full h-8 px-2 rounded-md text-left text-xs truncate ${
                      pip.enabled && selectedCamId === c.id
                        ? "bg-sky-500/15 text-sky-300"
                        : "text-slate-300 hover:bg-white/5"
                    }`}
                  >
                    {c.name}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* 3. 麦克风选择器 + 电平条 */}
          <div className="relative flex items-center gap-1.5 h-8 px-2.5 rounded-lg matte-btn">
            <button
              onClick={() => {
                setMicMenuOpen((v) => !v);
                setSourceMenuOpen(false);
                setCamMenuOpen(false);
              }}
              className="flex items-center gap-1.5 max-w-[130px]"
            >
              {selectedMicId ? (
                <Mic className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              ) : (
                <MicOff className="w-3.5 h-3.5 text-slate-500 shrink-0" />
              )}
              <span className="truncate">{currentMicName}</span>
            </button>
            <div className="w-14 h-1.5 rounded-full bg-[#2a3142] overflow-hidden shrink-0">
              <div
                className="h-full rounded-full bg-emerald-400 transition-all duration-75"
                style={{ width: `${selectedMicId ? micPreviewLevel : 0}%` }}
              />
            </div>

            {micMenuOpen && (
              <div className="absolute bottom-full mb-1.5 left-0 w-60 rounded-lg border border-white/12 bg-[#1a1f2c] p-1 shadow-2xl z-40 space-y-0.5">
                <button
                  onClick={() => {
                    setSelectedMicId("");
                    setMicMenuOpen(false);
                  }}
                  className="w-full h-8 px-2 rounded-md text-left text-xs text-slate-300 hover:bg-white/5"
                >
                  静音（不录麦克风）
                </button>
                {sources.microphones.map((m) => (
                  <button
                    key={m.id}
                    onClick={() => {
                      setSelectedMicId(m.id);
                      setMicMenuOpen(false);
                    }}
                    className={`w-full h-8 px-2 rounded-md text-left text-xs truncate ${
                      selectedMicId === m.id
                        ? "bg-sky-500/15 text-sky-300"
                        : "text-slate-300 hover:bg-white/5"
                    }`}
                  >
                    {m.name}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* 4. 系统内录开关 */}
          <button
            onClick={() => setSysAudio((v) => !v)}
            className={`h-8 px-2.5 rounded-lg flex items-center gap-1.5 ${
              sysAudio ? "matte-btn-active" : "matte-btn"
            }`}
          >
            {sysAudio ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
            <span>系统音</span>
          </button>

          {/* 5. 画面裁剪开关 + 录中防录入红框提示开关 */}
          <button
            onClick={() => setCropEnabled((v) => !v)}
            title="开启后可直接在预览画布拖动四边裁剪（如裁掉浏览器地址栏）"
            className={`h-8 px-2.5 rounded-lg flex items-center gap-1.5 ${
              cropEnabled ? "matte-btn-active" : "matte-btn"
            }`}
          >
            <Crop className="w-3.5 h-3.5" />
            <span>裁剪</span>
          </button>

          <button
            onClick={() => setShowRecBorder((v) => !v)}
            title="录制时在屏幕区域外缘显示防录入红框提示（绝不会录进视频）"
            className={`h-8 px-2.5 rounded-lg flex items-center gap-1.5 ${
              showRecBorder ? "matte-btn-active" : "matte-btn"
            }`}
          >
            <SquareDashed className="w-3.5 h-3.5 text-rose-400" />
            <span>红框</span>
          </button>

          {/* 6. 帧率切换 */}
          <button
            onClick={() => setFps((v) => (v === 60 ? 30 : 60))}
            className="h-8 px-2.5 rounded-lg matte-btn mono"
          >
            {fps} fps
          </button>
        </div>

        {/* 右侧：开始录制主按钮 */}
        <button
          onClick={handleStartRecording}
          disabled={starting}
          className="h-8 px-4 rounded-lg bg-red-500 hover:bg-red-400 text-white text-xs font-semibold flex items-center gap-1.5 transition disabled:opacity-50"
        >
          <Radio className="w-3.5 h-3.5" />
          <span>{starting ? "正在启动..." : "开始录制"}</span>
        </button>
      </div>
    </div>
  );
}
