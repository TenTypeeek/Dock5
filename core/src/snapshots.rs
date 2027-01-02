//! Full backups: a server's folders and its database in one zip, and putting one back.

use crate::settings::{Owned, Server, Settings};
use crate::{alerts, config, database, err, services, setup, terminate, App, R};
use mysql::prelude::Queryable;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use zip::write::SimpleFileOptions;
use zip::{ZipArchive, ZipWriter};

const DATABASE: &str = "database.sql";
const MANIFEST: &str = "dock5.json";

/// What is in a backup, besides the files themselves.
#[derive(Serialize, Deserialize)]
struct Manifest {
    /// Where each numbered folder in the zip came from.
    folders: Vec<PathBuf>,
    /// The database in `database.sql`, empty when there is none.
    db: String,
    /// The server's settings, to list it again if it was deleted.
    #[serde(default)]
    server: Option<Server>,
}

#[derive(Serialize, Debug)]
pub struct Snapshot {
    pub file: String,
    pub at: u64,
    pub size: u64,
    /// Made by the schedule; only these are ever removed again.
    pub auto: bool,
}

#[derive(Serialize)]
pub struct Snapshots {
    folder: String,
    list: Vec<Snapshot>,
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

fn dir(app: &App) -> PathBuf {
    app.store.dir.join("full-backups")
}

/// Stays the same when a server is renamed, and differs for folders of the same name.
fn id(server: &Server) -> String {
    Sha256::digest(server.path.as_bytes()).iter().take(6).map(|b| format!("{b:02x}")).collect()
}

/// `<server>-<seconds>[-auto].zip`
fn parse(name: &str) -> Option<(&str, u64, bool)> {
    let stem = name.strip_suffix(".zip")?;
    let (stem, auto) = stem.strip_suffix("-auto").map_or((stem, false), |s| (s, true));
    let (server, at) = stem.rsplit_once('-')?;
    Some((server, at.parse().ok()?, auto))
}

fn list_of(app: &App, server: &Server) -> Vec<Snapshot> {
    let wanted = id(server);
    let mut found: Vec<Snapshot> = fs::read_dir(dir(app))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let file = e.file_name().into_string().ok()?;
            let (of, at, auto) = parse(&file)?;
            (of == wanted).then(|| Snapshot { at, auto, size: e.metadata().map_or(0, |m| m.len()), file })
        })
        .collect();
    found.sort_by(|a, b| b.at.cmp(&a.at));
    found
}

pub fn list(app: &App) -> R<Snapshots> {
    let s = app.store.get();
    Ok(Snapshots { folder: dir(app).display().to_string(), list: list_of(app, s.server()?) })
}

/// Only a name from the list, so no other file can be asked for.
fn path(app: &App, server: &Server, file: &str) -> R<PathBuf> {
    if !list_of(app, server).iter().any(|b| b.file == file) {
        return Err("That backup no longer exists.".into());
    }
    Ok(dir(app).join(file))
}

/// The server's own folder, and the one with server.cfg when that is somewhere else.
fn folders(server: &Server) -> Vec<PathBuf> {
    let home = PathBuf::from(&server.path);
    let mut all = vec![home.clone()];
    match server.root() {
        Ok(root) if home.starts_with(&root) => all = vec![root],
        Ok(root) if !root.starts_with(&home) => all.push(root),
        _ => {}
    }
    all
}

/// Links are left out, so nothing from outside the server ends up in the backup.
/// `cache` folders are too: FXServer makes them again.
fn pack(writer: &mut ZipWriter<File>, from: &Path, name: &str) -> R<()> {
    let meta = fs::symlink_metadata(from).map_err(|e| format!("{}: {e}", from.display()))?;
    #[allow(unused_mut)]
    let mut options = SimpleFileOptions::default().large_file(meta.len() >= u64::from(u32::MAX));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        options = options.unix_permissions(meta.permissions().mode());
    }
    if meta.is_dir() {
        writer.add_directory(name, options).map_err(err)?;
        for entry in fs::read_dir(from).map_err(err)? {
            let entry = entry.map_err(err)?;
            let child = entry.file_name().into_string().map_err(|_| format!("{} has a name that cannot be backed up.", entry.path().display()))?;
            if child == "cache" && entry.path().is_dir() {
                continue;
            }
            pack(writer, &entry.path(), &format!("{name}/{child}"))?;
        }
    } else if meta.is_file() {
        let mut file = File::open(from).map_err(|e| format!("{}: {e}", from.display()))?;
        writer.start_file(name, options).map_err(err)?;
        io::copy(&mut file, writer).map_err(|e| format!("{}: {e}", from.display()))?;
    }
    Ok(())
}

fn write_zip(to: &Path, manifest: &Manifest, dump: Option<&Path>) -> R<()> {
    let mut writer = ZipWriter::new(File::create(to).map_err(err)?);
    for (i, folder) in manifest.folders.iter().enumerate() {
        pack(&mut writer, folder, &i.to_string())?;
    }
    if let Some(dump) = dump {
        writer.start_file(DATABASE, SimpleFileOptions::default().large_file(true)).map_err(err)?;
        io::copy(&mut File::open(dump).map_err(err)?, &mut writer).map_err(err)?;
    }
    writer.start_file(MANIFEST, SimpleFileOptions::default()).map_err(err)?;
    writer.write_all(&serde_json::to_vec(manifest).map_err(err)?).map_err(err)?;
    writer.finish().map_err(err)?;
    Ok(())
}

/// Dumps a server's database into a scratch folder.
fn dump(app: &App, settings: &Settings, server: &Server, scratch: &Path) -> R<PathBuf> {
    let port = settings.db_port_for(server);
    services::start_database_at(app, port)?;
    database::backup(&app.store.get().on(port), scratch, server.db.clone()).map(PathBuf::from)
}

/// The caller holds `app.full`.
pub(crate) fn make(app: &App, server: &Server, auto: bool, progress: bool) -> R<()> {
    let say = |text: &str| {
        if progress {
            (app.emit)("progress", text.into());
        }
    };
    let s = app.store.get();
    let dir = dir(app);
    let scratch = dir.join("scratch");
    // Whatever a backup that was cut off left behind.
    let _ = fs::remove_dir_all(&scratch);
    fs::create_dir_all(&scratch).map_err(err)?;
    let result = (|| {
        say("Backing up the database");
        let sql = if server.db.is_empty() { None } else { Some(dump(app, &s, server, &scratch)?) };
        say("Backing up the files. A large server takes a while");
        let manifest = Manifest { folders: folders(server), db: server.db.clone(), server: Some(server.clone()) };
        if manifest.folders.iter().any(|f| dir.starts_with(f)) {
            return Err("Dock5's backups are inside this server's folder, so it cannot be backed up.".to_string());
        }
        let partial = scratch.join("backup.zip");
        write_zip(&partial, &manifest, sql.as_deref())?;
        // Two within a second must not overwrite each other.
        let mut at = now();
        let mark = if auto { "-auto" } else { "" };
        while list_of(app, server).iter().any(|b| b.at == at) {
            at += 1;
        }
        fs::rename(partial, dir.join(format!("{}-{at}{mark}.zip", id(server)))).map_err(err)
    })();
    let _ = fs::remove_dir_all(&scratch);
    result
}

pub fn create(app: &App) -> R<()> {
    let s = app.store.get();
    let _full = app.full.lock().unwrap_or_else(|e| e.into_inner());
    make(app, s.server()?, false, true)
}

pub fn delete(app: &App, file: &str) -> R<()> {
    let s = app.store.get();
    let _full = app.full.lock().unwrap_or_else(|e| e.into_inner());
    fs::remove_file(path(app, s.server()?, file)?).map_err(err)
}

/// Makes the scheduled backups that are due and drops the oldest automatic ones.
pub fn run_due(app: &App) {
    let s = app.store.get();
    if s.full_backup_hours == 0 {
        return;
    }
    // Busy means one is being made or restored; the next round looks again.
    let Ok(mut failed) = app.full.try_lock() else { return };
    let due = now().saturating_sub(u64::from(s.full_backup_hours) * 3600);
    for server in &s.servers {
        // A failure is not tried again for an hour, as each try can be gigabytes of work.
        if failed.get(&server.path).is_some_and(|at| now() < at + 3600) || list_of(app, server).iter().any(|b| b.auto && b.at > due) {
            continue;
        }
        if let Err(e) = make(app, server, true, false) {
            failed.insert(server.path.clone(), now());
            alerts::send(app, format!("The full backup of {} failed: {e}", server.name));
            continue;
        }
        let keep = s.full_backup_keep.max(1) as usize;
        for old in list_of(app, server).into_iter().filter(|b| b.auto).skip(keep) {
            let _ = fs::remove_file(dir(app).join(old.file));
        }
    }
}

fn read_manifest(zip: &mut ZipArchive<File>) -> R<Manifest> {
    let mut text = String::new();
    let mut entry = zip.by_name(MANIFEST).map_err(|_| "That backup is damaged, so nothing was changed.".to_string())?;
    entry.read_to_string(&mut text).map_err(err)?;
    serde_json::from_str(&text).map_err(|_| "That backup is damaged, so nothing was changed.".into())
}

/// A folder beside `target`, on the same disk, so it can take its place by renaming.
fn beside(target: &Path, what: &str) -> PathBuf {
    let mut name = target.file_name().unwrap_or_default().to_os_string();
    name.push(what);
    target.with_file_name(name)
}

/// Unpacks folder `i` to `to`, and the database dump to `sql`.
fn unpack(zip: &mut ZipArchive<File>, targets: &[PathBuf], sql: &Path) -> R<()> {
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i).map_err(err)?;
        let inner = entry.enclosed_name().ok_or("That backup is damaged, so nothing was changed.")?;
        let mut parts = inner.components();
        let first = parts.next().and_then(|p| p.as_os_str().to_str()).unwrap_or_default();
        let to = if inner == Path::new(DATABASE) {
            sql.to_path_buf()
        } else if let Some(folder) = first.parse::<usize>().ok().and_then(|n| targets.get(n)) {
            folder.join(parts.as_path())
        } else {
            continue;
        };
        if entry.is_dir() {
            fs::create_dir_all(&to).map_err(err)?;
            continue;
        }
        fs::create_dir_all(to.parent().unwrap_or(&to)).map_err(err)?;
        // Reading to the end also checks the entry against its checksum.
        io::copy(&mut entry, &mut File::create(&to).map_err(err)?).map_err(err)?;
        #[cfg(unix)]
        if let Some(mode) = entry.unix_mode() {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&to, fs::Permissions::from_mode(mode & 0o777)).map_err(err)?;
        }
    }
    Ok(())
}

/// Moves the links a backup leaves out, such as a linked resources folder, into the restored folder.
fn keep_links(from: &Path, to: &Path) -> R<()> {
    for entry in fs::read_dir(from).map_err(err)? {
        let entry = entry.map_err(err)?;
        let (old, new) = (entry.path(), to.join(entry.file_name()));
        let kind = entry.file_type().map_err(err)?;
        if kind.is_symlink() {
            if fs::symlink_metadata(&new).is_err() {
                fs::create_dir_all(to).map_err(err)?;
                fs::rename(&old, &new).map_err(err)?;
            }
        } else if kind.is_dir() && entry.file_name() != "cache" {
            keep_links(&old, &new)?;
        }
    }
    Ok(())
}

/// Puts the unpacked folders in place of the current ones. All or none.
fn swap(targets: &[PathBuf]) -> R<()> {
    for (done, target) in targets.iter().enumerate() {
        let old = beside(target, ".dock5-old");
        let moved = if target.exists() { fs::rename(target, &old) } else { Ok(()) };
        let placed = moved.and_then(|()| fs::rename(beside(target, ".dock5-restore"), target).inspect_err(|_| {
            let _ = fs::rename(&old, target);
        }));
        if let Err(e) = placed {
            swap_back(&targets[..done]);
            return Err(format!("{} could not be replaced, so nothing was changed. Close anything using it and try again. {e}", target.display()));
        }
    }
    Ok(())
}

fn swap_back(targets: &[PathBuf]) {
    for target in targets {
        let old = beside(target, ".dock5-old");
        if old.exists() && fs::rename(target, beside(target, ".dock5-restore")).is_ok() {
            let _ = fs::rename(&old, target);
        }
    }
}

fn load(app: &App, port: u16, db: &str, file: &Path) -> R<()> {
    let settings = app.store.get().on(port);
    database::create_database(&settings, db).ok();
    database::empty(&settings, db)?;
    database::import_file(&settings, db, file)
}

/// Makes the server's files and database what they were when the backup was taken.
/// What is there now is backed up first. A running server is stopped and started again.
pub fn restore(app: &App, file: &str) -> R<()> {
    let _job = app.job.lock().unwrap();
    let full = app.full.lock().unwrap_or_else(|e| e.into_inner());
    let s = app.store.get();
    let server = s.server()?.clone();
    let from = path(app, &server, file)?;
    let mut zip = ZipArchive::new(File::open(from).map_err(err)?).map_err(|_| "That backup is damaged, so nothing was changed.".to_string())?;
    let manifest = read_manifest(&mut zip)?;
    let known = folders(&server);
    let ours = |f: &PathBuf| known.contains(f) || Path::new(&server.path) == f || Path::new(&server.data) == f;
    if manifest.folders.is_empty() || !manifest.folders.iter().all(ours) {
        return Err("That backup is of folders this server no longer uses, so nothing was changed.".into());
    }

    // From here until the end, nothing may start this server.
    *app.restoring.lock().unwrap() = Some(server.path.clone());
    let running = app.services.running(&server.key());
    let result = (|| {
        services::stop_key(app, &server.key());
        terminate::end_leftovers(&server)?;
        services::wait_until_free(&[server.port, server.txa_port]);
        (app.emit)("progress", "Saving what is there now".into());
        make(app, &server, false, true)?;
        (app.emit)("progress", "Restoring the files".into());
        put_back(app, &s, &server, &manifest, &mut zip)
    })();
    *app.restoring.lock().unwrap() = None;
    drop(full);
    if running {
        let started = services::fx_start_for(app, &server);
        return result.and(started);
    }
    result
}

fn put_back(app: &App, s: &Settings, server: &Server, manifest: &Manifest, zip: &mut ZipArchive<File>) -> R<()> {
    let targets = &manifest.folders;
    let staged: Vec<PathBuf> = targets.iter().map(|t| beside(t, ".dock5-restore")).collect();
    let scratch = dir(app).join("restore");
    let sql = scratch.join(DATABASE);
    let clear = || {
        for folder in staged.iter().chain([&scratch]) {
            let _ = fs::remove_dir_all(folder);
        }
    };
    clear();
    // One left from an earlier restore is kept under another name, out of the way.
    for old in targets.iter().map(|t| beside(t, ".dock5-old")).filter(|o| o.exists()) {
        fs::rename(&old, beside(&old, &format!("-{}", now()))).map_err(err)?;
    }
    let result = (|| {
        fs::create_dir_all(&scratch).map_err(err)?;
        unpack(zip, &staged, &sql)?;
        // The database as it is, to go back to if the other one will not load.
        let db = if server.db.is_empty() { &manifest.db } else { &server.db };
        let port = s.db_port_for(server);
        let before = if sql.is_file() {
            Some(dump(app, s, &Server { db: db.clone(), ..server.clone() }, &scratch)?)
        } else {
            None
        };
        swap(targets)?;
        if let Some(before) = &before {
            (app.emit)("progress", "Restoring the database".into());
            if let Err(e) = load(app, port, db, &sql) {
                swap_back(targets);
                return Err(match load(app, port, db, before) {
                    Ok(()) => format!("The database could not be loaded, so everything was put back as it was. {e}"),
                    Err(_) => format!("The database could not be loaded. What was there before is the newest full backup. {e}"),
                });
            }
        }
        for target in targets {
            let old = beside(target, ".dock5-old");
            if old.exists() {
                keep_links(&old, target)
                    .and_then(|()| fs::remove_dir_all(&old).map_err(err))
                    .map_err(|e| format!("Restored, but the previous files are still in {}. {e}", old.display()))?;
            }
        }
        Ok(())
    })();
    clear();
    result
}

/// The listed server a backup is of, if it is still there.
pub(crate) fn owner(app: &App, file: &str) -> Option<Server> {
    let (of, ..) = parse(file)?;
    app.store.get().servers.into_iter().find(|s| id(s) == of)
}

fn open(file: &Path) -> R<(ZipArchive<File>, Manifest)> {
    let mut zip = ZipArchive::new(File::open(file).map_err(err)?).map_err(|_| "That backup is damaged, so nothing was changed.".to_string())?;
    let manifest = read_manifest(&mut zip)?;
    Ok((zip, manifest))
}

fn folder_name(path: &Path) -> String {
    path.file_name().map_or_else(|| "Server".into(), |n| n.to_string_lossy().into_owned())
}

/// Every full backup: the server if it is still listed, its name, and the file.
pub(crate) fn all(app: &App) -> Vec<(Option<Server>, String, Snapshot)> {
    let servers = app.store.get().servers;
    fs::read_dir(dir(app))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let file = e.file_name().into_string().ok()?;
            let (of, at, auto) = parse(&file)?;
            let server = servers.iter().find(|s| id(s) == of).cloned();
            let name = match &server {
                Some(server) => server.name.clone(),
                // Gone, so the name comes from inside the backup.
                None => match open(&e.path()) {
                    Ok((_, m)) => m.server.map(|s| s.name).unwrap_or_else(|| m.folders.first().map_or_else(|| "Server".into(), |f| folder_name(f))),
                    Err(_) => "Damaged backup".into(),
                },
            };
            Some((server, name, Snapshot { at, auto, size: e.metadata().map_or(0, |m| m.len()), file }))
        })
        .collect()
}

fn missing(folder: &Path) -> bool {
    !folder.exists() || fs::read_dir(folder).is_ok_and(|mut d| d.next().is_none())
}

/// Brings back a server that was deleted or taken off the list. Folders and a
/// database that are still there are left as they are.
pub(crate) fn revive(app: &App, file: &str) -> R<String> {
    let _job = app.job.lock().unwrap();
    let _full = app.full.lock().unwrap_or_else(|e| e.into_inner());
    let (mut zip, manifest) = open(&dir(app).join(file))?;
    let home = manifest.folders.first().ok_or("That backup is damaged, so nothing was changed.")?.clone();
    let mut s = app.store.get();
    let mut server = manifest.server.clone().unwrap_or_else(|| Server {
        name: folder_name(&home),
        path: home.to_string_lossy().into_owned(),
        db: manifest.db.clone(),
        txadmin: true,
        ..Server::default()
    });
    if s.servers.iter().any(|x| x.path == server.path) {
        return Err("A server in that folder is already listed.".into());
    }

    let scratch = dir(app).join("restore");
    let sql = scratch.join(DATABASE);
    let _ = fs::remove_dir_all(&scratch);
    fs::create_dir_all(&scratch).map_err(err)?;
    let wanted: Vec<bool> = manifest.folders.iter().map(|f| missing(f)).collect();
    // A folder that is still there is unpacked into the scratch folder and thrown away.
    let staged: Vec<PathBuf> = manifest
        .folders
        .iter()
        .zip(&wanted)
        .enumerate()
        .map(|(i, (folder, wanted))| if *wanted { beside(folder, ".dock5-restore") } else { scratch.join(i.to_string()) })
        .collect();
    let placed = unpack(&mut zip, &staged, &sql).and_then(|()| {
        for ((folder, staged), wanted) in manifest.folders.iter().zip(&staged).zip(&wanted) {
            if *wanted && staged.exists() {
                let _ = fs::remove_dir(folder);
                fs::create_dir_all(folder.parent().unwrap_or(folder)).map_err(err)?;
                fs::rename(staged, folder).map_err(err)?;
            }
        }
        Ok(())
    });
    for folder in &staged {
        let _ = fs::remove_dir_all(folder);
    }
    placed.inspect_err(|_| {
        let _ = fs::remove_dir_all(&scratch);
    })?;

    // Another server may have taken its name or ports since.
    let base = server.name.clone();
    for n in 2.. {
        if !s.servers.iter().any(|x| x.name.eq_ignore_ascii_case(&server.name)) {
            break;
        }
        server.name = format!("{base} {n}");
    }
    let claimed = s.claimed_ports();
    if server.port == 0 || claimed.contains(&server.port) || claimed.contains(&server.txa_port) {
        (server.port, server.txa_port) = setup::random_server_ports(&s)?;
        if let Ok(root) = server.root() {
            let file = root.join("server.cfg");
            if let Ok(cfg) = fs::read_to_string(&file) {
                fs::write(file, config::move_endpoints(&cfg, server.port)).map_err(err)?;
            }
        }
    }
    if s.db_shared {
        server.db_port = 0;
    } else if server.db_port != 0 && claimed.contains(&server.db_port) {
        server.db_port = setup::free_database_port(&s)?;
    }
    server.autostart = false;
    s.servers.push(server.clone());
    s.active = s.servers.len() - 1;
    app.store.set(s)?;

    let loaded = (|| {
        if server.db.is_empty() || !sql.is_file() {
            return Ok(());
        }
        let settings = app.store.get();
        let port = settings.db_port_for(&server);
        services::start_database_at(app, port)?;
        let existing: Vec<String> = database::connect(&settings.on(port), None)?.query("SHOW DATABASES").map_err(err)?;
        if existing.iter().any(|d| d.eq_ignore_ascii_case(&server.db)) {
            return Ok(());
        }
        database::create_database(&settings.on(port), &server.db)?;
        // Dock5's own database again, so deleting the server takes it along.
        if server.data.is_empty() {
            let mut s = app.store.get();
            s.owned.push(Owned { db: server.db.clone(), path: server.path.clone(), port: server.db_port });
            app.store.set(s)?;
        }
        database::import_file(&settings.on(port), &server.db, &sql)
    })();
    let _ = fs::remove_dir_all(&scratch);
    loaded.map_err(|e: String| format!("{} is back, but its database could not be loaded. {e}", server.name))?;
    Ok(format!("{} is back on the list.", server.name))
}

/// Which failures wait an hour before another scheduled try.
pub type Failed = HashMap<String, u64>;

#[cfg(test)]
mod tests {
    use super::*;

    fn link(target: &Path, at: &Path) {
        #[cfg(windows)]
        assert!(std::process::Command::new("cmd").args(["/C", "mklink", "/J"]).arg(at).arg(target).output().unwrap().status.success());
        #[cfg(unix)]
        std::os::unix::fs::symlink(target, at).unwrap();
    }

    #[test]
    fn puts_files_back_and_keeps_links() {
        let root = std::env::temp_dir().join(format!("dock5-full-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let (server, outside) = (root.join("server"), root.join("outside"));
        fs::create_dir_all(server.join("resources/chat")).unwrap();
        fs::create_dir_all(server.join("cache")).unwrap();
        fs::create_dir_all(&outside).unwrap();
        fs::write(server.join("server.cfg"), "old").unwrap();
        fs::write(server.join("cache/big"), "x").unwrap();
        fs::write(outside.join("shared.lua"), "mine").unwrap();
        link(&outside, &server.join("resources").join("linked"));

        let zip = root.join("a.zip");
        write_zip(&zip, &Manifest { folders: vec![server.clone()], db: String::new(), server: None }, None).unwrap();
        fs::write(server.join("server.cfg"), "new").unwrap();
        fs::write(server.join("added.lua"), "x").unwrap();

        let mut zip = ZipArchive::new(File::open(zip).unwrap()).unwrap();
        assert!(zip.by_name("0/resources/linked/shared.lua").is_err() && zip.by_name("0/cache/big").is_err());
        let targets = read_manifest(&mut zip).unwrap().folders;
        unpack(&mut zip, &[beside(&server, ".dock5-restore")], &root.join("none.sql")).unwrap();
        swap(&targets).unwrap();
        keep_links(&beside(&server, ".dock5-old"), &server).unwrap();
        fs::remove_dir_all(beside(&server, ".dock5-old")).unwrap();

        assert_eq!(fs::read_to_string(server.join("server.cfg")).unwrap(), "old");
        assert!(!server.join("added.lua").exists() && server.join("resources/chat").is_dir());
        assert_eq!(fs::read_to_string(server.join("resources/linked/shared.lua")).unwrap(), "mine");
        assert!(outside.join("shared.lua").is_file());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn reads_backup_names() {
        assert_eq!(parse("a1b2c3-1700000000.zip"), Some(("a1b2c3", 1_700_000_000, false)));
        assert_eq!(parse("a1b2c3-1700000000-auto.zip"), Some(("a1b2c3", 1_700_000_000, true)));
        assert_eq!(parse("backup.zip"), None);
    }
}
