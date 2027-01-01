mod storage;
#[cfg(mobile)]
use std::sync::Mutex;
#[cfg(desktop)]
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    LogicalSize, Size, WindowEvent,
};
use tauri::Manager;

#[cfg(mobile)]
static QUICK_CAPTURE_LOCK: Mutex<()> = Mutex::new(());

#[cfg(desktop)]
fn restore_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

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
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_sql::Builder::default().build())
        .plugin(tauri_plugin_http::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_dialog::init());

    #[cfg(desktop)]
    let builder = builder
        .plugin(tauri_plugin_notification::init())
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        });

    builder
        .invoke_handler(tauri::generate_handler![drain_quick_captures, storage::commit_snapshot])
        .setup(|app| {
            #[cfg(desktop)]
            {
                if let Some(window) = app.get_webview_window("main") {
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

                let show_item = MenuItem::with_id(app, "show", "打开 Inward", true, None::<&str>)?;
                let quit_item = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
                let tray_menu = Menu::with_items(app, &[&show_item, &quit_item])?;

                let mut tray_builder = TrayIconBuilder::with_id("main-tray")
                    .tooltip("Inward")
                    .menu(&tray_menu)
                    .show_menu_on_left_click(false)
                    .on_menu_event(|app, event| match event.id.as_ref() {
                        "show" => restore_main_window(app),
                        "quit" => app.exit(0),
                        _ => {}
                    })
                    .on_tray_icon_event(|tray, event| {
                        if let TrayIconEvent::Click {
                            button: MouseButton::Left,
                            button_state: MouseButtonState::Up,
                            ..
                        } = event
                        {
                            restore_main_window(tray.app_handle());
                        }
                    });
                if let Some(icon) = app.default_window_icon() {
                    tray_builder = tray_builder.icon(icon.clone());
                }
                tray_builder.build(app)?;
            }
            #[cfg(not(desktop))]
            let _ = app;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running Inward application");
}
