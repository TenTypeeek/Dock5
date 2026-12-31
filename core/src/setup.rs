use crate::download::{extract, fetch, progress, unpack};
use crate::settings::{Server, Settings, Store};
use crate::{database, err, services, App, R};
use serde::Deserialize;
use std::fs;
use std::path::{Path, PathBuf};

const MARIADB_SERIES: &str = "11.4"; // long term support
#[cfg(windows)]
const ARTIFACTS: &str = "https://changelogs-live.fivem.net/api/changelog/versions/win32/server";
#[cfg(unix)]
const ARTIFACTS: &str = "https://changelogs-live.fivem.net/api/changelog/versions/linux/server";
const FXSERVER: &str = if cfg!(windows) { "FXServer.exe" } else { "run.sh" };
const BASE: &str = "https://github.com/citizenfx/cfx-server-data/archive/refs/heads/master.zip";
const OXMYSQL: &str = "https://github.com/overextended/oxmysql/releases/latest/download/oxmysql.zip";
const OXLIB: &str = "https://github.com/overextended/ox/releases/latest/download/ox_lib.zip";
const QBX: &str = "https://github.com/Qbox-project/qbx_core/releases/latest/download/qbx_core.zip";
const QBCORE: &str = "https://github.com/qbcore-fivem/qb-core/archive/refs/heads/main.zip";
const ESX: &str = "https://github.com/esx-framework/esx_core/archive/refs/heads/main.zip";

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

/// Downloads the recommended FXServer build and returns the path to FXServer.exe.
fn fxserver(app: &App) -> R<String> {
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
    Ok(exe.to_string_lossy().into_owned())
}

pub fn install_fxserver(app: &App) -> R<String> {
    let _job = app.job.lock().unwrap();
    save_fxserver(app)
}

fn save_fxserver(app: &App) -> R<String> {
    let exe = fxserver(app)?;
    let store = &app.store;
    let mut s = store.get();
    s.fxserver = exe.clone();
    store.set(s)?;
    Ok(exe)
}

#[derive(Deserialize)]
pub struct NewServer {
    name: String,
    folder: String,
    framework: String,
    license: String,
    port: u16,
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

pub fn slug(name: &str) -> String {
    let s: String = name
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect();
    s.trim_matches('_').to_string()
}

fn percent(s: &str) -> String {
    s.bytes()
        .map(|b| if b.is_ascii_alphanumeric() { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect()
}

pub fn server_cfg(name: &str, license: &str, port: u16, db: &str, s: &Settings, framework: &[&str]) -> String {
    let mut cfg = format!(
        "# Created by Dock5\n\
         endpoint_add_tcp \"0.0.0.0:{port}\"\n\
         endpoint_add_udp \"0.0.0.0:{port}\"\n\
         sv_maxclients 32\n\
         set onesync on\n\
         sv_hostname \"{name}\"\n\
         sets sv_projectName \"{name}\"\n\
         sv_licenseKey \"{license}\"\n\
         set mysql_connection_string \"mysql://root:{}@127.0.0.1:{}/{db}?charset=utf8mb4\"\n\n\
         ensure mapmanager\nensure chat\nensure spawnmanager\nensure sessionmanager\nensure hardcap\n\
         ensure oxmysql\n",
        percent(&s.db_password),
        s.db_port
    );
    for resource in framework {
        cfg.push_str(&format!("ensure {resource}\n"));
    }
    cfg
}

/// The single folder a GitHub source archive unpacks into.
fn only_child(dir: &Path) -> R<PathBuf> {
    fs::read_dir(dir)
        .map_err(err)?
        .flatten()
        .map(|e| e.path())
        .find(|p| p.is_dir())
        .ok_or_else(|| "The download was empty.".into())
}

fn build(app: &App, new: &NewServer, root: &Path, db: &str, s: &Settings, work: &Path) -> R<()> {
    let resources = root.join("resources");
    let base = only_child(&unpack(app, "base resources", BASE, work, &work.join("base"))?)?;
    copy_dir(&base.join("resources"), &resources)?;
    unpack(app, "oxmysql", OXMYSQL, work, &resources.join("[standalone]"))?;

    let mut sql = vec![];
    let ensure: Vec<&str> = match new.framework.as_str() {
        "none" => vec![],
        "qbox" => {
            unpack(app, "ox_lib", OXLIB, work, &resources.join("[ox]"))?;
            unpack(app, "qbx_core", QBX, work, &resources.join("[qbx]"))?;
            sql.push(resources.join("[qbx]/qbx_core/qbx_core.sql"));
            vec!["ox_lib", "qbx_core"]
        }
        "qbcore" => {
            let src = only_child(&unpack(app, "qb-core", QBCORE, work, &work.join("qb"))?)?;
            let core = resources.join("[qb]/qb-core");
            copy_dir(&src, &core)?;
            sql.push(core.join("qbcore.sql"));
            vec!["qb-core"]
        }
        "esx" => {
            let src = only_child(&unpack(app, "ESX", ESX, work, &work.join("esx"))?)?;
            copy_dir(&src.join("[core]"), &resources.join("[core]"))?;
            sql.push(src.join("[SQL]/legacy.sql"));
            vec!["es_extended", "[core]"]
        }
        _ => return Err("Unknown framework.".into()),
    };

    progress(app, format!("Creating database {db}"));
    database::create_database(s, db)?;
    for file in sql {
        progress(app, "Importing framework tables");
        database::import_file(s, db, &file)?;
    }
    let cfg = server_cfg(&new.name, &new.license, new.port, db, s, &ensure);
    fs::write(root.join("server.cfg"), cfg).map_err(err)
}

pub fn create_server(app: &App, new: NewServer) -> R<()> {
    let name = new.name.trim();
    let db = slug(name);
    // These end up inside quoted server.cfg values.
    if db.is_empty() || [name, new.license.trim()].iter().any(|v| v.contains(['"', '\n', '\r'])) {
        return Err("Give the server a name with letters or numbers, without quotes.".into());
    }
    if !Path::new(&new.folder).is_dir() {
        return Err("Choose an existing parent folder.".into());
    }
    let root = Path::new(&new.folder).join(&db);
    if root.exists() {
        return Err(format!("{} already exists.", root.display()));
    }
    let _job = app.job.lock().unwrap();
    let store = &app.store;
    progress(app, "Starting the database");
    services::start_database(app)?;
    let s = store.get();
    let existing: Vec<String> = mysql::prelude::Queryable::query(&mut database::connect(&s, None)?, "SHOW DATABASES").map_err(err)?;
    if existing.iter().any(|d| d.eq_ignore_ascii_case(&db)) {
        return Err(format!("A database called {db} already exists. Pick another server name."));
    }
    let work = work_dir(store)?;
    let new = NewServer { name: name.to_string(), license: new.license.trim().to_string(), ..new };
    fs::create_dir(&root).map_err(err)?;
    // The folder is new, so a failed run can remove it and be retried.
    if let Err(e) = build(app, &new, &root, &db, &s, &work) {
        let _ = fs::remove_dir_all(&root);
        return Err(format!("{e} (the unfinished folder was removed; an empty database '{db}' may remain)"));
    }
    let _ = fs::remove_dir_all(work);

    let mut s = store.get();
    s.servers.push(Server { name: name.to_string(), path: root.to_string_lossy().into_owned() });
    s.active = s.servers.len() - 1;
    store.set(s)?;
    if !Path::new(&store.get().fxserver).is_file() {
        save_fxserver(app)?;
    }
    progress(app, "Done");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_a_safe_connection_string() {
        let s = Settings { db_password: "p@ss/1".into(), ..Settings::default() };
        let cfg = server_cfg("My RP", "key", 30120, &slug("My RP!"), &s, &["ox_lib"]);
        assert!(cfg.contains("mysql://root:p%40ss%2F1@127.0.0.1:3306/my_rp?"));
        assert!(cfg.ends_with("ensure oxmysql\nensure ox_lib\n"));
    }
}
