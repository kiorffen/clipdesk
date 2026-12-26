pub mod dashscope;
pub mod splitter;
pub mod volcengine;

use crate::ffmpeg::{extract_timeline_audio, SubtitleItem, TimelineClipInput};
use crate::settings::AsrSettings;
use serde::Serialize;
use tauri::{AppHandle, Emitter};

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AsrProgressEvent {
    pub percent: f64,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AsrTestResult {
    pub ok: bool,
    pub provider: String,
    pub message: String,
    pub latency_ms: u128,
}

/// 测试用户配置的云端 ASR 连通性与鉴权
pub async fn test_provider(settings: &AsrSettings) -> AsrTestResult {
    match settings.active_provider.as_str() {
        "volcengine" => volcengine::test_connection(&settings.volcengine).await,
        _ => dashscope::test_connection(&settings.dashscope).await,
    }
}

/// 针对当前时间轴片段运行云端自动字幕识别（纯云端，无本地模型）
pub async fn transcribe_timeline(
    app: &AppHandle,
    settings: &AsrSettings,
    clips: &[TimelineClipInput],
) -> Result<Vec<SubtitleItem>, String> {
    if clips.is_empty() {
        return Err("时间轴上还没有视频片段，请先导入视频或录制素材".to_string());
    }

    let temp_dir =
        std::env::temp_dir().join(format!("clipdesk_asr_{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(&temp_dir).map_err(|e| format!("创建 ASR 临时目录失败: {e}"))?;

    let _ = app.emit(
        "asr-progress",
        AsrProgressEvent {
            percent: 15.0,
            message: "正在使用 FFmpeg 从时间轴抽取对齐音轨...".to_string(),
        },
    );

    let result = match settings.active_provider.as_str() {
        "volcengine" => {
            let mp3_path = temp_dir.join("timeline_audio.mp3");
            extract_timeline_audio(clips, &mp3_path, "mp3").await?;
            let _ = app.emit(
                "asr-progress",
                AsrProgressEvent {
                    percent: 45.0,
                    message: "正在直传至火山引擎（豆包语音极速版）识别字幕...".to_string(),
                },
            );
            volcengine::transcribe_mp3(&settings.volcengine, &mp3_path).await
        }
        _ => {
            let pcm_path = temp_dir.join("timeline_audio.pcm");
            extract_timeline_audio(clips, &pcm_path, "pcm").await?;
            let _ = app.emit(
                "asr-progress",
                AsrProgressEvent {
                    percent: 40.0,
                    message: "正在通过 WebSocket 推流至阿里云百炼（通义）识别字幕...".to_string(),
                },
            );
            dashscope::transcribe_pcm(app, &settings.dashscope, &pcm_path).await
        }
    };

    let _ = std::fs::remove_dir_all(&temp_dir);

    if result.is_ok() {
        let _ = app.emit(
            "asr-progress",
            AsrProgressEvent {
                percent: 100.0,
                message: "云端字幕识别完成".to_string(),
            },
        );
    }

    result
}
