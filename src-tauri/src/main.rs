#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use dock5_core::App;
use serde_json::Value;
use std::sync::atomic::{AtomicBool, Ordering};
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

/// Servers that were running when an update closed Dock5, to be started again.
const RESUME: &str = "resume.json";

/// Held while an update is under way, so the button and the timer never both run one.
static UPDATING: AtomicBool = AtomicBool::new(false);

/// Installs a newer release if there is one. Only updates signed with Dock5's key
/// are accepted. The app closes for the installer and opens again afterwards.
/// Returns only when there was nothing to install, or it could not be done.
/// `tag` names a pre-release to take instead of the latest release.
async fn install_latest(app: &tauri::AppHandle, core: &Arc<App>, tag: Option<String>) -> Result<(), String> {
    let stopping = core.clone();
    let resume = app.path().app_local_data_dir().map_err(|e| e.to_string())?.join(RESUME);
    let mut builder = app.updater_builder();
    if let Some(tag) = tag {
        let url = format!("https://github.com/TenTypeeek/Dock5/releases/download/{tag}/latest.json");
        builder = builder.endpoints(vec![url.parse().map_err(|_| "That release has an odd name.")?]).map_err(|e| e.to_string())?;
    }
    let updater = builder
        .timeout(std::time::Duration::from_secs(120))
        .on_before_exit(move || {
            if let Ok(running) = serde_json::to_vec(&stopping.running_servers()) {
                let _ = std::fs::write(&resume, running);
            }
            stopping.shutdown();
        })
        .build()
        .map_err(|e| e.to_string())?;
    let Some(found) = updater.check().await.map_err(|e| e.to_string())? else { return Ok(()) };
    let _ = app.emit("progress", format!("Downloading Dock5 {}", found.version));
    found.download_and_install(|_, _| {}, || {}).await.map_err(|e| e.to_string())?;
    app.restart();
}

/// The update Dock5 does by itself, unless that is switched off.
async fn update(app: &tauri::AppHandle, core: &Arc<App>) {
    // A build started by `npm run dev` is left alone.
    if cfg!(debug_assertions) || !core.auto_update() || UPDATING.swap(true, Ordering::SeqCst) {
        return;
    }
    // Offline, or no release yet: carry on with what is installed.
    if let Err(e) = install_latest(app, core, None).await {
        eprintln!("The update could not be installed: {e}");
    }
    let _ = app.emit("progress", "Done");
    UPDATING.store(false, Ordering::SeqCst);
}

/// The button on the Updates page: updates now, whatever the automatic setting says.
#[tauri::command]
async fn update_dock5(app: tauri::AppHandle, core: State<'_, Arc<App>>, prerelease: bool) -> Result<(), String> {
    if cfg!(debug_assertions) {
        return Err("This is a development build, which does not update itself.".into());
    }
    if core.busy() {
        return Err("Wait until the current download or setup has finished.".into());
    }
    if UPDATING.swap(true, Ordering::SeqCst) {
        return Err("An update is already under way.".into());
    }
    let result = match prerelease {
        false => install_latest(&app, core.inner(), None).await,
        // Looked up here, so the window cannot choose what is downloaded.
        true => {
            let asking = core.inner().clone();
            match tauri::async_runtime::spawn_blocking(move || asking.prerelease_tag()).await.map_err(|e| e.to_string()) {
                Ok(Some(tag)) => install_latest(&app, core.inner(), Some(tag)).await,
                Ok(None) => Ok(()),
                Err(e) => Err(e),
            }
        }
    };
    let _ = app.emit("progress", "Done");
    UPDATING.store(false, Ordering::SeqCst);
    result.map_err(|e| format!("The update could not be installed: {e}"))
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
            let resume = dir.join(RESUME);
            let core = Arc::new(App::new(dir, emit)?);
            let _ = core.sync_mcp();
            core.watch();
            app.manage(core.clone());
            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                // Updated before any server starts; autostart follows if there is nothing newer.
                update(&handle, &core).await;
                core.autostart();
                // Those an update stopped come back, once.
                if let Ok(bytes) = std::fs::read(&resume) {
                    let _ = std::fs::remove_file(&resume);
                    core.resume(serde_json::from_slice(&bytes).unwrap_or_default());
                }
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
        .invoke_handler(tauri::generate_handler![rpc, update_dock5])
        .build(tauri::generate_context!())
        .expect("failed to start Dock5");

    app.run(|app, event| {
        if let RunEvent::Exit = event {
            app.state::<Arc<App>>().shutdown();
        }
    });
}
