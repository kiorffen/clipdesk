import { useEffect, useState } from "react";
import { CheckCircle2, Cloud, Eye, EyeOff, Loader2, X, XCircle, Zap } from "lucide-react";
import { saveSettings, testAsrConnection } from "../../services/tauri";
import { useAppStore } from "../../stores/appStore";
import type { AppSettings, AsrProviderKey, AsrTestResult } from "../../types";

const DASHSCOPE_MODELS = [
  {
    id: "paraformer-realtime-v2",
    badge: "推荐",
    desc: "通用最强：中英混杂/方言/标点最稳",
  },
  {
    id: "fun-asr-realtime",
    badge: "抗噪强",
    desc: "新一代轻量模型：嘈杂环境与低延迟更优",
  },
];

export function SettingsModal() {
  const open = useAppStore((s) => s.settingsModalOpen);
  const setOpen = useAppStore((s) => s.setSettingsModalOpen);
  const settings = useAppStore((s) => s.settings);
  const setSettings = useAppStore((s) => s.setSettings);
  const showToast = useAppStore((s) => s.showToast);

  const [draft, setDraft] = useState<AppSettings>(settings);
  const [showKey, setShowKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testResult, setTestResult] = useState<AsrTestResult | null>(null);

  useEffect(() => {
    if (open) {
      setDraft(JSON.parse(JSON.stringify(settings)));
      setTestResult(null);
      setShowKey(false);
    }
  }, [open, settings]);

  if (!open) return null;

  const active = draft.asr.activeProvider;

  const setProvider = (p: AsrProviderKey) => {
    setTestResult(null);
    setDraft((prev) => ({
      ...prev,
      asr: { ...prev.asr, activeProvider: p },
    }));
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await testAsrConnection(draft.asr);
      setTestResult(res);
    } catch (err) {
      setTestResult({
        ok: false,
        provider: active,
        message: String(err),
        latencyMs: 0,
      });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await saveSettings(draft);
      setSettings(draft);
      setOpen(false);
      showToast(
        `已保存设置：当前启用 ${
          draft.asr.activeProvider === "dashscope" ? "阿里云百炼（通义）" : "火山引擎（豆包语音）"
        }`,
      );
    } catch (err) {
      showToast(`保存设置失败: ${String(err)}`);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm">
      <div className="w-full max-w-xl rounded-xl border border-white/12 bg-[#151923] shadow-2xl overflow-hidden flex flex-col">
        {/* 弹窗头 */}
        <div className="px-4 py-3 border-b border-white/[0.08] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Cloud className="w-4 h-4 text-sky-400" />
            <div>
              <h2 className="text-sm font-semibold text-slate-100">
                云端自动字幕引擎设置（Settings）
              </h2>
              <p className="text-[11px] text-slate-400">
                纯云端直连，无需下载本地模型、无需自建 OSS / TOS；密钥仅安全存于本机（0600 权限）
              </p>
            </div>
          </div>
          <button
            onClick={() => setOpen(false)}
            className="w-7 h-7 rounded-md flex items-center justify-center text-slate-400 hover:bg-white/10"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 内容区 */}
        <div className="p-4 space-y-4 text-xs max-h-[72vh] overflow-y-auto thin-sb">
          {/* 服务商切换 */}
          <div className="space-y-1.5">
            <div className="text-[11px] text-slate-400">启用服务商</div>
            <div className="grid grid-cols-2 gap-2.5">
              <button
                onClick={() => setProvider("dashscope")}
                className={`p-3 rounded-lg text-left transition ${
                  active === "dashscope" ? "matte-btn-active" : "matte-btn"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-100">阿里云百炼 · 通义</span>
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300">
                    WS 免 OSS
                  </span>
                </div>
                <div className="text-[11px] text-slate-400 mt-1">
                  Paraformer / 千问实时语音流直传
                </div>
              </button>

              <button
                onClick={() => setProvider("volcengine")}
                className={`p-3 rounded-lg text-left transition ${
                  active === "volcengine" ? "matte-btn-active" : "matte-btn"
                }`}
              >
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-100">火山引擎 · 豆包语音</span>
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300">
                    Flash 免 TOS
                  </span>
                </div>
                <div className="text-[11px] text-slate-400 mt-1">
                  大模型录音文件极速版 Base64 直传
                </div>
              </button>
            </div>
          </div>

          {/* 阿里云百炼配置表单 */}
          {active === "dashscope" ? (
            <div className="p-3.5 rounded-lg border border-white/[0.07] bg-[#10131b] space-y-3">
              <div className="space-y-1">
                <label className="text-[11px] text-slate-400 flex items-center justify-between">
                  <span>DashScope API Key</span>
                  <button
                    type="button"
                    onClick={() => setShowKey((v) => !v)}
                    className="text-slate-400 hover:text-slate-200 flex items-center gap-1"
                  >
                    {showKey ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                    <span>{showKey ? "隐藏" : "显示"}</span>
                  </button>
                </label>
                <input
                  type={showKey ? "text" : "password"}
                  value={draft.asr.dashscope.apiKey}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      asr: {
                        ...prev.asr,
                        dashscope: { ...prev.asr.dashscope, apiKey: e.target.value },
                      },
                    }))
                  }
                  placeholder="输入 sk-xxxxxxxxxxxxxxxx"
                  className="w-full h-8 px-2.5 rounded-md mono text-xs matte-input"
                />
              </div>

              <div className="space-y-1.5">
                <label className="text-[11px] text-slate-400">识别模型（推荐默认 paraformer-realtime-v2）</label>
                <div className="grid grid-cols-2 gap-2">
                  {DASHSCOPE_MODELS.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() =>
                        setDraft((prev) => ({
                          ...prev,
                          asr: {
                            ...prev.asr,
                            dashscope: { ...prev.asr.dashscope, model: m.id },
                          },
                        }))
                      }
                      className={`p-2 rounded-lg text-left transition ${
                        draft.asr.dashscope.model === m.id ? "matte-btn-active" : "matte-btn"
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="mono text-[11px] font-medium text-slate-100 truncate">
                          {m.id}
                        </span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-sky-500/15 text-sky-300 shrink-0">
                          {m.badge}
                        </span>
                      </div>
                      <div className="text-[10px] text-slate-400 mt-0.5">{m.desc}</div>
                    </button>
                  ))}
                </div>
                <input
                  type="text"
                  value={draft.asr.dashscope.model}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      asr: {
                        ...prev.asr,
                        dashscope: { ...prev.asr.dashscope, model: e.target.value },
                      },
                    }))
                  }
                  placeholder="也可手动输入其他百炼实时 ASR 模型名"
                  className="w-full h-8 px-2.5 rounded-md mono text-xs matte-input"
                />
              </div>

              <div className="space-y-1">
                <label className="text-[11px] text-slate-400">
                  WebSocket 接入端点（默认即可，无需修改）
                </label>
                <input
                  type="text"
                  value={draft.asr.dashscope.endpoint}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      asr: {
                        ...prev.asr,
                        dashscope: { ...prev.asr.dashscope, endpoint: e.target.value },
                      },
                    }))
                  }
                  className="w-full h-8 px-2.5 rounded-md mono text-xs matte-input"
                />
              </div>
            </div>
          ) : (
            /* 火山引擎配置表单 */
            <div className="p-3.5 rounded-lg border border-white/[0.07] bg-[#10131b] space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-[11px] text-slate-400">火山控制台鉴权方式</span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      setDraft((prev) => ({
                        ...prev,
                        asr: {
                          ...prev.asr,
                          volcengine: { ...prev.asr.volcengine, authMode: "apikey" },
                        },
                      }))
                    }
                    className={`h-6 px-2.5 rounded text-[11px] ${
                      draft.asr.volcengine.authMode === "apikey"
                        ? "matte-btn-active"
                        : "matte-btn"
                    }`}
                  >
                    新版 X-Api-Key
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setDraft((prev) => ({
                        ...prev,
                        asr: {
                          ...prev.asr,
                          volcengine: { ...prev.asr.volcengine, authMode: "token" },
                        },
                      }))
                    }
                    className={`h-6 px-2.5 rounded text-[11px] ${
                      draft.asr.volcengine.authMode === "token"
                        ? "matte-btn-active"
                        : "matte-btn"
                    }`}
                  >
                    App ID + Access Token
                  </button>
                </div>
              </div>

              {draft.asr.volcengine.authMode === "apikey" ? (
                <div className="space-y-1">
                  <label className="text-[11px] text-slate-400 flex items-center justify-between">
                    <span>火山引擎 API Key（X-Api-Key）</span>
                    <button
                      type="button"
                      onClick={() => setShowKey((v) => !v)}
                      className="text-slate-400 hover:text-slate-200 flex items-center gap-1"
                    >
                      {showKey ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                      <span>{showKey ? "隐藏" : "显示"}</span>
                    </button>
                  </label>
                  <input
                    type={showKey ? "text" : "password"}
                    value={draft.asr.volcengine.apiKey}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        asr: {
                          ...prev.asr,
                          volcengine: { ...prev.asr.volcengine, apiKey: e.target.value },
                        },
                      }))
                    }
                    placeholder="输入火山语音控制台 API Key"
                    className="w-full h-8 px-2.5 rounded-md mono text-xs matte-input"
                  />
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2.5">
                  <div className="space-y-1">
                    <label className="text-[11px] text-slate-400">App ID (X-Api-App-Key)</label>
                    <input
                      type="text"
                      value={draft.asr.volcengine.appId}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          asr: {
                            ...prev.asr,
                            volcengine: { ...prev.asr.volcengine, appId: e.target.value },
                          },
                        }))
                      }
                      placeholder="例如 1234567890"
                      className="w-full h-8 px-2.5 rounded-md mono text-xs matte-input"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[11px] text-slate-400">Access Token (X-Api-Access-Key)</label>
                    <input
                      type={showKey ? "text" : "password"}
                      value={draft.asr.volcengine.accessToken}
                      onChange={(e) =>
                        setDraft((prev) => ({
                          ...prev,
                          asr: {
                            ...prev.asr,
                            volcengine: { ...prev.asr.volcengine, accessToken: e.target.value },
                          },
                        }))
                      }
                      placeholder="输入 Access Token"
                      className="w-full h-8 px-2.5 rounded-md mono text-xs matte-input"
                    />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2.5">
                <div className="space-y-1">
                  <label className="text-[11px] text-slate-400">Resource ID</label>
                  <input
                    type="text"
                    value={draft.asr.volcengine.resourceId}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        asr: {
                          ...prev.asr,
                          volcengine: { ...prev.asr.volcengine, resourceId: e.target.value },
                        },
                      }))
                    }
                    className="w-full h-8 px-2.5 rounded-md mono text-xs matte-input"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] text-slate-400">Flash 接口地址</label>
                  <input
                    type="text"
                    value={draft.asr.volcengine.endpoint}
                    onChange={(e) =>
                      setDraft((prev) => ({
                        ...prev,
                        asr: {
                          ...prev.asr,
                          volcengine: { ...prev.asr.volcengine, endpoint: e.target.value },
                        },
                      }))
                    }
                    className="w-full h-8 px-2.5 rounded-md mono text-xs matte-input"
                  />
                </div>
              </div>
            </div>
          )}

          {/* 录制目录配置 */}
          <div className="space-y-1">
            <label className="text-[11px] text-slate-400">分轨录屏文件默认存储目录</label>
            <input
              type="text"
              value={draft.recordingsDir}
              onChange={(e) => setDraft((prev) => ({ ...prev, recordingsDir: e.target.value }))}
              className="w-full h-8 px-2.5 rounded-md mono text-xs matte-input"
            />
          </div>

          {/* 连接测试结果 */}
          {testResult && (
            <div
              className={`px-3 py-2 rounded-lg border flex items-start gap-2 text-[11px] ${
                testResult.ok
                  ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-300"
                  : "bg-red-500/10 border-red-500/30 text-red-300"
              }`}
            >
              {testResult.ok ? (
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              ) : (
                <XCircle className="w-4 h-4 shrink-0 mt-0.5" />
              )}
              <div className="leading-relaxed">
                <div>{testResult.message}</div>
                {testResult.latencyMs > 0 && (
                  <div className="mono opacity-75 mt-0.5">延迟：{testResult.latencyMs} ms</div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* 底部动作栏 */}
        <div className="px-4 py-3 border-t border-white/[0.08] bg-[#12161f] flex items-center justify-between">
          <button
            onClick={handleTest}
            disabled={testing}
            className="h-8 px-3 rounded-lg text-xs matte-btn flex items-center gap-1.5 disabled:opacity-50"
          >
            {testing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Zap className="w-3.5 h-3.5 text-amber-400" />
            )}
            <span>{testing ? "检测中..." : "测试连接"}</span>
          </button>

          <div className="flex items-center gap-2">
            <button onClick={() => setOpen(false)} className="h-8 px-3 rounded-lg text-xs matte-btn">
              取消
            </button>
            <button
              onClick={handleSave}
              disabled={saving}
              className="h-8 px-4 rounded-lg text-xs font-semibold bg-sky-400 hover:bg-sky-300 text-slate-950 transition disabled:opacity-50"
            >
              {saving ? "保存中..." : "保存并启用"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
