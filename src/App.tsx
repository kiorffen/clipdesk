import { useEffect } from "react";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { TopBar } from "./components/layout/TopBar";
import { RecorderView } from "./components/recorder/RecorderView";
import { CapsuleWindow } from "./components/recorder/CapsuleWindow";
import { EditorView } from "./components/editor/EditorView";
import { SettingsModal } from "./components/settings/SettingsModal";
import { ExportModal } from "./components/settings/ExportModal";
import {
  importLocalMedia,
  isTauriEnv,
  listSavedRecordings,
  loadDraftsStore,
  loadSettings,
  onRecordingCompleted,
  saveDraftsStore,
} from "./services/tauri";
import { useAppStore } from "./stores/appStore";

const VIDEO_EXTS = new Set(["mp4", "mov", "mkv", "webm", "m4v"]);

export default function App() {
  const isCapsule =
    typeof window !== "undefined" &&
    new URLSearchParams(window.location.search).get("window") === "capsule";

  const mode = useAppStore((s) => s.mode);
  const toastMessage = useAppStore((s) => s.toastMessage);
  const setSettings = useAppStore((s) => s.setSettings);
  const setMode = useAppStore((s) => s.setMode);
  const addImportedMedia = useAppStore((s) => s.addImportedMedia);
  const addRecordedMedia = useAppStore((s) => s.addRecordedMedia);
  const hydrateDrafts = useAppStore((s) => s.hydrateDrafts);
  const draftsHydrated = useAppStore((s) => s.draftsHydrated);
  const draftRevision = useAppStore((s) => s.draftRevision);
  const setDraftSaveState = useAppStore((s) => s.setDraftSaveState);
  const showToast = useAppStore((s) => s.showToast);

  useEffect(() => {
    if (isCapsule || !isTauriEnv()) return;

    // 1. 加载本地安全配置 + 自动扫描历史录屏 + 自动恢复上次剪辑草稿
    loadSettings()
      .then((s) => setSettings(s))
      .catch(() => {});

    loadDraftsStore()
      .then((store) => hydrateDrafts(store))
      .catch(() => hydrateDrafts({ activeDraftId: "", drafts: [] }));

    listSavedRecordings()
      .then((list) => {
        for (let i = list.length - 1; i >= 0; i--) {
          addRecordedMedia(list[i], false);
        }
      })
      .catch(() => {});

    // 2. 监听悬浮胶囊结束录制回流事件（支持解耦：存库继续录 / 直达剪辑）
    let unlistenRec: (() => void) | null = null;
    onRecordingCompleted(({ action, recording }) => {
      if (action === "edit") {
        // 若当前工作台已有其他视频或字幕，自动将旧项目保存到草稿箱并开启独立新草稿，避免两段录屏混拼到同一轨道
        const st = useAppStore.getState();
        const hadExisting = st.clips.length > 0 || st.subtitles.length > 0;
        if (hadExisting) {
          st.createNewDraft(recording.bundle.name);
        }
        addRecordedMedia(recording, true);
        setMode("edit");
        showToast(
          hadExisting
            ? `已自动归档旧草稿，新录屏「${recording.bundle.name}」已独立进入剪辑`
            : `录屏「${recording.bundle.name}」已分轨加入时间轴`,
        );
      } else {
        addRecordedMedia(recording, false);
        showToast(`录屏「${recording.bundle.name}」已存入素材库，可继续录制下一段`);
      }
    }).then((fn) => {
      unlistenRec = fn;
    });

    // 3. 监听 macOS 原生文件拖放导入视频
    let unlistenDrop: (() => void) | null = null;
    getCurrentWebview()
      .onDragDropEvent(async (event) => {
        if (event.payload.type !== "drop") return;
        const paths = event.payload.paths.filter((p) => {
          const ext = p.split(".").pop()?.toLowerCase() ?? "";
          return VIDEO_EXTS.has(ext);
        });
        if (paths.length === 0) return;
        let imported = 0;
        for (const p of paths) {
          try {
            const reg = await importLocalMedia(p);
            addImportedMedia(reg, true);
            imported += 1;
          } catch {
            // ignore unsupported file
          }
        }
        if (imported > 0) {
          setMode("edit");
          showToast(`已拖入 ${imported} 个本地视频并加入时间轴`);
        }
      })
      .then((fn) => {
        unlistenDrop = fn;
      });

    return () => {
      unlistenRec?.();
      unlistenDrop?.();
    };
  }, [addImportedMedia, addRecordedMedia, hydrateDrafts, isCapsule, setMode, setSettings, showToast]);

  // 剪辑草稿 500ms 防抖原子自动保存
  useEffect(() => {
    if (isCapsule || !isTauriEnv() || !draftsHydrated || draftRevision === 0) return;
    setDraftSaveState("saving");
    const timer = setTimeout(() => {
      const snapshot = useAppStore.getState().buildDraftsStoreSnapshot();
      saveDraftsStore(snapshot)
        .then(() => setDraftSaveState("saved"))
        .catch(() => setDraftSaveState("idle"));
    }, 500);
    return () => clearTimeout(timer);
  }, [draftRevision, draftsHydrated, isCapsule, setDraftSaveState]);

  if (isCapsule) {
    return <CapsuleWindow />;
  }

  return (
    <div className="w-screen h-screen flex flex-col bg-[#0f1219] text-slate-200 overflow-hidden relative">
      <TopBar />
      {mode === "record" ? <RecorderView /> : <EditorView />}
      <SettingsModal />
      <ExportModal />

      {toastMessage && (
        <div className="fixed top-14 left-1/2 -translate-x-1/2 z-50 px-3.5 py-1.5 rounded-lg text-xs border border-sky-400/35 bg-[#1b2232]/95 text-slate-100 shadow-2xl pointer-events-none">
          {toastMessage}
        </div>
      )}
    </div>
  );
}
