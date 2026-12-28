use std::sync::Mutex;
#[cfg(desktop)]
use tauri::{LogicalSize, Size};
use tauri::Manager;

static QUICK_CAPTURE_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct QuickCaptureItem {
    id: String,
    content: String,
    journal_date: String,
    created_at: i64,
}

#[tauri::command]
fn drain_quick_captures(app: tauri::AppHandle) -> Result<Vec<QuickCaptureItem>, String> {
    #[cfg(mobile)]
    {
        let _guard = QUICK_CAPTURE_LOCK.lock().map_err(|e| e.to_string())?;
        let data_dir = app.path().data_dir().map_err(|e| e.to_string())?;
        let inbox_path = data_dir.join("files").join("quick_capture_inbox.json");
        if !inbox_path.exists() {
            return Ok(Vec::new());
        }
        let raw = std::fs::read_to_string(&inbox_path).map_err(|e| e.to_string())?;
        let items: Vec<QuickCaptureItem> =
            serde_json::from_str(&raw).unwrap_or_default();
        let _ = std::fs::remove_file(&inbox_path);
        Ok(items)
    }
    #[cfg(not(mobile))]
    {
        let _ = app;
        Ok(Vec::new())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_sql::Builder::default().build())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![drain_quick_captures])
        .setup(|_app| {
            #[cfg(desktop)]
            if let Some(window) = _app.get_webview_window("main") {
                if let Ok(Some(monitor)) = window.current_monitor() {
                    let scale = monitor.scale_factor();
                    let screen_w = monitor.size().width as f64 / scale;
                    let screen_h = monitor.size().height as f64 / scale;
                    // Keep comfortable margin for taskbar/edges so content is never clipped
                    let max_w = (screen_w - 48.0).max(420.0);
                    let max_h = (screen_h - 80.0).max(560.0);
                    let target_w = 1160.0_f64.min(max_w);
                    let target_h = 760.0_f64.min(max_h);
                    let _ = window.set_size(Size::Logical(LogicalSize::new(target_w, target_h)));
                }
                let _ = window.center();
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Inward application");
}
