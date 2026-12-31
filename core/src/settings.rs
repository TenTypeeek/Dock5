use crate::{err, R};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// A database Dock5 created, and the server folder it was created for.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Owned {
    pub db: String,
    pub path: String,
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
}

impl Server {
    /// Key of this server's process and log.
    pub fn key(&self) -> String {
        format!("fx:{}", self.path)
    }

    /// The folder with server.cfg and resources. txAdmin records where it deployed to.
    pub fn root(&self) -> R<PathBuf> {
        let base = PathBuf::from(&self.path);
        if !self.txadmin {
            return Ok(base);
        }
        let recorded = std::fs::read_to_string(base.join("default").join("config.json"))
            .ok()
            .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
            .and_then(|c| c["server"]["dataPath"].as_str().map(PathBuf::from));
        recorded
            .into_iter()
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
        }
    }
}

impl Settings {
    pub fn server(&self) -> R<&Server> {
        self.servers
            .get(self.active)
            .ok_or_else(|| "No server selected. Add one in Settings or create one under New server.".into())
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

    pub fn get(&self) -> Settings {
        let mut s = self.data.lock().unwrap().clone();
        if s.mariadb_bin.is_empty() {
            s.mariadb_bin = detect_mariadb(&self.dir).unwrap_or_default();
        }
        s
    }

    pub fn set(&self, s: Settings) -> R<()> {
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
