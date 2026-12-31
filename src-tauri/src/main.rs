#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use dock5_core::App;
use serde_json::Value;
use std::sync::Arc;
use tauri::{Emitter, Manager, RunEvent, State};

#[tauri::command]
async fn rpc(app: State<'_, Arc<App>>, cmd: String, args: Value) -> Result<Value, String> {
    let app = app.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let result = app.invoke(&cmd, args)?;
        if cmd == "save_settings" {
            app.sync_mcp()?;
        }
        Ok(result)
    })
        .await
        .map_err(|e| e.to_string())?
}

fn main() {
    let app = tauri::Builder::default()
        // Two copies would fight over the same database folder and settings file.
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(w) = app.get_webview_window("main") {
                let _ = w.set_focus();
            }
        }))
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let dir = app.path().app_local_data_dir()?;
            let window = app.handle().clone();
            let emit = Arc::new(move |event: &str, payload: Value| {
                let _ = window.emit(event, payload);
            });
            let core = Arc::new(App::new(dir, emit)?);
            let _ = core.sync_mcp();
            core.autostart();
            app.manage(core);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![rpc])
        .build(tauri::generate_context!())
        .expect("failed to start Dock5");

    app.run(|app, event| {
        if let RunEvent::Exit = event {
            app.state::<Arc<App>>().shutdown();
        }
    });
}
