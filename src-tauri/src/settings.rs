use serde::{Deserialize, Serialize};
use std::fs;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

/// 阿里云百炼（通义）语音识别配置（WebSocket 免 OSS 直传）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DashScopeAsrConfig {
    pub api_key: String,
    pub model: String,
    pub endpoint: String,
}

impl Default for DashScopeAsrConfig {
    fn default() -> Self {
        Self {
            api_key: String::new(),
            model: "paraformer-realtime-v2".to_string(),
            endpoint: "wss://dashscope.aliyuncs.com/api-ws/v1/inference/".to_string(),
        }
    }
}

/// 火山引擎（豆包语音）识别配置（大模型录音文件极速版 Flash，Base64 免 TOS 直传）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct VolcengineAsrConfig {
    /// "apikey"（新版 X-Api-Key）或 "token"（App ID + Access Token）
    pub auth_mode: String,
    pub api_key: String,
    pub app_id: String,
    pub access_token: String,
    pub resource_id: String,
    pub endpoint: String,
}

impl Default for VolcengineAsrConfig {
    fn default() -> Self {
        Self {
            auth_mode: "apikey".to_string(),
            api_key: String::new(),
            app_id: String::new(),
            access_token: String::new(),
            resource_id: "volc.bigasr.auc_turbo".to_string(),
            endpoint: "https://openspeech.bytedance.com/api/v3/auc/bigmodel/recognize/flash"
                .to_string(),
        }
    }
}

/// 云端 ASR 配置集合（不包含任何本地模型）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AsrSettings {
    /// "dashscope" 或 "volcengine"
    pub active_provider: String,
    pub dashscope: DashScopeAsrConfig,
    pub volcengine: VolcengineAsrConfig,
}

impl Default for AsrSettings {
    fn default() -> Self {
        Self {
            active_provider: "dashscope".to_string(),
            dashscope: DashScopeAsrConfig::default(),
            volcengine: VolcengineAsrConfig::default(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettings {
    pub asr: AsrSettings,
    pub recordings_dir: String,
    pub default_export_dir: String,
}

impl Default for AppSettings {
    fn default() -> Self {
        let movies = dirs::video_dir()
            .or_else(dirs::home_dir)
            .unwrap_or_else(|| PathBuf::from("."));
        let rec_dir = movies.join("ClipDesk Recordings");
        let exp_dir = movies.join("ClipDesk Exports");
        Self {
            asr: AsrSettings::default(),
            recordings_dir: rec_dir.to_string_lossy().to_string(),
            default_export_dir: exp_dir.to_string_lossy().to_string(),
        }
    }
}

fn settings_file_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("无法获取应用配置目录: {e}"))?;
    fs::create_dir_all(&dir).map_err(|e| format!("无法创建应用配置目录: {e}"))?;
    Ok(dir.join("settings.json"))
}

pub fn load(app: &AppHandle) -> Result<AppSettings, String> {
    let path = settings_file_path(app)?;
    if !path.exists() {
        // 自动平滑迁移早期版本 (com.clipdesk.app) 留存的配置文件，防止跨版本升级丢失 API Key
        if let Some(config_root) = dirs::config_dir() {
            let legacy_path = config_root.join("com.clipdesk.app").join("settings.json");
            if legacy_path.exists() {
                if let Ok(content) = fs::read_to_string(&legacy_path) {
                    if let Ok(parsed) = serde_json::from_str::<AppSettings>(&content) {
                        let _ = save(app, &parsed);
                        return Ok(parsed);
                    }
                }
            }
        }
        return Ok(AppSettings::default());
    }
    let content = fs::read_to_string(&path).map_err(|e| format!("读取设置文件失败: {e}"))?;
    match serde_json::from_str::<AppSettings>(&content) {
        Ok(parsed) => Ok(parsed),
        Err(_) => Ok(AppSettings::default()),
    }
}

pub fn save(app: &AppHandle, settings: &AppSettings) -> Result<(), String> {
    let path = settings_file_path(app)?;
    let content =
        serde_json::to_string_pretty(settings).map_err(|e| format!("序列化设置失败: {e}"))?;
    fs::write(&path, content).map_err(|e| format!("写入设置文件失败: {e}"))?;

    // 在 Unix 平台将配置文件权限收紧为 0600，保护云端 API Key
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}
