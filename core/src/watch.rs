//! The work done in the background: alerts, scheduled backups and cache clearing.

use crate::settings::Server;
use crate::{alerts, backups, err, perf, services, App, R};
use chrono::{Local, Timelike};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::sync::Arc;
use std::time::Duration;

/// Empties a server's cache folder, restarting the server if it is running.
pub fn clear_cache(app: &App, server: &Server) -> R<()> {
    let _job = app.job.lock().unwrap();
    let cache = server.root()?.join("cache");
    let running = app.services.running(&server.key());
    if running {
        services::stop_key(app, &server.key());
    }
    let cleared = match fs::symlink_metadata(&cache) {
        // A link is left alone, so nothing outside the server is ever emptied.
        Ok(meta) if meta.is_dir() => fs::remove_dir_all(&cache).map_err(err),
        _ => Ok(()),
    };
    if running {
        services::wait_until_free(&[server.port, server.txa_port]);
        services::fx_start_for(app, server)?;
    }
    cleared
}

fn clear_due_caches(app: &App) {
    let now = Local::now();
    let today = now.format("%F").to_string();
    let file = app.store.dir.join("cache_cleared.json");
    let mut done: HashMap<String, String> = fs::read(&file).ok().and_then(|d| serde_json::from_slice(&d).ok()).unwrap_or_default();
    for server in app.store.get().servers {
        if server.cache_hour != Some(now.hour() as u8) || done.get(&server.path) == Some(&today) {
            continue;
        }
        // Noted first, so a failure is not retried (and the server restarted) every minute.
        done.insert(server.path.clone(), today.clone());
        let _ = fs::write(&file, serde_json::to_vec(&done).unwrap_or_default());
        match clear_cache(app, &server) {
            Ok(()) => alerts::send(app, format!("Cleared the cache of {}.", server.name)),
            Err(e) => alerts::send(app, format!("Clearing the cache of {} failed: {e}", server.name)),
        }
    }
}

impl App {
    /// Starts the background work. Call it once after creating the app.
    pub fn watch(self: &Arc<Self>) {
        let app = self.clone();
        std::thread::spawn(move || {
            let mut running: HashSet<String> = HashSet::new();
            let (mut disk_told, mut attack_told) = (false, false);
            for round in 0u64.. {
                std::thread::sleep(Duration::from_secs(10));
                // A server that ended on its own is still listed; one that was stopped is not.
                for key in running.iter().filter(|key| app.services.exited(key)) {
                    let name = app.store.get().servers.iter().find(|s| &s.key() == key).map(|s| s.name.clone());
                    if let Some(name) = name {
                        alerts::send(&app, format!("{name} stopped unexpectedly."));
                    }
                }
                running = app.services.pids().into_iter().map(|(key, _)| key).filter(|k| k.starts_with("fx:")).collect();

                if !app.store.get().webhook.is_empty() {
                    let snapshot = perf::snapshot(&app);
                    let (used, attack) = snapshot.disk_and_attack();
                    if used >= 90 && !disk_told {
                        alerts::send(&app, format!("The disk is {used}% full."));
                    }
                    disk_told = used >= 90 || (disk_told && used >= 85);
                    if let Some(reason) = attack.as_ref().filter(|_| !attack_told) {
                        alerts::send(&app, format!("Possible DDoS attack: {reason}."));
                    }
                    attack_told = attack.is_some();
                }
                if round % 6 == 0 {
                    backups::run_due(&app);
                    clear_due_caches(&app);
                }
            }
        });
    }
}
