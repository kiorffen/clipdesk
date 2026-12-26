use crate::asr::splitter::{split_from_sentence_text, split_from_words, TimedWord};
use crate::asr::{AsrProgressEvent, AsrTestResult};
use crate::ffmpeg::SubtitleItem;
use crate::settings::DashScopeAsrConfig;
use futures_util::{SinkExt, StreamExt};
use serde_json::json;
use std::path::Path;
use std::time::Instant;
use tauri::{AppHandle, Emitter};
use tokio::fs::File;
use tokio::io::AsyncReadExt;
use tokio_tungstenite::connect_async;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::Message;
use uuid::Uuid;

fn build_ws_request(
    cfg: &DashScopeAsrConfig,
) -> Result<tokio_tungstenite::tungstenite::http::Request<()>, String> {
    let key = cfg.api_key.trim();
    if key.is_empty() {
        return Err("请先在设置中填写阿里云百炼（DashScope）API Key".to_string());
    }
    let url = if cfg.endpoint.trim().is_empty() {
        "wss://dashscope.aliyuncs.com/api-ws/v1/inference/"
    } else {
        cfg.endpoint.trim()
    };
    let mut req = url
        .into_client_request()
        .map_err(|e| format!("无效的百炼 WebSocket 地址: {e}"))?;
    let auth_val = HeaderValue::from_str(&format!("Bearer {key}"))
        .map_err(|e| format!("API Key 包含非法字符: {e}"))?;
    req.headers_mut().insert("Authorization", auth_val);
    req.headers_mut().insert(
        "X-DashScope-DataInspection",
        HeaderValue::from_static("enable"),
    );
    Ok(req)
}

/// 发起一次轻量 WebSocket 握手与空任务校验，验证阿里云百炼 API Key 是否有效
pub async fn test_connection(cfg: &DashScopeAsrConfig) -> AsrTestResult {
    let start = Instant::now();
    let req = match build_ws_request(cfg) {
        Ok(r) => r,
        Err(e) => {
            return AsrTestResult {
                ok: false,
                provider: "dashscope".to_string(),
                message: e,
                latency_ms: start.elapsed().as_millis(),
            };
        }
    };

    let model = if cfg.model.trim().is_empty() {
        "paraformer-realtime-v2"
    } else {
        cfg.model.trim()
    };

    match connect_async(req).await {
        Ok((mut ws, _)) => {
            let task_id = Uuid::new_v4().simple().to_string();
            let run_task = json!({
                "header": {
                    "action": "run-task",
                    "task_id": task_id,
                    "streaming": "duplex"
                },
                "payload": {
                    "task_group": "audio",
                    "task": "asr",
                    "function": "recognition",
                    "model": model,
                    "parameters": {
                        "format": "pcm",
                        "sample_rate": 16000
                    },
                    "input": {}
                }
            });
            if let Err(e) = ws.send(Message::Text(run_task.to_string().into())).await {
                return AsrTestResult {
                    ok: false,
                    provider: "dashscope".to_string(),
                    message: format!("发送握手指令失败: {e}"),
                    latency_ms: start.elapsed().as_millis(),
                };
            }

            // 读取第一条返回帧，确认是否 task-started 或鉴权错误
            while let Some(msg) = ws.next().await {
                match msg {
                    Ok(Message::Text(txt)) => {
                        let _ = ws.close(None).await;
                        if let Ok(v) = serde_json::from_str::<serde_json::Value>(&txt) {
                            let evt = v
                                .pointer("/header/event")
                                .and_then(|x| x.as_str())
                                .unwrap_or("");
                            if evt == "task-started" {
                                return AsrTestResult {
                                    ok: true,
                                    provider: "dashscope".to_string(),
                                    message: format!("连接成功！百炼模型 {model} 鉴权通过"),
                                    latency_ms: start.elapsed().as_millis(),
                                };
                            }
                            if evt == "task-failed" {
                                let err_msg = v
                                    .pointer("/header/error_message")
                                    .and_then(|x| x.as_str())
                                    .unwrap_or("百炼任务启动失败，请核对 API Key 与模型权限");
                                return AsrTestResult {
                                    ok: false,
                                    provider: "dashscope".to_string(),
                                    message: err_msg.to_string(),
                                    latency_ms: start.elapsed().as_millis(),
                                };
                            }
                        }
                        break;
                    }
                    Ok(Message::Close(_)) => break,
                    Err(e) => {
                        return AsrTestResult {
                            ok: false,
                            provider: "dashscope".to_string(),
                            message: format!("WebSocket 读取失败: {e}"),
                            latency_ms: start.elapsed().as_millis(),
                        };
                    }
                    _ => {}
                }
            }

            AsrTestResult {
                ok: true,
                provider: "dashscope".to_string(),
                message: format!("WebSocket 握手成功（{model}）"),
                latency_ms: start.elapsed().as_millis(),
            }
        }
        Err(e) => AsrTestResult {
            ok: false,
            provider: "dashscope".to_string(),
            message: format!("无法连接阿里云百炼服务（请检查 API Key 或网络）: {e}"),
            latency_ms: start.elapsed().as_millis(),
        },
    }
}

/// 将 16kHz 16-bit 单声道 PCM 文件通过 WebSocket 推流至阿里云百炼（通义）识别带时间戳字幕
pub async fn transcribe_pcm(
    app: &AppHandle,
    cfg: &DashScopeAsrConfig,
    pcm_path: &Path,
) -> Result<Vec<SubtitleItem>, String> {
    let req = build_ws_request(cfg)?;
    let model = if cfg.model.trim().is_empty() {
        "paraformer-realtime-v2"
    } else {
        cfg.model.trim()
    };

    let (ws, _) = connect_async(req)
        .await
        .map_err(|e| format!("连接阿里云百炼 WebSocket 失败: {e}"))?;
    let (mut writer, mut reader) = ws.split();

    let task_id = Uuid::new_v4().simple().to_string();
    let run_task = json!({
        "header": {
            "action": "run-task",
            "task_id": task_id,
            "streaming": "duplex"
        },
        "payload": {
            "task_group": "audio",
            "task": "asr",
            "function": "recognition",
            "model": model,
            "parameters": {
                "format": "pcm",
                "sample_rate": 16000,
                "disfluency_removal_enabled": false,
                "punctuation_prediction_enabled": true,
                "inverse_text_normalization_enabled": true,
                "semantic_punctuation_enabled": true,
                "max_sentence_silence": 400
            },
            "input": {}
        }
    });

    writer
        .send(Message::Text(run_task.to_string().into()))
        .await
        .map_err(|e| format!("发送 run-task 指令失败: {e}"))?;

    // 等待 task-started
    loop {
        match reader.next().await {
            Some(Ok(Message::Text(txt))) => {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(&txt) {
                    let evt = v
                        .pointer("/header/event")
                        .and_then(|x| x.as_str())
                        .unwrap_or("");
                    if evt == "task-started" {
                        break;
                    }
                    if evt == "task-failed" {
                        let msg = v
                            .pointer("/header/error_message")
                            .and_then(|x| x.as_str())
                            .unwrap_or("百炼任务启动失败");
                        return Err(format!("阿里云百炼识别失败: {msg}"));
                    }
                }
            }
            Some(Err(e)) => return Err(format!("等待 task-started 异常: {e}")),
            None => return Err("阿里云百炼连接提前关闭".to_string()),
            _ => {}
        }
    }

    // 异步读取结果流
    let read_task = tokio::spawn(async move {
        let mut subtitles: Vec<SubtitleItem> = Vec::new();
        while let Some(msg) = reader.next().await {
            match msg {
                Ok(Message::Text(txt)) => {
                    if let Ok(v) = serde_json::from_str::<serde_json::Value>(&txt) {
                        let evt = v
                            .pointer("/header/event")
                            .and_then(|x| x.as_str())
                            .unwrap_or("");
                        if evt == "result-generated" {
                            if let Some(sentence) = v.pointer("/payload/output/sentence") {
                                let is_end = sentence
                                    .get("sentence_end")
                                    .and_then(|b| b.as_bool())
                                    .unwrap_or(false);
                                let text = sentence
                                    .get("text")
                                    .and_then(|t| t.as_str())
                                    .unwrap_or("")
                                    .trim();
                                if is_end && !text.is_empty() {
                                    let begin_ms = sentence
                                        .get("begin_time")
                                        .and_then(|n| n.as_f64())
                                        .unwrap_or(0.0);
                                    let end_ms = sentence
                                        .get("end_time")
                                        .and_then(|n| n.as_f64())
                                        .unwrap_or(begin_ms + 1500.0);

                                    // 优先提取词级时间戳进行精准单行短句切分
                                    let timed_words: Vec<TimedWord> = sentence
                                        .get("words")
                                        .and_then(|w| w.as_array())
                                        .map(|arr| {
                                            arr.iter()
                                                .filter_map(|w| {
                                                    let wt = w.get("text").and_then(|t| t.as_str())?;
                                                    let punc = w
                                                        .get("punctuation")
                                                        .and_then(|t| t.as_str())
                                                        .unwrap_or("");
                                                    let st = w
                                                        .get("begin_time")
                                                        .and_then(|n| n.as_f64())?;
                                                    let ed = w
                                                        .get("end_time")
                                                        .and_then(|n| n.as_f64())
                                                        .unwrap_or(st + 120.0);
                                                    Some(TimedWord {
                                                        text: wt.to_string(),
                                                        punctuation: punc.to_string(),
                                                        start_ms: st,
                                                        end_ms: ed,
                                                    })
                                                })
                                                .collect()
                                        })
                                        .unwrap_or_default();

                                    if !timed_words.is_empty() {
                                        subtitles.extend(split_from_words(&timed_words));
                                    } else {
                                        subtitles.extend(split_from_sentence_text(
                                            text, begin_ms, end_ms,
                                        ));
                                    }
                                }
                            }
                        } else if evt == "task-finished" {
                            break;
                        } else if evt == "task-failed" {
                            let msg = v
                                .pointer("/header/error_message")
                                .and_then(|x| x.as_str())
                                .unwrap_or("百炼识别任务失败");
                            return Err(format!("阿里云百炼识别失败: {msg}"));
                        }
                    }
                }
                Ok(Message::Close(_)) => break,
                Err(e) => return Err(format!("接收百炼识别结果出错: {e}")),
                _ => {}
            }
        }
        Ok(subtitles)
    });

    // 分块推送本地 PCM 音频
    let mut file = File::open(pcm_path)
        .await
        .map_err(|e| format!("打开提取的 PCM 音频失败: {e}"))?;
    let total_bytes = file.metadata().await.map(|m| m.len()).unwrap_or(1).max(1);
    let mut sent_bytes = 0u64;
    let mut chunk = vec![0u8; 6400]; // 约 200ms 16kHz 16-bit mono

    loop {
        let n = file
            .read(&mut chunk)
            .await
            .map_err(|e| format!("读取 PCM 音频失败: {e}"))?;
        if n == 0 {
            break;
        }
        writer
            .send(Message::Binary(chunk[..n].to_vec().into()))
            .await
            .map_err(|e| format!("推送音频帧失败: {e}"))?;
        sent_bytes += n as u64;

        // 节流 20ms，既能超实时快速识别又避免服务端限流
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        let pct = 40.0 + (sent_bytes as f64 / total_bytes as f64) * 50.0;
        let _ = app.emit(
            "asr-progress",
            AsrProgressEvent {
                percent: pct.min(92.0),
                message: format!("阿里云百炼实时转写中 ({:.0}%)...", pct.min(92.0)),
            },
        );
    }

    // 发送 finish-task 通知结束
    let finish_task = json!({
        "header": {
            "action": "finish-task",
            "task_id": task_id,
            "streaming": "duplex"
        },
        "payload": {
            "input": {}
        }
    });
    let _ = writer
        .send(Message::Text(finish_task.to_string().into()))
        .await;

    let subtitles = read_task
        .await
        .map_err(|e| format!("等待百炼转写任务异常: {e}"))??;

    Ok(subtitles)
}
