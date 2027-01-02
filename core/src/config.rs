//! One server's own settings. Changes that txAdmin only picks up at start
//! restart the server, so they take effect at once.

use crate::settings::{Presence, Server};
use crate::{builds, err, presence, services, App, R};
use serde::Deserialize;
use std::fs;

#[derive(Deserialize)]
pub struct Changes {
    name: String,
    /// Empty means the FXServer chosen in Dock5's settings.
    build: String,
    port: u16,
    txa_port: u16,
    max_slots: u16,
    autostart: bool,
    /// Absent leaves it as it is.
    #[serde(default)]
    restart_on_crash: Option<bool>,
    #[serde(default)]
    presence: Option<Presence>,
    #[serde(default)]
    timezone: Option<String>,
    /// -1 turns it off.
    #[serde(default)]
    cache_hour: Option<i8>,
}

/// server.cfg with its listen addresses moved to `port`.
pub fn move_endpoints(cfg: &str, port: u16) -> String {
    cfg.split_inclusive('\n')
        .map(|line| {
            let trimmed = line.trim_start();
            if !trimmed.starts_with("endpoint_add_") {
                return line.to_string();
            }
            let command = trimmed.split_whitespace().next().unwrap_or_default();
            let ending = if line.ends_with('\n') { "\n" } else { "" };
            format!("{command} \"0.0.0.0:{port}\"{ending}")
        })
        .collect()
}

fn check(app: &App, path: &str, c: &Changes) -> R<()> {
    let s = app.store.get();
    let name = c.name.trim();
    if name.is_empty() || name.len() > 48 || name.contains(['"', '\n', '\r']) {
        return Err("Give the server a name of up to 48 characters, without quotes.".into());
    }
    if s.servers.iter().any(|x| x.path != path && x.name.eq_ignore_ascii_case(name)) {
        return Err("Another server already has that name.".into());
    }
    if c.port < 1024 || c.txa_port < 1024 || c.port == c.txa_port {
        return Err("Use two different ports from 1024 upwards.".into());
    }
    let mut taken = vec![s.db_port, s.sftp_port, s.mcp_port, 4500];
    taken.extend(s.servers.iter().filter(|x| x.path != path).flat_map(|x| [x.port, x.txa_port, x.db_port]));
    taken.extend(s.servers.iter().filter(|x| x.path == path).map(|x| x.db_port));
    if let Some(port) = [c.port, c.txa_port].into_iter().find(|p| taken.contains(p)) {
        return Err(format!("Port {port} is already used by Dock5 or another server."));
    }
    Ok(())
}

/// Applies the changes and returns whether the server was restarted.
pub fn save(app: &App, path: &str, changes: Changes) -> R<bool> {
    let job = app.job.lock().unwrap();
    check(app, path, &changes)?;
    if let Some(p) = &changes.presence {
        presence::check(p)?;
    }
    if changes.timezone.as_ref().is_some_and(|z| z.len() > 40 || !z.chars().all(|c| c.is_ascii_alphanumeric() || "_+-/".contains(c))) {
        return Err("That is not a time zone name.".into());
    }
    if changes.cache_hour.is_some_and(|h| !(-1..24).contains(&h)) {
        return Err("Choose an hour from 0 to 23.".into());
    }
    let s = app.store.get();
    let old: Server = s.servers.iter().find(|x| x.path == path).cloned().ok_or("That server is no longer listed.")?;
    // Download before stopping anything, so a failure leaves the server running.
    if !changes.build.is_empty() {
        builds::ensure(app, &changes.build)?;
    }
    let restart = app.services.running(&old.key())
        && (changes.timezone.as_ref().is_some_and(|z| z != &old.timezone) || old.build != changes.build || old.port != changes.port || old.txa_port != changes.txa_port || old.max_slots != changes.max_slots);
    if restart {
        services::stop_key(app, &old.key());
    }
    let mut next = app.store.get();
    if let Some(server) = next.servers.iter_mut().find(|x| x.path == path) {
        server.name = changes.name.trim().to_string();
        server.build = changes.build;
        server.port = changes.port;
        server.txa_port = changes.txa_port;
        server.max_slots = changes.max_slots;
        server.autostart = changes.autostart;
        if let Some(on) = changes.restart_on_crash {
            server.restart_on_crash = on;
        }
        if let Some(zone) = &changes.timezone {
            server.timezone = zone.clone();
        }
        if let Some(hour) = changes.cache_hour {
            server.cache_hour = u8::try_from(hour).ok();
        }
        if let Some(p) = &changes.presence {
            server.presence = p.clone();
        }
    }
    app.store.set(next.clone())?;
    if let Some(server) = next.servers.iter().find(|x| x.path == path).filter(|_| changes.presence.is_some()) {
        presence::apply(server, server.presence != old.presence)?;
    }
    let server = next.servers.iter().find(|x| x.path == path).cloned().ok_or("That server is no longer listed.")?;
    if old.port != server.port {
        if let Ok(root) = server.root() {
            let file = root.join("server.cfg");
            if let Ok(cfg) = fs::read_to_string(&file) {
                fs::write(root.join("server.cfg.bak"), &cfg).map_err(err)?;
                fs::write(file, move_endpoints(&cfg, server.port)).map_err(err)?;
            }
        }
    }
    drop(job);
    if restart {
        // The old process may take a moment to let go of its ports.
        services::wait_until_free(&[server.port, server.txa_port]);
        services::fx_start_for(app, &server)?;
    }
    Ok(restart)
}

/// New random game and txAdmin ports for the selected server, restarting it if it runs.
pub fn rotate_ports(app: &App) -> R<(u16, u16)> {
    let s = app.store.get();
    let server = s.server()?;
    let (port, txa_port) = crate::setup::random_server_ports(&s)?;
    let changes = Changes {
        name: server.name.clone(),
        build: server.build.clone(),
        port,
        txa_port,
        max_slots: server.max_slots,
        autostart: server.autostart,
        restart_on_crash: None,
        presence: None,
        timezone: None,
        cache_hour: None,
    };
    save(app, &server.path, changes)?;
    Ok((port, txa_port))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn moves_only_the_listen_addresses() {
        let cfg = "endpoint_add_tcp \"0.0.0.0:30120\"\n  endpoint_add_udp \"0.0.0.0:30120\"\n# endpoint_add_tcp \"x:1\"\nsv_maxclients 8\n";
        let out = move_endpoints(cfg, 30555);
        assert_eq!(out.matches("0.0.0.0:30555").count(), 2);
        assert!(out.contains("# endpoint_add_tcp \"x:1\"") && out.ends_with("sv_maxclients 8\n"));
    }
}
