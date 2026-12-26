use crate::ffmpeg::{PipConfig, SubtitleItem};
use crate::media_server::MediaServer;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SavedClip {
    pub id: String,
    pub asset_id: String,
    pub name: String,
    pub kind: String,
    pub video_path: String,
    pub stream_url: String,
    pub camera_path: Option<String>,
    pub camera_stream_url: Option<String>,
    pub mic_path: Option<String>,
    pub mic_stream_url: Option<String>,
    pub sys_audio_path: Option<String>,
    pub sys_audio_stream_url: Option<String>,
    pub has_audio: bool,
    pub source_duration: f64,
    pub trim_start: f64,
    pub trim_end: f64,
    pub speed: f64,
    pub volume: f64,
}

impl Default for SavedClip {
    fn default() -> Self {
        Self {
            id: String::new(),
            asset_id: String::new(),
            name: String::new(),
            kind: "local".to_string(),
            video_path: String::new(),
            stream_url: String::new(),
            camera_path: None,
            camera_stream_url: None,
            mic_path: None,
            mic_stream_url: None,
            sys_audio_path: None,
            sys_audio_stream_url: None,
            has_audio: true,
            source_duration: 0.0,
            trim_start: 0.0,
            trim_end: 0.0,
            speed: 1.0,
            volume: 1.0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DraftRecord {
    pub id: String,
    pub name: String,
    pub updated_at: i64,
    pub clips: Vec<SavedClip>,
    pub subtitles: Vec<SubtitleItem>,
    pub subtitle_style: String,
    pub subtitle_font_size: String,
    pub subtitle_bottom_pos: String,
    pub pip: PipConfig,
}

impl Default for DraftRecord {
    fn default() -> Self {
        Self {
            id: "draft_default".to_string(),
            name: "未命名草稿".to_string(),
            updated_at: 0,
            clips: Vec::new(),
            subtitles: Vec::new(),
            subtitle_style: "matte".to_string(),
            subtitle_font_size: "md".to_string(),
            subtitle_bottom_pos: "md".to_string(),
            pip: PipConfig {
                enabled: true,
                shape: "rounded".to_string(),
                corner: "br".to_string(),
                scale: 0.22,
            },
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct DraftsStore {
    pub active_draft_id: String,
    pub drafts: Vec<DraftRecord>,
}

fn drafts_file_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("无法获取应用配置目录: {e}"))?
        .join("drafts");
    fs::create_dir_all(&dir).map_err(|e| format!("无法创建草稿目录: {e}"))?;
    Ok(dir.join("drafts.json"))
}

/// 加载全部草稿，并自动将每个片段引用的本机音视频路径重新注册到当前 MediaServer 刷新 URL
pub fn load(app: &AppHandle, media_server: &MediaServer) -> Result<DraftsStore, String> {
    let path = drafts_file_path(app)?;
    if !path.exists() {
        return Ok(DraftsStore::default());
    }
    let content = fs::read_to_string(&path).map_err(|e| format!("读取草稿文件失败: {e}"))?;
    let mut store: DraftsStore = match serde_json::from_str(&content) {
        Ok(s) => s,
        Err(_) => return Ok(DraftsStore::default()),
    };

    for draft in &mut store.drafts {
        // 过滤掉磁盘上已被用户删除的源视频，防止损坏整个草稿
        draft.clips.retain(|c| PathBuf::from(&c.video_path).exists());
        for clip in &mut draft.clips {
            let vpb = PathBuf::from(&clip.video_path);
            clip.stream_url = media_server.register_file(vpb).1;

            clip.camera_stream_url = clip.camera_path.as_ref().and_then(|p| {
                let pb = PathBuf::from(p);
                if pb.exists() {
                    Some(media_server.register_file(pb).1)
                } else {
                    None
                }
            });
            clip.mic_stream_url = clip.mic_path.as_ref().and_then(|p| {
                let pb = PathBuf::from(p);
                if pb.exists() {
                    Some(media_server.register_file(pb).1)
                } else {
                    None
                }
            });
            clip.sys_audio_stream_url = clip.sys_audio_path.as_ref().and_then(|p| {
                let pb = PathBuf::from(p);
                if pb.exists() {
                    Some(media_server.register_file(pb).1)
                } else {
                    None
                }
            });
        }
    }

    Ok(store)
}

/// 原子写入草稿文件（临时文件 + rename，断电或异常退出绝不损坏草稿）
pub fn save(app: &AppHandle, store: &DraftsStore) -> Result<(), String> {
    let path = drafts_file_path(app)?;
    let tmp_path = path.with_extension("json.tmp");
    let content =
        serde_json::to_string_pretty(store).map_err(|e| format!("序列化草稿失败: {e}"))?;
    fs::write(&tmp_path, content).map_err(|e| format!("写入临时草稿失败: {e}"))?;
    fs::rename(&tmp_path, &path).map_err(|e| format!("原子替换草稿失败: {e}"))?;
    Ok(())
}
