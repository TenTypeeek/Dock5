//! Which database belongs to which server, deleting the ones nobody uses, and
//! cleaning up after servers whose folders are gone. Every drop is backed up first.

use crate::settings::{Owned, Server, Settings};
use crate::{database, err, services, App, R};
use mysql::prelude::Queryable;
use serde::Serialize;
use std::path::Path;

const SYSTEM: [&str; 4] = ["mysql", "sys", "information_schema", "performance_schema"];

/// The database named in a server.cfg connection string.
pub fn connection_database(cfg: &str) -> Option<String> {
    let value = cfg
        .lines()
        .map(str::trim)
        .filter(|l| !l.starts_with('#') && !l.starts_with("//"))
        .rfind(|l| l.contains("mysql_connection_string"))?
        .split_once("mysql_connection_string")?
        .1
        .trim()
        .trim_matches(['"', '\'']);
    let name = match value.strip_prefix("mysql://") {
        Some(rest) => rest.rsplit_once('@').map_or(rest, |(_, host)| host).split_once('/')?.1.split('?').next()?,
        None => value.split(';').filter_map(|p| p.split_once('=')).find(|(k, _)| {
            matches!(k.trim().to_lowercase().as_str(), "database" | "db" | "initial catalog")
        })?.1,
    };
    let name = name.trim().trim_matches(['"', '\'']);
    (!name.is_empty()).then(|| name.to_string())
}

/// Every database a server points at: the one Dock5 made and the one in its server.cfg.
pub fn databases_of(server: &Server) -> Vec<String> {
    let configured = server
        .root()
        .ok()
        .and_then(|root| std::fs::read_to_string(root.join("server.cfg")).ok())
        .and_then(|cfg| connection_database(&cfg));
    let mut all: Vec<String> = configured.into_iter().collect();
    if !server.db.is_empty() && !all.iter().any(|d| d.eq_ignore_ascii_case(&server.db)) {
        all.push(server.db.clone());
    }
    all
}

/// The server using database `db` on `port`.
pub fn user_of<'a>(s: &'a Settings, db: &str, port: u16) -> Option<&'a Server> {
    s.servers
        .iter()
        .find(|x| s.db_port_for(x) == port && databases_of(x).iter().any(|d| d.eq_ignore_ascii_case(db)))
}

#[derive(Serialize)]
pub struct Info {
    name: String,
    port: u16,
    tables: u64,
    bytes: u64,
    /// The listed server using it, if any.
    server: Option<String>,
}

/// Every port Dock5 has a database on: the shared one, each server's own, and
/// folders left behind by servers that are no longer listed.
fn instances(app: &App, s: &Settings) -> Vec<u16> {
    let mut ports: Vec<u16> = s.servers.iter().map(|x| s.db_port_for(x)).collect();
    let shared_used = app.store.dir.join("mariadb-data").join("mysql").exists() || services::port_open(s.db_port);
    if shared_used || ports.is_empty() {
        ports.push(s.db_port);
    }
    let left = std::fs::read_dir(app.store.dir.join("mariadb")).into_iter().flatten().flatten();
    ports.extend(left.filter_map(|e| e.file_name().to_string_lossy().parse::<u16>().ok()));
    ports.sort_unstable();
    ports.dedup();
    ports
}

pub fn overview(app: &App) -> R<Vec<Info>> {
    let s = app.store.get();
    let mut found = vec![];
    let mut problem = None;
    for port in instances(app, &s) {
        let rows: R<Vec<(String, u64, u64)>> = services::start_database_at(app, port).and_then(|()| {
            database::connect(&s.on(port), None)?
                .query(
                    "SELECT s.SCHEMA_NAME, COUNT(t.TABLE_NAME), \
                     CAST(COALESCE(SUM(t.DATA_LENGTH + t.INDEX_LENGTH), 0) AS UNSIGNED) \
                     FROM information_schema.SCHEMATA s \
                     LEFT JOIN information_schema.TABLES t ON t.TABLE_SCHEMA = s.SCHEMA_NAME \
                     GROUP BY s.SCHEMA_NAME ORDER BY s.SCHEMA_NAME",
                )
                .map_err(err)
        });
        match rows {
            Ok(rows) => found.extend(rows.into_iter().filter(|(name, ..)| !SYSTEM.contains(&name.to_lowercase().as_str())).map(
                |(name, tables, bytes)| {
                    let server = user_of(&s, &name, port).map(|x| x.name.clone());
                    Info { name, port, tables, bytes, server }
                },
            )),
            Err(e) => problem = Some(e),
        }
    }
    match problem {
        Some(e) if found.is_empty() => Err(e),
        _ => Ok(found),
    }
}

/// Backs a database up and removes it. Returns the backup file, or None if it did not exist.
pub fn drop_with_backup(app: &App, name: &str, port: u16) -> R<Option<String>> {
    if SYSTEM.contains(&name.to_lowercase().as_str()) {
        return Err("That database belongs to MariaDB itself.".into());
    }
    services::start_database_at(app, port)?;
    let s = app.store.get().on(port);
    let mut conn = database::connect(&s, None)?;
    let all: Vec<String> = conn.query("SHOW DATABASES").map_err(err)?;
    if !all.iter().any(|d| d == name) {
        return Ok(None);
    }
    let file = database::backup(&s, &app.store.dir, name.to_string())?;
    conn.query_drop(format!("DROP DATABASE {}", database::ident(name))).map_err(err)?;
    Ok(Some(file))
}

/// Removes a server's own MariaDB once it holds no databases and nothing is assigned to it.
pub fn retire_instance(app: &App, port: u16) {
    let s = app.store.get();
    if port == s.db_port || s.servers.iter().any(|x| s.db_port_for(x) == port) {
        return;
    }
    let folder = services::db_folder(app, port);
    if !folder.is_dir() {
        return;
    }
    let empty = database::connect(&s.on(port), None)
        .and_then(|mut c| c.query::<String, _>("SHOW DATABASES").map_err(err))
        .is_ok_and(|all| all.iter().all(|d| SYSTEM.contains(&d.to_lowercase().as_str()) || d == "test"));
    if empty && services::stop_database_at(app, port).is_ok() {
        let _ = std::fs::remove_dir_all(folder);
    }
}

/// Manual deletion from the database manager, for databases no listed server uses.
pub fn drop_unused(app: &App, name: String, port: u16) -> R<String> {
    let _job = app.job.lock().unwrap();
    if let Some(server) = user_of(&app.store.get(), &name, port) {
        return Err(format!("{name} is used by {}. Delete that server instead.", server.name));
    }
    let file = drop_with_backup(app, &name, port)?.ok_or("That database no longer exists.")?;
    let mut s = app.store.get();
    let shared = s.db_port;
    s.owned.retain(|o| !(o.db.eq_ignore_ascii_case(&name) && (if o.port == 0 { shared } else { o.port }) == port));
    app.store.set(s)?;
    retire_instance(app, port);
    Ok(format!("Deleted {name}. Backup: {file}"))
}

/// A folder counts as gone only while the folder around it is still there, so an
/// unplugged or unmounted drive never looks like a deleted server.
fn gone(path: &str) -> bool {
    let path = Path::new(path);
    path.parent().is_some_and(Path::is_dir) && matches!(path.try_exists(), Ok(false))
}

/// Removes servers whose folders were deleted outside Dock5, along with the
/// databases Dock5 created for them. Returns what happened, for the interface.
pub fn clean_up(app: &App) -> Vec<String> {
    let Ok(_job) = app.job.try_lock() else { return vec![] };
    let mut s = app.store.get();

    // Remember which databases are Dock5's, including servers made by older versions.
    let mut learned = false;
    for x in s.servers.clone() {
        // Databases of folders the user added are theirs, not Dock5\'s.
        if x.data.is_empty() && x.txadmin && !x.db.is_empty() && !s.owned.iter().any(|o| o.path == x.path) {
            s.owned.push(Owned { db: x.db, path: x.path, port: x.db_port });
            learned = true;
        }
    }
    let lost: Vec<Owned> = s.owned.iter().filter(|o| gone(&o.path)).cloned().collect();
    if lost.is_empty() {
        if learned {
            let _ = app.store.set(s);
        }
        return vec![];
    }

    let mut notes = vec![];
    for o in lost {
        services::stop_key(app, &format!("fx:{}", o.path));
        let active = s.servers.get(s.active).map(|x| x.path.clone());
        s.servers.retain(|x| x.path != o.path);
        s.active = s.servers.iter().position(|x| Some(&x.path) == active.as_ref()).unwrap_or(0);
        let port = if o.port == 0 || s.db_shared { s.db_port } else { o.port };
        let shared = user_of(&s, &o.db, port).is_some() || s.owned.iter().any(|other| other.path != o.path && other.db == o.db && other.port == o.port);
        if !shared {
            match app.store.set(s.clone()).and_then(|()| drop_with_backup(app, &o.db, port)) {
                Ok(Some(file)) => notes.push(format!("{} was deleted, so its database was removed. Backup: {file}", o.path)),
                Ok(None) => {}
                // Keep the record and try again later.
                Err(e) => {
                    notes.push(format!("Could not remove database {}: {e}", o.db));
                    continue;
                }
            }
        }
        s.owned.retain(|x| x.path != o.path);
        if app.store.set(s.clone()).is_ok() {
            retire_instance(app, port);
        }
        let _ = app.users.retain(|u| u.server != o.path);
    }
    let _ = app.store.set(s);
    notes
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_database_from_server_cfg() {
        let uri = "set mysql_connection_string \"mysql://root:p%40ss@127.0.0.1:3307/my_rp?charset=utf8mb4\"";
        assert_eq!(connection_database(uri), Some("my_rp".into()));
        let pairs = "set mysql_connection_string \"user=root;database=es_extended;host=localhost\"";
        assert_eq!(connection_database(pairs), Some("es_extended".into()));
        assert_eq!(connection_database("# set mysql_connection_string \"mysql://a@b/old\""), None);
    }

    #[test]
    fn a_missing_drive_is_not_a_deleted_server() {
        let here = std::env::temp_dir();
        assert!(gone(&here.join("dock5-surely-missing").to_string_lossy()));
        assert!(!gone(&here.to_string_lossy()));
        assert!(!gone(&here.join("no-such-parent/server").to_string_lossy()));
    }
}
