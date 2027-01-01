//! What a server looks like from outside: its logo, and what FXServer reports
//! about itself while running (info.json, dynamic.json, players.json).

use crate::settings::Server;
use crate::{err, App, R};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::path::PathBuf;
use std::time::Duration;

#[derive(Serialize)]
pub struct Player {
    id: u64,
    name: String,
    ping: u64,
}

#[derive(Serialize)]
pub struct Profile {
    name: String,
    path: String,
    running: bool,
    /// The game server itself answers, not just txAdmin.
    online: bool,
    port: u16,
    txa_port: u16,
    db: String,
    logo: Option<String>,
    hostname: Option<String>,
    max: u64,
    players: Vec<Player>,
    resources: usize,
}

fn png_url(base64: String) -> String {
    format!("data:image/png;base64,{base64}")
}

/// The file named by `load_server_icon`.
pub fn icon_in_cfg(cfg: &str) -> Option<String> {
    cfg.lines()
        .filter_map(|l| l.trim().strip_prefix("load_server_icon"))
        .filter(|rest| rest.starts_with(char::is_whitespace))
        .last()
        .map(|rest| rest.trim().trim_matches('"').to_string())
        .filter(|v| !v.is_empty())
}

/// server.cfg with exactly one `load_server_icon` line, pointing at `file`.
pub fn set_icon(cfg: &str, file: &str) -> String {
    let mut lines: Vec<&str> = cfg.lines().filter(|l| icon_in_cfg(l).is_none()).collect();
    let added = format!("load_server_icon {file}");
    lines.push(&added);
    lines.join("\n") + "\n"
}

fn saved_logo(app: &App, server: &Server) -> PathBuf {
    let id: String = Sha256::digest(server.path.as_bytes()).iter().take(8).map(|b| format!("{b:02x}")).collect();
    app.store.dir.join("logos").join(format!("{id}.png"))
}

/// An uploaded logo wins, then the one server.cfg loads.
fn logo_on_disk(app: &App, server: &Server) -> Option<String> {
    let read = |p: PathBuf| {
        let meta = std::fs::metadata(&p).ok()?;
        (meta.len() < 512 * 1024).then(|| std::fs::read(p).ok()).flatten().filter(|b| b.starts_with(b"\x89PNG"))
    };
    let bytes = read(saved_logo(app, server)).or_else(|| {
        let root = server.root().ok()?;
        let name = icon_in_cfg(&std::fs::read_to_string(root.join("server.cfg")).ok()?)?;
        let file = std::fs::canonicalize(root.join(name)).ok()?;
        file.starts_with(std::fs::canonicalize(&root).ok()?).then(|| read(file))?
    })?;
    Some(png_url(STANDARD.encode(bytes)))
}

fn fetch(port: u16, file: &str) -> Option<Value> {
    let config = ureq::Agent::config_builder().timeout_global(Some(Duration::from_millis(700))).build();
    ureq::Agent::from(config)
        .get(format!("http://127.0.0.1:{port}/{file}"))
        .call()
        .ok()?
        .body_mut()
        .read_json()
        .ok()
}

fn profile(app: &App, server: &Server) -> Profile {
    let running = app.services.running(&server.key());
    // Only ask the port while Dock5's own process runs, so another program is never mistaken for it.
    let dynamic = running.then(|| fetch(server.port, "dynamic.json")).flatten();
    let online = dynamic.is_some();
    let info = online.then(|| fetch(server.port, "info.json")).flatten();
    let players = online.then(|| fetch(server.port, "players.json")).flatten();
    let number = |v: &Value| v.as_u64().or_else(|| v.as_str()?.parse().ok()).unwrap_or(0);
    Profile {
        name: server.name.clone(),
        path: server.path.clone(),
        running,
        online,
        port: server.port,
        txa_port: server.txa_port,
        db: server.db.clone(),
        logo: logo_on_disk(app, server)
            .or_else(|| info.as_ref().and_then(|i| i["icon"].as_str()).map(|i| png_url(i.to_string()))),
        hostname: dynamic.as_ref().and_then(|d| d["hostname"].as_str()).map(crate::services::clean),
        max: dynamic.as_ref().map_or(0, |d| number(&d["sv_maxclients"])),
        players: players
            .as_ref()
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .map(|p| Player {
                id: number(&p["id"]),
                name: crate::services::clean(p["name"].as_str().unwrap_or("?")),
                ping: number(&p["ping"]),
            })
            .collect(),
        resources: info.as_ref().and_then(|i| i["resources"].as_array()).map_or(0, Vec::len),
    }
}

pub fn all(app: &App) -> Vec<Profile> {
    let servers = app.store.get().servers;
    std::thread::scope(|scope| {
        let jobs: Vec<_> = servers.iter().map(|s| scope.spawn(|| profile(app, s))).collect();
        jobs.into_iter().filter_map(|j| j.join().ok()).collect()
    })
}

/// Saves an uploaded 96x96 PNG, and tells the server to use it when it is set up.
pub fn upload_logo(app: &App, data: &str) -> R<()> {
    let bytes = STANDARD.decode(data).map_err(err)?;
    // PNG signature, then the IHDR chunk with width and height.
    let size = |at: usize| bytes.get(at..at + 4).map(|b| u32::from_be_bytes([b[0], b[1], b[2], b[3]]));
    if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") || size(16) != Some(96) || size(20) != Some(96) || bytes.len() > 256 * 1024 {
        return Err("The logo has to be a 96x96 PNG.".into());
    }
    let server = app.store.get().server()?.clone();
    let saved = saved_logo(app, &server);
    std::fs::create_dir_all(app.store.dir.join("logos")).map_err(err)?;
    std::fs::write(saved, &bytes).map_err(err)?;
    if let Ok(root) = server.root() {
        let cfg_file = root.join("server.cfg");
        if let Ok(cfg) = std::fs::read_to_string(&cfg_file) {
            std::fs::write(root.join("dock5_logo.png"), &bytes).map_err(err)?;
            std::fs::write(root.join("server.cfg.bak"), &cfg).map_err(err)?;
            std::fs::write(cfg_file, set_icon(&cfg, "dock5_logo.png")).map_err(err)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_one_icon_line() {
        let cfg = "sv_maxclients 8\nload_server_icon old.png\n# load_server_icon no.png\n";
        assert_eq!(icon_in_cfg(cfg), Some("old.png".into()));
        let new = set_icon(cfg, "new.png");
        assert_eq!(icon_in_cfg(&new), Some("new.png".into()));
        assert!(new.contains("# load_server_icon no.png") && !new.contains("old.png"));
    }
}

impl Profile {
    /// How many are playing; none if the server is not answering.
    pub fn players(&self) -> usize {
        self.players.len()
    }
}
