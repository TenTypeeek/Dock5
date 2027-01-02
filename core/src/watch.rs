//! The work done in the background: alerts, scheduled backups and cache clearing.

use crate::settings::Server;
use crate::{alerts, backups, err, perf, services, snapshots, terminate, App, R};
use chrono::{Local, Timelike};
use std::collections::HashMap;
use std::fs;
use std::sync::Arc;
use std::time::{Duration, Instant};

/// A server that keeps crashing is restarted this often within the window, then left alone.
const TRIES: usize = 3;
const WINDOW: Duration = Duration::from_secs(10 * 60);

#[derive(Debug, PartialEq)]
enum Step {
    Nothing,
    Restart,
    GiveUp,
}

/// What is remembered about one server's crashes.
#[derive(Default)]
struct Crash {
    /// The current stop has been reported.
    told: bool,
    gave_up: bool,
    tries: Vec<Instant>,
}

impl Crash {
    /// Whether this is a new stop to report, and what to do about it. `down` means
    /// the server ended by itself and has not been started or stopped since.
    fn look(&mut self, down: bool, restart: bool, now: Instant) -> (bool, Step) {
        if !down {
            (self.told, self.gave_up) = (false, false);
            return (false, Step::Nothing);
        }
        let new = !std::mem::replace(&mut self.told, true);
        if !restart || self.gave_up {
            return (new, Step::Nothing);
        }
        self.tries.retain(|at| now.duration_since(*at) < WINDOW);
        if self.tries.len() < TRIES {
            self.tries.push(now);
            // Should the new one stop before the next look, that is a new stop.
            self.told = false;
            return (new, Step::Restart);
        }
        // Starting it by hand earns a fresh set of tries.
        self.tries.clear();
        self.gave_up = true;
        (new, Step::GiveUp)
    }
}

fn tell(app: &App, server: &Server, what: &str) {
    app.services.note(&app.emit, &server.key(), what);
    alerts::send(app, format!("{}: {what}", server.name));
}

fn restart(app: &App, path: &str) {
    let _job = app.job.lock().unwrap();
    // Looked up again: it may have been started, stopped or changed while we waited.
    let Some(server) = app.store.get().servers.into_iter().find(|s| s.path == path) else { return };
    if !server.restart_on_crash || !app.services.exited(&server.key()) {
        return;
    }
    // A crash can leave the game server behind, still holding the ports.
    let started = terminate::end_leftovers(&server).and_then(|_| {
        services::wait_until_free(&[server.port, server.txa_port]);
        services::fx_start_for(app, &server)
    });
    match started {
        Ok(()) => tell(app, &server, "Restarted after it stopped unexpectedly."),
        Err(e) => tell(app, &server, &format!("Could not restart it: {e}")),
    }
}

fn watch_crashes(app: &App, crashes: &mut HashMap<String, Crash>) {
    for server in app.store.get().servers {
        let crash = crashes.entry(server.path.clone()).or_default();
        let (new, step) = crash.look(app.services.exited(&server.key()), server.restart_on_crash, Instant::now());
        if new {
            tell(app, &server, "Stopped unexpectedly.");
        }
        match step {
            Step::Restart => restart(app, &server.path),
            Step::GiveUp => tell(app, &server, "It keeps stopping, so it was not restarted again. Fix the cause, then start it."),
            Step::Nothing => {}
        }
    }
}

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
            let mut crashes = HashMap::new();
            let (mut disk_told, mut attack_told) = (false, false);
            for round in 0u64.. {
                std::thread::sleep(Duration::from_secs(10));
                watch_crashes(&app, &mut crashes);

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
                    // On its own thread: a large server takes minutes, and crashes are still watched.
                    let full = app.clone();
                    std::thread::spawn(move || snapshots::run_due(&full));
                    clear_due_caches(&app);
                }
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restarts_a_crashing_server_three_times_then_leaves_it() {
        let (mut crash, start) = (Crash::default(), Instant::now());
        let at = |secs| start + Duration::from_secs(secs);
        for secs in [0, 10, 20] {
            assert_eq!(crash.look(true, true, at(secs)), (true, Step::Restart));
        }
        assert_eq!(crash.look(true, true, at(30)), (true, Step::GiveUp));
        assert_eq!(crash.look(true, true, at(2000)), (false, Step::Nothing));
        // Started by hand, it gets its tries back.
        assert_eq!(crash.look(false, true, at(2010)), (false, Step::Nothing));
        assert_eq!(crash.look(true, true, at(2020)), (true, Step::Restart));
    }

    #[test]
    fn forgets_old_tries_and_only_reports_when_switched_off() {
        let (mut crash, start) = (Crash::default(), Instant::now());
        for i in 0..6 {
            assert_eq!(crash.look(true, true, start + WINDOW * i), (true, Step::Restart));
        }
        let mut off = Crash::default();
        assert_eq!(off.look(true, false, start), (true, Step::Nothing));
        assert_eq!(off.look(true, false, start), (false, Step::Nothing));
    }
}
