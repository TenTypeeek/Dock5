//! Installs what a server needs and prepares it for txAdmin, which does the rest.

use crate::download::{extract, fetch, progress, unpack};
use crate::settings::{Owned, Server, Store};
use crate::{database, err, services, App, R};
use mysql::prelude::Queryable;
use std::fs;
use std::path::PathBuf;

const MARIADB_SERIES: &str = "11.4"; // long term support
#[cfg(windows)]
const ARTIFACTS: &str = "https://changelogs-live.fivem.net/api/changelog/versions/win32/server";
#[cfg(unix)]
const ARTIFACTS: &str = "https://changelogs-live.fivem.net/api/changelog/versions/linux/server";
const FXSERVER: &str = if cfg!(windows) { "FXServer.exe" } else { "run.sh" };
const FIRST_GAME_PORT: u16 = 30120;
const FIRST_TXADMIN_PORT: u16 = 40120;

fn get_json(url: &str) -> R<serde_json::Value> {
    ureq::get(url)
        .header("User-Agent", "Dock5")
        .call()
        .map_err(err)?
        .body_mut()
        .read_json()
        .map_err(err)
}

/// A fresh scratch folder for one download job.
fn work_dir(store: &Store) -> R<PathBuf> {
    let dir = store.dir.join("downloads");
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).map_err(err)?;
    Ok(dir)
}

pub fn install_mariadb(app: &App) -> R<String> {
    if !cfg!(windows) {
        return Err("Install MariaDB with: sudo apt install mariadb-server".into());
    }
    let store = &app.store;
    let _job = app.job.lock().unwrap();
    progress(app, "Looking up the latest MariaDB");
    let info = get_json(&format!("https://downloads.mariadb.org/rest-api/mariadb/{MARIADB_SERIES}/latest/"))?;
    let file = info["releases"]
        .as_object()
        .into_iter()
        .flat_map(|r| r.values())
        .flat_map(|r| r["files"].as_array().into_iter().flatten())
        .find(|f| f["file_name"].as_str().is_some_and(|n| n.ends_with("-winx64.zip")))
        .ok_or("No Windows download listed for MariaDB.")?;
    let url = file["file_download_url"].as_str().ok_or("Missing download address.")?;
    let sha = file["checksum"]["sha256sum"].as_str().ok_or("Missing checksum.")?;
    let name = file["file_name"].as_str().unwrap_or_default().trim_end_matches(".zip").to_string();
    let work = work_dir(store)?;
    let archive = work.join("mariadb.zip");
    fetch(app, "MariaDB", url, &archive, Some(sha))?;
    progress(app, "Unpacking MariaDB");
    let root = store.dir.join("mariadb");
    extract(&archive, &root)?;
    let bin = root.join(name).join("bin").to_string_lossy().into_owned();
    let mut s = store.get();
    s.mariadb_bin = bin.clone();
    store.set(s)?;
    let _ = fs::remove_dir_all(work);
    Ok(bin)
}

/// Downloads the recommended FXServer build (which includes txAdmin) and saves its path.
fn save_fxserver(app: &App) -> R<String> {
    let store = &app.store;
    progress(app, "Looking up the recommended FXServer build");
    let info = get_json(ARTIFACTS)?;
    let build = info["recommended"].as_str().ok_or("No recommended build listed.")?.to_string();
    let url = info["recommended_download"].as_str().ok_or("No download address listed.")?;
    // One folder per build, so an update never overwrites a running or working one.
    let dir = store.dir.join("artifacts").join(&build);
    let exe = dir.join(FXSERVER);
    if !exe.is_file() {
        let work = work_dir(store)?;
        let partial = store.dir.join("artifacts").join(format!("{build}.partial"));
        let _ = fs::remove_dir_all(&partial);
        unpack(app, "FXServer", url, &work, &partial)?;
        let _ = fs::remove_dir_all(&dir);
        fs::rename(&partial, &dir).map_err(err)?;
        let _ = fs::remove_dir_all(work);
    }
    let exe = exe.to_string_lossy().into_owned();
    let mut s = store.get();
    s.fxserver = exe.clone();
    store.set(s)?;
    Ok(exe)
}

pub fn install_fxserver(app: &App) -> R<String> {
    let _job = app.job.lock().unwrap();
    save_fxserver(app)
}

/// Folder and database name for a server.
pub fn slug(name: &str) -> String {
    let s: String = name
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect();
    s.trim_matches('_').chars().take(48).collect()
}

/// The first port from `first` that no listed server claims and nothing listens on.
fn free_port(first: u16, claimed: &[u16], busy: impl Fn(u16) -> bool) -> R<u16> {
    (first..first + 100)
        .find(|p| !claimed.contains(p) && !busy(*p))
        .ok_or_else(|| format!("No free port from {first} upwards."))
}

pub fn create_server(app: &App, name: String) -> R<()> {
    let name = name.trim().to_string();
    let db = slug(&name);
    if db.is_empty() {
        return Err("Give the server a name with letters or numbers.".into());
    }
    let _job = app.job.lock().unwrap();
    let store = &app.store;
    let root = app.servers_dir.join(&db);
    if root.exists() {
        return Err(format!("{} already exists. Pick another name.", root.display()));
    }
    progress(app, "Starting the database");
    services::start_database(app)?;
    let existing: Vec<String> = database::connect(&store.get(), None)?.query("SHOW DATABASES").map_err(err)?;
    if existing.iter().any(|d| d.eq_ignore_ascii_case(&db)) {
        return Err(format!("A database called {db} already exists. Pick another name."));
    }
    if !std::path::Path::new(&store.get().fxserver).is_file() {
        save_fxserver(app)?;
    }
    progress(app, format!("Creating database {db}"));
    database::create_database(&store.get(), &db)?;
    fs::create_dir_all(&root).map_err(err)?;

    let mut s = store.get();
    let game: Vec<u16> = s.servers.iter().map(|x| x.port).collect();
    let admin: Vec<u16> = s.servers.iter().map(|x| x.txa_port).collect();
    s.servers.push(Server {
        name,
        path: root.to_string_lossy().into_owned(),
        db,
        txadmin: true,
        port: free_port(FIRST_GAME_PORT, &game, services::port_open)?,
        txa_port: free_port(FIRST_TXADMIN_PORT, &admin, services::port_open)?,
    });
    s.active = s.servers.len() - 1;
    let made = &s.servers[s.active];
    let made = Owned { db: made.db.clone(), path: made.path.clone() };
    s.owned.push(made);
    store.set(s)?;
    progress(app, "Starting txAdmin");
    services::fx_start(app)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn makes_safe_folder_names() {
        assert_eq!(slug("My RP!"), "my_rp");
        assert_eq!(slug("../.."), "");
    }

    #[test]
    fn skips_claimed_and_busy_ports() {
        assert_eq!(free_port(30120, &[30120], |p| p == 30121), Ok(30122));
    }
}
