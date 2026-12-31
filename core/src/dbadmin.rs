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

pub fn user_of<'a>(s: &'a Settings, db: &str) -> Option<&'a Server> {
    s.servers.iter().find(|x| databases_of(x).iter().any(|d| d.eq_ignore_ascii_case(db)))
}

#[derive(Serialize)]
pub struct Info {
    name: String,
    tables: u64,
    bytes: u64,
    /// The listed server using it, if any.
    server: Option<String>,
}

pub fn overview(app: &App) -> R<Vec<Info>> {
    let s = app.store.get();
    let rows: Vec<(String, u64, u64)> = database::connect(&s, None)?
        .query(
            "SELECT s.SCHEMA_NAME, COUNT(t.TABLE_NAME), \
             CAST(COALESCE(SUM(t.DATA_LENGTH + t.INDEX_LENGTH), 0) AS UNSIGNED) \
             FROM information_schema.SCHEMATA s \
             LEFT JOIN information_schema.TABLES t ON t.TABLE_SCHEMA = s.SCHEMA_NAME \
             GROUP BY s.SCHEMA_NAME ORDER BY s.SCHEMA_NAME",
        )
        .map_err(err)?;
    Ok(rows
        .into_iter()
        .filter(|(name, ..)| !SYSTEM.contains(&name.to_lowercase().as_str()))
        .map(|(name, tables, bytes)| {
            let server = user_of(&s, &name).map(|x| x.name.clone());
            Info { name, tables, bytes, server }
        })
        .collect())
}

/// Backs a database up and removes it. Returns the backup file, or None if it did not exist.
pub fn drop_with_backup(app: &App, name: &str) -> R<Option<String>> {
    if SYSTEM.contains(&name.to_lowercase().as_str()) {
        return Err("That database belongs to MariaDB itself.".into());
    }
    services::start_database(app)?;
    let mut conn = database::connect(&app.store.get(), None)?;
    let all: Vec<String> = conn.query("SHOW DATABASES").map_err(err)?;
    if !all.iter().any(|d| d == name) {
        return Ok(None);
    }
    let file = database::db_backup(&app.store, name.to_string())?;
    conn.query_drop(format!("DROP DATABASE {}", database::ident(name))).map_err(err)?;
    Ok(Some(file))
}

/// Manual deletion from the database manager, for databases no listed server uses.
pub fn drop_unused(app: &App, name: String) -> R<String> {
    let _job = app.job.lock().unwrap();
    if let Some(server) = user_of(&app.store.get(), &name) {
        return Err(format!("{name} is used by {}. Delete that server instead.", server.name));
    }
    let file = drop_with_backup(app, &name)?.ok_or("That database no longer exists.")?;
    let mut s = app.store.get();
    s.owned.retain(|o| !o.db.eq_ignore_ascii_case(&name));
    app.store.set(s)?;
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
        if x.txadmin && !x.db.is_empty() && !s.owned.iter().any(|o| o.path == x.path) {
            s.owned.push(Owned { db: x.db, path: x.path });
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
        let shared = user_of(&s, &o.db).is_some() || s.owned.iter().any(|other| other.path != o.path && other.db == o.db);
        if !shared {
            match app.store.set(s.clone()).and_then(|()| drop_with_backup(app, &o.db)) {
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
