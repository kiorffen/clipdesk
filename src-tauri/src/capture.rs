use crate::media_server::MediaServer;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use std::ffi::{CStr, CString};
use std::os::raw::{c_char, c_void};
use std::path::PathBuf;
use std::sync::Arc;
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PermissionStatus {
    pub screen_recording: bool,
    pub camera: String,
    pub microphone: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplaySource {
    pub id: u32,
    pub name: String,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowSource {
    pub id: u32,
    pub title: String,
    pub app_name: String,
    pub width: u32,
    pub height: u32,
    #[serde(default)]
    pub is_full_screen: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceSource {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureSources {
    pub displays: Vec<DisplaySource>,
    pub windows: Vec<WindowSource>,
    pub cameras: Vec<DeviceSource>,
    pub microphones: Vec<DeviceSource>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CropRegion {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartRecordingConfig {
    /// "display" 或 "window"
    pub source_type: String,
    pub source_id: u32,
    pub source_label: Option<String>,
    pub fps: u32,
    pub record_system_audio: bool,
    pub microphone_id: Option<String>,
    pub camera_id: Option<String>,
    pub crop: Option<CropRegion>,
    pub show_border: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordedBundle {
    pub session_id: String,
    pub name: String,
    pub screen_path: String,
    pub camera_path: Option<String>,
    pub mic_path: Option<String>,
    pub sys_audio_path: Option<String>,
    pub duration: f64,
    pub markers: Vec<f64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordingStatusEvent {
    pub recording: bool,
    pub paused: bool,
    pub elapsed_sec: f64,
    pub mic_level: f64,
    pub markers: Vec<f64>,
    pub source_label: String,
    pub cropped: bool,
}

// ============================================================
// 进程内 Objective-C 原生桥接 FFI（权限 100% 归属 ClipDesk.app）
// ============================================================
type PreviewFrameCallback = extern "C" fn(data: *const u8, len: usize, ctx: *mut c_void);
type RecordEventCallback = extern "C" fn(json_utf8: *const c_char, ctx: *mut c_void);

#[cfg(target_os = "macos")]
extern "C" {
    fn clipdesk_check_permissions(request: bool) -> *mut c_char;
    fn clipdesk_list_sources() -> *mut c_char;
    fn clipdesk_start_preview(
        source_type: *const c_char,
        source_id: u32,
        fps: i32,
        max_width: i32,
        cb: PreviewFrameCallback,
        ctx: *mut c_void,
    ) -> *mut c_char;
    fn clipdesk_stop_preview();
    fn clipdesk_start_recording(
        output_dir: *const c_char,
        source_type: *const c_char,
        source_id: u32,
        fps: i32,
        sys_audio: bool,
        mic_id: *const c_char,
        cam_id: *const c_char,
        crop_x: f64,
        crop_y: f64,
        crop_w: f64,
        crop_h: f64,
        show_border: bool,
        border_label: *const c_char,
        cb: RecordEventCallback,
        ctx: *mut c_void,
    ) -> *mut c_char;
    fn clipdesk_set_recording_paused(paused: bool);
    fn clipdesk_stop_recording() -> *mut c_char;
    fn clipdesk_trash_item(path_utf8: *const c_char) -> *mut c_char;
    fn clipdesk_free_string(ptr: *mut c_char);
}

#[cfg(target_os = "macos")]
unsafe fn take_c_string(ptr: *mut c_char) -> Option<String> {
    if ptr.is_null() {
        return None;
    }
    let s = CStr::from_ptr(ptr).to_string_lossy().into_owned();
    clipdesk_free_string(ptr);
    Some(s)
}

extern "C" fn on_preview_frame(data: *const u8, len: usize, ctx: *mut c_void) {
    if data.is_null() || len == 0 || ctx.is_null() {
        return;
    }
    unsafe {
        let srv = &*(ctx as *const MediaServer);
        let slice = std::slice::from_raw_parts(data, len);
        srv.publish_preview_frame(slice.to_vec());
    }
}

struct RecordCallbackCtx {
    app: AppHandle,
    active: Arc<Mutex<Option<ActiveSession>>>,
}

extern "C" fn on_record_event(json_utf8: *const c_char, ctx: *mut c_void) {
    if json_utf8.is_null() || ctx.is_null() {
        return;
    }
    unsafe {
        let state = &*(ctx as *const RecordCallbackCtx);
        let text = CStr::from_ptr(json_utf8).to_string_lossy();
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(&text) {
            if val.get("event").and_then(|v| v.as_str()) == Some("level") {
                let mic = val.get("mic").and_then(|v| v.as_f64()).unwrap_or(0.0);
                let (elapsed, paused, markers, source_label, cropped) = {
                    let guard = state.active.lock();
                    if let Some(s) = guard.as_ref() {
                        (
                            s.started_at.elapsed().as_secs_f64(),
                            s.paused,
                            s.markers.clone(),
                            s.source_label.clone(),
                            s.cropped,
                        )
                    } else {
                        (0.0, false, Vec::new(), String::new(), false)
                    }
                };
                let _ = state.app.emit(
                    "recording-status",
                    RecordingStatusEvent {
                        recording: true,
                        paused,
                        elapsed_sec: elapsed,
                        mic_level: mic,
                        markers,
                        source_label,
                        cropped,
                    },
                );
            }
        }
    }
}

struct ActiveSession {
    session_id: String,
    session_name: String,
    source_label: String,
    cropped: bool,
    output_dir: PathBuf,
    started_at: std::time::Instant,
    paused: bool,
    markers: Vec<f64>,
    cb_ctx_ptr: usize,
}

/// 将本机文件或录屏目录安全送入 macOS 废纸篓
pub async fn trash_local_path(path: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let c_path = CString::new(path.as_str()).map_err(|e| format!("路径非法: {e}"))?;
        let err_opt = unsafe { take_c_string(clipdesk_trash_item(c_path.as_ptr())) };
        if let Some(err) = err_opt {
            return Err(err);
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("废纸篓清理线程异常: {e}"))?
}

#[derive(Clone, Default)]
pub struct CaptureManager {
    active: Arc<Mutex<Option<ActiveSession>>>,
    preview_ctx_ptr: Arc<Mutex<usize>>,
}

pub async fn check_permissions(_app: &AppHandle, request: bool) -> Result<PermissionStatus, String> {
    tokio::task::spawn_blocking(move || {
        let json_str = unsafe { take_c_string(clipdesk_check_permissions(request)) }
            .ok_or_else(|| "无法读取 macOS 权限状态".to_string())?;
        serde_json::from_str(&json_str).map_err(|e| format!("解析权限状态失败: {e}"))
    })
    .await
    .map_err(|e| format!("权限检测线程异常: {e}"))?
}

pub async fn list_sources(_app: &AppHandle) -> Result<CaptureSources, String> {
    tokio::task::spawn_blocking(move || {
        let json_str = unsafe { take_c_string(clipdesk_list_sources()) }
            .ok_or_else(|| "无法获取 macOS 采集源列表".to_string())?;
        serde_json::from_str(&json_str).map_err(|e| format!("解析采集源失败: {e}"))
    })
    .await
    .map_err(|e| format!("枚举采集源线程异常: {e}"))?
}

impl CaptureManager {
    pub async fn start_preview(
        &self,
        _app: &AppHandle,
        media_server: &MediaServer,
        source_type: &str,
        source_id: u32,
    ) -> Result<String, String> {
        self.stop_preview(media_server).await;

        let s_type = CString::new(source_type).map_err(|e| format!("非法 source_type: {e}"))?;
        let boxed_srv = Box::new(media_server.clone());
        let raw_ptr = Box::into_raw(boxed_srv);
        *self.preview_ctx_ptr.lock() = raw_ptr as usize;

        let ptr_addr = raw_ptr as usize;
        let err_opt = tokio::task::spawn_blocking(move || unsafe {
            take_c_string(clipdesk_start_preview(
                s_type.as_ptr(),
                source_id,
                15,
                2560,
                on_preview_frame,
                ptr_addr as *mut c_void,
            ))
        })
        .await
        .map_err(|e| format!("预览启动线程异常: {e}"))?;

        if let Some(err_msg) = err_opt {
            self.stop_preview(media_server).await;
            return Err(err_msg);
        }

        Ok(media_server.preview_stream_url())
    }

    pub async fn stop_preview(&self, media_server: &MediaServer) {
        let _ = tokio::task::spawn_blocking(|| unsafe {
            clipdesk_stop_preview();
        })
        .await;

        let old_ptr = {
            let mut g = self.preview_ctx_ptr.lock();
            let v = *g;
            *g = 0;
            v
        };
        if old_ptr != 0 {
            unsafe {
                drop(Box::from_raw(old_ptr as *mut MediaServer));
            }
        }
        media_server.clear_preview_frame();
    }

    pub async fn start_recording(
        &self,
        app: &AppHandle,
        recordings_root: PathBuf,
        cfg: StartRecordingConfig,
    ) -> Result<String, String> {
        if self.active.lock().is_some() {
            return Err("当前已有正在进行的录制任务".to_string());
        }

        let ts = chrono::Local::now().format("%Y%m%d_%H%M%S").to_string();
        let session_id = format!("rec_{ts}");
        let session_name = format!("ClipDesk_录屏_{}", chrono::Local::now().format("%H%M%S"));
        let output_dir = recordings_root.join(&session_id);
        std::fs::create_dir_all(&output_dir).map_err(|e| format!("创建录制目录失败: {e}"))?;

        let crop_x = cfg.crop.as_ref().map(|c| c.x).unwrap_or(0.0).clamp(0.0, 0.85);
        let crop_y = cfg.crop.as_ref().map(|c| c.y).unwrap_or(0.0).clamp(0.0, 0.85);
        let crop_w = cfg
            .crop
            .as_ref()
            .map(|c| c.width)
            .unwrap_or(1.0)
            .clamp(0.15, 1.0 - crop_x);
        let crop_h = cfg
            .crop
            .as_ref()
            .map(|c| c.height)
            .unwrap_or(1.0)
            .clamp(0.15, 1.0 - crop_y);
        let cropped = crop_x > 0.002 || crop_y > 0.002 || crop_w < 0.998 || crop_h < 0.998;
        let show_border = cfg.show_border.unwrap_or(true);
        let source_label = cfg
            .source_label
            .clone()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| {
                if cfg.source_type == "window" {
                    "应用窗口".to_string()
                } else {
                    "主显示器".to_string()
                }
            });

        let cb_ctx = Box::new(RecordCallbackCtx {
            app: app.clone(),
            active: Arc::clone(&self.active),
        });
        let raw_ctx = Box::into_raw(cb_ctx) as usize;

        *self.active.lock() = Some(ActiveSession {
            session_id: session_id.clone(),
            session_name,
            source_label: source_label.clone(),
            cropped,
            output_dir: output_dir.clone(),
            started_at: std::time::Instant::now(),
            paused: false,
            markers: Vec::new(),
            cb_ctx_ptr: raw_ctx,
        });

        let c_dir = CString::new(output_dir.to_string_lossy().as_ref())
            .map_err(|e| format!("路径非法: {e}"))?;
        let c_type =
            CString::new(cfg.source_type.as_str()).map_err(|e| format!("类型非法: {e}"))?;
        let c_mic = CString::new(cfg.microphone_id.unwrap_or_default()).unwrap();
        let c_cam = CString::new(cfg.camera_id.unwrap_or_default()).unwrap();
        let border_text = if cropped {
            format!("正在录制：{}（已裁剪）", source_label)
        } else {
            format!("正在录制：{}", source_label)
        };
        let c_border = CString::new(border_text).unwrap_or_else(|_| CString::new("正在录制").unwrap());
        let fps = cfg.fps.clamp(15, 60) as i32;
        let sys_audio = cfg.record_system_audio;
        let source_id = cfg.source_id;

        let err_opt = tokio::task::spawn_blocking(move || unsafe {
            take_c_string(clipdesk_start_recording(
                c_dir.as_ptr(),
                c_type.as_ptr(),
                source_id,
                fps,
                sys_audio,
                c_mic.as_ptr(),
                c_cam.as_ptr(),
                crop_x,
                crop_y,
                crop_w,
                crop_h,
                show_border,
                c_border.as_ptr(),
                on_record_event,
                raw_ctx as *mut c_void,
            ))
        })
        .await
        .map_err(|e| format!("启动录制线程异常: {e}"))?;

        if let Some(err_msg) = err_opt {
            if let Some(sess) = self.active.lock().take() {
                if sess.cb_ctx_ptr != 0 {
                    unsafe { drop(Box::from_raw(sess.cb_ctx_ptr as *mut RecordCallbackCtx)) };
                }
            }
            return Err(err_msg);
        }

        // 立刻推送初始录制源信息给悬浮胶囊窗口
        let _ = app.emit(
            "recording-status",
            RecordingStatusEvent {
                recording: true,
                paused: false,
                elapsed_sec: 0.0,
                mic_level: 0.0,
                markers: Vec::new(),
                source_label,
                cropped,
            },
        );

        Ok(session_id)
    }

    pub async fn toggle_pause(&self, app: &AppHandle) -> Result<bool, String> {
        let (paused, elapsed, markers, source_label, cropped) = {
            let mut guard = self.active.lock();
            let sess = guard
                .as_mut()
                .ok_or_else(|| "当前没有正在进行的录制".to_string())?;
            sess.paused = !sess.paused;
            (
                sess.paused,
                sess.started_at.elapsed().as_secs_f64(),
                sess.markers.clone(),
                sess.source_label.clone(),
                sess.cropped,
            )
        };
        unsafe {
            clipdesk_set_recording_paused(paused);
        }
        let _ = app.emit(
            "recording-status",
            RecordingStatusEvent {
                recording: true,
                paused,
                elapsed_sec: elapsed,
                mic_level: 0.0,
                markers,
                source_label,
                cropped,
            },
        );
        Ok(paused)
    }

    pub fn add_marker(&self, app: &AppHandle) -> Result<Vec<f64>, String> {
        let mut guard = self.active.lock();
        let sess = guard
            .as_mut()
            .ok_or_else(|| "当前没有正在进行的录制".to_string())?;
        let t = (sess.started_at.elapsed().as_secs_f64() * 10.0).round() / 10.0;
        sess.markers.push(t);
        let markers = sess.markers.clone();
        let _ = app.emit(
            "recording-status",
            RecordingStatusEvent {
                recording: true,
                paused: sess.paused,
                elapsed_sec: t,
                mic_level: 0.0,
                markers: markers.clone(),
                source_label: sess.source_label.clone(),
                cropped: sess.cropped,
            },
        );
        Ok(markers)
    }

    pub async fn stop_recording(&self, app: &AppHandle) -> Result<RecordedBundle, String> {
        let sess = self
            .active
            .lock()
            .take()
            .ok_or_else(|| "当前没有正在进行的录制".to_string())?;

        let json_str = tokio::task::spawn_blocking(|| unsafe {
            take_c_string(clipdesk_stop_recording())
        })
        .await
        .map_err(|e| format!("停止录制线程异常: {e}"))?
        .ok_or_else(|| "停止录制未返回结果".to_string())?;

        if sess.cb_ctx_ptr != 0 {
            unsafe { drop(Box::from_raw(sess.cb_ctx_ptr as *mut RecordCallbackCtx)) };
        }

        let _ = app.emit(
            "recording-status",
            RecordingStatusEvent {
                recording: false,
                paused: false,
                elapsed_sec: 0.0,
                mic_level: 0.0,
                markers: Vec::new(),
                source_label: String::new(),
                cropped: false,
            },
        );

        let val: serde_json::Value =
            serde_json::from_str(&json_str).map_err(|e| format!("解析录制结果失败: {e}"))?;
        if !val.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
            let err = val
                .get("error")
                .and_then(|v| v.as_str())
                .unwrap_or("停止录制失败");
            return Err(err.to_string());
        }

        let screen = val
            .pointer("/files/screen")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string())
            .unwrap_or_else(|| sess.output_dir.join("screen.mp4").to_string_lossy().to_string());
        let camera = val
            .pointer("/files/camera")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string());
        let mic = val
            .pointer("/files/mic")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string());
        let sys_audio = val
            .pointer("/files/sysAudio")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string());
        let duration = val.get("duration").and_then(|v| v.as_f64()).unwrap_or(0.0);

        Ok(RecordedBundle {
            session_id: sess.session_id,
            name: sess.session_name,
            screen_path: screen,
            camera_path: camera,
            mic_path: mic,
            sys_audio_path: sys_audio,
            duration,
            markers: sess.markers,
        })
    }
}
