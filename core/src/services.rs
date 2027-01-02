use crate::settings::{Server, Settings};
use crate::{database, err, App, Emit, R};
use serde::Serialize;
use serde_json::json;
use std::collections::{HashMap, VecDeque};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

const LOG_LIMIT: usize = 1500;

/// A command that never flashes a console window.
pub fn hidden(program: impl AsRef<std::ffi::OsStr>) -> Command {
    #[allow(unused_mut)]
    let mut c = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    // Its own process group, so run.sh and the server it launches stop together.
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        c.process_group(0);
    }
    c
}

struct Proc {
    child: Child,
    stdin: Option<ChildStdin>,
}

#[derive(Default)]
pub struct Services {
    procs: Mutex<HashMap<String, Proc>>,
    logs: Arc<Mutex<HashMap<String, VecDeque<String>>>>,
}

impl Services {
    /// Key and process id of everything still running.
    pub fn pids(&self) -> Vec<(String, u32)> {
        let mut procs = self.procs.lock().unwrap();
        let mut found: Vec<(String, u32)> = procs
            .iter_mut()
            .filter_map(|(key, p)| matches!(p.child.try_wait(), Ok(None)).then(|| (key.clone(), p.child.id())))
            .collect();
        found.sort();
        found
    }

    pub fn running(&self, name: &str) -> bool {
        let mut procs = self.procs.lock().unwrap();
        match procs.get_mut(name) {
            Some(p) => matches!(p.child.try_wait(), Ok(None)),
            None => false,
        }
    }

    /// Ended by itself: still listed, as only a deliberate stop removes it.
    pub fn exited(&self, name: &str) -> bool {
        let mut procs = self.procs.lock().unwrap();
        procs.get_mut(name).is_some_and(|p| !matches!(p.child.try_wait(), Ok(None)))
    }

    /// Adds a line of Dock5's own to a log.
    pub fn note(&self, emit: &Emit, name: &str, line: &str) {
        push(&self.logs, emit, name, format!("[Dock5] {line}"));
    }

    fn spawn(&self, emit: &Emit, name: &str, mut cmd: Command) -> R<()> {
        let mut child = cmd
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Could not start {name}: {e}"))?;
        let streams: [Option<Box<dyn Read + Send>>; 2] = [
            child.stdout.take().map(|s| Box::new(s) as _),
            child.stderr.take().map(|s| Box::new(s) as _),
        ];
        for stream in streams.into_iter().flatten() {
            let emit = emit.clone();
            let logs = self.logs.clone();
            let name = name.to_string();
            std::thread::spawn(move || {
                let mut reader = BufReader::new(stream);
                let mut buf = vec![];
                // Read bytes, not lines(): server output is not always valid UTF-8.
                while reader.read_until(b'\n', &mut buf).is_ok_and(|n| n > 0) {
                    let line = clean(&String::from_utf8_lossy(&buf));
                    buf.clear();
                    push(&logs, &emit, &name, line);
                }
            });
        }
        // Game servers never outlive Dock5. Databases are left to close properly.
        #[cfg(windows)]
        if name.starts_with("fx:") {
            crate::job::end_with_dock5(&child);
        }
        let stdin = child.stdin.take();
        self.procs.lock().unwrap().insert(name.to_string(), Proc { child, stdin });
        Ok(())
    }

    /// Waits for a clean exit, then kills the process if it is still there.
    fn finish(&self, name: &str) {
        let Some(mut p) = self.procs.lock().unwrap().remove(name) else { return };
        for _ in 0..80 {
            if !matches!(p.child.try_wait(), Ok(None)) {
                return;
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        #[cfg(unix)]
        let _ = Command::new("kill").args(["-KILL", "--", &format!("-{}", p.child.id())]).status();
        // txAdmin runs the game server as a child process, so take the whole tree.
        #[cfg(windows)]
        let _ = hidden("taskkill").args(["/T", "/F", "/PID", &p.child.id().to_string()]).output();
        let _ = p.child.kill();
        let _ = p.child.wait();
    }

    fn write(&self, name: &str, text: &str) -> R<()> {
        let mut procs = self.procs.lock().unwrap();
        let pipe = procs
            .get_mut(name)
            .and_then(|p| p.stdin.as_mut())
            .ok_or("The server is not running.")?;
        writeln!(pipe, "{text}").and_then(|_| pipe.flush()).map_err(err)
    }
}

fn push(logs: &Mutex<HashMap<String, VecDeque<String>>>, emit: &Emit, name: &str, line: String) {
    let mut all = logs.lock().unwrap();
    let q = all.entry(name.to_string()).or_default();
    q.push_back(line.clone());
    if q.len() > LOG_LIMIT {
        q.pop_front();
    }
    drop(all);
    emit("log", json!({ "service": name, "line": line }));
}

/// Removes ANSI colour codes and FiveM's ^0-^9 colour markers.
pub fn clean(line: &str) -> String {
    let mut out = String::new();
    let mut chars = line.trim_end().chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            if chars.next_if_eq(&'[').is_some() {
                for d in chars.by_ref() {
                    if d.is_ascii_alphabetic() {
                        break;
                    }
                }
            }
        } else if c == '^' && chars.peek().is_some_and(|d| d.is_ascii_digit()) {
            chars.next();
        } else {
            out.push(c);
        }
    }
    out
}

pub fn port_open(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    TcpStream::connect_timeout(&addr, Duration::from_millis(150)).is_ok()
}

/// Finds a MariaDB program. Names are given without the Windows ".exe".
pub fn tool(bin: &str, names: &[&str]) -> R<PathBuf> {
    let bin = Path::new(bin);
    let mut dirs = vec![bin.to_path_buf()];
    if cfg!(unix) {
        dirs.extend(bin.parent().map(|p| p.join("sbin")));
    }
    names
        .iter()
        .flat_map(|n| dirs.iter().map(move |d| d.join(format!("{n}{}", std::env::consts::EXE_SUFFIX))))
        .find(|p| p.is_file())
        .ok_or_else(|| format!("{} not found. Set the MariaDB folder in Settings, or install MariaDB.", names[0]))
}

/// Key of the MariaDB listening on `port`.
pub fn db_key(port: u16) -> String {
    format!("database:{port}")
}

/// Where the MariaDB for `port` keeps its data.
pub fn db_folder(app: &App, port: u16) -> PathBuf {
    if port == app.store.get().db_port {
        app.store.dir.join("mariadb-data")
    } else {
        app.store.dir.join("mariadb").join(port.to_string())
    }
}

/// Starts the selected server's database.
pub fn start_database(app: &App) -> R<()> {
    start_database_at(app, app.store.get().active_db().db_port)
}

/// Starts Dock5's database on `port`, creating its data folder on first use.
pub fn start_database_at(app: &App, port: u16) -> R<()> {
    let _one_at_a_time = app.db_starting.lock().unwrap_or_else(|e| e.into_inner());
    let s: Settings = app.store.get().on(port);
    // Open and not ours, or ours and already past startup.
    if port_open(port) {
        return Ok(()); // already served, by us or by an existing install
    }
    let server = tool(&s.mariadb_bin, &["mariadbd", "mysqld"])?;
    let data = db_folder(app, port);
    let fresh = !data.join("mysql").exists();
    if fresh {
        let init = tool(&s.mariadb_bin, &["mariadb-install-db", "mysql_install_db"])?;
        std::fs::create_dir_all(data.parent().unwrap_or(&app.store.dir)).map_err(err)?;
        let mut cmd = hidden(init);
        if cfg!(unix) {
            cmd.args(["--no-defaults", "--auth-root-authentication-method=normal", "--skip-test-db"]);
        } else if !s.db_password.is_empty() {
            cmd.arg(format!("--password={}", s.db_password));
        }
        cmd.arg(format!("--datadir={}", data.display()));
        let out = cmd.output().map_err(err)?;
        if !out.status.success() {
            // A half-made folder would look initialised next time. It holds no user data yet.
            let _ = std::fs::remove_dir_all(&data);
            return Err(format!(
                "Could not create the database folder: {}{}",
                String::from_utf8_lossy(&out.stdout),
                String::from_utf8_lossy(&out.stderr)
            ));
        }
    }
    let mut cmd = hidden(server);
    cmd.arg("--no-defaults")
        .arg(format!("--datadir={}", data.display()))
        .arg(format!("--port={port}"))
        // Local only: the default root account has no password.
        .arg("--bind-address=127.0.0.1")
        // Several of these may run at once, so each stays small.
        .arg("--innodb-buffer-pool-size=64M");
    if cfg!(windows) {
        cmd.arg("--console");
    } else {
        // The system socket folder is not writable for an ordinary user.
        cmd.arg(format!("--socket={}", data.join("dock5.sock").display()));
    }
    let key = db_key(port);
    app.services.spawn(&app.emit, &key, cmd)?;
    for _ in 0..150 {
        if port_open(port) {
            // The Linux installer script cannot set a password itself.
            if fresh && cfg!(unix) && !s.db_password.is_empty() {
                database::set_initial_password(&s)?;
            }
            return Ok(());
        }
        if !app.services.running(&key) {
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    Err("MariaDB did not come up. Check the database log on the Console page.".into())
}

pub fn stop_database(app: &App) -> R<()> {
    stop_database_at(app, app.store.get().active_db().db_port)
}

pub fn stop_database_at(app: &App, port: u16) -> R<()> {
    let key = db_key(port);
    if !app.services.running(&key) {
        return if port_open(port) {
            Err("This database was not started by Dock5, so Dock5 will not stop it.".into())
        } else {
            Ok(())
        };
    }
    let _ = database::shutdown(&app.store.get().on(port));
    app.services.finish(&key);
    Ok(())
}

pub fn stop_all_databases(app: &App) {
    let ports: Vec<u16> = app.services.pids().iter().filter_map(|(key, _)| key.strip_prefix("database:")?.parse().ok()).collect();
    for port in ports {
        let _ = stop_database_at(app, port);
    }
}

#[derive(Serialize)]
pub struct State {
    running: bool,
    owned: bool,
}

#[derive(Serialize)]
pub struct Status {
    database: State,
    /// Log key of the selected server's database.
    database_key: String,
    database_port: u16,
    /// The selected server.
    fxserver: State,
    /// Whether each listed server is running, in the same order.
    servers: Vec<bool>,
}

pub fn status(app: &App) -> Status {
    let s = app.store.get();
    let port = s.active_db().db_port;
    let db_owned = app.services.running(&db_key(port));
    let servers: Vec<bool> = s.servers.iter().map(|x| app.services.running(&x.key())).collect();
    let fx = servers.get(s.active).copied().unwrap_or(false);
    Status {
        database: State { running: db_owned || port_open(port), owned: db_owned },
        database_key: db_key(port),
        database_port: port,
        fxserver: State { running: fx, owned: fx },
        servers,
    }
}

pub fn logs(app: &App, service: &str) -> Vec<String> {
    let all = app.services.logs.lock().unwrap();
    all.get(service).map(|q| q.iter().cloned().collect()).unwrap_or_default()
}

/// Environment that points txAdmin at this server's folder, ports and database.
fn txadmin_env(s: &Settings, server: &Server) -> Vec<(&'static str, String)> {
    let mut env = vec![
        ("TXHOST_DATA_PATH", server.path.clone()),
        ("TXHOST_TXA_PORT", server.txa_port.to_string()),
        ("TXHOST_FXS_PORT", server.port.to_string()),
        ("TXHOST_GAME_NAME", "fivem".into()),
        ("TXHOST_PROVIDER_NAME", "Dock5".into()),
        ("TXHOST_DEFAULT_DBHOST", "127.0.0.1".into()),
        ("TXHOST_DEFAULT_DBPORT", s.db_port_for(server).to_string()),
        ("TXHOST_DEFAULT_DBUSER", "root".into()),
        ("TXHOST_DEFAULT_DBPASS", s.db_password.clone()),
        ("TXHOST_DEFAULT_DBNAME", server.db.clone()),
    ];
    if !server.timezone.is_empty() {
        env.push(("TZ", server.timezone.clone()));
    }
    if server.max_slots > 0 {
        env.push(("TXHOST_MAX_SLOTS", server.max_slots.to_string()));
    }
    env
}

pub fn fx_start(app: &App) -> R<()> {
    let s = app.store.get();
    fx_start_for(app, s.server()?)
}

pub fn fx_start_for(app: &App, server: &Server) -> R<()> {
    let s = app.store.get();
    let key = server.key();
    if app.services.running(&key) {
        return Ok(());
    }
    if app.restoring.lock().unwrap().as_deref() == Some(server.path.as_str()) {
        return Err(format!("{} is being changed by Dock5. Start it when that is done.", server.name));
    }
    let program = if server.build.is_empty() {
        PathBuf::from(&s.fxserver)
    } else {
        crate::builds::exe(app, &server.build)
    };
    if !program.is_file() {
        return Err(if server.build.is_empty() {
            "FXServer is not set. Choose it or download it in Settings.".into()
        } else {
            format!("FXServer {} is not downloaded. Pick it again in this server's settings.", server.build)
        });
    }
    if !crate::terminate::processes(&server.path).is_empty() {
        return Err(format!("A copy of {} is still running from before. Press Terminate, then start it again.", server.name));
    }
    for port in [server.port, server.txa_port] {
        if port_open(port) {
            return Err(format!("Port {port} is already in use by another program."));
        }
    }
    start_database_at(app, s.db_port_for(server))?;
    // A status that cannot be written is no reason to keep the server down.
    let _ = crate::presence::apply(server, false);
    let _ = crate::tebex::refresh(server);
    let _ = crate::mode::apply(app, server);
    let mut cmd = hidden(&program);
    // Without arguments FXServer starts txAdmin, which then runs the game server.
    cmd.current_dir(&server.path).envs(txadmin_env(&s, server));
    app.services.spawn(&app.emit, &key, cmd)
}

pub fn stop_key(app: &App, key: &str) {
    let pid = app.services.pids().into_iter().find(|(k, _)| k == key).map(|(_, pid)| pid);
    // txAdmin runs the game server as a child, which can outlive it and keep the
    // old ports. Note every child now, while they can still be traced to it.
    let children = pid.map(crate::perf::descendants).unwrap_or_default();
    let _ = app.services.write(key, "quit");
    app.services.finish(key);
    #[cfg(unix)]
    if let Some(pid) = pid {
        let _ = Command::new("kill").args(["-KILL", "--", &format!("-{pid}")]).output();
    }
    crate::perf::kill_survivors(&children);
}

/// Gives a stopped server a moment to release its ports.
pub fn wait_until_free(ports: &[u16]) {
    for _ in 0..100 {
        if !ports.iter().any(|p| port_open(*p)) {
            return;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

pub fn fx_stop(app: &App) {
    if let Ok(server) = app.store.get().server() {
        stop_key(app, &server.key());
    }
}

pub fn fx_stop_all(app: &App) {
    let keys: Vec<String> = app.services.procs.lock().unwrap().keys().filter(|k| k.starts_with("fx:")).cloned().collect();
    for key in keys {
        stop_key(app, &key);
    }
}
