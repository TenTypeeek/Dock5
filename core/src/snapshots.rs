//! Full backups: a server's folders and its database in one zip, and putting one back.

use crate::settings::{Server, Settings};
use crate::{alerts, database, err, services, terminate, App, R};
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
}

#[derive(Serialize, Debug)]
pub struct Snapshot {
    file: String,
    at: u64,
    size: u64,
    /// Made by the schedule; only these are ever removed again.
    auto: bool,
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
fn make(app: &App, server: &Server, auto: bool, progress: bool) -> R<()> {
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
        let manifest = Manifest { folders: folders(server), db: server.db.clone() };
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
    if let Some(old) = targets.iter().map(|t| beside(t, ".dock5-old")).find(|o| o.exists()) {
        return Err(format!("{} is left from an earlier restore. Check it, then move it away.", old.display()));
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
        write_zip(&zip, &Manifest { folders: vec![server.clone()], db: String::new() }, None).unwrap();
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
