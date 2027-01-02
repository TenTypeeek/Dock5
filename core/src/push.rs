//! Copying resources from a development server to a production one, and taking the last copy back.
//!
//! Only `resources` is compared, so server.cfg with its license key, ports and
//! database connection is never copied. Neither is any data in the database.

use crate::settings::{Server, Settings};
use crate::{backups, database, err, services, terminate, App, R};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

/// Each server makes these for itself, or they are not part of a resource.
const SKIPPED: [&str; 3] = [".git", "cache", "[dock5]"];
const DEPTH: usize = 32;

#[derive(Serialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
enum Status {
    New,
    Changed,
    Removed,
}

#[derive(Serialize, Debug)]
struct Item {
    /// Relative to `resources`, with forward slashes.
    path: String,
    status: Status,
    /// Marked never to be pushed to this server.
    ignored: bool,
}

#[derive(Serialize, Debug)]
struct Group {
    /// The resource's folder, or the folder of files that belong to no resource.
    folder: String,
    status: Status,
    /// The name to add to server.cfg, when it is a resource nothing there starts.
    ensure: Option<String>,
    files: Vec<Item>,
}

#[derive(Serialize, Deserialize)]
struct Record {
    at: u64,
    from: String,
    /// Files that were replaced or removed, copied beside this record.
    kept: Vec<String>,
    added: Vec<String>,
    /// Resources added to server.cfg.
    ensured: Vec<String>,
}

#[derive(Serialize)]
struct Last {
    at: u64,
    from: String,
    files: usize,
}

#[derive(Serialize)]
pub struct Comparison {
    running: bool,
    has_database: bool,
    groups: Vec<Group>,
    /// `.sql` files among the development server's resources.
    sql: Vec<String>,
    /// Left alone because the production folder is a link to somewhere else.
    linked: Vec<String>,
    last: Option<Last>,
}

#[derive(Deserialize)]
pub struct Request {
    files: Vec<String>,
    sql: Vec<String>,
    ensure: Vec<String>,
    restart: bool,
}

/// Files by a key that matches how the system compares names, with their real relative path.
type Files = BTreeMap<String, (String, PathBuf)>;

fn key(path: &str) -> String {
    if cfg!(windows) { path.to_lowercase() } else { path.to_string() }
}

fn under(path: &str, folder: &str) -> bool {
    let (path, folder) = (key(path), key(folder));
    path == folder || path.strip_prefix(&folder).is_some_and(|rest| rest.starts_with('/'))
}

/// Every file below `dir`. Links are followed only when asked; otherwise they are noted.
fn walk(dir: &Path, prefix: &str, follow: bool, depth: usize, files: &mut Files, links: &mut Vec<String>) -> R<()> {
    if depth > DEPTH {
        return Err(format!("{} is nested too deeply. Check for a link that points back at itself.", dir.display()));
    }
    for entry in fs::read_dir(dir).map_err(|e| format!("{}: {e}", dir.display()))? {
        let entry = entry.map_err(err)?;
        let Ok(name) = entry.file_name().into_string() else {
            return Err(format!("{} has a name that cannot be pushed.", entry.path().display()));
        };
        if SKIPPED.contains(&name.to_lowercase().as_str()) {
            continue;
        }
        let rel = if prefix.is_empty() { name } else { format!("{prefix}/{name}") };
        let path = entry.path();
        if entry.file_type().map_err(err)?.is_symlink() && !follow {
            links.push(rel);
        } else if path.is_dir() {
            walk(&path, &rel, follow, depth + 1, files, links)?;
        } else if path.is_file() {
            files.insert(key(&rel), (rel, path));
        }
    }
    Ok(())
}

fn same(a: &Path, b: &Path) -> R<bool> {
    if fs::metadata(a).map_err(err)?.len() != fs::metadata(b).map_err(err)?.len() {
        return Ok(false);
    }
    let open = |p: &Path| fs::File::open(p).map(BufReader::new).map_err(|e| format!("{}: {e}", p.display()));
    let (mut a, mut b) = (open(a)?.bytes(), open(b)?.bytes());
    loop {
        match (a.next().transpose().map_err(err)?, b.next().transpose().map_err(err)?) {
            (None, None) => return Ok(true),
            (x, y) if x == y => {}
            _ => return Ok(false),
        }
    }
}

/// The names `ensure` and `start` lines start, including `[categories]`.
fn started(cfg: &str) -> BTreeSet<String> {
    cfg.lines()
        .filter_map(|line| {
            let mut words = line.split_whitespace();
            let command = words.next()?;
            (command.eq_ignore_ascii_case("ensure") || command.eq_ignore_ascii_case("start"))
                .then(|| words.next().map(|n| n.trim_matches('"').to_lowercase()))?
        })
        .collect()
}

fn is_manifest(name: &str) -> bool {
    name.eq_ignore_ascii_case("fxmanifest.lua") || name.eq_ignore_ascii_case("__resource.lua")
}

/// The folders holding a manifest.
fn resources(files: &Files) -> BTreeSet<String> {
    files.values().filter_map(|(rel, _)| rel.rsplit_once('/').filter(|(_, name)| is_manifest(name)).map(|(folder, _)| key(folder))).collect()
}

/// What differs between two `resources` folders.
fn differences(from: &Path, to: &Path, cfg: &str, never: &[String]) -> R<(Vec<Group>, Vec<String>, Vec<String>)> {
    let (mut source, mut target, mut linked, mut unused) = (Files::new(), Files::new(), vec![], vec![]);
    walk(from, "", true, 0, &mut source, &mut unused)?;
    if to.is_dir() {
        walk(to, "", false, 0, &mut target, &mut linked)?;
    }
    source.retain(|_, (rel, _)| !linked.iter().any(|l| under(rel, l)));
    let sql = source.values().map(|(rel, _)| rel.clone()).filter(|r| r.to_lowercase().ends_with(".sql")).collect();

    let mut changes = vec![];
    for (id, (rel, path)) in &source {
        match target.get(id) {
            None => changes.push((rel.clone(), Status::New)),
            Some((_, old)) if !same(path, old)? => changes.push((rel.clone(), Status::Changed)),
            Some(_) => {}
        }
    }
    changes.extend(target.iter().filter(|(id, _)| !source.contains_key(*id)).map(|(_, (rel, _))| (rel.clone(), Status::Removed)));

    let (ours, theirs) = (resources(&source), resources(&target));
    let running = started(cfg);
    let mut groups: BTreeMap<String, Group> = BTreeMap::new();
    for (path, status) in changes {
        let parts: Vec<&str> = path.split('/').collect();
        let resource = (1..parts.len()).map(|n| parts[..n].join("/")).find(|f| ours.contains(&key(f)) || theirs.contains(&key(f)));
        let folder = resource.clone().unwrap_or_else(|| parts[..parts.len() - 1].join("/"));
        let group = groups.entry(key(&folder)).or_insert_with(|| {
            let id = key(&folder);
            let status = match (&resource, ours.contains(&id), theirs.contains(&id)) {
                (Some(_), true, false) => Status::New,
                (Some(_), false, true) => Status::Removed,
                _ => Status::Changed,
            };
            let ensure = (status == Status::New)
                .then(|| folder.rsplit('/').next().unwrap_or(&folder).to_string())
                .filter(|name| !running.contains(&name.to_lowercase()))
                .filter(|_| !folder.split('/').any(|p| p.starts_with('[') && running.contains(&p.to_lowercase())));
            Group { folder: folder.clone(), status, ensure, files: vec![] }
        });
        let ignored = never.iter().any(|n| under(&path, n));
        group.files.push(Item { path, status, ignored });
    }
    let mut groups: Vec<Group> = groups.into_values().collect();
    for group in &mut groups {
        group.files.sort_by_key(|f| key(&f.path));
    }
    Ok((groups, sql, linked))
}

/// The selected development server and the production server at `path`.
fn pair(s: &Settings, path: &str) -> R<(Server, Server)> {
    let from = s.server()?.clone();
    let to = s.servers.iter().find(|x| x.path == path).cloned().ok_or("That server is no longer listed.")?;
    if !from.dev {
        return Err("Choose a development server to push from.".into());
    }
    if to.dev {
        return Err("Choose a production server to push to.".into());
    }
    let (a, b) = (fs::canonicalize(from.root()?).map_err(err)?, fs::canonicalize(to.root()?).map_err(err)?);
    if a.starts_with(&b) || b.starts_with(&a) {
        return Err("These two servers use the same folder.".into());
    }
    Ok((from, to))
}

fn record_dir(app: &App, server: &Server) -> PathBuf {
    use sha2::{Digest, Sha256};
    let id: String = Sha256::digest(server.path.as_bytes()).iter().take(6).map(|b| format!("{b:02x}")).collect();
    app.store.dir.join("pushes").join(id)
}

fn read_record(dir: &Path) -> Option<Record> {
    serde_json::from_slice(&fs::read(dir.join("record.json")).ok()?).ok()
}

pub fn compare(app: &App, target: &str) -> R<Comparison> {
    let (from, to) = pair(&app.store.get(), target)?;
    let root = to.root()?;
    let cfg = fs::read_to_string(root.join("server.cfg")).map_err(err)?;
    let (groups, sql, linked) = differences(&from.root()?.join("resources"), &root.join("resources"), &cfg, &to.never_push)?;
    let last = read_record(&record_dir(app, &to)).map(|r| Last { at: r.at, from: r.from, files: r.kept.len() + r.added.len() });
    Ok(Comparison { running: app.services.running(&to.key()), has_database: !to.db.is_empty(), groups, sql, linked, last })
}

/// Marks a file or folder never to be pushed to this server, or takes the mark off.
pub fn ignore(app: &App, target: &str, path: &str, on: bool) -> R<()> {
    let _job = app.job.lock().unwrap();
    let mut s = app.store.get();
    let server = s.servers.iter_mut().find(|x| x.path == target).ok_or("That server is no longer listed.")?;
    server.never_push.retain(|n| if on { key(n) != key(path) } else { !under(path, n) });
    if on {
        server.never_push.push(path.to_string());
    }
    app.store.set(s)
}

fn copy(from: &Path, to: &Path) -> R<()> {
    if let Some(parent) = to.parent() {
        fs::create_dir_all(parent).map_err(err)?;
    }
    fs::copy(from, to).map(|_| ()).map_err(|e| format!("{}: {e}", to.display()))
}

/// Removes a file, and the folders that leaves empty, up to `top`.
fn remove(top: &Path, rel: &str) -> R<()> {
    let file = top.join(rel);
    if file.exists() {
        fs::remove_file(&file).map_err(|e| format!("{}: {e}", file.display()))?;
    }
    let mut folder = file.parent();
    while let Some(dir) = folder.filter(|d| *d != top && d.starts_with(top)) {
        if fs::remove_dir(dir).is_err() {
            break;
        }
        folder = dir.parent();
    }
    Ok(())
}

fn add_lines(cfg: &str, names: &[String]) -> String {
    let mut out = cfg.to_string();
    for name in names {
        if !out.is_empty() && !out.ends_with('\n') {
            out.push('\n');
        }
        out.push_str(&format!("ensure {name}\n"));
    }
    out
}

fn drop_lines(cfg: &str, names: &[String]) -> String {
    cfg.split_inclusive('\n').filter(|line| !names.iter().any(|n| line.trim_end() == format!("ensure {n}"))).collect()
}

fn edit_cfg(root: &Path, edit: impl Fn(&str) -> String) -> R<()> {
    let file = root.join("server.cfg");
    let cfg = fs::read_to_string(&file).map_err(err)?;
    let next = edit(&cfg);
    if next != cfg {
        fs::write(root.join("server.cfg.bak"), &cfg).map_err(err)?;
        fs::write(file, next).map_err(err)?;
    }
    Ok(())
}

/// Puts a server's files back as the record has them.
fn take_back(root: &Path, dir: &Path, record: &Record) -> R<()> {
    let resources = root.join("resources");
    for rel in &record.added {
        remove(&resources, rel)?;
    }
    for rel in &record.kept {
        copy(&dir.join("files").join(rel), &resources.join(rel))?;
    }
    edit_cfg(root, |cfg| drop_lines(cfg, &record.ensured))
}

/// Copies the chosen files, having first saved what they replace. All or nothing.
fn write_files(root: &Path, dir: &Path, from: &Path, chosen: &[&Item], record: Record) -> R<()> {
    let resources = root.join("resources");
    // The record is complete before anything changes, and replaces the last one only then.
    let next = dir.with_extension("new");
    let _ = fs::remove_dir_all(&next);
    fs::create_dir_all(&next).map_err(err)?;
    for rel in &record.kept {
        copy(&resources.join(rel), &next.join("files").join(rel))?;
    }
    fs::write(next.join("record.json"), serde_json::to_vec(&record).map_err(err)?).map_err(err)?;
    let _ = fs::remove_dir_all(dir);
    fs::rename(&next, dir).map_err(err)?;

    let done = chosen
        .iter()
        .try_for_each(|item| match item.status {
            Status::Removed => remove(&resources, &item.path),
            _ => copy(&from.join(&item.path), &resources.join(&item.path)),
        })
        .and_then(|()| edit_cfg(root, |cfg| add_lines(cfg, &record.ensured)));
    if let Err(e) = done {
        return Err(match take_back(root, dir, &record) {
            Ok(()) => {
                let _ = fs::remove_dir_all(dir);
                format!("Nothing was pushed, and the server's files are as they were. {e}")
            }
            Err(_) => format!("The push stopped part way. Press Undo to put the files back. {e}"),
        });
    }
    Ok(())
}

/// Runs the chosen .sql files on the production database, which is backed up first
/// and put back if one of them fails.
fn run_sql(app: &App, server: &Server, files: &[PathBuf]) -> R<()> {
    if files.is_empty() {
        return Ok(());
    }
    let port = app.store.get().db_port_for(server);
    services::start_database_at(app, port)?;
    let settings = app.store.get().on(port);
    let before = PathBuf::from(database::backup(&settings, &app.store.dir, server.db.clone())?);
    for file in files {
        if let Err(error) = database::import_file(&settings, &server.db, file) {
            let name = file.file_name().unwrap_or_default().to_string_lossy();
            return Err(match backups::replace(&settings, &server.db, &before) {
                Ok(()) => format!("{name} failed, so the database was put back and nothing was pushed. {error}"),
                Err(_) => format!("{name} failed. The database as it was is the newest of its backups. {error}"),
            });
        }
    }
    Ok(())
}

/// Runs `work` with the server stopped if asked, and starts it again afterwards.
/// Nothing else can start it in between.
fn while_stopped(app: &App, server: &Server, stop: bool, work: impl FnOnce() -> R<()>) -> R<()> {
    let stop = stop && app.services.running(&server.key());
    *app.restoring.lock().unwrap() = Some(server.path.clone());
    let result = (|| {
        if stop {
            services::stop_key(app, &server.key());
            terminate::end_leftovers(server)?;
            services::wait_until_free(&[server.port, server.txa_port]);
        }
        work()
    })();
    *app.restoring.lock().unwrap() = None;
    if stop {
        let started = services::fx_start_for(app, server);
        return result.and(started);
    }
    result
}

pub fn apply(app: &App, target: &str, request: Request) -> R<()> {
    let _job = app.job.lock().unwrap();
    let (from, to) = pair(&app.store.get(), target)?;
    let (source, root) = (from.root()?.join("resources"), to.root()?);
    let cfg = fs::read_to_string(root.join("server.cfg")).map_err(err)?;
    let (groups, sql, _) = differences(&source, &root.join("resources"), &cfg, &to.never_push)?;

    // Only what the comparison lists can be asked for.
    let wanted: BTreeSet<&str> = request.files.iter().map(String::as_str).collect();
    let chosen: Vec<&Item> = groups.iter().flat_map(|g| &g.files).filter(|f| !f.ignored && wanted.contains(f.path.as_str())).collect();
    if chosen.len() != wanted.len() || request.sql.iter().any(|f| !sql.contains(f)) {
        return Err("The files changed since they were compared. Compare again.".into());
    }
    if chosen.is_empty() && request.sql.is_empty() {
        return Err("Tick something to push.".into());
    }
    if !request.sql.is_empty() && to.db.is_empty() {
        return Err(format!("{} has no database in Dock5.", to.name));
    }
    let ensured: Vec<String> = groups
        .iter()
        .filter(|g| g.files.iter().any(|f| !f.ignored && wanted.contains(f.path.as_str())))
        .filter_map(|g| g.ensure.clone())
        .filter(|name| request.ensure.contains(name))
        .collect();
    let record = Record {
        at: SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs()),
        from: from.name.clone(),
        kept: chosen.iter().filter(|f| f.status != Status::New).map(|f| f.path.clone()).collect(),
        added: chosen.iter().filter(|f| f.status == Status::New).map(|f| f.path.clone()).collect(),
        ensured,
    };
    let sql: Vec<PathBuf> = request.sql.iter().map(|f| source.join(f)).collect();
    // SQL must not run under a server that is using the tables.
    while_stopped(app, &to, request.restart || !sql.is_empty(), || {
        (app.emit)("progress", "Pushing to production".into());
        run_sql(app, &to, &sql)?;
        if chosen.is_empty() {
            return Ok(());
        }
        let dir = record_dir(app, &to);
        fs::create_dir_all(dir.parent().unwrap_or(&app.store.dir)).map_err(err)?;
        write_files(&root, &dir, &source, &chosen, record)
    })
}

/// Takes the last push back. The database is not touched.
pub fn undo(app: &App, target: &str, restart: bool) -> R<()> {
    let _job = app.job.lock().unwrap();
    let to = app.store.get().servers.into_iter().find(|x| x.path == target).ok_or("That server is no longer listed.")?;
    let dir = record_dir(app, &to);
    let record = read_record(&dir).ok_or("There is no push to undo.")?;
    let root = to.root()?;
    while_stopped(app, &to, restart, || {
        take_back(&root, &dir, &record)?;
        fs::remove_dir_all(&dir).map_err(err)
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn put(root: &Path, rel: &str, text: &str) {
        let file = root.join(rel);
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(file, text).unwrap();
    }

    #[test]
    fn pushes_what_is_ticked_and_takes_it_back() {
        let top = std::env::temp_dir().join(format!("dock5-push-{}", std::process::id()));
        let _ = fs::remove_dir_all(&top);
        let (dev, live) = (top.join("dev/resources"), top.join("live"));
        put(&dev, "[qb]/core/fxmanifest.lua", "same");
        put(&dev, "[qb]/core/server.lua", "new code");
        put(&dev, "[qb]/core/config.lua", "dev webhook");
        put(&dev, "shop/fxmanifest.lua", "m");
        put(&dev, "shop/shop.sql", "CREATE TABLE shop (id INT);");
        put(&dev, "[dock5]/dock5_presence/fxmanifest.lua", "dev status");
        put(&live, "resources/[qb]/core/fxmanifest.lua", "same");
        put(&live, "resources/[qb]/core/server.lua", "old code");
        put(&live, "resources/[qb]/core/config.lua", "live webhook");
        put(&live, "resources/gone/fxmanifest.lua", "m");
        let cfg = "sv_licenseKey secret\nensure [qb]\n";
        put(&live, "server.cfg", cfg);

        let never = ["[qb]/core/config.lua".to_string()];
        let (groups, sql, linked) = differences(&dev, &live.join("resources"), cfg, &never).unwrap();
        assert_eq!(groups.iter().map(|g| (g.folder.as_str(), g.status)).collect::<Vec<_>>(), [("[qb]/core", Status::Changed), ("gone", Status::Removed), ("shop", Status::New)]);
        assert_eq!(groups[2].ensure.as_deref(), Some("shop"));
        assert!(groups[0].files[0].ignored && !groups[0].files[1].ignored);
        assert_eq!((sql, linked.len()), (vec!["shop/shop.sql".to_string()], 0));

        let chosen: Vec<&Item> = groups.iter().flat_map(|g| &g.files).filter(|f| !f.ignored).collect();
        let record = Record {
            at: 1,
            from: "dev".into(),
            kept: chosen.iter().filter(|f| f.status != Status::New).map(|f| f.path.clone()).collect(),
            added: chosen.iter().filter(|f| f.status == Status::New).map(|f| f.path.clone()).collect(),
            ensured: vec!["shop".into()],
        };
        let dir = top.join("record");
        write_files(&live, &dir, &dev, &chosen, record).unwrap();
        let read = |rel: &str| fs::read_to_string(live.join(rel)).unwrap();
        assert_eq!(read("resources/[qb]/core/server.lua"), "new code");
        assert_eq!(read("resources/[qb]/core/config.lua"), "live webhook");
        assert_eq!(read("server.cfg"), format!("{cfg}ensure shop\n"));
        assert!(!live.join("resources/gone").exists() && live.join("resources/shop/shop.sql").is_file());
        assert!(!live.join("resources/[dock5]").exists());

        take_back(&live, &dir, &read_record(&dir).unwrap()).unwrap();
        assert_eq!(read("resources/[qb]/core/server.lua"), "old code");
        assert_eq!(read("server.cfg"), cfg);
        assert!(live.join("resources/gone/fxmanifest.lua").is_file() && !live.join("resources/shop").exists());
        fs::remove_dir_all(top).unwrap();
    }
}
