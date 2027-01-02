//! Finding and deleting servers. Deleting is permanent, so it only accepts folders
//! Dock5 knows about, refuses ones that hold anything it needs, and backs up the
//! database first.

use crate::settings::{Server, Settings};
use crate::{database, err, services, App, R};
use mysql::prelude::Queryable;
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Serialize)]
pub struct Entry {
    name: String,
    path: String,
    listed: bool,
}

fn real(path: &Path) -> Option<PathBuf> {
    fs::canonicalize(path).ok()
}

/// Every listed server, then folders in the servers directory that are not listed.
pub fn servers(app: &App) -> Vec<Entry> {
    let s = app.store.get();
    let mut found: Vec<Entry> =
        s.servers.iter().map(|x| Entry { name: x.name.clone(), path: x.path.clone(), listed: true }).collect();
    let known: Vec<PathBuf> = s.servers.iter().filter_map(|x| real(Path::new(&x.path))).collect();
    for e in fs::read_dir(&app.servers_dir).into_iter().flatten().flatten() {
        let path = e.path();
        if path.is_dir() && real(&path).is_some_and(|p| !known.contains(&p)) {
            found.push(Entry {
                name: e.file_name().to_string_lossy().into_owned(),
                path: path.to_string_lossy().into_owned(),
                listed: false,
            });
        }
    }
    found
}

/// Returns the folder to delete, or why it must not be deleted.
/// `keep` are files and folders that have to survive.
fn check(target: &Path, servers_dir: &Path, listed: bool, keep: &[&Path]) -> R<PathBuf> {
    let target = real(target).ok_or("That folder does not exist.")?;
    let inside_servers = real(servers_dir).is_some_and(|d| target.parent() == Some(d.as_path()));
    if !inside_servers {
        if !listed {
            return Err("Only listed servers and folders in the servers directory can be deleted.".into());
        }
        if !target.join("server.cfg").is_file() && !target.join("default").join("config.json").is_file() {
            return Err("That folder does not look like a server, so Dock5 will not delete it.".into());
        }
    }
    if let Some(needed) = keep.iter().filter_map(|k| real(k)).find(|k| k.starts_with(&target)) {
        return Err(format!(
            "Not deleted: that folder also holds {}. Remove the server from the list instead.",
            needed.display()
        ));
    }
    Ok(target)
}

/// The database belonging to a server, unless another server uses it too.
fn own_database(s: &Settings, server: Option<&Server>, folder: &str, inside_servers: bool) -> Option<String> {
    // A folder the user added keeps its files, so it keeps its database too.
    if server.is_some_and(|x| !x.data.is_empty()) {
        return None;
    }
    let db = match server {
        Some(x) if !x.db.is_empty() => x.db.clone(),
        // An unlisted folder Dock5 created is named after its database.
        None if inside_servers => folder.to_string(),
        Some(x) => crate::dbadmin::databases_of(x).into_iter().next()?,
        None => return None,
    };
    let port = server.map_or(s.db_port, |x| s.db_port_for(x));
    let shared = s
        .servers
        .iter()
        .filter(|x| server.is_none_or(|own| own.path != x.path) && s.db_port_for(x) == port)
        .any(|x| crate::dbadmin::databases_of(x).iter().any(|d| d.eq_ignore_ascii_case(&db)));
    let system = ["mysql", "sys", "information_schema", "performance_schema"];
    (!shared && !system.contains(&db.to_lowercase().as_str())).then_some(db)
}

pub fn delete(app: &App, path: String, keep_backup: bool) -> R<String> {
    let _job = app.job.lock().unwrap();
    let s = app.store.get();
    let server = s.servers.iter().find(|x| x.path == path).cloned();
    let others: Vec<&Path> = s.servers.iter().filter(|x| x.path != path).map(|x| Path::new(&x.path)).collect();
    let mut keep = vec![app.store.dir.as_path(), app.servers_dir.as_path(), Path::new(&s.fxserver)];
    keep.extend(others);
    let target = check(Path::new(&path), &app.servers_dir, server.is_some(), &keep)?;
    let folder = target.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let inside_servers = real(&app.servers_dir).is_some_and(|d| target.parent() == Some(d.as_path()));

    let key = server.as_ref().map(Server::key).unwrap_or_else(|| format!("fx:{path}"));
    services::stop_key(app, &key);

    if let Some(server) = server.as_ref().filter(|_| keep_backup) {
        (app.emit)("progress", "Keeping a full backup first".into());
        let _full = app.full.lock().unwrap_or_else(|e| e.into_inner());
        crate::snapshots::make(app, server, false, true)
            .map_err(|e| format!("Not deleted, as the backup failed. Untick keeping one to delete anyway. {e}"))?;
    }

    // Back up before anything is removed, so a failure here leaves everything in place.
    let db = own_database(&s, server.as_ref(), &folder, inside_servers);
    let mut backup = None;
    let db_port = server.as_ref().map_or(s.db_port, |x| s.db_port_for(x));
    if let Some(db) = &db {
        services::start_database_at(app, db_port)?;
        let all: Vec<String> = database::connect(&s.on(db_port), None)?.query("SHOW DATABASES").map_err(err)?;
        if all.iter().any(|d| d == db) {
            backup = Some(database::backup(&s.on(db_port), &app.store.dir, db.clone())?);
        }
    }

    fs::remove_dir_all(&target).map_err(|e| format!("Could not delete {}: {e}", target.display()))?;

    let mut s = app.store.get();
    if let Some(i) = s.servers.iter().position(|x| x.path == path) {
        s.servers.remove(i);
        if s.active > i || s.active >= s.servers.len() {
            s.active = s.active.saturating_sub(1);
        }
    }
    s.owned.retain(|o| o.path != path);
    app.store.set(s)?;
    app.users.retain(|u| u.server != path)?;
    if let (Some(db), Some(_)) = (&db, &backup) {
        let sql = format!("DROP DATABASE {}", database::ident(db));
        database::connect(&app.store.get().on(db_port), None)?.query_drop(sql).map_err(err)?;
    }
    crate::dbadmin::retire_instance(app, db_port);
    Ok(match backup {
        _ if keep_backup && server.is_some() => "Server deleted. You can bring it back under Backups.".into(),
        Some(_) => "Server deleted. Its database is still under Backups.".into(),
        None => "Server deleted.".into(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_deletes_what_is_clearly_a_server() {
        let root = std::env::temp_dir().join(format!("dock5-delete-{}", std::process::id()));
        let servers = root.join("servers");
        let mine = servers.join("alpha");
        let outside = root.join("elsewhere");
        for d in [&mine, &outside.join("artifacts")] {
            fs::create_dir_all(d).unwrap();
        }
        let none: [&Path; 0] = [];
        assert!(check(&mine, &servers, false, &none).is_ok());
        // The servers directory itself, unlisted outside folders and non-servers are refused.
        assert!(check(&servers, &servers, true, &none).is_err());
        assert!(check(&outside, &servers, false, &none).is_err());
        assert!(check(&outside, &servers, true, &none).is_err());
        assert!(check(&servers.join(".."), &servers, true, &none).is_err());
        fs::write(outside.join("server.cfg"), "").unwrap();
        assert!(check(&outside, &servers, true, &none).is_ok());
        // Not when the FXServer in use lives inside it.
        assert!(check(&outside, &servers, true, &[&outside.join("artifacts")]).is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn keeps_a_database_another_server_uses() {
        let server = |path: &str, db: &str| Server { path: path.into(), db: db.into(), ..Server::default() };
        let s = Settings { servers: vec![server("a", "rp"), server("b", "RP"), server("c", "solo")], ..Settings::default() };
        assert_eq!(own_database(&s, Some(&s.servers[0]), "a", true), None);
        assert_eq!(own_database(&s, Some(&s.servers[2]), "c", true), Some("solo".into()));
        assert_eq!(own_database(&s, None, "rp", true), None);
        assert_eq!(own_database(&s, None, "mysql", true), None);
    }
}
