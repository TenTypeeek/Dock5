//! Database backups: the list, restoring one, and making them on a schedule.

use crate::{alerts, database, err, services, App, R};
use serde::Serialize;
use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Serialize, Debug)]
pub struct Backup {
    file: String,
    at: u64,
    size: u64,
    /// Made by the schedule; only these are ever removed again.
    auto: bool,
}

/// `<database>-<seconds>[-auto].sql`
fn parse(name: &str) -> Option<(&str, u64, bool)> {
    let stem = name.strip_suffix(".sql")?;
    let (stem, auto) = stem.strip_suffix("-auto").map_or((stem, false), |s| (s, true));
    let (db, at) = stem.rsplit_once('-')?;
    Some((db, at.parse().ok()?, auto))
}

/// A database's backups, newest first.
pub fn list(app: &App, db: &str) -> Vec<Backup> {
    let wanted = database::file_name_of(db);
    let mut found: Vec<Backup> = fs::read_dir(app.store.dir.join("backups"))
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let file = e.file_name().into_string().ok()?;
            let (of, at, auto) = parse(&file)?;
            (of == wanted).then(|| Backup { at, auto, size: e.metadata().map_or(0, |m| m.len()), file })
        })
        .collect();
    found.sort_by(|a, b| b.at.cmp(&a.at));
    found
}

/// Where a backup is. Only a name from the list, so no other file can be asked for.
pub fn path(app: &App, db: &str, file: &str) -> R<PathBuf> {
    if !list(app, db).iter().any(|b| b.file == file) {
        return Err("That backup no longer exists.".into());
    }
    Ok(app.store.dir.join("backups").join(file))
}

/// Removes a manual backup. Automatic ones are left to the schedule.
pub fn delete(app: &App, db: &str, file: &str) -> R<()> {
    let _job = app.job.lock().unwrap();
    if parse(file).is_some_and(|(_, _, auto)| auto) {
        return Err("Automatic backups are removed by the schedule.".into());
    }
    fs::remove_file(path(app, db, file)?).map_err(err)
}

/// Puts a backup back, after saving what is there now.
pub fn restore(app: &App, db: &str, file: &str) -> R<()> {
    let _job = app.job.lock().unwrap();
    let from = path(app, db, file)?;
    let settings = app.store.get().active_db();
    database::backup(&settings, &app.store.dir, db.to_string())?;
    database::import_file(&settings, db, &from)
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |d| d.as_secs())
}

/// Backs up every server's database that is due, then drops the oldest automatic copies.
pub fn run_due(app: &App) {
    let s = app.store.get();
    if s.backup_hours == 0 {
        return;
    }
    let Ok(_job) = app.job.try_lock() else { return };
    let due = now().saturating_sub(u64::from(s.backup_hours) * 3600);
    let mut done = std::collections::HashSet::new();
    for server in s.servers.iter().filter(|x| !x.db.is_empty()) {
        let port = s.db_port_for(server);
        if !done.insert((port, server.db.clone())) || list(app, &server.db).iter().any(|b| b.auto && b.at > due) {
            continue;
        }
        if let Err(e) = back_up(app, port, &server.db) {
            // Retried every minute, so the alert is sent at most once an hour.
            let mut told = app.backup_alert.lock().unwrap();
            if now().saturating_sub(*told) > 3600 {
                *told = now();
                alerts::send(app, format!("Backup of the database {} failed: {e}", server.db));
            }
            continue;
        }
        let keep = s.backup_keep.max(1) as usize;
        for old in list(app, &server.db).into_iter().filter(|b| b.auto).skip(keep) {
            let _ = fs::remove_file(app.store.dir.join("backups").join(old.file));
        }
    }
}

fn back_up(app: &App, port: u16, db: &str) -> R<()> {
    services::start_database_at(app, port)?;
    let file = database::backup(&app.store.get().on(port), &app.store.dir, db.to_string())?;
    let marked = format!("{}-auto.sql", file.trim_end_matches(".sql"));
    fs::rename(file, marked).map_err(err)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_backup_names() {
        assert_eq!(parse("my_rp-1700000000.sql"), Some(("my_rp", 1_700_000_000, false)));
        assert_eq!(parse("my_rp-1700000000-auto.sql"), Some(("my_rp", 1_700_000_000, true)));
        assert_eq!(parse("notes.sql"), None);
        assert_eq!(parse("my_rp-1700000000.txt"), None);
    }
}
