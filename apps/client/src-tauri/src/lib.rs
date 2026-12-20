#[cfg(desktop)]
use tauri::{LogicalSize, Manager, Size};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_sql::Builder::default().build())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init())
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
