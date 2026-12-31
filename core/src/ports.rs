//! Switching between one database port per server and one shared port. The data
//! is copied over, backed up on the way, and the old copy is kept or removed
//! only after the new one is in place.

use crate::settings::Server;
use crate::{database, err, dbadmin, services, App, R};
use mysql::prelude::Queryable;
use std::fs;
use std::path::Path;

/// server.cfg with the database port of its connection string changed.
pub fn move_port(cfg: &str, from: u16, to: u16) -> String {
    cfg.split_inclusive('\n')
        .map(|line| {
            if line.contains("mysql_connection_string") {
                line.replace(&format!(":{from}/"), &format!(":{to}/")).replace(&format!("port={from}"), &format!("port={to}"))
            } else {
                line.to_string()
            }
        })
        .collect()
}

fn point_config(server: &Server, from: u16, to: u16) -> R<()> {
    let Ok(root) = server.root() else { return Ok(()) };
    let file = root.join("server.cfg");
    let Ok(cfg) = fs::read_to_string(&file) else { return Ok(()) };
    let moved = move_port(&cfg, from, to);
    if moved != cfg {
        fs::write(root.join("server.cfg.bak"), &cfg).map_err(err)?;
        fs::write(file, moved).map_err(err)?;
    }
    Ok(())
}

/// Copies one database from the instance on `from` to the one on `to`.
fn copy(app: &App, db: &str, from: u16, to: u16) -> R<bool> {
    services::start_database_at(app, from)?;
    services::start_database_at(app, to)?;
    let s = app.store.get();
    let names: Vec<String> = database::connect(&s.on(from), None)?.query("SHOW DATABASES").map_err(err)?;
    if !names.iter().any(|d| d == db) {
        return Ok(false);
    }
    let mut target = database::connect(&s.on(to), None)?;
    let existing: Vec<String> = target.query("SHOW DATABASES").map_err(err)?;
    if existing.iter().any(|d| d == db) {
        let tables: Vec<String> = database::connect(&s.on(to), Some(db))?.query("SHOW TABLES").map_err(err)?;
        if !tables.is_empty() {
            return Err(format!("A database called {db} with data already exists on port {to}. Nothing was changed for it."));
        }
    } else {
        database::create_database(&s.on(to), db)?;
    }
    let dump = database::backup(&s.on(from), &app.store.dir, db.to_string())?;
    database::import_file(&s.on(to), db, Path::new(&dump))?;
    Ok(true)
}

pub fn set_shared(app: &App, shared: bool) -> R<()> {
    let _job = app.job.lock().unwrap();
    let s = app.store.get();
    if s.db_shared == shared {
        return Ok(());
    }
    if s.servers.iter().any(|x| app.services.running(&x.key())) {
        return Err("Stop all servers before changing how databases are arranged.".into());
    }
    if !shared {
        // Nothing has its own port yet, so this changes no server until it is moved below.
        let mut next = app.store.get();
        next.servers.iter_mut().for_each(|x| x.db_port = 0);
        next.db_shared = false;
        app.store.set(next)?;
    }
    for i in 0..s.servers.len() {
        let mut now = app.store.get();
        let server = now.servers[i].clone();
        // Folders the user added keep using the database they were set up with.
        if !server.data.is_empty() {
            continue;
        }
        let from = now.db_port_for(&server);
        let to = if shared { now.db_port } else { crate::setup::free_database_port(&now)? };
        if from == to {
            continue;
        }
        let mut moved = vec![];
        for db in dbadmin::databases_of(&server) {
            if copy(app, &db, from, to)? {
                moved.push(db);
            }
        }
        point_config(&server, from, to)?;
        now.servers[i].db_port = if shared { 0 } else { to };
        for o in now.owned.iter_mut().filter(|o| o.path == server.path) {
            o.port = now.servers[i].db_port;
        }
        app.store.set(now.clone())?;
        if shared {
            // Keep the old data folder, out of the way of the database manager.
            services::stop_database_at(app, from)?;
            let old = services::db_folder(app, from);
            let _ = fs::rename(&old, old.with_extension("merged"));
        } else {
            let still_used = now.servers.iter().any(|x| now.db_port_for(x) == from && dbadmin::databases_of(x).iter().any(|d| moved.contains(d)));
            if !still_used {
                let mut conn = database::connect(&now.on(from), None)?;
                for db in &moved {
                    conn.query_drop(format!("DROP DATABASE {}", database::ident(db))).map_err(err)?;
                }
            }
        }
    }
    let mut next = app.store.get();
    next.db_shared = shared;
    app.store.set(next)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn moves_only_the_connection_port() {
        let cfg = "endpoint_add_tcp \"0.0.0.0:3306/\"\nset mysql_connection_string \"mysql://root@127.0.0.1:3306/rp\"\n";
        let out = move_port(cfg, 3306, 33200);
        assert!(out.contains("127.0.0.1:33200/rp") && out.contains("0.0.0.0:3306/"));
    }
}
