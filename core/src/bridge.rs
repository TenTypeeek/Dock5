//! Sets up https://github.com/juliantsu/fivem-mcp (MIT) for a server: the bridge
//! resource goes into the server, the MCP program stays for the developer to build.

use crate::download::{progress, unpack};
use crate::{err, mcp, App, R};
use serde::Serialize;
use std::fs;
use std::path::Path;

/// The version that was reviewed. Change it only after looking at what changed.
const COMMIT: &str = "e8b3bc14bdbb824d131d7209f31ff18b4de33ef6";
const RESOURCE: &str = "fivem-mcp-bridge";

#[derive(Serialize)]
pub struct State {
    installed: bool,
    token: Option<String>,
    authorized: Vec<String>,
    /// Where the MCP program was unpacked on this machine.
    source: Option<String>,
    commit: &'static str,
}

pub fn state(app: &App) -> State {
    let folder = app.store.get().server().and_then(|s| s.root()).map(|r| r.join("resources").join("[local]").join(RESOURCE));
    let read = |name: &str| folder.as_ref().ok().and_then(|f| fs::read_to_string(f.join(name)).ok());
    let source = app.store.dir.join("fivem-mcp").join(COMMIT).join("mcp-server");
    State {
        installed: read("fxmanifest.lua").is_some(),
        token: read("bridge.token").map(|t| t.trim().to_string()),
        authorized: read("authorized.txt")
            .unwrap_or_default()
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty() && !l.starts_with('#'))
            .map(String::from)
            .collect(),
        source: source.is_dir().then(|| source.to_string_lossy().into_owned()),
        commit: COMMIT,
    }
}

fn copy_dir(from: &Path, to: &Path) -> R<()> {
    fs::create_dir_all(to).map_err(err)?;
    for e in fs::read_dir(from).map_err(err)? {
        let e = e.map_err(err)?;
        let target = to.join(e.file_name());
        if e.file_type().map_err(err)?.is_dir() {
            copy_dir(&e.path(), &target)?;
        } else {
            fs::copy(e.path(), target).map_err(err)?;
        }
    }
    Ok(())
}

/// Installs the resource, or updates who may use it.
pub fn install(app: &App, licenses: Vec<String>) -> R<()> {
    let ids: Vec<String> = licenses.iter().map(|l| l.trim().to_lowercase()).filter(|l| !l.is_empty()).collect();
    let valid = |l: &String| l.strip_prefix("license:").is_some_and(|h| h.len() == 40 && h.bytes().all(|b| b.is_ascii_hexdigit()));
    if ids.is_empty() || !ids.iter().all(valid) {
        return Err("Enter your identifier as license: followed by 40 characters. 'status' in the server console shows it.".into());
    }
    let root = app.store.get().server()?.root()?;
    let _job = app.job.lock().unwrap();
    let source = app.store.dir.join("fivem-mcp").join(COMMIT);
    if !source.join(RESOURCE).is_dir() {
        let work = app.store.dir.join("downloads");
        let unpacked = app.store.dir.join("fivem-mcp").join("unpacking");
        for dir in [&work, &unpacked] {
            let _ = fs::remove_dir_all(dir);
            fs::create_dir_all(dir).map_err(err)?;
        }
        let url = format!("https://github.com/juliantsu/fivem-mcp/archive/{COMMIT}.zip");
        unpack(app, "fivem-mcp", &url, &work, &unpacked)?;
        let _ = fs::remove_dir_all(&source);
        fs::rename(unpacked.join(format!("fivem-mcp-{COMMIT}")), &source).map_err(err)?;
    }
    progress(app, "Adding the bridge resource");
    let target = root.join("resources").join("[local]").join(RESOURCE);
    copy_dir(&source.join(RESOURCE), &target)?;
    if !target.join("bridge.token").is_file() {
        fs::write(target.join("bridge.token"), mcp::random_secret()?).map_err(err)?;
    }
    fs::write(target.join("authorized.txt"), ids.join("\n") + "\n").map_err(err)?;
    let cfg_file = root.join("server.cfg");
    let cfg = fs::read_to_string(&cfg_file).map_err(|e| format!("Could not read server.cfg: {e}"))?;
    let line = format!("ensure {RESOURCE}");
    if !cfg.lines().any(|l| l.trim() == line) {
        fs::write(root.join("server.cfg.bak"), &cfg).map_err(err)?;
        fs::write(cfg_file, format!("{}\n{line}\n", cfg.trim_end())).map_err(err)?;
    }
    Ok(())
}
