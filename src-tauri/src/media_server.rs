use parking_lot::RwLock;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::fs::File;
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt, SeekFrom};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::broadcast;
use uuid::Uuid;

/// 本地环回 HTTP/1.1 Byte-Range 媒体流 + MJPEG 实时取景预览服务
#[derive(Clone)]
pub struct MediaServer {
    port: u16,
    token: String,
    registry: Arc<RwLock<HashMap<String, PathBuf>>>,
    preview_tx: broadcast::Sender<Arc<Vec<u8>>>,
    latest_frame: Arc<RwLock<Option<Arc<Vec<u8>>>>>,
}

impl MediaServer {
    pub async fn start() -> Result<Self, String> {
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|e| format!("无法绑定本地媒体服务端口: {e}"))?;
        let port = listener
            .local_addr()
            .map_err(|e| format!("无法获取媒体服务端口: {e}"))?
            .port();
        let token = Uuid::new_v4().simple().to_string();
        let registry: Arc<RwLock<HashMap<String, PathBuf>>> = Arc::new(RwLock::new(HashMap::new()));
        let (preview_tx, _) = broadcast::channel::<Arc<Vec<u8>>>(8);
        let latest_frame: Arc<RwLock<Option<Arc<Vec<u8>>>>> = Arc::new(RwLock::new(None));

        let srv_token = token.clone();
        let srv_registry = Arc::clone(&registry);
        let srv_tx = preview_tx.clone();
        let srv_latest = Arc::clone(&latest_frame);

        tokio::spawn(async move {
            loop {
                match listener.accept().await {
                    Ok((stream, _addr)) => {
                        let tok = srv_token.clone();
                        let reg = Arc::clone(&srv_registry);
                        let tx = srv_tx.clone();
                        let latest = Arc::clone(&srv_latest);
                        tokio::spawn(async move {
                            let _ = handle_connection(stream, &tok, &reg, &tx, &latest).await;
                        });
                    }
                    Err(_) => break,
                }
            }
        });

        Ok(Self {
            port,
            token,
            registry,
            preview_tx,
            latest_frame,
        })
    }

    pub fn register_file(&self, path: PathBuf) -> (String, String) {
        {
            let map = self.registry.read();
            for (k, v) in map.iter() {
                if v == &path {
                    return (k.clone(), self.build_url(k));
                }
            }
        }
        let id = Uuid::new_v4().simple().to_string();
        self.registry.write().insert(id.clone(), path);
        let url = self.build_url(&id);
        (id, url)
    }

    pub fn build_url(&self, id: &str) -> String {
        format!(
            "http://127.0.0.1:{}/media/{}?token={}",
            self.port, id, self.token
        )
    }

    pub fn preview_stream_url(&self) -> String {
        format!(
            "http://127.0.0.1:{}/preview/live.mjpg?token={}",
            self.port, self.token
        )
    }

    pub fn publish_preview_frame(&self, jpeg: Vec<u8>) {
        let frame = Arc::new(jpeg);
        *self.latest_frame.write() = Some(Arc::clone(&frame));
        let _ = self.preview_tx.send(frame);
    }

    pub fn clear_preview_frame(&self) {
        *self.latest_frame.write() = None;
    }
}

fn guess_mime(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "mp4" | "m4v" => "video/mp4",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        "m4a" | "aac" => "audio/mp4",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        _ => "application/octet-stream",
    }
}

async fn handle_connection(
    mut stream: TcpStream,
    expected_token: &str,
    registry: &Arc<RwLock<HashMap<String, PathBuf>>>,
    preview_tx: &broadcast::Sender<Arc<Vec<u8>>>,
    latest_frame: &Arc<RwLock<Option<Arc<Vec<u8>>>>>,
) -> Result<(), std::io::Error> {
    let _ = stream.set_nodelay(true);
    let mut req_buf = vec![0u8; 8192];

    // 支持 HTTP/1.1 Keep-Alive，单连接复用连续 Byte-Range 请求，消除循环播放音频缓冲抖动
    for _ in 0..64 {
        let n = match tokio::time::timeout(
            std::time::Duration::from_secs(15),
            stream.read(&mut req_buf),
        )
        .await
        {
            Ok(Ok(0)) | Err(_) => return Ok(()),
            Ok(Ok(n)) => n,
            Ok(Err(e)) => return Err(e),
        };

        let req_text = String::from_utf8_lossy(&req_buf[..n]);
        let mut lines = req_text.lines();
        let request_line = match lines.next() {
            Some(l) => l,
            None => return Ok(()),
        };

        let parts: Vec<&str> = request_line.split_whitespace().collect();
        if parts.len() < 2 {
            write_simple_error(&mut stream, 400, "Bad Request").await?;
            return Ok(());
        }
        let method = parts[0];
        let target = parts[1];

        if method == "OPTIONS" {
            let resp = "HTTP/1.1 204 No Content\r\n\
                        Access-Control-Allow-Origin: *\r\n\
                        Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n\
                        Access-Control-Allow-Headers: Range\r\n\
                        Connection: keep-alive\r\n\r\n";
            stream.write_all(resp.as_bytes()).await?;
            continue;
        }

        if method != "GET" && method != "HEAD" {
            write_simple_error(&mut stream, 405, "Method Not Allowed").await?;
            return Ok(());
        }

        let (path_part, query_part) = target.split_once('?').unwrap_or((target, ""));
        let mut token_ok = false;
        for pair in query_part.split('&') {
            if let Some((k, v)) = pair.split_once('=') {
                if k == "token" && v == expected_token {
                    token_ok = true;
                }
            }
        }
        if !token_ok {
            write_simple_error(&mut stream, 403, "Forbidden").await?;
            return Ok(());
        }

        // 实时取景 MJPEG 流端点（流式长连接）
        if path_part == "/preview/live.mjpg" {
            let header = "HTTP/1.1 200 OK\r\n\
                          Content-Type: multipart/x-mixed-replace; boundary=clipdeskframe\r\n\
                          Cache-Control: no-cache, no-store, must-revalidate\r\n\
                          Pragma: no-cache\r\n\
                          Access-Control-Allow-Origin: *\r\n\
                          Connection: close\r\n\r\n";
            stream.write_all(header.as_bytes()).await?;

            let mut rx = preview_tx.subscribe();
            let first_frame = latest_frame.read().clone();
            if let Some(frame) = first_frame {
                write_mjpeg_frame(&mut stream, &frame).await?;
            }
            loop {
                match rx.recv().await {
                    Ok(frame) => {
                        if write_mjpeg_frame(&mut stream, &frame).await.is_err() {
                            break;
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
            return Ok(());
        }

        let media_id = match path_part.strip_prefix("/media/") {
            Some(id) if !id.is_empty() && !id.contains('/') => id,
            _ => {
                write_simple_error(&mut stream, 404, "Not Found").await?;
                return Ok(());
            }
        };

        let file_path = {
            let map = registry.read();
            map.get(media_id).cloned()
        };

        let file_path = match file_path {
            Some(p) if p.exists() => p,
            _ => {
                write_simple_error(&mut stream, 404, "Media Not Found").await?;
                return Ok(());
            }
        };

        let mut range_header: Option<String> = None;
        let mut client_wants_close = false;
        for line in lines {
            if line.is_empty() {
                break;
            }
            if let Some((k, v)) = line.split_once(':') {
                if k.eq_ignore_ascii_case("range") {
                    range_header = Some(v.trim().to_string());
                } else if k.eq_ignore_ascii_case("connection")
                    && v.to_ascii_lowercase().contains("close")
                {
                    client_wants_close = true;
                }
            }
        }

        let mut file = File::open(&file_path).await?;
        let file_len = file.metadata().await?.len();
        let mime = guess_mime(&file_path);

        let (status_line, start, end) = if let Some(rh) = range_header {
            if let Some((s, e)) = parse_byte_range(&rh, file_len) {
                ("HTTP/1.1 206 Partial Content", s, e)
            } else {
                let resp = format!(
                    "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{}\r\nConnection: close\r\n\r\n",
                    file_len
                );
                stream.write_all(resp.as_bytes()).await?;
                return Ok(());
            }
        } else if file_len == 0 {
            ("HTTP/1.1 200 OK", 0, 0)
        } else {
            ("HTTP/1.1 200 OK", 0, file_len - 1)
        };

        let content_len = if file_len == 0 { 0 } else { end - start + 1 };
        let conn_hdr = if client_wants_close {
            "close"
        } else {
            "keep-alive"
        };
        let mut headers = format!(
            "{}\r\n\
             Content-Type: {}\r\n\
             Accept-Ranges: bytes\r\n\
             Content-Length: {}\r\n\
             Access-Control-Allow-Origin: *\r\n\
             Cache-Control: no-cache\r\n\
             Connection: {}\r\n",
            status_line, mime, content_len, conn_hdr
        );
        if status_line.contains("206") {
            headers.push_str(&format!("Content-Range: bytes {}-{}/{}\r\n", start, end, file_len));
        }
        headers.push_str("\r\n");
        stream.write_all(headers.as_bytes()).await?;

        if method != "HEAD" && content_len > 0 {
            file.seek(SeekFrom::Start(start)).await?;
            let mut remaining = content_len;
            let mut chunk = vec![0u8; 262144];
            while remaining > 0 {
                let to_read = remaining.min(chunk.len() as u64) as usize;
                let read_n = file.read(&mut chunk[..to_read]).await?;
                if read_n == 0 {
                    break;
                }
                stream.write_all(&chunk[..read_n]).await?;
                remaining -= read_n as u64;
            }
        }

        if client_wants_close {
            return Ok(());
        }
    }

    Ok(())
}

async fn write_mjpeg_frame(stream: &mut TcpStream, jpeg: &[u8]) -> Result<(), std::io::Error> {
    let head = format!(
        "--clipdeskframe\r\nContent-Type: image/jpeg\r\nContent-Length: {}\r\n\r\n",
        jpeg.len()
    );
    stream.write_all(head.as_bytes()).await?;
    stream.write_all(jpeg).await?;
    stream.write_all(b"\r\n").await?;
    stream.flush().await
}

fn parse_byte_range(header: &str, file_len: u64) -> Option<(u64, u64)> {
    if file_len == 0 {
        return None;
    }
    let spec = header.strip_prefix("bytes=")?;
    let first = spec.split(',').next()?.trim();
    let (s_str, e_str) = first.split_once('-')?;

    if s_str.is_empty() {
        let suffix: u64 = e_str.parse().ok()?;
        if suffix == 0 {
            return None;
        }
        let start = file_len.saturating_sub(suffix);
        return Some((start, file_len - 1));
    }

    let start: u64 = s_str.parse().ok()?;
    if start >= file_len {
        return None;
    }
    let end = if e_str.is_empty() {
        file_len - 1
    } else {
        let parsed_end: u64 = e_str.parse().ok()?;
        parsed_end.min(file_len - 1)
    };
    if start > end {
        return None;
    }
    Some((start, end))
}

async fn write_simple_error(
    stream: &mut TcpStream,
    code: u16,
    reason: &str,
) -> Result<(), std::io::Error> {
    let resp = format!(
        "HTTP/1.1 {} {}\r\nContent-Length: 0\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n",
        code, reason
    );
    stream.write_all(resp.as_bytes()).await
}
