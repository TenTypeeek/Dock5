//! Development and production. A development server runs with 10 slots or fewer,
//! where custom clothing can be tried; going back restores the old number.

use crate::settings::Server;
use crate::{err, services, App, R};
use std::fs;

const DEV_SLOTS: u32 = 10;
const DEFAULT_SLOTS: u32 = 48;

/// The number on a `sv_maxclients` line, if it is one.
fn slots_on(line: &str) -> Option<u32> {
    let mut words = line.split_whitespace();
    let mut first = words.next()?;
    if matches!(first.to_ascii_lowercase().as_str(), "set" | "sets" | "setr") {
        first = words.next()?;
    }
    if !first.eq_ignore_ascii_case("sv_maxclients") {
        return None;
    }
    words.next()?.trim_matches('"').parse().ok()
}

/// The last one wins, as it does when the server reads the file.
pub fn slots(cfg: &str) -> Option<u32> {
    cfg.lines().filter_map(slots_on).last()
}

fn with_slots(cfg: &str, slots: u32) -> String {
    let mut found = false;
    let mut out: String = cfg
        .split_inclusive('\n')
        .map(|line| {
            if slots_on(line).is_none() {
                return line.to_string();
            }
            found = true;
            let ending = if line.ends_with('\n') { "\n" } else { "" };
            format!("sv_maxclients {slots}{ending}")
        })
        .collect();
    if !found {
        if !out.is_empty() && !out.ends_with('\n') {
            out.push('\n');
        }
        out.push_str(&format!("sv_maxclients {slots}\n"));
    }
    out
}

fn write(server: &Server, slots: u32) -> R<()> {
    let root = server.root()?;
    let cfg = fs::read_to_string(root.join("server.cfg")).map_err(err)?;
    let next = with_slots(&cfg, slots);
    if next != cfg {
        fs::write(root.join("server.cfg.bak"), &cfg).map_err(err)?;
        fs::write(root.join("server.cfg"), next).map_err(err)?;
    }
    Ok(())
}

fn current(server: &Server) -> Option<u32> {
    slots(&fs::read_to_string(server.root().ok()?.join("server.cfg")).ok()?)
}

/// Keeps a development server within its slots, for example after txAdmin's setup
/// wrote a new server.cfg. The number it had is remembered for production.
pub fn apply(app: &App, server: &Server) -> R<()> {
    if !server.dev {
        return Ok(());
    }
    let Some(now) = current(server).filter(|n| *n > DEV_SLOTS) else { return Ok(()) };
    remember(app, &server.path, now)?;
    write(server, DEV_SLOTS)
}

fn remember(app: &App, path: &str, slots: u32) -> R<()> {
    let slots = u16::try_from(slots).unwrap_or(u16::MAX);
    let mut s = app.store.get();
    if let Some(server) = s.servers.iter_mut().find(|x| x.path == path) {
        server.live_slots = slots;
    }
    app.store.set(s)
}

/// Switches the selected server, restarting it if it runs.
pub fn set(app: &App, dev: bool) -> R<()> {
    let job = app.job.lock().unwrap();
    let mut s = app.store.get();
    let mut server = s.server()?.clone();
    if server.dev == dev {
        return Ok(());
    }
    let running = app.services.running(&server.key());
    if running {
        services::stop_key(app, &server.key());
    }
    server.dev = dev;
    if let Some(listed) = s.servers.iter_mut().find(|x| x.path == server.path) {
        listed.dev = dev;
    }
    app.store.set(s)?;
    // Before txAdmin has set the server up there is nothing to change yet.
    if server.root().is_ok() {
        if dev {
            apply(app, &server)?;
        } else if current(&server).is_none_or(|n| n <= DEV_SLOTS) {
            let back = if server.live_slots > 0 { u32::from(server.live_slots) } else { DEFAULT_SLOTS };
            write(&server, back)?;
        }
    }
    drop(job);
    if running {
        services::wait_until_free(&[server.port, server.txa_port]);
        services::fx_start(app)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn changes_only_the_slot_line() {
        let cfg = "sv_hostname \"x\"\nset sv_maxclients 64\n# sv_maxclients 1\nensure chat\n";
        assert_eq!(slots(cfg), Some(64));
        assert_eq!(with_slots(cfg, 10), "sv_hostname \"x\"\nsv_maxclients 10\n# sv_maxclients 1\nensure chat\n");
        assert_eq!(with_slots("ensure chat", 48), "ensure chat\nsv_maxclients 48\n");
    }
}
