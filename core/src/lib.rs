//! Everything Dock5 does, independent of how it is shown: desktop window or web panel.

mod access;
mod database;
mod dbadmin;
mod download;
mod files;
mod manage;
mod perf;
mod resources;
mod services;
mod settings;
mod setup;
mod sftp;
mod txadmin;
mod users;

use serde::de::DeserializeOwned;
use serde_json::Value;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

pub type R<T> = Result<T, String>;

/// Sends a live event ("log" or "progress") to the interface.
pub type Emit = Arc<dyn Fn(&str, Value) + Send + Sync>;

/// Turns any error into the plain string the interface shows.
pub fn err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

/// `servers` next to the program, like an installed app; `DOCK5_SERVERS` overrides it.
/// Builds inside a Cargo `target` folder use the data folder, which `cargo clean` leaves alone.
fn servers_dir(data: &std::path::Path) -> PathBuf {
    if let Some(dir) = std::env::var_os("DOCK5_SERVERS") {
        return dir.into();
    }
    std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(PathBuf::from))
        .filter(|dir| !dir.components().any(|c| c.as_os_str() == "target"))
        .map(|dir| dir.join("servers"))
        .filter(|dir| std::fs::create_dir_all(dir).is_ok())
        .unwrap_or_else(|| data.join("servers"))
}

pub struct App {
    pub(crate) store: settings::Store,
    pub(crate) services: services::Services,
    pub(crate) emit: Emit,
    /// Where new servers are created.
    pub(crate) servers_dir: PathBuf,
    pub(crate) users: Arc<users::Users>,
    pub(crate) sftp: Mutex<Option<sftp::Running>>,
    pub(crate) monitor: Mutex<perf::Monitor>,
    /// Held during downloads and setup, which share one scratch folder.
    pub(crate) job: Mutex<()>,
}

fn arg<T: DeserializeOwned>(args: &Value, name: &str) -> R<T> {
    serde_json::from_value(args.get(name).cloned().unwrap_or(Value::Null))
        .map_err(|e| format!("Bad argument '{name}': {e}"))
}

fn out<T: serde::Serialize>(value: T) -> R<Value> {
    serde_json::to_value(value).map_err(err)
}

impl App {
    pub fn new(dir: PathBuf, emit: Emit) -> std::io::Result<App> {
        std::fs::create_dir_all(&dir)?;
        let servers_dir = servers_dir(&dir);
        let users = Arc::new(users::Users::load(dir.join("sftp_users.json")));
        let app = App {
            store: settings::Store::load(dir),
            services: Default::default(),
            emit,
            servers_dir,
            users,
            sftp: Mutex::new(None),
            monitor: Default::default(),
            job: Mutex::new(()),
        };
        // People with accounts expect to connect without anyone opening the panel first.
        if !app.users.is_empty() {
            let _ = files::ensure(&app);
        }
        Ok(app)
    }

    /// The single entry point both interfaces call. Blocks until the command is done.
    pub fn invoke(&self, cmd: &str, a: Value) -> R<Value> {
        let result = self.run(cmd, a);
        // Sent after failures too, so the progress bar never stays behind.
        if matches!(cmd, "install_mariadb" | "install_fxserver" | "create_server") {
            (self.emit)("progress", Value::String("Done".into()));
        }
        result
    }

    fn run(&self, cmd: &str, a: Value) -> R<Value> {
        let store = &self.store;
        match cmd {
            "platform" => out(std::env::consts::OS),
            "get_settings" => out(store.get()),
            "save_settings" => {
                let mut next: settings::Settings = arg(&a, "settings")?;
                next.owned = store.get().owned;
                store.set(next)?;
                // Accounts of servers that left the list go with them.
                let listed = store.get().servers;
                self.users.retain(|u| listed.iter().any(|s| s.path == u.server))?;
                out(())
            }
            "db_overview" => out(dbadmin::overview(self)?),
            "db_drop" => out(dbadmin::drop_unused(self, arg(&a, "name")?)?),
            "clean_up" => out(dbadmin::clean_up(self)),
            "sftp_info" => out(files::info(self)),
            "sftp_add" => out(files::add(self, arg(&a, "grants")?, arg(&a, "write")?)?),
            "sftp_reset" => out(self.users.reset(&arg::<String>(&a, "name")?)?),
            "sftp_remove" => out(files::remove(self, &arg::<String>(&a, "name")?)?),
            "sftp_login" => out(files::login(self)?),
            "winscp_open" => out(files::winscp(self)?),
            "status" => out(services::status(self)),
            "logs" => out(services::logs(self, &arg::<String>(&a, "service")?)),
            "db_start" => out(services::start_database(self)?),
            "db_stop" => out(services::stop_database(self)?),
            "fx_start" => out(services::fx_start(self)?),
            "fx_stop" => out(services::fx_stop(self)),
            "fx_command" => out(services::fx_command(self, &arg::<String>(&a, "command")?)?),
            "db_list" => out(database::db_list(store)?),
            "db_create" => out(database::db_create(store, arg(&a, "name")?)?),
            "db_tables" => out(database::db_tables(store, arg(&a, "db")?)?),
            "db_rows" => out(database::db_rows(store, arg(&a, "db")?, arg(&a, "table")?, arg(&a, "page")?)?),
            "db_update" => out(database::db_update(
                store,
                arg(&a, "db")?,
                arg(&a, "table")?,
                arg(&a, "key")?,
                arg(&a, "column")?,
                arg(&a, "value")?,
            )?),
            "db_delete" => out(database::db_delete(store, arg(&a, "db")?, arg(&a, "table")?, arg(&a, "key")?)?),
            "db_query" => out(database::db_query(store, arg(&a, "db")?, arg(&a, "sql")?)?),
            "db_import" => out(database::db_import(store, arg(&a, "db")?, arg(&a, "file")?)?),
            "db_import_text" => out(database::db_import_text(store, arg(&a, "db")?, arg(&a, "sql")?)?),
            "db_backup" => out(database::db_backup(store, arg(&a, "db")?)?),
            "res_list" => out(resources::res_list(store)?),
            "res_toggle" => out(resources::res_toggle(store, arg(&a, "name")?, arg(&a, "enabled")?)?),
            "res_create" => out(resources::res_create(store, arg(&a, "name")?, arg(&a, "template")?)?),
            "install_mariadb" => out(setup::install_mariadb(self)?),
            "install_fxserver" => out(setup::install_fxserver(self)?),
            "create_server" => out(setup::create_server(self, arg(&a, "name")?)?),
            "open_txadmin" => out(txadmin::open(self)?),
            "txadmin_setup" => out(txadmin::setup(self)?),
            "servers_dir" => out(&self.servers_dir),
            "performance" => out(perf::snapshot(self)),
            "server_folders" => out(manage::servers(self)),
            "delete_server" => out(manage::delete(self, arg(&a, "path")?)?),
            _ => Err(format!("Unknown command '{cmd}'.")),
        }
    }

    /// Stops whatever this process started.
    pub fn shutdown(&self) {
        *self.sftp.lock().unwrap() = None;
        services::fx_stop_all(self);
        if self.services.running("database") {
            let _ = services::stop_database(self);
        }
    }

}
