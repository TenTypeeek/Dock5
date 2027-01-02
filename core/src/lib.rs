//! Everything Dock5 does, independent of how it is shown: desktop window or web panel.

mod access;
mod address;
mod alerts;
mod archive;
mod backups;
mod bridge;
mod builds;
mod changes;
mod config;
mod database;
mod dbadmin;
mod download;
mod library;
mod explorer;
mod files;
mod manage;
#[cfg(windows)]
mod job;
mod mcp;
mod mode;
mod perf;
mod pickers;
mod presence;
mod ports;
mod profile;
mod push;
mod services;
mod settings;
mod snapshots;
mod shield;
mod setup;
mod tebex;
mod terminate;
mod sftp;
mod txadmin;
mod updates;
mod users;
mod watch;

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
    pub(crate) mcp: Mutex<Option<mcp::Running>>,
    /// Held while a database is starting, so no instance is ever started twice.
    pub(crate) db_starting: Mutex<()>,
    pub(crate) monitor: Mutex<perf::Monitor>,
    /// Held during downloads and setup, which share one scratch folder.
    pub(crate) job: Mutex<()>,
    /// Held while the change history is read or added to.
    pub(crate) history: Mutex<()>,
    /// When a failed backup was last reported.
    pub(crate) backup_alert: Mutex<u64>,
    /// Held while a full backup is made, restored or deleted.
    pub(crate) full: Mutex<snapshots::Failed>,
    /// The server whose folders are being restored, which must not be started.
    pub(crate) restoring: Mutex<Option<String>>,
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
            mcp: Mutex::new(None),
            db_starting: Mutex::new(()),
            monitor: Default::default(),
            job: Mutex::new(()),
            history: Mutex::new(()),
            backup_alert: Mutex::new(0),
            full: Default::default(),
            restoring: Mutex::new(None),
        };
        let _ = setup::adopt_txadmin(&app);
        // People with accounts expect to connect without anyone opening the panel first.
        if !app.users.is_empty() {
            let _ = files::ensure(&app);
        }
        Ok(app)
    }

    /// The single entry point both interfaces call. Blocks until the command is done.
    pub fn invoke(&self, cmd: &str, a: Value) -> R<Value> {
        let change = changes::describe(self, cmd, &a);
        let result = self.run(cmd, a);
        if let (Ok(_), Some(change)) = (&result, change) {
            changes::record(self, change);
        }
        // Sent after failures too, so the progress bar never stays behind.
        if matches!(cmd, "install_mariadb" | "install_fxserver" | "create_server" | "fivem_mcp_install" | "server_save" | "update_artifacts" | "update_txadmin" | "set_dev" | "db_restore" | "full_backup" | "full_restore" | "push_apply" | "push_undo" | "library_load" | "delete_server" | "clear_cache" | "fx_terminate") {
            (self.emit)("progress", Value::String("Done".into()));
        }
        result
    }

    /// A database backup's place on disk, for the web panel to send to the browser.
    pub fn backup_path(&self, db: &str, file: &str) -> R<std::path::PathBuf> {
        backups::path(self, db, file)
    }

    /// Any backup's place on disk, for the web panel to send to the browser.
    pub fn library_path(&self, file: &str) -> R<std::path::PathBuf> {
        library::path(self, file)
    }

    /// Like `invoke`, for a caller that says which server it means.
    pub fn invoke_for(&self, server: &str, cmd: &str, a: Value) -> R<Value> {
        // These do not act on the selected server, so a stale choice must not block them.
        const ANY: &[&str] = &[
            "platform", "get_settings", "save_settings", "overview", "performance", "clean_up", "changes", "servers_dir", "server_folders",
            "address", "fx_builds", "browse", "create_server", "add_server", "delete_server", "server_save", "db_overview", "db_drop",
            "db_set_shared", "mcp_info", "install_mariadb", "install_fxserver", "updates_check", "update_artifacts", "update_txadmin", "test_webhook", "dock5_info", "system_update", "db_backups", "db_backup_delete", "library_list", "library_load", "library_delete", "library_folder",
        ];
        // Everything else is refused rather than run on some other server.
        if !ANY.contains(&cmd) && !self.store.get().servers.iter().any(|s| s.path == server) {
            return Err("That server is no longer on the list. Choose another one.".into());
        }
        let _picked = settings::Selected::new(server);
        self.invoke(cmd, a)
    }

    /// Starts or stops the AI endpoint to match the settings. Call it once after
    /// creating the app, and again whenever the settings change.
    pub fn sync_mcp(self: &Arc<Self>) -> R<()> {
        let s = self.store.get();
        let mut running = self.mcp.lock().unwrap();
        if !s.mcp_enabled {
            *running = None;
        } else if running.as_ref().is_none_or(|r| r.port != s.mcp_port) {
            *running = None;
            let token = mcp::secret(&self.store.dir, "mcp_token")?;
            *running = Some(mcp::start(Arc::downgrade(self), token, s.mcp_port)?);
        }
        Ok(())
    }

    /// Starts the servers marked to start with Dock5, without holding up the app.
    pub fn autostart(self: &Arc<Self>) {
        let app = self.clone();
        std::thread::spawn(move || {
            for server in app.store.get().servers.iter().filter(|s| s.autostart) {
                if let Err(e) = services::fx_start_for(&app, server) {
                    (app.emit)("progress", Value::String(format!("Could not start {}: {e}", server.name)));
                    std::thread::sleep(std::time::Duration::from_secs(5));
                    (app.emit)("progress", Value::String("Done".into()));
                }
            }
        });
    }

    fn run(&self, cmd: &str, a: Value) -> R<Value> {
        let store = &self.store;
        match cmd {
            "platform" => out(std::env::consts::OS),
            "get_settings" => out(store.get()),
            "save_settings" => {
                let mut next: settings::Settings = arg(&a, "settings")?;
                next.public_address = next.public_address.trim().to_string();
                if !address::valid(&next.public_address) {
                    return Err("Enter just an IP address or domain, without http:// or a port.".into());
                }
                if !alerts::valid(&next.webhook) {
                    return Err("Paste a Discord webhook address, which starts with https://discord.com/api/webhooks/".into());
                }
                next.owned = store.get().owned;
                next.db_shared = store.get().db_shared;
                store.set(next)?;
                // Accounts of servers that left the list go with them.
                let listed = store.get().servers;
                self.users.retain(|u| listed.iter().any(|s| s.path == u.server))?;
                out(())
            }
            "db_overview" => out(dbadmin::overview(self)?),
            "db_drop" => out(dbadmin::drop_unused(self, arg(&a, "name")?, arg(&a, "port")?)?),
            "db_set_shared" => out(ports::set_shared(self, arg(&a, "shared")?)?),
            "clean_up" => out(dbadmin::clean_up(self)),
            "overview" => out(profile::all(self)),
            "upload_logo" => out(profile::upload_logo(self, &arg::<String>(&a, "data")?)?),
            "rotate_ports" => out(config::rotate_ports(self)?),
            "server_save" => out(config::save(self, &arg::<String>(&a, "path")?, arg(&a, "changes")?)?),
            "updates_check" => out(updates::check(self)),
            "update_artifacts" => out(updates::artifacts(self, arg(&a, "build")?)?),
            "update_txadmin" => out(updates::txadmin(self)?),
            "test_webhook" => out(alerts::post(&arg::<String>(&a, "url")?, "Dock5 can reach this channel.")?),
            "dock5_info" => out(updates::dock5()),
            "system_update" => out(updates::request_update(self, arg::<Option<bool>>(&a, "prerelease")?.unwrap_or(false))?),
            "db_backups" => out(backups::list(self, &arg::<String>(&a, "db")?)),
            "db_backup_delete" => out(backups::delete(self, &arg::<String>(&a, "db")?, &arg::<String>(&a, "file")?)?),
            "db_restore" => out(backups::restore(self, &arg::<String>(&a, "db")?, &arg::<String>(&a, "file")?)?),
            "full_backups" => out(snapshots::list(self)?),
            "full_backup" => out(snapshots::create(self)?),
            "full_restore" => out(snapshots::restore(self, &arg::<String>(&a, "file")?)?),
            "full_delete" => out(snapshots::delete(self, &arg::<String>(&a, "file")?)?),
            "push_compare" => out(push::compare(self, &arg::<String>(&a, "target")?)?),
            "push_apply" => out(push::apply(self, &arg::<String>(&a, "target")?, arg(&a, "request")?)?),
            "push_undo" => out(push::undo(self, &arg::<String>(&a, "target")?, arg(&a, "restart")?)?),
            "push_ignore" => out(push::ignore(self, &arg::<String>(&a, "target")?, &arg::<String>(&a, "path")?, arg(&a, "on")?)?),
            "fx_terminate" => {
                let server = store.get().server()?.clone();
                out(terminate::terminate(self, &server)?)
            }
            "clear_cache" => {
                let server = store.get().server()?.clone();
                out(watch::clear_cache(self, &server)?)
            }
            "fx_builds" => out(builds::list(self)?),
            "add_server" => out(setup::add_server(self, arg(&a, "folder")?)?),
            "fm_list" => out(explorer::list(store, &arg::<String>(&a, "path")?)?),
            "fm_sizes" => out(explorer::sizes(store, &arg::<String>(&a, "path")?)?),
            "fm_read" => out(explorer::read(store, &arg::<String>(&a, "path")?)?),
            "fm_write" => out(explorer::write(store, &arg::<String>(&a, "path")?, &arg::<String>(&a, "text")?)?),
            "fm_create" => out(explorer::create(store, &arg::<String>(&a, "path")?, arg(&a, "dir")?)?),
            "fm_rename" => out(explorer::rename(store, &arg::<String>(&a, "from")?, &arg::<String>(&a, "to")?)?),
            "fm_delete" => out(explorer::delete(store, &arg::<String>(&a, "path")?)?),
            "fm_upload" => out(explorer::upload(store, &arg::<String>(&a, "path")?, &arg::<String>(&a, "data")?)?),
            "fm_download" => out(explorer::download(store, &arg::<String>(&a, "path")?)?),
            "fm_search" => out(explorer::search(store, &arg::<String>(&a, "text")?)?),
            "fm_zip" => out(archive::zip(store, &arg::<String>(&a, "path")?)?),
            "fm_unzip" => out(archive::unzip(store, &arg::<String>(&a, "path")?)?),
            "fm_import" => out(database::import_file(&store.get().active_db(), &arg::<String>(&a, "db")?, &explorer::sql_file(store, &arg::<String>(&a, "path")?)?)?),
            "mcp_info" => out(serde_json::json!({
                "token": mcp::secret(&store.dir, "mcp_token")?,
                "running": self.mcp.lock().unwrap().is_some(),
            })),
            "fivem_mcp_state" => out(bridge::state(self)),
            "fivem_mcp_install" => out(bridge::install(self, arg(&a, "licenses")?)?),
            "address" => out(address::get(&store.get())),
            "sftp_info" => out(files::info(self)),
            "sftp_add" => out(files::add(self, arg(&a, "grants")?, arg(&a, "write")?)?),
            "sftp_reset" => out(self.users.reset(&arg::<String>(&a, "name")?)?),
            "sftp_remove" => out(files::remove(self, &arg::<String>(&a, "name")?)?),
            "sftp_login" => out(files::login(self)?),
            "winscp_open" => out(files::winscp(self)?),
            "status" => out(services::status(self)),
            "changes" => out(changes::list(self)),
            "ports_state" => {
                let s = store.get();
                let server = s.server()?;
                out(serde_json::json!({ "game": services::port_open(server.port), "txadmin": services::port_open(server.txa_port) }))
            }
            "set_dev" => out(mode::set(self, arg(&a, "dev")?)?),
            "tebex_purchases" => out(tebex::purchases(self)?),
            "tebex_edit" => out(tebex::edit(self, arg(&a, "key")?, arg(&a, "give")?)?),
            "tebex_state" => out(tebex::state(self)?),
            "tebex_secret" => out(tebex::set_secret(self, &arg::<String>(&a, "secret")?)?),
            "tebex_save" => out(tebex::save(self, arg(&a, "rewards")?)?),
            "known_players" => out(pickers::known_players(self)?),
            "browse" => out(pickers::browse(&arg::<String>(&a, "path")?)?),
            "logs" => {
                let mut service: String = arg(&a, "service")?;
                if service == "database" {
                    service = services::db_key(store.get().active_db().db_port);
                }
                out(services::logs(self, &service))
            }
            "db_start" => out(services::start_database(self)?),
            "db_stop" => out(services::stop_database(self)?),
            "fx_start" => out(services::fx_start(self)?),
            "fx_stop" => out(services::fx_stop(self)),
            "db_list" => out(database::db_list(store)?),
            "db_create" => out(database::db_create(store, arg(&a, "name")?)?),
            "db_rename" => out(dbadmin::rename(self, arg(&a, "from")?, arg(&a, "to")?)?),
            "db_tables" => out(database::db_tables(store, arg(&a, "db")?)?),
            "db_rows" => out(database::db_rows(store, arg(&a, "db")?, arg(&a, "table")?, arg(&a, "page")?, arg::<Option<database::View>>(&a, "view")?.unwrap_or_default())?),
            "db_update" => out(database::db_update(store, arg(&a, "db")?, arg(&a, "table")?, arg(&a, "key")?, arg(&a, "set")?)?),
            "db_delete" => out(database::db_delete(store, arg(&a, "db")?, arg(&a, "table")?, arg(&a, "key")?)?),
            "db_query" => out(database::db_query(store, arg(&a, "db")?, arg(&a, "sql")?)?),
            "db_import" => out(database::db_import(store, arg(&a, "db")?, arg(&a, "file")?)?),
            "db_import_text" => out(database::db_import_text(store, arg(&a, "db")?, arg(&a, "sql")?)?),
            "db_backup" => out(database::db_backup(store, arg(&a, "db")?)?),
            "install_mariadb" => out(setup::install_mariadb(self)?),
            "install_fxserver" => out(setup::install_fxserver(self)?),
            "create_server" => out(setup::create_server(self, arg(&a, "name")?, arg::<Option<bool>>(&a, "dev")?.unwrap_or(false))?),
            "open_txadmin" => out(txadmin::open(self)?),
            "txadmin_setup" => out(txadmin::setup(self)?),
            "servers_dir" => out(&self.servers_dir),
            "performance" => out(perf::snapshot(self)),
            "server_folders" => out(manage::servers(self)),
            "delete_server" => out(manage::delete(self, arg(&a, "path")?, arg::<Option<bool>>(&a, "keep")?.unwrap_or(false))?),
            "library_list" => out(library::list(self)),
            "library_load" => out(library::load(self, &arg::<String>(&a, "file")?)?),
            "library_delete" => out(library::delete(self, &arg::<String>(&a, "file")?)?),
            "library_folder" => out(library::open_folder(self)?),
            _ => Err(format!("Unknown command '{cmd}'.")),
        }
    }

    /// The servers running now, so they can be started again after a restart of Dock5.
    pub fn running_servers(&self) -> Vec<String> {
        self.store.get().servers.into_iter().filter(|s| self.services.running(&s.key())).map(|s| s.path).collect()
    }

    /// Starts these servers, if they are still listed.
    pub fn resume(self: &Arc<Self>, paths: Vec<String>) {
        let app = self.clone();
        std::thread::spawn(move || {
            for server in app.store.get().servers.iter().filter(|s| paths.contains(&s.path)) {
                if let Err(e) = services::fx_start_for(&app, server) {
                    eprintln!("Could not start {} again: {e}", server.name);
                }
            }
        });
    }

    /// Stops whatever this process started.
    pub fn shutdown(&self) {
        *self.sftp.lock().unwrap() = None;
        *self.mcp.lock().unwrap() = None;
        services::fx_stop_all(self);
        services::stop_all_databases(self);
    }

}
