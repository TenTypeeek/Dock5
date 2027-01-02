use crate::{err, R};
use serde::{Deserialize, Serialize};
use std::cell::RefCell;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// A database Dock5 created, and the server folder it was created for.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Owned {
    pub db: String,
    pub path: String,
    #[serde(default)]
    pub port: u16,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default)]
pub struct Server {
    pub name: String,
    /// txAdmin servers: the folder holding txAdmin's data. Otherwise: the folder with server.cfg.
    pub path: String,
    pub db: String,
    pub txadmin: bool,
    pub port: u16,
    pub txa_port: u16,
    /// For a folder added by the user: where its server.cfg is. Empty for servers Dock5 made.
    pub data: String,
    /// This server's own database port. 0 means it uses the shared one.
    pub db_port: u16,
    /// FXServer version. Empty means the one chosen in Dock5's settings.
    pub build: String,
    /// Highest sv_maxClients txAdmin will allow. 0 means no limit from Dock5.
    pub max_slots: u16,
    /// A development server, held to 10 slots.
    pub dev: bool,
    /// The slots to go back to when it stops being one.
    pub live_slots: u16,
    /// Start with Dock5.
    pub autostart: bool,
    /// Start again when it stops without having been told to.
    pub restart_on_crash: bool,
    /// Files and folders under `resources` that a push never touches on this server.
    pub never_push: Vec<String>,
    /// The Discord status players show while on this server.
    pub presence: Presence,
    /// Time zone txAdmin runs in, such as Europe/Prague. Empty means the machine's.
    pub timezone: String,
    /// Hour of the day to clear the cache, in the machine's time.
    pub cache_hour: Option<u8>,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
#[serde(default)]
pub struct Presence {
    /// On unless turned off.
    pub off: bool,
    pub text: String,
    /// The user's own Discord application, needed for a picture.
    pub app_id: String,
    pub image: String,
    pub button: String,
    pub link: String,
}

impl Server {
    /// Key of this server's process and log.
    pub fn key(&self) -> String {
        format!("fx:{}", self.path)
    }

    /// The folder with server.cfg and resources. txAdmin records where it deployed to.
    pub fn root(&self) -> R<PathBuf> {
        let base = PathBuf::from(&self.path);
        let recorded = std::fs::read_to_string(base.join("default").join("config.json"))
            .ok()
            .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
            .and_then(|c| c["server"]["dataPath"].as_str().map(PathBuf::from));
        recorded
            .into_iter()
            .chain((!self.data.is_empty()).then(|| PathBuf::from(&self.data)))
            .chain(std::fs::read_dir(&base).into_iter().flatten().flatten().map(|e| e.path()))
            .find(|p| p.join("server.cfg").is_file())
            .ok_or_else(|| "This server is not set up yet. Finish the setup in txAdmin first.".into())
    }
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(default)]
pub struct Settings {
    pub servers: Vec<Server>,
    pub active: usize,
    /// Folder holding mariadbd.exe (or mysqld.exe). Empty means auto-detect.
    pub mariadb_bin: String,
    pub db_port: u16,
    pub db_password: String,
    /// Full path to FXServer.exe.
    pub fxserver: String,
    pub sftp_port: u16,
    /// Whether other computers may connect to SFTP.
    pub sftp_public: bool,
    pub owned: Vec<Owned>,
    pub mcp_enabled: bool,
    /// Whether the AI may change things, not only read them.
    pub mcp_write: bool,
    pub mcp_port: u16,
    /// One database port for every server, instead of one each.
    pub db_shared: bool,
    /// Address players connect to. Empty means the detected one.
    pub public_address: String,
    /// Discord webhook for alerts.
    pub webhook: String,
    /// Hours between automatic database backups; 0 turns them off.
    pub backup_hours: u32,
    /// Automatic backups kept for each database.
    pub backup_keep: u32,
    /// Hours between automatic full backups; 0 turns them off.
    pub full_backup_hours: u32,
    /// Automatic full backups kept for each server.
    pub full_backup_keep: u32,
    /// Install newer Dock5 releases when nothing is happening.
    pub auto_update: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            servers: vec![],
            active: 0,
            mariadb_bin: String::new(),
            // On Linux the system MariaDB service already holds 3306.
            db_port: if cfg!(windows) { 3306 } else { 3307 },
            db_password: String::new(),
            fxserver: String::new(),
            sftp_port: 2022,
            sftp_public: false,
            owned: vec![],
            mcp_enabled: false,
            mcp_write: false,
            mcp_port: 4510,
            db_shared: false,
            public_address: String::new(),
            webhook: String::new(),
            backup_hours: 0,
            backup_keep: 7,
            full_backup_hours: 0,
            full_backup_keep: 3,
            auto_update: true,
        }
    }
}

impl Settings {
    pub fn db_port_for(&self, server: &Server) -> u16 {
        if self.db_shared || server.db_port == 0 {
            self.db_port
        } else {
            server.db_port
        }
    }

    /// The same settings, talking to the database on `port`.
    pub fn on(&self, port: u16) -> Settings {
        Settings { db_port: port, ..self.clone() }
    }

    /// Settings for the selected server's database.
    pub fn active_db(&self) -> Settings {
        self.on(self.server().map_or(self.db_port, |x| self.db_port_for(x)))
    }

    /// Ports already spoken for, so new ones never collide.
    pub fn claimed_ports(&self) -> Vec<u16> {
        let mut ports = vec![self.db_port, self.sftp_port, self.mcp_port, 4500];
        ports.extend(self.servers.iter().flat_map(|x| [x.port, x.txa_port, x.db_port]));
        ports.extend(self.owned.iter().map(|o| o.port));
        ports
    }

    pub fn server(&self) -> R<&Server> {
        self.servers
            .get(self.active)
            .ok_or_else(|| "No server selected. Add one in Settings or create one under New server.".into())
    }
}

thread_local! {
    /// The server the request on this thread is about, when it says so.
    static SELECTED: RefCell<Option<String>> = const { RefCell::new(None) };
}

/// Makes `path` the selected server for this thread until dropped. Each browser
/// tab picks its own server this way; the saved choice stays as it was.
pub struct Selected(());

impl Selected {
    pub fn new(path: &str) -> Selected {
        SELECTED.with(|s| *s.borrow_mut() = Some(path.to_string()));
        Selected(())
    }

    fn index(settings: &Settings) -> Option<usize> {
        SELECTED.with(|s| s.borrow().as_ref().and_then(|path| settings.servers.iter().position(|x| &x.path == path)))
    }

    fn active() -> bool {
        SELECTED.with(|s| s.borrow().is_some())
    }
}

impl Drop for Selected {
    fn drop(&mut self) {
        SELECTED.with(|s| *s.borrow_mut() = None);
    }
}

pub struct Store {
    pub dir: PathBuf,
    data: Mutex<Settings>,
}

impl Store {
    pub fn load(dir: PathBuf) -> Self {
        let file = dir.join("settings.json");
        let data = match std::fs::read_to_string(&file) {
            Ok(text) => serde_json::from_str(&text).unwrap_or_else(|_| {
                // Keep the unreadable file so nothing is lost when defaults are saved.
                let _ = std::fs::rename(&file, dir.join("settings.broken.json"));
                Settings::default()
            }),
            Err(_) => Settings::default(),
        };
        Store { dir, data: Mutex::new(data) }
    }

    /// A copy with another server selected, so a request can work on it without
    /// changing what the user is looking at. It is never saved.
    pub fn for_server(&self, server: &Server) -> Store {
        let mut s = self.get();
        s.active = s.servers.iter().position(|x| x.path == server.path).unwrap_or(s.active);
        Store { dir: self.dir.clone(), data: Mutex::new(s) }
    }

    pub fn get(&self) -> Settings {
        let mut s = self.data.lock().unwrap().clone();
        if s.mariadb_bin.is_empty() {
            s.mariadb_bin = detect_mariadb(&self.dir).unwrap_or_default();
        }
        if let Some(index) = Selected::index(&s) {
            s.active = index;
        }
        s
    }

    pub fn set(&self, mut s: Settings) -> R<()> {
        // One request's selection must not become everyone's.
        if Selected::active() {
            let data = self.data.lock().unwrap();
            let kept = data.servers.get(data.active).map(|x| x.path.clone());
            s.active = s.servers.iter().position(|x| Some(&x.path) == kept.as_ref()).unwrap_or(0);
        }
        let text = serde_json::to_string_pretty(&s).map_err(err)?;
        std::fs::write(self.dir.join("settings.json"), text).map_err(err)?;
        *self.data.lock().unwrap() = s;
        Ok(())
    }
}

/// Looks for a database server: Dock5's own download, installed MariaDB, then XAMPP.
#[cfg(windows)]
fn detect_mariadb(dir: &Path) -> Option<String> {
    let mut found = vec![];
    for root in [dir.join("mariadb"), PathBuf::from(r"C:\Program Files")] {
        let mut here: Vec<PathBuf> = std::fs::read_dir(root)
            .into_iter()
            .flatten()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().to_lowercase().starts_with("mariadb"))
            .map(|e| e.path().join("bin"))
            .collect();
        here.sort();
        here.reverse();
        found.extend(here);
    }
    found.push(PathBuf::from(r"C:\xampp\mysql\bin"));
    found
        .into_iter()
        .find(|b| b.join("mariadbd.exe").exists() || b.join("mysqld.exe").exists())
        .map(|b| b.to_string_lossy().into_owned())
}

/// The distribution's MariaDB package puts the server in sbin and its tools in bin.
#[cfg(unix)]
fn detect_mariadb(_dir: &Path) -> Option<String> {
    Path::new("/usr/sbin/mariadbd").exists().then(|| "/usr/bin".into())
}

#[cfg(test)]
mod selection_tests {
    use super::*;

    #[test]
    fn one_request_can_pick_a_server_without_changing_the_saved_choice() {
        let dir = std::env::temp_dir().join(format!("dock5-selection-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let store = Store::load(dir.clone());
        let server = |path: &str| Server { path: path.into(), ..Server::default() };
        store.set(Settings { servers: vec![server("a"), server("b"), server("c")], active: 0, ..Settings::default() }).unwrap();
        {
            let _picked = Selected::new("c");
            let mut s = store.get();
            assert_eq!(s.server().unwrap().path, "c");
            // Saving something else, even with a server removed, keeps the saved choice.
            s.servers.remove(1);
            store.set(s).unwrap();
        }
        assert_eq!(store.get().server().unwrap().path, "a");
        std::fs::remove_dir_all(dir).unwrap();
    }
}
