//! Updating what servers run on: the FXServer build, and txAdmin, which comes
//! inside it but is released more often.

use crate::download::{extract, fetch, progress};
use crate::settings::{Server, Settings};
use crate::{alerts, builds, err, services, setup, App, R};
use serde::Serialize;
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};

const TXADMIN: &str = "https://api.github.com/repos/citizenfx/txAdmin/releases/latest";
const TXADMIN_DOWNLOAD: &str = "https://github.com/citizenfx/txAdmin/releases/download/";

#[derive(Serialize)]
pub struct Report {
    /// The build servers without their own version run. None if not one of Dock5's downloads.
    build: Option<u32>,
    recommended: Option<u32>,
    newest: Option<u32>,
    txadmin: Option<String>,
    txadmin_latest: Option<String>,
    /// What could not be looked up.
    problems: Vec<String>,
}

/// The build number of an FXServer that lives in Dock5's artifacts folder.
fn build_of(app: &App, exe: &str) -> Option<u32> {
    Path::new(exe).strip_prefix(app.store.dir.join("artifacts")).ok()?.components().next()?.as_os_str().to_str()?.parse().ok()
}

fn program(app: &App, s: &Settings, server: &Server) -> PathBuf {
    if server.build.is_empty() { PathBuf::from(&s.fxserver) } else { builds::exe(app, &server.build) }
}

/// The txAdmin folder inside an FXServer.
fn monitor(program: &Path) -> Option<PathBuf> {
    let root = program.parent()?;
    ["citizen/system_resources/monitor", "alpine/opt/cfx-server/citizen/system_resources/monitor"]
        .iter()
        .map(|inside| root.join(inside))
        .find(|dir| dir.join("fxmanifest.lua").is_file())
}

fn version_of(monitor: &Path) -> Option<String> {
    let manifest = fs::read_to_string(monitor.join("fxmanifest.lua")).ok()?;
    manifest.lines().find_map(|line| {
        let value = line.trim().strip_prefix("version")?.trim().trim_matches(['\'', '"']);
        value.starts_with(|c: char| c.is_ascii_digit()).then(|| value.to_string())
    })
}

/// (version, address, sha256) of the newest txAdmin.
fn latest_txadmin() -> R<(String, String, String)> {
    let release = setup::get_json(TXADMIN)?;
    parse_release(&release).ok_or_else(|| "txAdmin's release has no checked monitor.zip to download.".into())
}

fn parse_release(release: &Value) -> Option<(String, String, String)> {
    let version = release["tag_name"].as_str()?.trim_start_matches('v').to_string();
    let asset = release["assets"].as_array()?.iter().find(|a| a["name"] == "monitor.zip")?;
    let url = asset["browser_download_url"].as_str().filter(|u| u.starts_with(TXADMIN_DOWNLOAD))?;
    let digest = asset["digest"].as_str()?.strip_prefix("sha256:")?;
    Some((version, url.to_string(), digest.to_string()))
}

/// The file that tells the update script a pre-release is wanted.
const PRE_FLAG: &str = "update_prerelease";

/// Where the installer records the panel's own version and how to update it.
const INSTALL: &str = "/opt/dock5";

#[derive(Serialize)]
pub struct Own {
    version: &'static str,
    /// The newest published release.
    latest: Option<String>,
    newer: bool,
    /// A pre-release ahead of both this copy and the last release, if there is one.
    pre: Option<String>,
    /// Whether this install can update itself.
    can_update: bool,
    /// Whether the installed update script knows about pre-releases.
    can_prerelease: bool,
    /// The end of the last update's output.
    log: String,
}

/// "v1.2.3" as numbers, so versions compare in order. Anything else is no version.
fn numbers(version: &str) -> Option<[u32; 3]> {
    let mut parts = version.strip_prefix('v').unwrap_or(version).split('.').map(|p| p.parse().ok());
    let found = [parts.next()??, parts.next()??, parts.next()??];
    parts.next().is_none().then_some(found)
}

/// Only ever forwards: a copy ahead of the last release is left as it is.
fn is_newer(release: &str, current: &str) -> bool {
    matches!((numbers(release), numbers(current)), (Some(r), Some(c)) if r > c)
}

/// The tag of the newest pre-release ahead of `above` that carries an update file.
fn newest_pre(releases: &Value, above: &[&str]) -> Option<String> {
    releases
        .as_array()?
        .iter()
        .filter(|r| r["prerelease"] == true && r["draft"] != true)
        .filter(|r| r["assets"].as_array().is_some_and(|a| a.iter().any(|x| x["name"] == "latest.json")))
        .filter_map(|r| r["tag_name"].as_str())
        .filter(|tag| above.iter().all(|v| is_newer(tag, v)))
        .max_by_key(|tag| numbers(tag))
        .map(str::to_string)
}

fn pre_release(latest: Option<&str>) -> Option<String> {
    let releases = setup::get_json("https://api.github.com/repos/TenTypeeek/Dock5/releases?per_page=20").ok()?;
    let current = env!("CARGO_PKG_VERSION");
    newest_pre(&releases, &[current, latest.unwrap_or(current)])
}

pub fn dock5() -> Own {
    let latest = setup::get_json("https://api.github.com/repos/TenTypeeek/Dock5/releases/latest")
        .ok()
        .and_then(|r| r["tag_name"].as_str().map(|t| t.trim_start_matches('v').to_string()));
    let log = fs::read_to_string(Path::new(INSTALL).join("update.log")).unwrap_or_default();
    let mut tail: Vec<&str> = log.lines().rev().take(15).collect();
    tail.reverse();
    let version = env!("CARGO_PKG_VERSION");
    let script = Path::new(INSTALL).join("update.sh");
    Own {
        version,
        newer: latest.as_deref().is_some_and(|l| is_newer(l, version)),
        pre: pre_release(latest.as_deref()),
        latest,
        can_update: cfg!(unix) && script.is_file(),
        can_prerelease: cfg!(unix) && fs::read_to_string(&script).is_ok_and(|t| t.contains(PRE_FLAG)),
        log: tail.join("\n"),
    }
}

impl App {
    pub fn auto_update(&self) -> bool {
        self.store.get().auto_update
    }

    /// The tag of a pre-release that could be installed.
    pub fn prerelease_tag(&self) -> Option<String> {
        dock5().pre
    }

    /// A download or setup is under way.
    pub fn busy(&self) -> bool {
        self.job.try_lock().is_err()
    }

    /// No game server running and no download or setup under way.
    pub fn idle_for_desktop_update(&self) -> bool {
        self.job.try_lock().is_ok() && self.running_servers().is_empty()
    }

    /// For the web panel's server: asks for an update when a newer release is out and
    /// nobody is playing. A release is tried once a day, so a broken one cannot loop.
    pub fn update_if_idle(&self) {
        if !self.auto_update() || self.job.try_lock().is_err() {
            return;
        }
        let own = dock5();
        let Some(latest) = own.latest.filter(|_| own.newer && own.can_update) else { return };
        let players: usize = crate::profile::all(self).iter().map(crate::profile::Profile::players).sum();
        if players > 0 {
            return;
        }
        let day = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_secs() / 86_400);
        let attempt = format!("{latest} {day}");
        let note = self.store.dir.join("update_attempted");
        if fs::read_to_string(&note).is_ok_and(|n| n == attempt) || fs::write(&note, attempt).is_err() {
            return;
        }
        alerts::send(self, format!("Updating Dock5 to {latest}. Servers stop for a few minutes."));
        if let Err(e) = request_update(self, false) {
            alerts::send(self, format!("The update could not start: {e}"));
        }
    }
}

/// Asks the installer's root service to update. Nothing written here is read as a
/// command: the file only says that an update is wanted.
pub fn request_update(app: &App, prerelease: bool) -> R<()> {
    let own = dock5();
    if !own.can_update || (prerelease && !own.can_prerelease) {
        return Err("This install cannot do that by itself. Run the install command again.".into());
    }
    // Only whether the file is there is read, so it cannot say anything else.
    let flag = app.store.dir.join(PRE_FLAG);
    if prerelease {
        fs::write(&flag, "").map_err(err)?;
    } else if flag.exists() {
        fs::remove_file(&flag).map_err(err)?;
    }
    fs::write(app.store.dir.join("update_requested"), format!("{:?}\n", std::time::SystemTime::now())).map_err(err)
}

pub fn check(app: &App) -> Report {
    let s = app.store.get();
    let mut problems = vec![];
    let mut keep = |result: R<String>| result.map_err(|e| problems.push(e)).ok();
    let recommended = keep(setup::recommended_build()).and_then(|b| b.parse().ok());
    let txadmin_latest = keep(latest_txadmin().map(|r| r.0));
    let newest = builds::newest().ok();
    Report {
        build: build_of(app, &s.fxserver),
        recommended,
        newest,
        txadmin: monitor(Path::new(&s.fxserver)).as_deref().and_then(version_of),
        txadmin_latest,
        problems,
    }
}

/// Stops the running servers that `affected` picks, and returns them to be started again.
fn stop_where(app: &App, affected: impl Fn(&Server) -> bool) -> Vec<Server> {
    let stopped: Vec<Server> = app.store.get().servers.into_iter().filter(|x| app.services.running(&x.key()) && affected(x)).collect();
    for server in &stopped {
        progress(app, format!("Stopping {}", server.name));
        services::stop_key(app, &server.key());
    }
    stopped
}

fn start_again(app: &App, servers: &[Server]) -> R<()> {
    let mut problems = vec![];
    for server in servers {
        progress(app, format!("Starting {}", server.name));
        services::wait_until_free(&[server.port, server.txa_port]);
        if let Err(e) = services::fx_start_for(app, server) {
            problems.push(format!("{}: {e}", server.name));
        }
    }
    if problems.is_empty() { Ok(()) } else { Err(format!("Updated, but could not start {}", problems.join("; "))) }
}

/// Moves the shared FXServer to `build`, restarting the running servers that use it.
/// The old build stays downloaded, so a server can be set back to it.
pub fn artifacts(app: &App, build: u32) -> R<u32> {
    let job = app.job.lock().unwrap();
    let number = build.to_string();
    // Downloaded before anything stops, so a failed download changes nothing.
    builds::ensure(app, &number)?;
    let stopped = stop_where(app, |x| x.build.is_empty());
    let mut s = app.store.get();
    s.fxserver = builds::exe(app, &number).to_string_lossy().into_owned();
    app.store.set(s)?;
    drop(job);
    start_again(app, &stopped)?;
    Ok(build)
}

/// Puts the newest txAdmin into every FXServer that servers use.
pub fn txadmin(app: &App) -> R<String> {
    let job = app.job.lock().unwrap();
    let (version, url, digest) = latest_txadmin()?;
    let work = app.store.dir.join("downloads");
    let _ = fs::remove_dir_all(&work);
    fs::create_dir_all(&work).map_err(err)?;
    let archive = work.join("monitor.zip");
    fetch(app, "txAdmin", &url, &archive, Some(&digest))?;
    let unpacked = work.join("monitor");
    extract(&archive, &unpacked)?;
    if version_of(&unpacked).is_none() {
        return Err("The txAdmin download is not laid out as expected.".into());
    }

    let s = app.store.get();
    let mut targets: Vec<PathBuf> = std::iter::once(PathBuf::from(&s.fxserver))
        .chain(s.servers.iter().map(|x| program(app, &s, x)))
        .filter_map(|p| monitor(&p))
        .collect();
    targets.sort();
    targets.dedup();
    if targets.is_empty() {
        return Err("No FXServer with txAdmin was found. Download FXServer first.".into());
    }

    let stopped = stop_where(app, |x| monitor(&program(app, &s, x)).is_some());
    progress(app, format!("Installing txAdmin {version}"));
    let result = targets.iter().try_for_each(|target| replace(&unpacked, target));
    let _ = fs::remove_dir_all(&work);
    drop(job);
    // Started again even after a failure, on whichever txAdmin is in place.
    let restarted = start_again(app, &stopped);
    result.and(restarted).map(|()| version)
}

/// Swaps `target` for a copy of `from`, keeping the old one beside it.
fn replace(from: &Path, target: &Path) -> R<()> {
    let next = target.with_extension("new");
    let old = target.with_extension("old");
    let _ = fs::remove_dir_all(&next);
    copy(from, &next)?;
    let _ = fs::remove_dir_all(&old);
    fs::rename(target, &old).map_err(|e| format!("Could not move the old txAdmin away: {e}"))?;
    if let Err(e) = fs::rename(&next, target) {
        let _ = fs::rename(&old, target);
        return Err(format!("Could not install txAdmin: {e}"));
    }
    Ok(())
}

fn copy(from: &Path, to: &Path) -> R<()> {
    fs::create_dir_all(to).map_err(err)?;
    for entry in fs::read_dir(from).map_err(err)? {
        let entry = entry.map_err(err)?;
        let target = to.join(entry.file_name());
        if entry.file_type().map_err(err)?.is_dir() {
            copy(&entry.path(), &target)?;
        } else {
            fs::copy(entry.path(), target).map_err(err)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_takes_a_checked_download_from_the_official_release() {
        let release = |url: &str, digest: Value| serde_json::json!({ "tag_name": "v8.1.3", "assets": [{ "name": "monitor.zip", "browser_download_url": url, "digest": digest }] });
        let good = format!("{TXADMIN_DOWNLOAD}v8.1.3/monitor.zip");
        assert_eq!(parse_release(&release(&good, "sha256:ab".into())).unwrap().0, "8.1.3");
        assert!(parse_release(&release(&good, Value::Null)).is_none());
        assert!(parse_release(&release("https://evil.example/monitor.zip", "sha256:ab".into())).is_none());
    }

    #[test]
    fn only_a_higher_release_counts_as_newer() {
        assert!(is_newer("v1.2.0", "1.1.9") && is_newer("1.10.0", "1.9.0"));
        for (release, current) in [("1.0.0", "1.0.0"), ("v0.9.0", "1.0.0"), ("Pre-release", "1.0.0"), ("v2", "1.0.0")] {
            assert!(!is_newer(release, current), "{release}");
        }
    }

    #[test]
    fn swaps_txadmin_and_keeps_the_old_one() {
        let root = std::env::temp_dir().join(format!("dock5-updates-{}", std::process::id()));
        let (new, installed) = (root.join("download"), root.join("fx/citizen/system_resources/monitor"));
        for (dir, version) in [(&new, "9.0.0"), (&installed, "8.0.0")] {
            fs::create_dir_all(dir.join("web")).unwrap();
            fs::write(dir.join("fxmanifest.lua"), format!("fx_version 'cerulean'\nversion '{version}'\n")).unwrap();
            fs::write(dir.join("web/page.html"), version).unwrap();
        }
        let exe = root.join("fx").join(setup::FXSERVER);
        assert_eq!(version_of(&monitor(&exe).unwrap()).as_deref(), Some("8.0.0"));
        replace(&new, &installed).unwrap();
        assert_eq!(version_of(&installed).as_deref(), Some("9.0.0"));
        assert_eq!(fs::read_to_string(installed.join("web/page.html")).unwrap(), "9.0.0");
        assert_eq!(version_of(&installed.with_extension("old")).as_deref(), Some("8.0.0"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn offers_only_a_newer_pre_release_with_an_update_file() {
        let release = |tag: &str, pre: bool, file: &str| serde_json::json!({ "tag_name": tag, "prerelease": pre, "draft": false, "assets": [{ "name": file }] });
        let all = serde_json::json!([
            release("v1.2.1", true, "latest.json"),
            release("v1.3.0", true, "latest.json"),
            release("v1.9.0", true, "notes.txt"),
            release("v2.0.0", false, "latest.json"),
            release("Pre-release", true, "latest.json"),
            release("1.1.1", true, "latest.json"),
        ]);
        assert_eq!(newest_pre(&all, &["1.2.0"]), Some("v1.3.0".into()));
        assert_eq!(newest_pre(&all, &["1.2.0", "1.3.0"]), None);
    }
}
