//! Installs what a server needs and prepares it for txAdmin, which does the rest.

use crate::download::{extract, fetch, progress, unpack};
use crate::settings::{Owned, Server, Settings, Store};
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
const GAME_PORTS: std::ops::Range<u16> = 30200..31000;
const TXADMIN_PORTS: std::ops::Range<u16> = 40200..41000;
const DB_PORTS: std::ops::Range<u16> = 33100..34000;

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

/// A random port from `range` that nothing claims and nothing listens on.
fn free_port(range: std::ops::Range<u16>, claimed: &[u16], busy: impl Fn(u16) -> bool) -> R<u16> {
    let size = range.end - range.start;
    let mut bytes = [0u8; 2];
    getrandom::fill(&mut bytes).map_err(err)?;
    let first = u16::from_le_bytes(bytes) % size;
    (0..size)
        .map(|i| range.start + (first + i) % size)
        .find(|p| !claimed.contains(p) && !busy(*p))
        .ok_or_else(|| format!("No free port between {} and {}.", range.start, range.end))
}

pub fn free_database_port(s: &Settings) -> R<u16> {
    free_port(DB_PORTS, &s.claimed_ports(), services::port_open)
}

/// Game, txAdmin and database ports for a new server. The database port is 0 when shared.
fn new_ports(s: &Settings) -> R<(u16, u16, u16)> {
    let claimed = s.claimed_ports();
    let db = if s.db_shared { 0 } else { free_port(DB_PORTS, &claimed, services::port_open)? };
    Ok((free_port(GAME_PORTS, &claimed, services::port_open)?, free_port(TXADMIN_PORTS, &claimed, services::port_open)?, db))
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
    if !std::path::Path::new(&store.get().fxserver).is_file() {
        save_fxserver(app)?;
    }
    let mut s = store.get();
    let (port, txa_port, db_port) = new_ports(&s)?;
    let server = Server {
        name,
        path: root.to_string_lossy().into_owned(),
        db: db.clone(),
        txadmin: true,
        port,
        txa_port,
        data: String::new(),
        db_port,
    };
    let database_port = s.db_port_for(&server);
    progress(app, "Starting the database");
    services::start_database_at(app, database_port)?;
    let existing: Vec<String> = database::connect(&s.on(database_port), None)?.query("SHOW DATABASES").map_err(err)?;
    if existing.iter().any(|d| d.eq_ignore_ascii_case(&db)) {
        return Err(format!("A database called {db} already exists. Pick another name."));
    }
    progress(app, format!("Creating database {db}"));
    database::create_database(&s.on(database_port), &db)?;
    fs::create_dir_all(&root).map_err(err)?;

    s = store.get();
    s.owned.push(Owned { db, path: server.path.clone(), port: db_port });
    s.servers.push(server);
    s.active = s.servers.len() - 1;
    store.set(s)?;
    progress(app, "Starting txAdmin");
    services::fx_start(app)
}

/// Gives the selected server new random game and txAdmin ports. txAdmin writes the
/// game port into server.cfg itself the next time it starts.
pub fn rotate_ports(app: &App) -> R<(u16, u16)> {
    let _job = app.job.lock().unwrap();
    let mut s = app.store.get();
    if app.services.running(&s.server()?.key()) {
        return Err("Stop the server before changing its ports.".into());
    }
    // The current ports count as claimed, so both are certain to change.
    let claimed = s.claimed_ports();
    let port = free_port(GAME_PORTS, &claimed, services::port_open)?;
    let txa_port = free_port(TXADMIN_PORTS, &claimed, services::port_open)?;
    let active = s.active;
    let server = &mut s.servers[active];
    (server.port, server.txa_port) = (port, txa_port);
    app.store.set(s)?;
    Ok((port, txa_port))
}

/// A server's folder in the servers directory, for txAdmin to keep its data in.
fn new_home(app: &App, name: &str) -> R<PathBuf> {
    let slug = slug(name);
    let base = if slug.is_empty() { "server".to_string() } else { slug };
    let root = (1..100)
        .map(|n| app.servers_dir.join(if n == 1 { base.clone() } else { format!("{base}_{n}") }))
        .find(|p| !p.exists())
        .ok_or("Too many folders with that name.")?;
    fs::create_dir_all(&root).map_err(err)?;
    Ok(root)
}

/// The entry for an existing folder. Its database stays where it already is, the shared one.
fn give_txadmin(app: &App, settings: &Settings, name: String, data: PathBuf) -> R<Server> {
    let db = fs::read_to_string(data.join("server.cfg")).ok().and_then(|c| crate::dbadmin::connection_database(&c)).unwrap_or_default();
    let (port, txa_port, _) = new_ports(settings)?;
    Ok(Server {
        path: new_home(app, &name)?.to_string_lossy().into_owned(),
        name,
        db,
        txadmin: true,
        port,
        txa_port,
        data: data.to_string_lossy().into_owned(),
        db_port: 0,
    })
}

/// Lists an existing server folder. txAdmin gets its own data folder; the files stay where they are.
pub fn add_server(app: &App, folder: String) -> R<()> {
    let data = PathBuf::from(folder.trim());
    if !data.join("server.cfg").is_file() {
        return Err("That folder has no server.cfg.".into());
    }
    let _job = app.job.lock().unwrap();
    let mut s = app.store.get();
    let name = data.file_name().map_or_else(|| "Server".into(), |n| n.to_string_lossy().into_owned());
    let server = give_txadmin(app, &s, name, data)?;
    s.servers.push(server);
    s.active = s.servers.len() - 1;
    app.store.set(s)
}

/// Moves servers that older versions started without txAdmin over to it.
pub fn adopt_txadmin(app: &App) -> R<()> {
    let mut s = app.store.get();
    let mut changed = false;
    for i in 0..s.servers.len() {
        if s.servers[i].txadmin {
            continue;
        }
        let old = s.servers[i].clone();
        s.servers[i] = give_txadmin(app, &s, old.name, PathBuf::from(&old.path))?;
        let new_path = s.servers[i].path.clone();
        app.users.moved(&old.path, &new_path)?;
        changed = true;
    }
    if changed {
        app.store.set(s)?;
    }
    Ok(())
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
    fn picks_free_ports_inside_the_range() {
        for _ in 0..50 {
            assert_eq!(free_port(100..103, &[100], |p| p == 101), Ok(102));
        }
        assert!(free_port(100..101, &[100], |_| false).is_err());
    }
}
