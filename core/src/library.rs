//! Every backup Dock5 holds in one place, including those of servers and databases
//! that are gone, so any of them can be loaded without leaving the app.

use crate::settings::Selected;
use crate::{backups, database, err, services, snapshots, App, R};
use mysql::prelude::Queryable;
use serde::Serialize;
use std::fs;
use std::path::PathBuf;

#[derive(Serialize)]
pub struct Entry {
    /// `full` or `database`.
    kind: &'static str,
    file: String,
    at: u64,
    size: u64,
    auto: bool,
    /// The server or database it is of.
    name: String,
    /// Whether a listed server still uses what this is a backup of.
    used: bool,
}

#[derive(Serialize)]
pub struct Library {
    folder: String,
    list: Vec<Entry>,
}

pub fn list(app: &App) -> Library {
    let s = app.store.get();
    let mut list: Vec<Entry> = backups::all(app)
        .into_iter()
        .map(|(db, b)| {
            let name = s.servers.iter().find(|x| !x.db.is_empty() && database::file_name_of(&x.db) == db).map(|x| x.db.clone());
            Entry { kind: "database", file: b.file, at: b.at, size: b.size, auto: b.auto, used: name.is_some(), name: name.unwrap_or(db) }
        })
        .collect();
    list.extend(snapshots::all(app).into_iter().map(|(server, name, b)| Entry {
        kind: "full", file: b.file, at: b.at, size: b.size, auto: b.auto, used: server.is_some(), name,
    }));
    list.sort_by(|a, b| b.at.cmp(&a.at));
    Library { folder: app.store.dir.display().to_string(), list }
}

fn find(app: &App, file: &str) -> R<Entry> {
    list(app).list.into_iter().find(|e| e.file == file).ok_or_else(|| "That backup no longer exists.".into())
}

/// Where a backup is. Only a name from the list, so no other file can be asked for.
pub fn path(app: &App, file: &str) -> R<PathBuf> {
    let folder = if find(app, file)?.kind == "full" { "full-backups" } else { "backups" };
    Ok(app.store.dir.join(folder).join(file))
}

/// Loads a backup, whether or not what it was taken from is still there.
pub fn load(app: &App, file: &str) -> R<String> {
    let entry = find(app, file)?;
    let s = app.store.get();
    if entry.kind == "full" {
        return match snapshots::owner(app, file) {
            Some(server) => {
                let _picked = Selected::new(&server.path);
                snapshots::restore(app, file).map(|()| format!("{} is as it was.", server.name))
            }
            None => snapshots::revive(app, file),
        };
    }

    // The database of a server, or else one beside the selected server's.
    let server = s.servers.iter().find(|x| x.db == entry.name).or_else(|| s.server().ok());
    let port = server.map_or(s.db_port, |x| s.db_port_for(x));
    services::start_database_at(app, port)?;
    let existing: Vec<String> = database::connect(&s.on(port), None)?.query("SHOW DATABASES").map_err(err)?;
    if let Some(db) = existing.iter().find(|d| database::file_name_of(d) == database::file_name_of(&entry.name)) {
        let _job = app.job.lock().unwrap();
        backups::restore_at(app, port, db, file)?;
        return Ok(format!("{db} is as it was."));
    }
    let _job = app.job.lock().unwrap();
    backups::create_from(app, port, &entry.name, file)?;
    Ok(format!("The database {} is back.", entry.name))
}

pub fn delete(app: &App, file: &str) -> R<()> {
    let entry = find(app, file)?;
    // The schedule only tidies what is still in use, so the rest can always go.
    if entry.kind == "database" && entry.auto && entry.used {
        return Err("Automatic backups are removed by the schedule.".into());
    }
    let _job = app.job.lock().unwrap();
    let _full = app.full.lock().unwrap_or_else(|e| e.into_inner());
    fs::remove_file(path(app, file)?).map_err(err)
}

/// Shows the backups in the file explorer of the computer Dock5 runs on.
pub fn open_folder(app: &App) -> R<()> {
    let program = if cfg!(windows) { "explorer.exe" } else { "xdg-open" };
    std::process::Command::new(program).arg(&app.store.dir).spawn().map(|_| ()).map_err(err)
}
