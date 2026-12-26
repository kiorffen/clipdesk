mod asr;
mod capture;
mod commands;
mod drafts;
mod ffmpeg;
mod media_server;
mod settings;

use capture::CaptureManager;
use media_server::MediaServer;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            // 启动本地环回 HTTP Byte-Range 媒体流服务
            let media_server = tauri::async_runtime::block_on(MediaServer::start())
                .expect("无法启动本地媒体流服务");
            app.manage(media_server);
            app.manage(CaptureManager::default());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::load_settings,
            commands::save_settings,
            commands::load_drafts_store,
            commands::save_drafts_store,
            commands::test_asr_connection,
            commands::transcribe_timeline_asr,
            commands::import_local_media,
            commands::export_video,
            commands::save_srt_file,
            commands::reveal_in_finder,
            commands::trash_media_on_disk,
            commands::list_saved_recordings,
            commands::check_capture_permissions,
            commands::list_capture_sources,
            commands::open_macos_privacy_settings,
            commands::start_source_preview,
            commands::stop_source_preview,
            commands::start_screen_recording,
            commands::toggle_recording_pause,
            commands::add_recording_marker,
            commands::stop_screen_recording,
        ])
        .run(tauri::generate_context!())
        .expect("启动 ClipDesk 时发生错误");
}
