use crate::asr::splitter::{split_from_sentence_text, split_from_words, TimedWord};
use crate::asr::AsrTestResult;
use crate::ffmpeg::SubtitleItem;
use crate::settings::VolcengineAsrConfig;
use base64::Engine;
use reqwest::header::{HeaderMap, HeaderValue, CONTENT_TYPE};
use serde_json::json;
use std::path::Path;
use std::time::Instant;
use uuid::Uuid;

fn build_headers(cfg: &VolcengineAsrConfig) -> Result<(String, HeaderMap), String> {
    let endpoint = if cfg.endpoint.trim().is_empty() {
        "https://openspeech.bytedance.com/api/v3/auc/bigmodel/recognize/flash".to_string()
    } else {
        cfg.endpoint.trim().to_string()
    };
    let resource_id = if cfg.resource_id.trim().is_empty() {
        "volc.bigasr.auc_turbo"
    } else {
        cfg.resource_id.trim()
    };

    let mut headers = HeaderMap::new();
    headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    headers.insert(
        "X-Api-Resource-Id",
        HeaderValue::from_str(resource_id).map_err(|e| format!("Resource ID 非法: {e}"))?,
    );
    headers.insert(
        "X-Api-Request-Id",
        HeaderValue::from_str(&Uuid::new_v4().to_string()).unwrap(),
    );
    headers.insert("X-Api-Sequence", HeaderValue::from_static("-1"));

    if cfg.auth_mode == "token" {
        if cfg.app_id.trim().is_empty() || cfg.access_token.trim().is_empty() {
            return Err("请填写火山引擎 App ID 与 Access Token".to_string());
        }
        headers.insert(
            "X-Api-App-Key",
            HeaderValue::from_str(cfg.app_id.trim()).map_err(|e| format!("App ID 非法: {e}"))?,
        );
        headers.insert(
            "X-Api-Access-Key",
            HeaderValue::from_str(cfg.access_token.trim())
                .map_err(|e| format!("Access Token 非法: {e}"))?,
        );
    } else {
        if cfg.api_key.trim().is_empty() {
            return Err("请填写火山引擎 API Key（X-Api-Key）".to_string());
        }
        headers.insert(
            "X-Api-Key",
            HeaderValue::from_str(cfg.api_key.trim())
                .map_err(|e| format!("API Key 非法: {e}"))?,
        );
    }

    Ok((endpoint, headers))
}

/// 构造一段极短的静音 WAV（100ms 16kHz 16-bit mono）用于快速校验火山引擎鉴权
fn tiny_silent_wav_base64() -> String {
    let data_len: u32 = 3200;
    let mut wav = Vec::with_capacity(44 + data_len as usize);
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(36 + data_len).to_le_bytes());
    wav.extend_from_slice(b"WAVEfmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&16000u32.to_le_bytes());
    wav.extend_from_slice(&32000u32.to_le_bytes());
    wav.extend_from_slice(&2u16.to_le_bytes());
    wav.extend_from_slice(&16u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_len.to_le_bytes());
    wav.resize(44 + data_len as usize, 0);
    base64::engine::general_purpose::STANDARD.encode(wav)
}

pub async fn test_connection(cfg: &VolcengineAsrConfig) -> AsrTestResult {
    let start = Instant::now();
    let (endpoint, headers) = match build_headers(cfg) {
        Ok(v) => v,
        Err(e) => {
            return AsrTestResult {
                ok: false,
                provider: "volcengine".to_string(),
                message: e,
                latency_ms: start.elapsed().as_millis(),
            };
        }
    };

    let body = json!({
        "user": { "uid": "clipdesk_test" },
        "audio": { "data": tiny_silent_wav_base64() },
        "request": {
            "model_name": "bigmodel",
            "enable_itn": true,
            "enable_punc": true,
            "show_utterances": true
        }
    });

    let client = reqwest::Client::new();
    match client.post(&endpoint).headers(headers).json(&body).send().await {
        Ok(resp) => {
            let status_code = resp
                .headers()
                .get("x-api-status-code")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .to_string();
            let status_msg = resp
                .headers()
                .get("x-api-message")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .to_string();
            let http_status = resp.status();

            if http_status.is_success() && (status_code.is_empty() || status_code == "20000000" || status_code == "20000003") {
                AsrTestResult {
                    ok: true,
                    provider: "volcengine".to_string(),
                    message: format!("连接成功！火山引擎接口 ({}) 鉴权通过", cfg.resource_id),
                    latency_ms: start.elapsed().as_millis(),
                }
            } else {
                let text = resp.text().await.unwrap_or_default();
                let detail = if !status_msg.is_empty() {
                    format!("status={status_code} {status_msg}")
                } else {
                    text.chars().take(180).collect()
                };
                AsrTestResult {
                    ok: false,
                    provider: "volcengine".to_string(),
                    message: format!("火山引擎鉴权或调用失败 ({http_status}): {detail}"),
                    latency_ms: start.elapsed().as_millis(),
                }
            }
        }
        Err(e) => AsrTestResult {
            ok: false,
            provider: "volcengine".to_string(),
            message: format!("请求火山引擎网络失败: {e}"),
            latency_ms: start.elapsed().as_millis(),
        },
    }
}

/// 将 MP3 音频以 Base64 直传至火山引擎大模型录音文件极速版接口（免 TOS）
pub async fn transcribe_mp3(
    cfg: &VolcengineAsrConfig,
    mp3_path: &Path,
) -> Result<Vec<SubtitleItem>, String> {
    let (endpoint, headers) = build_headers(cfg)?;
    let bytes = std::fs::read(mp3_path).map_err(|e| format!("读取提取的 MP3 音频失败: {e}"))?;
    if bytes.len() > 80 * 1024 * 1024 {
        return Err("音频文件超过 80MB，请先裁剪分段后再识别".to_string());
    }
    let audio_b64 = base64::engine::general_purpose::STANDARD.encode(bytes);

    let body = json!({
        "user": { "uid": "clipdesk_macos" },
        "audio": {
            "data": audio_b64,
            "format": "mp3"
        },
        "request": {
            "model_name": "bigmodel",
            "enable_itn": true,
            "enable_punc": true,
            "show_utterances": true
        }
    });

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(300))
        .build()
        .map_err(|e| format!("创建 HTTP 客户端失败: {e}"))?;

    let resp = client
        .post(&endpoint)
        .headers(headers)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("调用火山引擎 ASR 接口失败: {e}"))?;

    let api_code = resp
        .headers()
        .get("x-api-status-code")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let api_msg = resp
        .headers()
        .get("x-api-message")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let http_status = resp.status();

    let raw_text = resp
        .text()
        .await
        .map_err(|e| format!("读取火山引擎响应失败: {e}"))?;

    if !http_status.is_success() || (!api_code.is_empty() && api_code != "20000000" && api_code != "20000003") {
        return Err(format!(
            "火山引擎识别失败 ({http_status} / {api_code}): {} {}",
            api_msg,
            raw_text.chars().take(200).collect::<String>()
        ));
    }

    let val: serde_json::Value =
        serde_json::from_str(&raw_text).map_err(|e| format!("解析火山引擎 JSON 失败: {e}"))?;

    // 兼容 result.utterances 或顶层 utterances
    let utterances = val
        .pointer("/result/utterances")
        .and_then(|u| u.as_array())
        .or_else(|| val.get("utterances").and_then(|u| u.as_array()));

    let mut items = Vec::new();
    if let Some(arr) = utterances {
        for u in arr {
            let text = u.get("text").and_then(|t| t.as_str()).unwrap_or("").trim();
            if text.is_empty() {
                continue;
            }
            let start_ms = u.get("start_time").and_then(|n| n.as_f64()).unwrap_or(0.0);
            let end_ms = u
                .get("end_time")
                .and_then(|n| n.as_f64())
                .unwrap_or(start_ms + 1500.0);

            let timed_words: Vec<TimedWord> = u
                .get("words")
                .and_then(|w| w.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|w| {
                            let wt = w.get("text").and_then(|t| t.as_str())?;
                            let st = w.get("start_time").and_then(|n| n.as_f64())?;
                            let ed = w
                                .get("end_time")
                                .and_then(|n| n.as_f64())
                                .unwrap_or(st + 120.0);
                            Some(TimedWord {
                                text: wt.to_string(),
                                punctuation: String::new(),
                                start_ms: st,
                                end_ms: ed,
                            })
                        })
                        .collect()
                })
                .unwrap_or_default();

            if !timed_words.is_empty() && text.chars().count() > 18 {
                items.extend(split_from_words(&timed_words));
            } else if text.chars().count() > 18 {
                items.extend(split_from_sentence_text(text, start_ms, end_ms));
            } else {
                items.extend(split_from_sentence_text(text, start_ms, end_ms));
            }
        }
    } else if let Some(full_text) = val
        .pointer("/result/text")
        .and_then(|t| t.as_str())
        .or_else(|| val.get("text").and_then(|t| t.as_str()))
    {
        let clean = full_text.trim();
        if !clean.is_empty() {
            items.push(SubtitleItem {
                id: Uuid::new_v4().simple().to_string(),
                start: 0.0,
                end: 5.0,
                text: clean.to_string(),
            });
        }
    }

    Ok(items)
}
