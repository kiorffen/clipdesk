use serde::{Deserialize, Serialize};
use std::ffi::CString;
use std::os::raw::c_char;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;

#[cfg(target_os = "macos")]
extern "C" {
    fn clipdesk_render_subtitle_png(
        text_utf8: *const c_char,
        style_key: *const c_char,
        font_size_key: *const c_char,
        bottom_pos_key: *const c_char,
        canvas_width: i32,
        canvas_height: i32,
        output_png_path: *const c_char,
    ) -> bool;
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaMetadata {
    pub path: String,
    pub file_name: String,
    pub duration: f64,
    pub width: u32,
    pub height: u32,
    pub fps: f64,
    pub has_audio: bool,
    pub file_size: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineClipInput {
    pub video_path: String,
    pub camera_path: Option<String>,
    pub mic_path: Option<String>,
    pub sys_audio_path: Option<String>,
    pub trim_start: f64,
    pub trim_end: f64,
    pub speed: f64,
    pub volume: f64,
    pub has_audio: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleItem {
    pub id: String,
    pub start: f64,
    pub end: f64,
    pub text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PipConfig {
    pub enabled: bool,
    /// "rounded" 或 "circle"
    pub shape: String,
    /// "tl" | "tr" | "bl" | "br"
    pub corner: String,
    /// 占主画面宽度比例，例如 0.22
    pub scale: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportRequest {
    pub clips: Vec<TimelineClipInput>,
    pub subtitles: Vec<SubtitleItem>,
    pub subtitle_style: String,
    #[serde(default = "default_md")]
    pub subtitle_font_size: String,
    #[serde(default = "default_md")]
    pub subtitle_bottom_pos: String,
    pub burn_subtitles: bool,
    pub export_srt: bool,
    pub pip: PipConfig,
    /// "1080p" | "4k"
    pub resolution: String,
    /// 30 或 60
    pub fps: u32,
    /// "h264" | "hevc"
    pub codec: String,
    pub output_path: String,
}

fn default_md() -> String {
    "md".to_string()
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportProgressEvent {
    pub percent: f64,
    pub status: String,
}

/// 定位本机 ffmpeg / ffprobe 可执行文件
pub fn find_binary(name: &str) -> String {
    let candidates = [
        format!("/opt/homebrew/bin/{name}"),
        format!("/usr/local/bin/{name}"),
        format!("/usr/bin/{name}"),
    ];
    for c in candidates {
        if Path::new(&c).exists() {
            return c;
        }
    }
    name.to_string()
}

/// 使用 ffprobe 探测本地视频元数据
pub async fn probe_media(path: &Path) -> Result<MediaMetadata, String> {
    let ffprobe = find_binary("ffprobe");
    let output = Command::new(&ffprobe)
        .args([
            "-v",
            "quiet",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
        ])
        .arg(path)
        .output()
        .await
        .map_err(|e| format!("执行 ffprobe 失败（请确认已安装 ffmpeg）: {e}"))?;

    if !output.status.success() {
        return Err(format!(
            "ffprobe 无法解析该文件: {}",
            String::from_utf8_lossy(&output.stderr)
        ));
    }

    let val: serde_json::Value =
        serde_json::from_slice(&output.stdout).map_err(|e| format!("解析 ffprobe 输出失败: {e}"))?;

    let mut width = 1920u32;
    let mut height = 1080u32;
    let mut fps = 30.0f64;
    let mut has_audio = false;

    if let Some(streams) = val.get("streams").and_then(|s| s.as_array()) {
        for s in streams {
            let codec_type = s.get("codec_type").and_then(|v| v.as_str()).unwrap_or("");
            if codec_type == "video" {
                if let Some(w) = s.get("width").and_then(|v| v.as_u64()) {
                    width = w as u32;
                }
                if let Some(h) = s.get("height").and_then(|v| v.as_u64()) {
                    height = h as u32;
                }
                if let Some(rfr) = s.get("r_frame_rate").and_then(|v| v.as_str()) {
                    if let Some((num, den)) = rfr.split_once('/') {
                        if let (Ok(n), Ok(d)) = (num.parse::<f64>(), den.parse::<f64>()) {
                            if d > 0.0 {
                                fps = (n / d * 100.0).round() / 100.0;
                            }
                        }
                    }
                }
            } else if codec_type == "audio" {
                has_audio = true;
            }
        }
    }

    let duration = val
        .get("format")
        .and_then(|f| f.get("duration"))
        .and_then(|d| d.as_str())
        .and_then(|s| s.parse::<f64>().ok())
        .unwrap_or(0.0);

    let file_size = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("未命名视频")
        .to_string();

    Ok(MediaMetadata {
        path: path.to_string_lossy().to_string(),
        file_name,
        duration,
        width,
        height,
        fps,
        has_audio,
        file_size,
    })
}

/// 将当前时间轴所有片段按裁剪和倍速拼装，抽取为统一的音频文件供云端 ASR 识别
/// format: "pcm" (16kHz 16-bit mono, 给通义 WS) 或 "mp3" (16kHz 64k mono, 给火山 Flash)
pub async fn extract_timeline_audio(
    clips: &[TimelineClipInput],
    output_path: &Path,
    format: &str,
) -> Result<(), String> {
    if clips.is_empty() {
        return Err("时间轴为空，无法提取音频".to_string());
    }
    let ffmpeg = find_binary("ffmpeg");
    let mut cmd = Command::new(&ffmpeg);
    cmd.arg("-y");

    let mut filter_parts = Vec::new();
    let mut concat_inputs = Vec::new();
    let mut input_idx = 0usize;

    for (i, clip) in clips.iter().enumerate() {
        let speed = clip.speed.clamp(0.5, 2.0);
        let dur = (clip.trim_end - clip.trim_start).max(0.1);

        // 优先使用独立麦克风轨（录屏分轨最清晰），其次使用视频内嵌音轨
        let audio_src = clip
            .mic_path
            .as_ref()
            .filter(|p| !p.is_empty() && Path::new(p).exists())
            .cloned()
            .or_else(|| {
                if clip.has_audio {
                    Some(clip.video_path.clone())
                } else {
                    None
                }
            });

        if let Some(src) = audio_src {
            cmd.arg("-i").arg(src);
            filter_parts.push(format!(
                "[{idx}:a]atrim=start={start:.3}:end={end:.3},asetpts=PTS-STARTPTS,atempo={spd:.3},aresample=16000,aformat=channel_layouts=mono[a{i}]",
                idx = input_idx,
                start = clip.trim_start,
                end = clip.trim_end,
                spd = speed,
                i = i
            ));
            input_idx += 1;
        } else {
            // 无音轨片段补齐等长静音，保证后续片段字幕时间戳不漂移
            let silent_dur = dur / speed;
            filter_parts.push(format!(
                "anullsrc=r=16000:cl=mono,atrim=duration={dur:.3}[a{i}]",
                dur = silent_dur,
                i = i
            ));
        }
        concat_inputs.push(format!("[a{i}]"));
    }

    let filter_complex = format!(
        "{};{}concat=n={}:v=0:a=1[aout]",
        filter_parts.join(";"),
        concat_inputs.join(""),
        clips.len()
    );

    cmd.arg("-filter_complex")
        .arg(filter_complex)
        .arg("-map")
        .arg("[aout]");

    if format == "pcm" {
        cmd.args(["-f", "s16le", "-acodec", "pcm_s16le", "-ar", "16000", "-ac", "1"]);
    } else {
        cmd.args(["-acodec", "libmp3lame", "-b:a", "64k", "-ar", "16000", "-ac", "1"]);
    }

    cmd.arg(output_path);

    let out = cmd
        .output()
        .await
        .map_err(|e| format!("启动 ffmpeg 提取音频失败: {e}"))?;
    if !out.status.success() {
        return Err(format!(
            "ffmpeg 提取时间轴音频失败: {}",
            String::from_utf8_lossy(&out.stderr)
        ));
    }
    Ok(())
}

/// 生成标准 SRT 字幕文本
pub fn build_srt_content(subtitles: &[SubtitleItem]) -> String {
    let mut buf = String::new();
    for (idx, sub) in subtitles.iter().enumerate() {
        buf.push_str(&format!(
            "{}\n{} --> {}\n{}\n\n",
            idx + 1,
            fmt_srt_time(sub.start),
            fmt_srt_time(sub.end),
            sub.text.trim()
        ));
    }
    buf
}

fn fmt_srt_time(sec: f64) -> String {
    let total_ms = (sec.max(0.0) * 1000.0).round() as u64;
    let h = total_ms / 3_600_000;
    let m = (total_ms % 3_600_000) / 60_000;
    let s = (total_ms % 60_000) / 1000;
    let ms = total_ms % 1000;
    format!("{h:02}:{m:02}:{s:02},{ms:03}")
}

/// 使用 macOS 原生 CoreGraphics/AppKit 将单条字幕渲染为透明底 PNG（9 套样式 + 字号 + 位置）
fn render_subtitle_png(
    text: &str,
    style: &str,
    font_size: &str,
    bottom_pos: &str,
    canvas_w: u32,
    canvas_h: u32,
    out_path: &Path,
) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        let c_text = CString::new(text).map_err(|e| format!("字幕包含非法字符: {e}"))?;
        let c_style = CString::new(style).unwrap_or_else(|_| CString::new("matte").unwrap());
        let c_size = CString::new(font_size).unwrap_or_else(|_| CString::new("md").unwrap());
        let c_pos = CString::new(bottom_pos).unwrap_or_else(|_| CString::new("md").unwrap());
        let c_out = CString::new(out_path.to_string_lossy().as_ref())
            .map_err(|e| format!("输出路径非法: {e}"))?;
        let ok = unsafe {
            clipdesk_render_subtitle_png(
                c_text.as_ptr(),
                c_style.as_ptr(),
                c_size.as_ptr(),
                c_pos.as_ptr(),
                canvas_w as i32,
                canvas_h as i32,
                c_out.as_ptr(),
            )
        };
        if !ok {
            return Err("渲染透明字幕 PNG 失败".to_string());
        }
        return Ok(());
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (text, style, font_size, bottom_pos, canvas_w, canvas_h, out_path);
        Err("当前仅支持 macOS 原生字幕渲染".to_string())
    }
}

/// 执行完整时间轴导出（支持多片段混剪、画中画叠加、原生 PNG 字幕叠加、Apple VideoToolbox 硬编加速）
pub async fn export_timeline(app: &AppHandle, req: ExportRequest) -> Result<String, String> {
    if req.clips.is_empty() {
        return Err("时间轴为空，请先导入视频或录制素材".to_string());
    }

    let (target_w, target_h) = if req.resolution.eq_ignore_ascii_case("4k") {
        (3840u32, 2160u32)
    } else {
        (1920u32, 1080u32)
    };
    let fps = if req.fps >= 60 { 60 } else { 30 };

    // 如果需要导出 .srt 字幕文件，立即同步生成在同目录
    if req.export_srt && !req.subtitles.is_empty() {
        let srt_path = PathBuf::from(&req.output_path).with_extension("srt");
        let srt_text = build_srt_content(&req.subtitles);
        let _ = std::fs::write(&srt_path, srt_text);
    }

    let temp_dir = std::env::temp_dir().join(format!("clipdesk_exp_{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(&temp_dir).map_err(|e| format!("创建临时目录失败: {e}"))?;

    // 预渲染需要硬烧录的透明字幕 PNG（100% 不依赖 FFmpeg libass）
    let mut rendered_subs: Vec<(PathBuf, f64, f64)> = Vec::new();
    if req.burn_subtitles && !req.subtitles.is_empty() {
        let _ = app.emit(
            "export-progress",
            ExportProgressEvent {
                percent: 1.5,
                status: format!("正在使用 macOS 原生引擎渲染 {} 条高清字幕...", req.subtitles.len()),
            },
        );
        for (idx, sub) in req.subtitles.iter().enumerate() {
            let clean = sub.text.trim();
            if clean.is_empty() || sub.end <= sub.start {
                continue;
            }
            let png_path = temp_dir.join(format!("sub_{idx:04}.png"));
            render_subtitle_png(
                clean,
                &req.subtitle_style,
                &req.subtitle_font_size,
                &req.subtitle_bottom_pos,
                target_w,
                target_h,
                &png_path,
            )?;
            rendered_subs.push((png_path, sub.start.max(0.0), sub.end));
        }
    }

    let total_duration: f64 = req
        .clips
        .iter()
        .map(|c| (c.trim_end - c.trim_start).max(0.1) / c.speed.clamp(0.5, 2.0))
        .sum();

    let _ = app.emit(
        "export-progress",
        ExportProgressEvent {
            percent: 2.0,
            status: "正在构建 FFmpeg VideoToolbox 渲染管线...".to_string(),
        },
    );

    let ffmpeg = find_binary("ffmpeg");
    let mut cmd = Command::new(&ffmpeg);
    cmd.arg("-y").args(["-progress", "pipe:1", "-nostats"]);

    let mut filter_parts = Vec::new();
    let mut concat_pairs = Vec::new();
    let mut input_idx = 0usize;

    let pip_w = ((target_w as f64) * req.pip.scale.clamp(0.12, 0.35)).round() as u32;
    let pip_margin = (target_w as f64 * 0.025).round() as u32;
    let (pip_x, pip_y) = match req.pip.corner.as_str() {
        "tl" => (format!("{pip_margin}"), format!("{pip_margin}")),
        "tr" => (format!("W-w-{pip_margin}"), format!("{pip_margin}")),
        "bl" => (format!("{pip_margin}"), format!("H-h-{pip_margin}")),
        _ => (format!("W-w-{pip_margin}"), format!("H-h-{pip_margin}")),
    };

    for (i, clip) in req.clips.iter().enumerate() {
        let speed = clip.speed.clamp(0.5, 2.0);
        let vol = clip.volume.clamp(0.0, 2.0);
        let dur = (clip.trim_end - clip.trim_start).max(0.1);

        let v_idx = input_idx;
        cmd.arg("-i").arg(&clip.video_path);
        input_idx += 1;

        // 主视频裁剪 + 缩放保持比例并补黑边至目标分辨率 + 倍速
        filter_parts.push(format!(
            "[{v_idx}:v]trim=start={st:.3}:end={ed:.3},setpts=(PTS-STARTPTS)/{spd:.3},scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:color=#0b0e14,fps={fps},format=yuv420p[vb{i}]",
            v_idx = v_idx,
            st = clip.trim_start,
            ed = clip.trim_end,
            spd = speed,
            w = target_w,
            h = target_h,
            fps = fps,
            i = i
        ));

        // 若开启摄像头画中画且该录屏片段带有独立摄像头轨，则叠加画中画
        if req.pip.enabled {
            if let Some(cam_p) = clip.camera_path.as_ref().filter(|p| !p.is_empty() && Path::new(p).exists()) {
                let c_idx = input_idx;
                cmd.arg("-i").arg(cam_p);
                input_idx += 1;
                if req.pip.shape == "circle" {
                    filter_parts.push(format!(
                        "[{c_idx}:v]trim=start={st:.3}:end={ed:.3},setpts=(PTS-STARTPTS)/{spd:.3},scale={pw}:{pw}:force_original_aspect_ratio=increase,crop={pw}:{pw},format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(lte(hypot(X-W/2,Y-H/2),W/2-1),255,0)'[cam{i}];[vb{i}][cam{i}]overlay={px}:{py}:shortest=1[v{i}]",
                        c_idx = c_idx,
                        st = clip.trim_start,
                        ed = clip.trim_end,
                        spd = speed,
                        pw = pip_w,
                        px = pip_x,
                        py = pip_y,
                        i = i
                    ));
                } else {
                    filter_parts.push(format!(
                        "[{c_idx}:v]trim=start={st:.3}:end={ed:.3},setpts=(PTS-STARTPTS)/{spd:.3},scale={pw}:-2[cam{i}];[vb{i}][cam{i}]overlay={px}:{py}:shortest=1[v{i}]",
                        c_idx = c_idx,
                        st = clip.trim_start,
                        ed = clip.trim_end,
                        spd = speed,
                        pw = pip_w,
                        px = pip_x,
                        py = pip_y,
                        i = i
                    ));
                }
            } else {
                filter_parts.push(format!("[vb{i}]null[v{i}]"));
            }
        } else {
            filter_parts.push(format!("[vb{i}]null[v{i}]"));
        }

        // 音频处理：优先混音 mic + sys_audio，否则取主视频自带音轨，否则补静音
        let mic_opt = clip.mic_path.as_ref().filter(|p| !p.is_empty() && Path::new(p).exists());
        let sys_opt = clip.sys_audio_path.as_ref().filter(|p| !p.is_empty() && Path::new(p).exists());

        match (mic_opt, sys_opt) {
            (Some(mic_p), Some(sys_p)) => {
                let m_idx = input_idx;
                cmd.arg("-i").arg(mic_p);
                input_idx += 1;
                let s_idx = input_idx;
                cmd.arg("-i").arg(sys_p);
                input_idx += 1;
                filter_parts.push(format!(
                    "[{m_idx}:a]atrim=start={st:.3}:end={ed:.3},asetpts=PTS-STARTPTS,atempo={spd:.3},volume={vol:.2},aresample=48000,aformat=channel_layouts=stereo[am{i}];\
                     [{s_idx}:a]atrim=start={st:.3}:end={ed:.3},asetpts=PTS-STARTPTS,atempo={spd:.3},volume={vol:.2},aresample=48000,aformat=channel_layouts=stereo[as{i}];\
                     [am{i}][as{i}]amix=inputs=2:duration=longest:dropout_transition=0[a{i}]",
                    st = clip.trim_start,
                    ed = clip.trim_end,
                    spd = speed,
                    vol = vol,
                    i = i
                ));
            }
            (Some(single_p), None) | (None, Some(single_p)) => {
                let a_idx = input_idx;
                cmd.arg("-i").arg(single_p);
                input_idx += 1;
                filter_parts.push(format!(
                    "[{a_idx}:a]atrim=start={st:.3}:end={ed:.3},asetpts=PTS-STARTPTS,atempo={spd:.3},volume={vol:.2},aresample=48000,aformat=channel_layouts=stereo[a{i}]",
                    st = clip.trim_start,
                    ed = clip.trim_end,
                    spd = speed,
                    vol = vol,
                    i = i
                ));
            }
            (None, None) => {
                if clip.has_audio {
                    filter_parts.push(format!(
                        "[{v_idx}:a]atrim=start={st:.3}:end={ed:.3},asetpts=PTS-STARTPTS,atempo={spd:.3},volume={vol:.2},aresample=48000,aformat=channel_layouts=stereo[a{i}]",
                        st = clip.trim_start,
                        ed = clip.trim_end,
                        spd = speed,
                        vol = vol,
                        i = i
                    ));
                } else {
                    filter_parts.push(format!(
                        "anullsrc=r=48000:cl=stereo,atrim=duration={dur:.3}[a{i}]",
                        dur = dur / speed,
                        i = i
                    ));
                }
            }
        }

        concat_pairs.push(format!("[v{i}][a{i}]"));
    }

    let mut filter_complex = format!(
        "{};{}concat=n={}:v=1:a=1[vcat][aout]",
        filter_parts.join(";"),
        concat_pairs.join(""),
        req.clips.len()
    );

    // 链式叠加每条透明 PNG 字幕（100% 兼容精简版 FFmpeg 8.1，无需 libass）
    let mut cur_v_label = "[vcat]".to_string();
    for (sub_i, (png_path, st, ed)) in rendered_subs.iter().enumerate() {
        let img_idx = input_idx;
        cmd.arg("-i").arg(png_path);
        input_idx += 1;
        let next_label = if sub_i + 1 == rendered_subs.len() {
            "[vout]".to_string()
        } else {
            format!("[vs{sub_i}]")
        };
        filter_complex.push_str(&format!(
            ";{cur_v_label}[{img_idx}:v]overlay=0:H-h:enable='between(t,{st:.3},{ed:.3})'{next_label}"
        ));
        cur_v_label = next_label;
    }
    let final_v_label = cur_v_label.as_str();

    let (v_codec, bitrate) = if req.codec.eq_ignore_ascii_case("hevc") {
        ("hevc_videotoolbox", if target_w >= 3840 { "22M" } else { "10M" })
    } else {
        ("h264_videotoolbox", if target_w >= 3840 { "28M" } else { "12M" })
    };

    cmd.arg("-filter_complex")
        .arg(&filter_complex)
        .arg("-map")
        .arg(final_v_label)
        .arg("-map")
        .arg("[aout]")
        .args(["-c:v", v_codec, "-b:v", bitrate, "-pix_fmt", "yuv420p"])
        .args(["-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"])
        .arg(&req.output_path)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("无法启动 ffmpeg 导出进程: {e}"))?;

    let stdout = child.stdout.take();
    let app_clone = app.clone();
    let progress_task = tokio::spawn(async move {
        if let Some(out) = stdout {
            let mut reader = BufReader::new(out).lines();
            while let Ok(Some(line)) = reader.next_line().await {
                if let Some(us_str) = line.strip_prefix("out_time_us=") {
                    if let Ok(us) = us_str.trim().parse::<f64>() {
                        if total_duration > 0.0 {
                            let pct = ((us / 1_000_000.0) / total_duration * 98.0).clamp(2.0, 99.0);
                            let _ = app_clone.emit(
                                "export-progress",
                                ExportProgressEvent {
                                    percent: (pct * 10.0).round() / 10.0,
                                    status: format!("Apple VideoToolbox 硬件加速渲染中 ({:.0}%)...", pct),
                                },
                            );
                        }
                    }
                }
            }
        }
    });

    let output = child
        .wait_with_output()
        .await
        .map_err(|e| format!("等待 ffmpeg 导出完成失败: {e}"))?;
    let _ = progress_task.await;
    let _ = std::fs::remove_dir_all(&temp_dir);

    if !output.status.success() {
        return Err(format!(
            "视频导出失败: {}",
            String::from_utf8_lossy(&output.stderr)
        ));
    }

    let _ = app.emit(
        "export-progress",
        ExportProgressEvent {
            percent: 100.0,
            status: "导出完成！".to_string(),
        },
    );

    Ok(req.output_path)
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[test]
    fn test_native_subtitle_png_render_all_styles() {
        let dir = std::env::temp_dir().join("clipdesk_sub_png_test");
        let _ = std::fs::create_dir_all(&dir);
        for style in [
            "matte",
            "douyin",
            "cinema",
            "variety",
            "yellowpill",
            "cyber",
            "warm",
            "clean",
            "letterbox",
        ] {
            let out = dir.join(format!("test_{style}.png"));
            render_subtitle_png(
                "战国有个怪现象，魏国出品必属精品！",
                style,
                "lg",
                "high",
                1920,
                1080,
                &out,
            )
            .expect("原生字幕 PNG 渲染失败");
            let bytes = std::fs::read(&out).expect("无法读取渲染后的 PNG");
            assert!(bytes.len() > 1000, "PNG 体积异常偏小: {style}");
            assert_eq!(&bytes[0..8], b"\x89PNG\r\n\x1a\n", "非合法 PNG 文件头");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }
}
