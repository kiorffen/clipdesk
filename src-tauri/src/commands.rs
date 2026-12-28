use crate::asr::{self, AsrTestResult};
use crate::capture::{
    self, CaptureManager, CaptureSources, PermissionStatus, RecordedBundle, StartRecordingConfig,
};
use crate::drafts::{self, DraftsStore};
use crate::ffmpeg::{
    self, ExportRequest, MediaMetadata, SubtitleItem, TimelineClipInput,
};
use crate::media_server::MediaServer;
use crate::settings::{self, AppSettings, AsrSettings};
use serde::Serialize;
use std::path::PathBuf;
use tauri::{AppHandle, Emitter, Manager, State};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RegisteredMedia {
    pub media_id: String,
    pub stream_url: String,
    pub metadata: MediaMetadata,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RegisteredRecording {
    pub bundle: RecordedBundle,
    pub screen: RegisteredMedia,
    pub camera_stream_url: Option<String>,
    pub mic_stream_url: Option<String>,
    pub sys_audio_stream_url: Option<String>,
}

#[tauri::command]
pub fn load_settings(app: AppHandle) -> Result<AppSettings, String> {
    settings::load(&app)
}

#[tauri::command]
pub fn save_settings(app: AppHandle, settings_data: AppSettings) -> Result<(), String> {
    settings::save(&app, &settings_data)
}

#[tauri::command]
pub fn load_drafts_store(
    app: AppHandle,
    media_server: State<'_, MediaServer>,
) -> Result<DraftsStore, String> {
    drafts::load(&app, &media_server)
}

#[tauri::command]
pub fn save_drafts_store(app: AppHandle, store: DraftsStore) -> Result<(), String> {
    drafts::save(&app, &store)
}

#[tauri::command]
pub async fn test_asr_connection(asr_settings: AsrSettings) -> AsrTestResult {
    asr::test_provider(&asr_settings).await
}

#[tauri::command]
pub async fn transcribe_timeline_asr(
    app: AppHandle,
    asr_settings: AsrSettings,
    clips: Vec<TimelineClipInput>,
) -> Result<Vec<SubtitleItem>, String> {
    asr::transcribe_timeline(&app, &asr_settings, &clips).await
}

#[tauri::command]
pub async fn import_local_media(
    media_server: State<'_, MediaServer>,
    path: String,
) -> Result<RegisteredMedia, String> {
    let pb = PathBuf::from(&path);
    if !pb.exists() {
        return Err(format!("文件不存在: {path}"));
    }
    let metadata = ffmpeg::probe_media(&pb).await?;
    let (media_id, stream_url) = media_server.register_file(pb);
    Ok(RegisteredMedia {
        media_id,
        stream_url,
        metadata,
    })
}

#[tauri::command]
pub async fn export_video(app: AppHandle, request: ExportRequest) -> Result<String, String> {
    ffmpeg::export_timeline(&app, request).await
}

#[tauri::command]
pub fn save_srt_file(path: String, subtitles: Vec<SubtitleItem>) -> Result<(), String> {
    let content = ffmpeg::build_srt_content(&subtitles);
    std::fs::write(&path, content).map_err(|e| format!("写入 SRT 字幕文件失败: {e}"))
}

#[tauri::command]
pub async fn reveal_in_finder(path: String) -> Result<(), String> {
    tokio::process::Command::new("open")
        .arg("-R")
        .arg(&path)
        .status()
        .await
        .map_err(|e| format!("无法在访达中打开: {e}"))?;
    Ok(())
}

/// 将视频文件或分轨录屏目录安全移入 macOS 废纸篓以释放磁盘空间
#[tauri::command]
pub async fn trash_media_on_disk(video_path: String, kind: String) -> Result<(), String> {
    let pb = PathBuf::from(&video_path);
    if !pb.exists() {
        return Ok(());
    }
    // 分轨录屏文件存放在独立 rec_* 目录下，清理时将整个录屏会话目录移入废纸篓
    let target = if kind == "recorded" {
        if let Some(parent) = pb.parent() {
            let is_rec_dir = parent
                .file_name()
                .and_then(|s| s.to_str())
                .map(|n| n.starts_with("rec_"))
                .unwrap_or(false);
            if is_rec_dir {
                parent.to_path_buf()
            } else {
                pb
            }
        } else {
            pb
        }
    } else {
        pb
    };

    capture::trash_local_path(target.to_string_lossy().to_string()).await
}

/// 启动时扫描本地录屏目录，自动还原所有历史分轨录屏到统一素材库
#[tauri::command]
pub async fn list_saved_recordings(
    app: AppHandle,
    media_server: State<'_, MediaServer>,
) -> Result<Vec<RegisteredRecording>, String> {
    let app_settings = settings::load(&app)?;
    let root = PathBuf::from(&app_settings.recordings_dir);
    if !root.exists() {
        return Ok(Vec::new());
    }

    let mut dirs: Vec<PathBuf> = std::fs::read_dir(&root)
        .map_err(|e| format!("读取录屏目录失败: {e}"))?
        .filter_map(|entry| entry.ok().map(|e| e.path()))
        .filter(|p| p.is_dir() && p.join("screen.mp4").exists())
        .collect();

    // 按目录名（含时间戳 rec_YYYYMMDD_HHMMSS）倒序排列，最新在前
    dirs.sort_by(|a, b| b.file_name().cmp(&a.file_name()));
    dirs.truncate(50);

    let mut results = Vec::new();
    for dir in dirs {
        let screen_pb = dir.join("screen.mp4");
        let metadata = match ffmpeg::probe_media(&screen_pb).await {
            Ok(m) => m,
            Err(_) => continue,
        };
        let (media_id, stream_url) = media_server.register_file(screen_pb.clone());

        let cam_pb = dir.join("camera.mp4");
        let (camera_path, camera_stream_url) = if cam_pb.exists() {
            let url = media_server.register_file(cam_pb.clone()).1;
            (Some(cam_pb.to_string_lossy().to_string()), Some(url))
        } else {
            (None, None)
        };

        let mic_pb = dir.join("mic.m4a");
        let (mic_path, mic_stream_url) = if mic_pb.exists() {
            let url = media_server.register_file(mic_pb.clone()).1;
            (Some(mic_pb.to_string_lossy().to_string()), Some(url))
        } else {
            (None, None)
        };

        let sys_pb = dir.join("system.m4a");
        let (sys_audio_path, sys_audio_stream_url) = if sys_pb.exists() {
            let url = media_server.register_file(sys_pb.clone()).1;
            (Some(sys_pb.to_string_lossy().to_string()), Some(url))
        } else {
            (None, None)
        };

        let dir_name = dir
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("录屏")
            .to_string();
        let display_name = dir_name
            .strip_prefix("rec_")
            .map(|s| format!("录屏_{s}"))
            .unwrap_or_else(|| dir_name.clone());

        results.push(RegisteredRecording {
            bundle: RecordedBundle {
                session_id: dir_name,
                name: display_name,
                screen_path: screen_pb.to_string_lossy().to_string(),
                camera_path,
                mic_path,
                sys_audio_path,
                duration: metadata.duration,
                markers: Vec::new(),
            },
            screen: RegisteredMedia {
                media_id,
                stream_url,
                metadata,
            },
            camera_stream_url,
            mic_stream_url,
            sys_audio_stream_url,
        });
    }

    Ok(results)
}

#[tauri::command]
pub async fn check_capture_permissions(
    app: AppHandle,
    request: bool,
) -> Result<PermissionStatus, String> {
    capture::check_permissions(&app, request).await
}

#[tauri::command]
pub async fn list_capture_sources(app: AppHandle) -> Result<CaptureSources, String> {
    capture::list_sources(&app).await
}

#[tauri::command]
pub async fn open_macos_privacy_settings(pane: String) -> Result<(), String> {
    let url = match pane.as_str() {
        "camera" => "x-apple.systempreferences:com.apple.preference.security?Privacy_Camera",
        "microphone" => "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
        _ => "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
    };
    tokio::process::Command::new("open")
        .arg(url)
        .status()
        .await
        .map_err(|e| format!("无法打开系统设置: {e}"))?;
    Ok(())
}

#[tauri::command]
pub async fn start_source_preview(
    app: AppHandle,
    capture_mgr: State<'_, CaptureManager>,
    media_server: State<'_, MediaServer>,
    source_type: String,
    source_id: u32,
) -> Result<String, String> {
    capture_mgr
        .start_preview(&app, &media_server, &source_type, source_id)
        .await
}

#[tauri::command]
pub async fn stop_source_preview(
    capture_mgr: State<'_, CaptureManager>,
    media_server: State<'_, MediaServer>,
) -> Result<(), String> {
    capture_mgr.stop_preview(&media_server).await;
    Ok(())
}

#[tauri::command]
pub async fn start_screen_recording(
    app: AppHandle,
    capture_mgr: State<'_, CaptureManager>,
    media_server: State<'_, MediaServer>,
    config: StartRecordingConfig,
) -> Result<String, String> {
    // 开始正式录制前先停止实时预览流，避免双流竞争资源
    capture_mgr.stop_preview(&media_server).await;
    let app_settings = settings::load(&app)?;
    let root = PathBuf::from(&app_settings.recordings_dir);
    let sid = capture_mgr.start_recording(&app, root, config).await?;

    // 切换为方案 A 悬浮胶囊录制态：隐藏主窗口并显示底部居中置顶胶囊窗口
    if let Some(main_win) = app.get_webview_window("main") {
        let _ = main_win.hide();
    }
    if let Some(cap_win) = app.get_webview_window("capsule") {
        if let Ok(Some(monitor)) = cap_win.current_monitor() {
            let size = monitor.size();
            let scale = monitor.scale_factor();
            let logical_w = size.width as f64 / scale;
            let logical_h = size.height as f64 / scale;
            let x = ((logical_w - 660.0) / 2.0).max(20.0);
            let y = (logical_h - 110.0).max(40.0);
            let _ = cap_win.set_position(tauri::Position::Logical(tauri::LogicalPosition::new(x, y)));
        }
        let _ = cap_win.show();
        let _ = cap_win.set_focus();
    }

    Ok(sid)
}

#[tauri::command]
pub async fn toggle_recording_pause(
    app: AppHandle,
    capture_mgr: State<'_, CaptureManager>,
) -> Result<bool, String> {
    capture_mgr.toggle_pause(&app).await
}

#[tauri::command]
pub fn add_recording_marker(
    app: AppHandle,
    capture_mgr: State<'_, CaptureManager>,
) -> Result<Vec<f64>, String> {
    capture_mgr.add_marker(&app)
}

/// 停止录制并恢复主窗口；action = "edit"（进入剪辑）或 "save"（仅存库继续录）
#[tauri::command]
pub async fn stop_screen_recording(
    app: AppHandle,
    capture_mgr: State<'_, CaptureManager>,
    media_server: State<'_, MediaServer>,
    action: String,
) -> Result<RegisteredRecording, String> {
    let stop_result = capture_mgr.stop_recording(&app).await;

    // 无论后续探测是否成功，都先隐藏悬浮胶囊并恢复主窗口，避免卡死在录制胶囊界面
    if let Some(cap_win) = app.get_webview_window("capsule") {
        let _ = cap_win.hide();
    }
    if let Some(main_win) = app.get_webview_window("main") {
        let _ = main_win.show();
        let _ = main_win.set_focus();
    }

    let bundle = stop_result?;

    let screen_pb = PathBuf::from(&bundle.screen_path);
    let metadata = ffmpeg::probe_media(&screen_pb).await?;
    let (media_id, stream_url) = media_server.register_file(screen_pb);

    let camera_stream_url = bundle.camera_path.as_ref().and_then(|p| {
        let pb = PathBuf::from(p);
        if pb.exists() {
            Some(media_server.register_file(pb).1)
        } else {
            None
        }
    });
    let mic_stream_url = bundle.mic_path.as_ref().and_then(|p| {
        let pb = PathBuf::from(p);
        if pb.exists() {
            Some(media_server.register_file(pb).1)
        } else {
            None
        }
    });
    let sys_audio_stream_url = bundle.sys_audio_path.as_ref().and_then(|p| {
        let pb = PathBuf::from(p);
        if pb.exists() {
            Some(media_server.register_file(pb).1)
        } else {
            None
        }
    });

    let registered = RegisteredRecording {
        bundle,
        screen: RegisteredMedia {
            media_id,
            stream_url,
            metadata,
        },
        camera_stream_url,
        mic_stream_url,
        sys_audio_stream_url,
    };

    // 通知主窗口新录屏已就绪，并携带动作意图（"edit" | "save"）
    let _ = app.emit(
        "recording-completed",
        serde_json::json!({
            "action": action,
            "recording": registered,
        }),
    );

    Ok(registered)
}
