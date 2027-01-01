#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use dock5_core::App;
use serde_json::Value;
use std::sync::Arc;
use tauri::{Emitter, Manager, RunEvent, State};
use tauri_plugin_updater::UpdaterExt;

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

const CHECK_EVERY: std::time::Duration = std::time::Duration::from_secs(30 * 60);

/// Installs a newer release if there is one. Only updates signed with Dock5's key
/// are accepted. The app closes for the installer and opens again afterwards.
async fn update(app: &tauri::AppHandle, core: &Arc<App>) {
    // A build started by `npm run dev` is left alone.
    if cfg!(debug_assertions) || !core.auto_update() {
        return;
    }
    let stopping = core.clone();
    let updater = app.updater_builder().timeout(std::time::Duration::from_secs(120)).on_before_exit(move || stopping.shutdown()).build();
    let Ok(updater) = updater else { return };
    // Offline, or no release yet: carry on with what is installed.
    let Ok(Some(found)) = updater.check().await else { return };
    if let Err(e) = found.download_and_install(|_, _| {}, || {}).await {
        eprintln!("The update could not be installed: {e}");
        return;
    }
    app.restart();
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
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let dir = app.path().app_local_data_dir()?;
            let window = app.handle().clone();
            let emit = Arc::new(move |event: &str, payload: Value| {
                let _ = window.emit(event, payload);
            });
            let core = Arc::new(App::new(dir, emit)?);
            let _ = core.sync_mcp();
            core.watch();
            app.manage(core.clone());
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                // Updated before any server starts; autostart follows if there is nothing newer.
                update(&handle, &core).await;
                core.autostart();
                loop {
                    let _ = tauri::async_runtime::spawn_blocking(|| std::thread::sleep(CHECK_EVERY)).await;
                    // Never while someone is looking at it, or a server is running.
                    let looking = handle.get_webview_window("main").is_some_and(|w| w.is_focused().unwrap_or(true));
                    if !looking && core.idle_for_desktop_update() {
                        update(&handle, &core).await;
                    }
                }
            });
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
